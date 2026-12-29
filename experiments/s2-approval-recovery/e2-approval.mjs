import {
  SLUG,
  commitOn,
  existsFile,
  gate,
  git,
  gitOut,
  issueFiles,
  makeFixture,
  sha256,
  write,
  writeApproval,
  writeVerdictAndDispatch,
} from "./lib.mjs";
import { boundedConcurrency, installInterruptHandling, runBounded } from "../lib/concurrency.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SERVER_HANDLE = "ver-1";
const runner = installInterruptHandling();

function reportLine(name, ok, detail) {
  return `${ok ? "OK" : "BAD"} ${name}: ${detail}`;
}

function manualProjectCheckRecord(coordinator, sha, verdictBytes) {
  const configBytes = readFileSync(join(coordinator, ".rope", "config.json"));
  const command = JSON.parse(configBytes.toString("utf8")).check ?? "";
  const configured = typeof command === "string" && command.trim().length > 0;
  return {
    schema: 1,
    candidateSha: sha,
    configSha256: sha256(configBytes),
    command,
    verdictSha256: sha256(verdictBytes),
    result: configured ? "passed" : "not-configured",
    exitCode: configured ? 0 : null,
    signal: null,
  };
}

function writeAcceptance(fixture, sha, options = {}) {
  const verdictCandidate = options.verdictCandidate ?? sha;
  const conclusion = options.conclusion ?? "PASS";
  const verdictHandle = options.verdictHandle ?? SERVER_HANDLE;
  const manifestSha256 = options.manifestSha256 ?? fixture.manifestSha;
  const verdictText = [
    `Candidate-SHA: ${verdictCandidate}`,
    `Manifest-SHA256: ${manifestSha256}`,
    `Verifier-Handle: ${verdictHandle}`,
    `VERDICT: ${conclusion}`,
    "",
    "independent verifier report",
  ].join("\n");
  const verdictPath = join(fixture.issueDir, `verdict-${sha}.md`);
  write(verdictPath, verdictText);
  const verdictBytes = readFileSync(verdictPath);
  const dispatch = {
    issue: SLUG,
    candidateSha: options.dispatchCandidate ?? sha,
    manifestSha256,
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: SERVER_HANDLE, ...(options.handles ?? {}) },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: SERVER_HANDLE,
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier",
      effort: "medium",
      ...(options.verifierReceipt ?? {}),
    },
    model: "test-model",
    seats: { executor: 1, verifier: 1 },
    segment: "final verification",
    verdictSha256: options.dispatchDigest ?? sha256(verdictBytes),
    projectCheck: manualProjectCheckRecord(fixture.coordinator, sha, verdictBytes),
  };
  write(join(fixture.issueDir, "dispatch.json"), JSON.stringify(dispatch, null, 2));
  return { verdictPath, verdictBytes, dispatch };
}

function bumpHostRecord(fixture, field, value) {
  const path = join(fixture.coordinator, ".rope", "host-record.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  if (field === "handle") {
    record.result.dispatch.assigneeHandle = value;
    record.result.worker.agentTerminalHandle = value;
  }
  if (field === "seat") {
    record.result.worker.startOptions.launch.effective.agent = value;
  }
  writeFileSync(path, JSON.stringify(record, null, 2));
}

async function actionContext(action, fixture) {
  const parentSha = fixture.baseSha;
  const parentApproval = writeApproval(fixture, `approval-${action}-parent.json`, {
    action,
    sha: parentSha,
    ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
  });
  const childSha = await commitOn(
    fixture.coordinator,
    `docs/${action}-note.md`,
    `${action} receipt note\n`,
  );
  if (action === "publish") await git(fixture.coordinator, ["tag", "-f", "v1.2.3", childSha]);
  const childApproval = writeApproval(fixture, `approval-${action}-child.json`, {
    action,
    sha: childSha,
    inheritsFrom: `approval-${action}-parent.json`,
    ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
  });
  const command = [action, "--coordinator", fixture.coordinator, "--approval", childApproval];
  return { parentSha, parentApproval, childSha, childApproval, command };
}

