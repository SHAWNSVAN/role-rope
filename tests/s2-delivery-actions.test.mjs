import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GATE = fileURLToPath(new URL("../skills/rope-go/scripts/delivery-gate.mjs", import.meta.url));
const SLUG = "s2-demo";
const VERIFIER_HANDLE = "ver-1";
const CONSENT = {
  approvedBy: "user:test-user",
  quote: "I approve this delivery action.",
  approvedAt: "2026-12-28T05:07:37Z",
};
const VERIFIER_SEAT = { host: "verify-a", model: "provider/verifier-a", thinking: "medium" };

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function git(cwd, args, options = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "S2 Test",
      GIT_AUTHOR_EMAIL: "s2@example.test",
      GIT_COMMITTER_NAME: "S2 Test",
      GIT_COMMITTER_EMAIL: "s2@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...(options.env ?? {}),
    },
  });
  if (!options.allowFail) assert.equal(result.status, 0, result.stderr || result.stdout);
  return {
    status: result.status,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function gitOut(cwd, args, options = {}) {
  return git(cwd, args, options).stdout;
}

function blobSha(text) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function runGate(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [GATE, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function runGateAsync(args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [GATE, ...args], {
      env: { ...process.env, ...extraEnv },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code, signal) => {
      resolve({ status: code, signal, stdout, stderr, output: `${stdout}${stderr}` });
    });
  });
}

function baseConfig(coordinator, overrides = {}) {
  const config = {
    check: 'node -e "process.exit(0)"',
    checkScripts: ["scripts/check.mjs"],
    seats: { executor: 1, verifier: 1 },
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
      executorText: { host: "text-host", model: "provider/text-model", thinking: "medium" },
      orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
      verifier: [VERIFIER_SEAT],
    },
    dispatch: {
      command: "test-dispatch --worktree",
      agent: "test-agent",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --handle <id>",
      resumeCommand: "test-resume --stopped",
      verifyReceiptCommand: "node .rope/host-verify.mjs <dispatch_id> <task_id> <handle>",
    },
    delivery: {
      mainBranch: "main",
      remote: "origin",
      versionCommand: "node scripts/version.mjs",
      publishCommand: "node scripts/publish.mjs",
      tagPrefix: "v",
      ...(overrides.delivery ?? {}),
    },
  };
  return config;
}