async function sideEffectSnapshot(action, fixture) {
  if (action === "push") {
    return (await git(fixture.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFail: true })).stdout;
  }
  if (action === "publish") {
    const counter = join(fixture.coordinator, ".rope", "publish-count.txt");
    return existsFile(counter) ? readFileSync(counter, "utf8") : null;
  }
  return gitOut(fixture.coordinator, ["rev-parse", "main"]);
}

const FAILURE_SPECS = [
  {
    name: "missing-new-verdict",
    setup() {},
    expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
  },
  {
    name: "parent-old-verdict",
    setup(fixture, ctx) {
      writeVerdictAndDispatch(fixture, ctx.parentSha);
    },
    expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
  },
  {
    name: "other-sha-verdict",
    setup(fixture, ctx) {
      writeVerdictAndDispatch(fixture, ctx.otherSha);
    },
    expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
  },
  {
    name: "fail-verdict",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha, { conclusion: "FAIL" });
    },
    expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`verdict-${ctx.childSha}.md has VERDICT: FAIL`),
  },
  {
    name: "tampered-verdict",
    setup(fixture, ctx) {
      const written = writeAcceptance(fixture, ctx.childSha);
      writeFileSync(written.verdictPath, `${written.verdictBytes.toString("utf8")}tampered\n`);
    },
    expect: (output) => /FAIL H1/.test(output) && /verdictSha256|digest|verdict bytes/.test(output),
  },
  {
    name: "tampered-dispatch",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha, { manifestSha256: "0".repeat(64) });
    },
    expect: (output) => /FAIL G2/.test(output) && /manifest sha256 mismatch/.test(output),
  },
  {
    name: "tampered-manifest",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha);
      const manifestPath = join(fixture.coordinator, ".rope", "issues", SLUG, "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      writeFileSync(manifestPath, JSON.stringify({ ...manifest, goal: "tampered manifest" }, null, 2));
    },
    expect: (output) => /FAIL (G2|G3)/.test(output),
  },
  {
    name: "tampered-evidence",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha);
      bumpHostRecord(fixture, "handle", "intruder");
    },
    expect: (output) => /FAIL H1/.test(output) && /host|handle|seat|receipt/i.test(output),
  },
  {
    name: "seat-mismatch",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha);
      bumpHostRecord(fixture, "seat", "exec-1");
    },
    expect: (output) => /FAIL H1/.test(output),
  },
  {
    name: "identity-handle-mismatch",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha, {
        handles: { verifier: "exec-1" },
        verifierReceipt: { handle: "exec-1" },
      });
    },
    expect: (output) => /FAIL H1/.test(output),
  },
  {
    name: "candidate-mismatch",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha, { dispatchCandidate: ctx.parentSha });
    },
    expect: (output, ctx) => /FAIL (G2|H1)/.test(output) && output.includes(ctx.parentSha),
  },
  {
    name: "config-mismatch",
    setup(fixture, ctx) {
      writeAcceptance(fixture, ctx.childSha);
      writeFileSync(join(fixture.coordinator, ".rope", "config.json"), "{ invalid config\n");
    },
    expect: (output) => /FAIL (CONFIG|G4|H1)/.test(output) && /config/i.test(output),
  },
];

const scenarios = [];

for (const action of ["push", "publish"]) {
  for (const spec of FAILURE_SPECS) {
    scenarios.push(async () => {
      const fixture = await makeFixture({ addRemote: action === "push" });
      try {
        const ctx = await actionContext(action, fixture);
        ctx.otherSha = fixture.candidateSha;
        await spec.setup(fixture, ctx);
        const beforeFiles = issueFiles(fixture).filter((name) => name !== "check-cache.json");
        const beforeState = await sideEffectSnapshot(action, fixture);
        const run = await gate(ctx.command);
        const afterFiles = issueFiles(fixture).filter((name) => name !== "check-cache.json");
        const afterState = await sideEffectSnapshot(action, fixture);
        const overridePath = join(fixture.issueDir, `approval-override-${action}-${ctx.parentSha}.json`);
        const intentPath = join(fixture.issueDir, `intent-${action}-${ctx.childSha}.json`);
        const receiptPath = join(fixture.issueDir, `receipt-${action}-${ctx.childSha}.json`);
        const noEvidence = !existsFile(overridePath) && !existsFile(intentPath) && !existsFile(receiptPath);
        const unchangedFiles = beforeFiles.length === afterFiles.length && beforeFiles.every((name, index) => name === afterFiles[index]);
        const ok =
          run.status === 1 &&
          spec.expect(run.output, ctx) &&
          beforeState === afterState &&
          noEvidence &&
          unchangedFiles;
        const lines = [
          reportLine(
            `E2 ${action} ${spec.name}`,
            ok,
            `status=${run.status} named_failure=${spec.expect(run.output, ctx)} side_effect_unchanged=${beforeState === afterState} ` +
              `no_override_intent_receipt=${noEvidence} evidence_files_unchanged=${unchangedFiles}`,
          ),
        ];
        if (!ok) lines.push(`  output: ${run.output.replace(/\n/g, " | ")}`);
        return { ok, lines };
      } finally {
        fixture.cleanup();
      }
    });
  }

  scenarios.push(async () => {
    const successFixture = await makeFixture({ addRemote: action === "push" });
    try {
      const ctx = await actionContext(action, successFixture);
      writeAcceptance(successFixture, ctx.childSha);
      const parentBytes = readFileSync(ctx.parentApproval);
      const run = await gate(ctx.command);
      const afterState = await sideEffectSnapshot(action, successFixture);
      const overridePath = join(successFixture.issueDir, `approval-override-${action}-${ctx.parentSha}.json`);
      const intentPath = join(successFixture.issueDir, `intent-${action}-${ctx.childSha}.json`);
      const receiptPath = join(successFixture.issueDir, `receipt-${action}-${ctx.childSha}.json`);
      const receipt = existsFile(receiptPath) ? JSON.parse(readFileSync(receiptPath, "utf8")) : null;
      const intent = existsFile(intentPath) ? JSON.parse(readFileSync(intentPath, "utf8")) : null;
      const targetState = action === "push" ? ctx.childSha : "1";
      const ok =
        run.status === 0 &&
        afterState === targetState &&
        existsFile(overridePath) &&
        intent?.approvalOverride === `approval-override-${action}-${ctx.parentSha}.json` &&
        receipt?.action === action &&
        receipt?.sha === ctx.childSha &&
        Date.parse(receipt.completedAt) >= Date.parse(intent.createdAt) &&
        readFileSync(ctx.parentApproval).equals(parentBytes);
      const lines = [
        reportLine(
          `E2 ${action} inherited fresh-pass-success`,
          ok,
          `status=${run.status} target_state=${afterState === targetState} override_recorded=${existsFile(overridePath)} ` +
            `intent_override=${intent?.approvalOverride === `approval-override-${action}-${ctx.parentSha}.json`} ` +
            `receipt=${receipt?.action}/${receipt?.sha === ctx.childSha} parent_unchanged=${readFileSync(ctx.parentApproval).equals(parentBytes)}`,
        ),
      ];
      if (!ok) lines.push(`  output: ${run.output.replace(/\n/g, " | ")}`);
      return { ok, lines };
    } finally {
      successFixture.cleanup();
    }
  });
}

for (const action of ["push", "publish"]) {
  scenarios.push(async () => {
    const fixture = await makeFixture({ addRemote: action === "push" });
    try {
      const sha = fixture.baseSha;
      if (action === "publish") await git(fixture.coordinator, ["tag", "v1.2.3", sha]);
      const approval = writeApproval(fixture, `approval-${action}.json`, {
        action,
        sha,
        ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
      });
      const beforeFiles = issueFiles(fixture);
      const beforeState = await sideEffectSnapshot(action, fixture);
      const run = await gate([action, "--coordinator", fixture.coordinator, "--approval", approval]);
      const afterFiles = issueFiles(fixture);
      const afterState = await sideEffectSnapshot(action, fixture);
      const ok =
        run.status === 1 &&
        /FAIL G1/.test(run.output) &&
        run.output.includes(`missing verdict-${sha}.md`) &&
        beforeState === afterState &&
        beforeFiles.length === afterFiles.length &&
        beforeFiles.every((name, index) => name === afterFiles[index]);
      return {
        ok,
        lines: [
          reportLine(
            `E2 direct ${action} missing-verdict`,
            ok,
            `status=${run.status} missing_verdict=${run.output.includes(`missing verdict-${sha}.md`)} ` +
              `side_effect_unchanged=${beforeState === afterState} evidence_files_unchanged=${beforeFiles.length === afterFiles.length}`,
          ),
        ],
      };
    } finally {
      fixture.cleanup();
    }
  });
}