function makeFixture({ overrides = {}, addRemote = false, remoteHook = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "s2-delivery-"));
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  const manifestPath = join(issueDir, "manifest.json");
  mkdirSync(coordinator, { recursive: true });
  git(coordinator, ["init", "-b", "main"]);
  const config = baseConfig(coordinator, overrides);
  write(join(coordinator, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, ".gitignore"), ".rope/issues/\n.rope/host-record.json\n.rope/host-verify.mjs\n.rope/publish-count.txt\n");
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "docs", "notes.md"), "initial notes\n");
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "scripts", "version.mjs"), "console.log('1.2.3');\n");
  write(
    join(coordinator, "scripts", "publish.mjs"),
    [
      'import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";',
      'const counterPath = ".rope/publish-count.txt";',
      'const mode = process.env.FAKE_PUBLISH_MODE ?? "ok";',
      'if (mode === "noop-fail") process.exit(3);',
      'const count = existsSync(counterPath) ? Number(readFileSync(counterPath, "utf8")) : 0;',
      'writeFileSync(counterPath, String(count + 1));',
      'if (mode === "busy") { const end = Date.now() + 250; while (Date.now() < end) {} }',
      'if (mode === "fail") process.exit(4);',
      "",
    ].join("\n"),
  );
  write(join(coordinator, "package.json"), JSON.stringify({ name: "fixture", version: "1.2.3" }, null, 2));
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  git(coordinator, ["add", "."]);
  git(coordinator, ["commit", "-m", "base"]);
  const baseSha = gitOut(coordinator, ["rev-parse", "HEAD"]).toLowerCase();
  const manifest = {
    issue: SLUG,
    criteria: [{ path: "docs/criteria.md", blob: blobSha(criteriaText) }],
    acceptance: ["delivery gate passes"],
    budget: { maxRounds: 2 },
  };
  write(manifestPath, JSON.stringify(manifest, null, 2));
  const manifestSha = sha256(readFileSync(manifestPath));
  write(
    join(coordinator, ".rope", "host-record.json"),
    JSON.stringify({
      ok: true,
      result: {
        dispatch: {
          id: "ctx-ver-1",
          taskId: "task-ver-1",
          assigneeHandle: VERIFIER_HANDLE,
          status: "completed",
          failureCount: 0,
          lastFailure: null,
          terminationReason: null,
        },
        worker: {
          dispatchId: "ctx-ver-1",
          state: "succeeded",
          stage: "settled",
          agentTerminalHandle: VERIFIER_HANDLE,
          startOptions: {
            launch: {
              requested: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
              effective: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
            },
          },
        },
        projection: {
          stage: { worker: "succeeded", dispatch: "completed" },
          outcome: "succeeded",
        },
      },
    }, null, 2),
  );
  write(
    join(coordinator, ".rope", "host-verify.mjs"),
    [
      'import { readFileSync } from "node:fs";',
      'const record = JSON.parse(readFileSync(new URL("./host-record.json", import.meta.url), "utf8"));',
      "process.stdout.write(JSON.stringify(record));",
      "",
    ].join("\n"),
  );
  git(coordinator, ["worktree", "add", "-b", "feature", candidate, "main"]);
  write(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  git(candidate, ["add", "src/impl.js"]);
  git(candidate, ["commit", "-m", "candidate change"]);
  const candidateSha = gitOut(candidate, ["rev-parse", "HEAD"]).toLowerCase();

  let remote = null;
  let remoteCounter = null;
  if (addRemote) {
    remote = join(root, "origin.git");
    git(root, ["init", "--bare", "-b", "main", remote]);
    git(coordinator, ["remote", "add", "origin", remote]);
    if (remoteHook) {
      const hooksDir = join(remote, "hooks");
      remoteCounter = join(root, "remote-pre-receive-count.txt");
      write(
        join(hooksDir, "pre-receive"),
        [
          "#!/bin/sh",
          `echo x >> '${remoteCounter}'`,
          ...(remoteHook.sleepMs
            ? [`node -e 'const end = Date.now() + ${remoteHook.sleepMs}; while (Date.now() < end) {}'`]
            : []),
          "exit 0",
          "",
        ].join("\n"),
      );
      chmodSync(join(hooksDir, "pre-receive"), 0o755);
    }
  }

  const fixture = {
    root,
    coordinator,
    candidate,
    remote,
    remoteCounter,
    issueDir,
    manifestPath,
    baseSha,
    candidateSha,
    manifestSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  return fixture;
}

function writeVerdict(fixture, sha) {
  write(
    join(fixture.issueDir, `verdict-${sha}.md`),
    [
      `Candidate-SHA: ${sha}`,
      `Manifest-SHA256: ${fixture.manifestSha}`,
      `Verifier-Handle: ${VERIFIER_HANDLE}`,
      "VERDICT: PASS",
      "",
      "independent verifier pass",
    ].join("\n"),
  );
  return sha256(readFileSync(join(fixture.issueDir, `verdict-${sha}.md`)));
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

function writeDispatch(fixture, sha) {
  const verdict = readFileSync(join(fixture.issueDir, `verdict-${sha}.md`));
  write(
    join(fixture.issueDir, "dispatch.json"),
    JSON.stringify({
      issue: SLUG,
      candidateSha: sha,
      manifestSha256: fixture.manifestSha,
      handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
      verifierReceipt: {
        dispatchId: "ctx-ver-1",
        taskId: "task-ver-1",
        handle: VERIFIER_HANDLE,
        host: "verify-a",
        agent: "verify-a",
        model: "provider/verifier-a",
        effort: "medium",
      },
      model: "test-model",
      seats: { executor: 1, verifier: 1 },
      segment: "final verification",
      verdictSha256: sha256(verdict),
      projectCheck: manualProjectCheckRecord(fixture.coordinator, sha, verdict),
    }, null, 2),
  );
}

function acceptSha(fixture, sha) {
  writeVerdict(fixture, sha);
  writeDispatch(fixture, sha);
}

function writeApproval(fixture, fileName, fields) {
  const path = join(fixture.issueDir, fileName);
  write(path, JSON.stringify({
    approvedBy: CONSENT.approvedBy,
    quote: CONSENT.quote,
    approvedAt: CONSENT.approvedAt,
    targetBranch: "main",
    ...fields,
  }, null, 2));
  return path;
}

function writeEvidence(fixture, authorization) {
  const path = join(fixture.root, "evidence.json");
  write(path, JSON.stringify({
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: VERIFIER_HANDLE,
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
    },
    seats: { executor: 1, verifier: 1 },
    model: "test-model",
    segment: "final verification",
    ...(authorization ? { authorization } : {}),
  }, null, 2));
  return path;
}

function commitOn(cwd, rel, content, message = "update") {
  write(join(cwd, rel), content);
  git(cwd, ["add", rel]);
  git(cwd, ["commit", "-m", message]);
  return gitOut(cwd, ["rev-parse", "HEAD"]).toLowerCase();
}

function commitEmpty(cwd, message = "empty") {
  git(cwd, ["commit", "--allow-empty", "-m", message]);
  return gitOut(cwd, ["rev-parse", "HEAD"]).toLowerCase();
}

function issueFiles(fixture) {
  return readdirSync(fixture.issueDir).sort();
}

function recoveryPayload(output) {
  const match = output.match(/^RECOVERY RECEIPT: (.+)$/m);
  assert.ok(match, `missing recovery receipt line in:\n${output}`);
  return match[1];
}

test("E2 copying old verdict to new candidate never passes prepare", () => {
  const fixture = makeFixture();
  try {
    writeVerdict(fixture, fixture.candidateSha);
    writeDispatch(fixture, fixture.candidateSha);
    const oldVerdict = readFileSync(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`));
    writeApproval(fixture, "approval-merge.json", { action: "merge", sha: fixture.candidateSha });

    const childSha = commitOn(fixture.candidate, "docs/notes.md", "doc update\n");
    write(join(fixture.issueDir, `verdict-${childSha}.md`), oldVerdict);
    const evidence = writeEvidence(fixture, { actions: ["merge"], ...CONSENT });
    const prepared = runGate([
      "prepare",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--candidate-sha", childSha,
      "--evidence", evidence,
    ]);
    assert.equal(prepared.status, 1, prepared.output);
    assert.match(prepared.output, /FAIL VERDICT/);
    assert.match(prepared.output, /Candidate-SHA .*conflict/);

  } finally {
    fixture.cleanup();
  }
});

function writeAcceptanceVariant(fixture, sha, options = {}) {
  const verdictText = [
    `Candidate-SHA: ${options.verdictCandidate ?? sha}`,
    `Manifest-SHA256: ${options.manifestSha256 ?? fixture.manifestSha}`,
    `Verifier-Handle: ${options.verdictHandle ?? VERIFIER_HANDLE}`,
    `VERDICT: ${options.conclusion ?? "PASS"}`,
    "",
    "independent verifier report",
  ].join("\n");
  const verdictPath = join(fixture.issueDir, `verdict-${sha}.md`);
  write(verdictPath, verdictText);
  const verdictBytes = readFileSync(verdictPath);
  const dispatch = {
    issue: SLUG,
    candidateSha: options.dispatchCandidate ?? sha,
    manifestSha256: options.manifestSha256 ?? fixture.manifestSha,
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE, ...(options.handles ?? {}) },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: VERIFIER_HANDLE,
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
      ...(options.verifierReceipt ?? {}),
    },
    model: "test-model",
    seats: { executor: 1, verifier: 1 },
    segment: "final verification",
    verdictSha256: options.dispatchDigest ?? sha256(verdictBytes),
    projectCheck:
      options.projectCheck ?? manualProjectCheckRecord(fixture.coordinator, sha, verdictBytes),
  };
  write(join(fixture.issueDir, "dispatch.json"), JSON.stringify(dispatch, null, 2));
  return { verdictPath, verdictBytes };
}

function bumpHostRecord(fixture) {
  const path = join(fixture.coordinator, ".rope", "host-record.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.result.dispatch.assigneeHandle = "intruder";
  record.result.worker.agentTerminalHandle = "intruder";
  write(path, JSON.stringify(record, null, 2));
}

function bumpHostSeat(fixture) {
  const path = join(fixture.coordinator, ".rope", "host-record.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.result.worker.startOptions.launch.effective.agent = "exec-1";
  write(path, JSON.stringify(record, null, 2));
}

test("D1 push and publish require fresh independent acceptance for the current target SHA", () => {
  const failureSpecs = [
    {
      name: "missing-new-verdict",
      setup() {},
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
    },
    {
      name: "parent-old-verdict",
      setup(fixture, ctx) { acceptSha(fixture, ctx.parentSha); },
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
    },
    {
      name: "other-sha-verdict",
      setup(fixture, ctx) { acceptSha(fixture, ctx.otherSha); },
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
    },
    {
      name: "fail-verdict",
      setup(fixture, ctx) { writeAcceptanceVariant(fixture, ctx.childSha, { conclusion: "FAIL" }); },
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`verdict-${ctx.childSha}.md has VERDICT: FAIL`),
    },
    {
      name: "tampered-verdict",
      setup(fixture, ctx) {
        const written = writeAcceptanceVariant(fixture, ctx.childSha);
        writeFileSync(written.verdictPath, `${written.verdictBytes.toString("utf8")}tampered\n`);
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "tampered-dispatch",
      setup(fixture, ctx) { writeAcceptanceVariant(fixture, ctx.childSha, { manifestSha256: "0".repeat(64) }); },
      expect: (output) => /FAIL G2/.test(output),
    },
    {
      name: "tampered-manifest",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        const manifestPath = join(fixture.coordinator, ".rope", "issues", SLUG, "manifest.json");
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        writeFileSync(manifestPath, JSON.stringify({ ...manifest, goal: "tampered manifest" }, null, 2));
      },
      expect: (output) => /FAIL (G2|G3)/.test(output),
    },
    {
      name: "tampered-evidence",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        bumpHostRecord(fixture);
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "seat-mismatch",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        bumpHostSeat(fixture);
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "identity-handle-mismatch",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha, {
          handles: { verifier: "exec-1" },
          verifierReceipt: { handle: "exec-1" },
        });
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "candidate-mismatch",
      setup(fixture, ctx) { writeAcceptanceVariant(fixture, ctx.childSha, { dispatchCandidate: ctx.parentSha }); },
      expect: (output, ctx) => /FAIL (G2|H1)/.test(output) && output.includes(ctx.parentSha),
    },
    {
      name: "config-mismatch",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        writeFileSync(join(fixture.coordinator, ".rope", "config.json"), "{ invalid config\n");
      },
      expect: (output) => /FAIL (CONFIG|G4|H1)/.test(output) && /config/i.test(output),
    },
  ];

  function actionContext(action, fixture) {
    const parentSha = action === "merge" ? fixture.candidateSha : fixture.baseSha;
    writeApproval(fixture, `approval-${action}-parent.json`, {
      action,
      sha: parentSha,
      ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
    });
    const childSha = commitOn(
      action === "merge" ? fixture.candidate : fixture.coordinator,
      `docs/${action}-note.md`,
      `${action} receipt note\n`,
    );
    if (action === "publish") git(fixture.coordinator, ["tag", "-f", "v1.2.3", childSha]);
    const childApproval = writeApproval(fixture, `approval-${action}-child.json`, {
      action,
      sha: childSha,
      ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
    });
    const command =
      action === "merge"
        ? ["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", childApproval]
        : [action, "--coordinator", fixture.coordinator, "--approval", childApproval];
    return { parentSha, childSha, parentApproval: join(fixture.issueDir, `approval-${action}-parent.json`), childApproval, command };
  }

  function sideEffect(action, fixture) {
    if (action === "push") {
      return gitOut(fixture.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFail: true });
    }
    if (action === "publish") {
      const counter = join(fixture.coordinator, ".rope", "publish-count.txt");
      return existsSync(counter) ? readFileSync(counter, "utf8") : null;
    }
    return gitOut(fixture.coordinator, ["rev-parse", "main"]);
  }

  for (const action of ["push", "publish"]) {
    for (const spec of failureSpecs) {
      const fixture = makeFixture({ addRemote: action === "push" });
      try {
        const ctx = actionContext(action, fixture);
        ctx.otherSha = action === "merge" ? fixture.baseSha : fixture.candidateSha;
        spec.setup(fixture, ctx);
        const beforeFiles = issueFiles(fixture).filter((name) => name !== "check-cache.json");
        const beforeState = sideEffect(action, fixture);
        const run = runGate(ctx.command);
        const afterFiles = issueFiles(fixture).filter((name) => name !== "check-cache.json");
        assert.equal(run.status, 1, `${action} ${spec.name}: ${run.output}`);
        assert.ok(spec.expect(run.output, ctx), `${action} ${spec.name}: ${run.output}`);
        assert.equal(sideEffect(action, fixture), beforeState, `${action} ${spec.name} side effect`);
        assert.deepEqual(afterFiles, beforeFiles, `${action} ${spec.name} evidence files`);
      } finally {
        fixture.cleanup();
      }
    }

    const fixture = makeFixture({ addRemote: action === "push" });
    try {
      const ctx = actionContext(action, fixture);
      writeAcceptanceVariant(fixture, ctx.childSha);
      const parentBytes = readFileSync(ctx.parentApproval);
      const run = runGate(ctx.command);
      assert.equal(run.status, 0, `${action} fresh PASS: ${run.output}`);
      const expectedState = action === "push" || action === "merge" ? ctx.childSha : "1";
      assert.equal(sideEffect(action, fixture), expectedState);
      assert.ok(readFileSync(ctx.parentApproval).equals(parentBytes));
    } finally {
      fixture.cleanup();
    }
  }

  for (const action of ["push", "publish"]) {
    const fixture = makeFixture({ addRemote: action === "push" });
    try {
      const sha = fixture.baseSha;
      if (action === "publish") git(fixture.coordinator, ["tag", "v1.2.3", sha]);
      const approval = writeApproval(fixture, `approval-${action}.json`, {
        action,
        sha,
        ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
      });
      const beforeFiles = issueFiles(fixture);
      const beforeState = sideEffect(action, fixture);
      const run = runGate([action, "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(run.status, 1, `${action} direct missing: ${run.output}`);
      assert.ok(/FAIL G1/.test(run.output) && run.output.includes(`missing verdict-${sha}.md`), run.output);
      assert.equal(sideEffect(action, fixture), beforeState);
      assert.deepEqual(issueFiles(fixture), beforeFiles);
    } finally {
      fixture.cleanup();
    }
  }
});