const pushRejectScenarios = [];

function pushReject(label, setup, fixtureOptions = {}) {
  pushRejectScenarios.push(async () => {
    const fixture = await makeFixture({ addRemote: true, ...fixtureOptions });
    try {
      const { approval } = await setup(fixture);
      const before = (await git(fixture.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFail: true })).stdout;
      const run = await gate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      const after = (await git(fixture.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFail: true })).stdout;
      const ok = run.status === 1 && /FAIL APPROVAL/.test(run.output) && before === after;
      return {
        ok,
        lines: [
          reportLine(
            `E2 approval-reject ${label}`,
            ok,
            `status=${run.status} fail_approval=${/FAIL APPROVAL/.test(run.output)} remote_unchanged=${before === after}`,
          ),
        ],
      };
    } finally {
      fixture.cleanup();
    }
  });
}

pushReject("two-commits", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  await commitOn(f.coordinator, "docs/a.md", "one\n");
  const sha = await commitOn(f.coordinator, "docs/a.md", "two\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("empty-diff", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  await git(f.coordinator, ["commit", "--allow-empty", "-m", "empty"]);
  const sha = (await gitOut(f.coordinator, ["rev-parse", "HEAD"])).toLowerCase();
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("non-doc", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = await commitOn(f.coordinator, "src/impl.js", "export const value = 3;\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("unlisted-doc", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = await commitOn(f.coordinator, "README.md", "outside docPaths\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("protected-path", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = await commitOn(f.coordinator, "scripts/check.mjs", "process.exit(0); // changed\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("cross-action", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "merge", sha: f.baseSha });
  const sha = await commitOn(f.coordinator, "docs/a.md", "doc\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("cross-target", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = await commitOn(f.coordinator, "docs/a.md", "doc\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json", targetBranch: "other" }) };
});
pushReject("altered-consent", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = await commitOn(f.coordinator, "docs/a.md", "doc\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json", quote: "different" }) };
});
pushReject("same-sha", async (f) => ({
  approval: writeApproval(f, "approval-push.json", {
    action: "push",
    sha: f.baseSha,
    inheritsFrom: (writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha }), "approval-push-parent.json"),
  }),
}));
pushReject("multi-hop", async (f) => {
  writeApproval(f, "approval-push-grand.json", { action: "push", sha: f.baseSha });
  const one = await commitOn(f.coordinator, "docs/a.md", "one\n");
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: one, inheritsFrom: "approval-push-grand.json" });
  const two = await commitOn(f.coordinator, "docs/a.md", "two\n");
  writeVerdictAndDispatch(f, two);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha: two, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("missing-docPaths", async (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = await commitOn(f.coordinator, "docs/a.md", "doc\n");
  writeVerdictAndDispatch(f, sha);
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
}, { removeDocPaths: true });

scenarios.push(...pushRejectScenarios);

const results = await runBounded(scenarios, (scenario) => scenario(), {
  concurrency: boundedConcurrency(),
  signal: runner.signal,
}).catch((error) => {
  if (runner.interrupted()) {
    runner.disposeSignals();
    process.exit(runner.exitCode());
  }
  throw error;
});

let failures = 0;
const lines = [];
for (const result of results) {
  lines.push(...result.lines);
  if (!result.ok) failures += 1;
}

console.log(lines.join("\n"));
console.log(`E2 matrix failures: ${failures}`);
if (failures > 0) process.exit(1);
