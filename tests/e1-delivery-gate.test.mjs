import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GATE = fileURLToPath(new URL("../skills/rope-go/scripts/delivery-gate.mjs", import.meta.url));
const SLUG = "e1-demo";
const VERIFIER_HANDLE = "structworker_a4b22fb6-023a-4faf-bef0-b4b770d1dd49";
const DISPATCH_ID = "ctx_3473ff410cfd";
const TASK_ID = "task_29634acdd585";
const VERIFIER_SEAT = { host: "codebuddy", model: "hy4.1-flash-paid", thinking: "high" };

// Trimmed from a real `orca orchestration worker-show --json --full` success record.
function realSuccessRecord() {
  return {
    ok: true,
    result: {
      dispatch: {
        id: DISPATCH_ID,
        taskId: TASK_ID,
        assigneeHandle: VERIFIER_HANDLE,
        status: "completed",
        failureCount: 0,
        lastFailure: null,
        terminationReason: null,
        completedAt: "2026-12-27T10:59:00.000Z",
      },
      worker: {
        dispatchId: DISPATCH_ID,
        state: "succeeded",
        stage: "settled",
        agentTerminalHandle: VERIFIER_HANDLE,
        lastError: null,
        startOptions: {
          agent: "codebuddy",
          launch: {
            requested: { agent: "codebuddy", model: "hy4.1-flash-paid", effort: "high" },
            effective: { agent: "codebuddy", model: "hy4.1-flash-paid", effort: "high" },
          },
        },
      },
      projection: {
        stage: { worker: "succeeded", dispatch: "completed", detail: "settled", activity: "unknown" },
        outcome: "succeeded",
      },
      observation: { isRunning: false, isTerminal: true },
    },
  };
}

function mutateRecord(mutator) {
  const record = realSuccessRecord();
  mutator(record);
  return record;
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "E1 Test",
      GIT_AUTHOR_EMAIL: "e1@example.test",
      GIT_COMMITTER_NAME: "E1 Test",
      GIT_COMMITTER_EMAIL: "e1@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function gitBlobSha(text) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
}

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function runGate(args) {
  const result = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8" });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function baseConfig(check = 'node -e "process.exit(0)"') {
  return {
    check,
    checkScripts: ["scripts/check.mjs"],
    seats: { executor: 1, verifier: 1 },
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
      executorText: { host: "text-host", model: "provider/text-executor-model", thinking: "medium" },
      orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
      verifier: [VERIFIER_SEAT],
    },
    dispatch: {
      command: "test-dispatch --worktree",
      agent: "test-agent",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --handle <id>",
      resumeCommand: "test-resume --stopped",
      verifyReceiptCommand: "node .rope/host-lookup.mjs <dispatch_id> <task_id> <handle>",
    },
    delivery: {
      mainBranch: "main",
      remote: "origin",
      versionCommand: "node -e \"console.log('1.2.3')\"",
      publishCommand: "node -e \"require('fs').writeFileSync('published.txt', 'ok')\"",
      tagPrefix: "v",
    },
  };
}

function makeFixture({ check = 'node -e "process.exit(0)"', trackManifest = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "delivery-e1-"));
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");
  mkdirSync(coordinator, { recursive: true });
  git(coordinator, ["init", "-b", "main"]);
  const config = baseConfig(check);
  write(join(coordinator, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  const criteriaBlob = gitBlobSha(criteriaText);
  const manifest = {
    issue: SLUG,
    criteria: [{ path: "docs/criteria.md", blob: criteriaBlob }],
    acceptance: ["merge gate passes"],
    budget: { maxRounds: 2 },
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  if (trackManifest) write(manifestPath, manifestText);
  git(coordinator, ["add", "."]);
  git(coordinator, ["commit", "-m", "base"]);
  if (!trackManifest) write(manifestPath, manifestText);
  write(join(coordinator, ".rope", "host-record.json"), JSON.stringify(realSuccessRecord(), null, 2));
  write(
    join(coordinator, ".rope", "host-lookup.mjs"),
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
  const candidateSha = git(candidate, ["rev-parse", "HEAD"]).toLowerCase();
  const manifestSha = sha256(readFileSync(manifestPath));
  const fixture = {
    root,
    coordinator,
    candidate,
    issueDir,
    manifestPath,
    dispatchPath,
    candidateSha,
    manifestSha,
    beforeSha: git(coordinator, ["rev-parse", "main"]).toLowerCase(),
    hostRecordPath: join(coordinator, ".rope", "host-record.json"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  fixture.trackedDispatch = () => {
    write(
      dispatchPath,
      JSON.stringify(
        {
          issue: SLUG,
          candidateSha: fixture.candidateSha,
          manifestSha256: fixture.manifestSha,
          handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
          verifierReceipt: {
            dispatchId: DISPATCH_ID,
            taskId: TASK_ID,
            handle: VERIFIER_HANDLE,
            host: "codebuddy",
            agent: "codebuddy",
            model: "hy4.1-flash-paid",
            effort: "high",
          },
          model: "test-model",
          seats: { executor: 1, verifier: 1 },
          segment: "slice-1",
        },
        null,
        2,
      ),
    );
    write(
      join(issueDir, `verdict-${fixture.candidateSha}.md`),
      [
        `Candidate-SHA: ${fixture.candidateSha}`,
        `Manifest-SHA256: ${fixture.manifestSha}`,
        `Verifier-Handle: ${VERIFIER_HANDLE}`,
        "VERDICT: PASS",
        "",
        "raw verifier output",
      ].join("\n"),
    );
  };
  fixture.setHostRecord = (record) => write(fixture.hostRecordPath, JSON.stringify(record, null, 2));
  fixture.verdictPath = join(issueDir, `verdict-${candidateSha}.md`);
  fixture.trackedDispatch();
  return fixture;
}

function evidenceFile(fixture, overrides = {}) {
  const file = join(fixture.root, "evidence.json");
  const evidence = {
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
    verifierReceipt: {
      dispatchId: DISPATCH_ID,
      taskId: TASK_ID,
      handle: VERIFIER_HANDLE,
      host: "codebuddy",
      agent: "codebuddy",
      model: "hy4.1-flash-paid",
      effort: "high",
    },
    seats: { executor: 1, verifier: 1 },
    model: "test-model",
    segment: "slice-1",
    ...overrides,
  };
  write(file, JSON.stringify(evidence, null, 2));
  return file;
}

function checkArgs(fixture) {
  return ["merge", "--check-only", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG];
}

function prepareArgs(fixture, evidencePath) {
  return [
    "prepare",
    "--coordinator", fixture.coordinator,
    "--issue", SLUG,
    "--candidate-sha", fixture.candidateSha,
    "--evidence", evidencePath,
  ];
}

function approval(fixture, overrides = {}) {
  const file = join(fixture.issueDir, "approval.json");
  write(
    file,
    JSON.stringify(
      {
        action: "merge",
        sha: fixture.candidateSha,
        approvedBy: "user:gate-test",
        quote: "I approve this delivery action.",
        approvedAt: new Date().toISOString(),
        targetBranch: "main",
        ...overrides,
      },
      null,
      2,
    ),
  );
  return file;
}

test("E1 host samples: running, failed, stopped, unknown, and ok:false never pass prepare or check-only", () => {
  const badSamples = [
    ["running", mutateRecord((r) => {
      r.result.dispatch.status = "running";
      r.result.worker.state = "running";
      r.result.projection = { stage: { worker: "running", dispatch: "running" }, outcome: "running" };
    })],
    ["failed", mutateRecord((r) => {
      r.result.dispatch.status = "failed";
      r.result.dispatch.lastFailure = "process exited 1";
      r.result.worker.state = "failed";
      r.result.projection = { stage: { worker: "failed", dispatch: "failed" }, outcome: "failed" };
    })],
    ["stopped", mutateRecord((r) => {
      r.result.dispatch.status = "failed";
      r.result.dispatch.lastFailure = "stopped";
      r.result.worker.state = "stopped";
      r.result.worker.stage = "process_stopped";
      r.result.projection = { stage: { worker: "stopped", dispatch: "failed" }, outcome: "stopped" };
    })],
    ["unknown", mutateRecord((r) => {
      r.result.projection = { stage: {}, outcome: "indeterminate" };
    })],
    ["ok-false", { ok: false, error: { message: "dispatch record unavailable" } }],
  ];
  for (const [name, record] of badSamples) {
    const fixture = makeFixture();
    try {
      fixture.setHostRecord(record);
      fixture.trackedDispatch();
      const check = runGate(checkArgs(fixture));
      assert.equal(check.status, 1, `${name}: ${check.output}`);
      assert.match(check.output, /FAIL H1/, name);
      assert.match(
        check.output,
        /not completed|not succeeded|projection|lastFailure|ok=false|terminationReason/i,
        `${name}: ${check.output}`,
      );

      unlinkSync(fixture.dispatchPath);
      unlinkSync(fixture.verdictPath);
      write(fixture.verdictPath, "VERDICT: PASS\nAll acceptance checks passed.\n");
      const prepare = runGate(prepareArgs(fixture, evidenceFile(fixture)));
      assert.equal(prepare.status, 1, `${name}: ${prepare.output}`);
      assert.match(prepare.output, /FAIL VERIFIER_RECEIPT/, name);
      assert.equal(existsSync(fixture.dispatchPath), false);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E1 host success sample: Verifier writes verdict first, prepare binds receipt, check-only passes", () => {
  const fixture = makeFixture();
  try {
    unlinkSync(fixture.dispatchPath);
    unlinkSync(fixture.verdictPath);
    write(fixture.verdictPath, "VERDICT: PASS\nAll acceptance checks passed.\n");
    const beforeVerdict = readFileSync(fixture.verdictPath);
    const prepared = runGate(prepareArgs(fixture, evidenceFile(fixture)));
    assert.equal(prepared.status, 0, prepared.output);
    const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
    assert.equal(dispatch.verifierReceipt.dispatchId, DISPATCH_ID);
    assert.equal(dispatch.verifierReceipt.handle, VERIFIER_HANDLE);
    assert.deepEqual(readFileSync(fixture.verdictPath), beforeVerdict);
    const checked = runGate(checkArgs(fixture));
    assert.equal(checked.status, 0, checked.output);
    assert.match(checked.output, /PASS H1/);
  } finally {
    fixture.cleanup();
  }
});

test("E1 host diagnostics: missing receipt fields, forged dispatch/task/handle, and seat mismatch fail by name", () => {
  {
    const fixture = makeFixture();
    try {
      unlinkSync(fixture.dispatchPath);
      unlinkSync(fixture.verdictPath);
      write(fixture.verdictPath, "VERDICT: PASS\nAll checks passed.\n");
      const missingReceipt = evidenceFile(fixture);
      const parsed = JSON.parse(readFileSync(missingReceipt, "utf8"));
      delete parsed.verifierReceipt;
      write(missingReceipt, JSON.stringify(parsed));
      const result = runGate(prepareArgs(fixture, missingReceipt));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL EVIDENCE: evidence\.verifierReceipt must be an object/);
      assert.equal(existsSync(fixture.dispatchPath), false);

      for (const field of ["dispatchId", "taskId", "handle"]) {
        const evidence = evidenceFile(fixture);
        const data = JSON.parse(readFileSync(evidence, "utf8"));
        delete data.verifierReceipt[field];
        write(evidence, JSON.stringify(data));
        const perField = runGate(prepareArgs(fixture, evidence));
        assert.equal(perField.status, 1, `${field}: ${perField.output}`);
        assert.match(perField.output, new RegExp(`evidence\\.verifierReceipt\\.${field} must be a non-empty string`));
      }
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      unlinkSync(fixture.dispatchPath);
      unlinkSync(fixture.verdictPath);
      write(fixture.verdictPath, "VERDICT: PASS\nAll checks passed.\n");
      const result = runGate(
        prepareArgs(
          fixture,
          evidenceFile(fixture, {
            verifierReceipt: {
              dispatchId: "ctx_forged",
              taskId: TASK_ID,
              handle: VERIFIER_HANDLE,
              host: "codebuddy",
              agent: "codebuddy",
              model: "hy4.1-flash-paid",
              effort: "high",
            },
          }),
        ),
      );
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL VERIFIER_RECEIPT/);
      assert.match(result.output, /does not match verifierReceipt\.dispatchId/);
      assert.equal(existsSync(fixture.dispatchPath), false);

      const wrongSeat = evidenceFile(fixture);
      fixture.setHostRecord(
        mutateRecord((r) => {
          r.result.worker.startOptions.launch.effective.model = "provider/other-model";
        }),
      );
      const seatResult = runGate(prepareArgs(fixture, wrongSeat));
      assert.equal(seatResult.status, 1, seatResult.output);
      assert.match(seatResult.output, /FAIL VERIFIER_RECEIPT: authoritative verifier seat .* is not a configured verifier seat/);
      assert.equal(existsSync(fixture.dispatchPath), false);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      const configPath = join(fixture.coordinator, ".rope", "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      delete config.dispatch.verifyReceiptCommand;
      write(configPath, JSON.stringify(config, null, 2));
      fixture.trackedDispatch();
      const checked = runGate(checkArgs(fixture));
      assert.equal(checked.status, 1, checked.output);
      assert.match(checked.output, /FAIL H1: .*verifyReceiptCommand is not configured/);
      assert.match(checked.output, /PASS G1/, "caller-supplied dispatch must not mask missing host verification");

      unlinkSync(fixture.dispatchPath);
      unlinkSync(fixture.verdictPath);
      write(fixture.verdictPath, "VERDICT: PASS\nAll checks passed.\n");
      const prepared = runGate(prepareArgs(fixture, evidenceFile(fixture)));
      assert.equal(prepared.status, 1, prepared.output);
      assert.match(prepared.output, /FAIL VERIFIER_RECEIPT: .*verifyReceiptCommand is not configured/);
      assert.equal(existsSync(fixture.dispatchPath), false);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E1 missing verifierReceipt on legacy dispatch is diagnosed instead of promoted to new acceptance", () => {
  const fixture = makeFixture();
  try {
    fixture.trackedDispatch();
    const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
    delete dispatch.verifierReceipt;
    write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
    const checked = runGate(checkArgs(fixture));
    assert.equal(checked.status, 1, checked.output);
    assert.match(checked.output, /FAIL H1: dispatch\.json verifierReceipt must be an object/);
    assert.match(checked.output, /HINT H1: .*verifierReceipt/);
  } finally {
    fixture.cleanup();
  }
});

test("E1 historical evidence: same verdict bytes can be rebound only with real host receipt; headed legacy evidence stays readable", () => {
  {
    const fixture = makeFixture();
    try {
      unlinkSync(fixture.dispatchPath);
      unlinkSync(fixture.verdictPath);
      const raw = "VERDICT: PASS\nAll acceptance checks passed.\n";
      write(fixture.verdictPath, raw);
      const prepared = runGate(prepareArgs(fixture, evidenceFile(fixture)));
      assert.equal(prepared.status, 0, prepared.output);
      const checked = runGate(checkArgs(fixture));
      assert.equal(checked.status, 0, checked.output);
      assert.equal(readFileSync(fixture.verdictPath, "utf8"), raw);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      unlinkSync(fixture.dispatchPath);
      write(
        fixture.verdictPath,
        [
          `Candidate-SHA: ${fixture.candidateSha}`,
          `Manifest-SHA256: ${fixture.manifestSha}`,
          `Verifier-Handle: ${VERIFIER_HANDLE}`,
          "VERDICT: PASS",
          "",
          "legacy headed report",
        ].join("\n"),
      );
      const prepared = runGate(prepareArgs(fixture, evidenceFile(fixture)));
      assert.equal(prepared.status, 0, prepared.output);
      const checked = runGate(checkArgs(fixture));
      assert.equal(checked.status, 0, checked.output);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
      delete dispatch.verifierReceipt;
      write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
      write(fixture.verdictPath, "VERDICT: PASS\nlegacy headerless report\n");
      const checked = runGate(checkArgs(fixture));
      assert.equal(checked.status, 1, checked.output);
      assert.match(checked.output, /FAIL H1: .*verifierReceipt/);
      assert.match(checked.output, /FAIL H1: .*verdictSha256|FAIL H1: .*headerless/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E1 preflight freezes manifest and rejects tracked target manifests; historical branches do not block migration", () => {
  const fixture = makeFixture({ trackManifest: true });
  try {
    const preflight = runGate(["preflight", "--coordinator", fixture.coordinator, "--issue", SLUG]);
    assert.equal(preflight.status, 1, preflight.output);
    assert.match(preflight.output, /FAIL MANIFEST .*manifest\.json/);

    // Target main removes the tracked manifest; local evidence copy stays untracked and old branch keeps it.
    const oldHistory = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    git(fixture.coordinator, ["branch", "old-history", "main"]);
    git(fixture.coordinator, ["rm", "--cached", `.rope/issues/${SLUG}/manifest.json`]);
    git(fixture.coordinator, ["commit", "-m", "remove tracked manifest from target"]);
    write(fixture.manifestPath, readFileSync(fixture.manifestPath, "utf8"));
    // Recreate candidate on the cleaned target without the tracked manifest in its tree.
    git(fixture.coordinator, ["worktree", "remove", "--force", fixture.candidate]);
    git(fixture.coordinator, ["branch", "-D", "feature"]);
    git(fixture.coordinator, ["worktree", "add", "-b", "feature", fixture.candidate, "main"]);
    write(join(fixture.candidate, "src", "impl.js"), "export const value = 2;\n");
    git(fixture.candidate, ["add", "src/impl.js"]);
    git(fixture.candidate, ["commit", "-m", "candidate change"]);
    fixture.candidateSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
    fixture.verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);

    const cleaned = runGate(["preflight", "--coordinator", fixture.coordinator, "--issue", SLUG]);
    assert.equal(cleaned.status, 0, cleaned.output);
    assert.match(cleaned.output, /PASS MANIFEST/);
    assert.match(cleaned.output, new RegExp(`sha256=${fixture.manifestSha}`));
    assert.match(cleaned.output, /PASS PROTECTED: .*\.rope\/config\.json, \.rope\/issues\/e1-demo\/manifest\.json, scripts\/check\.mjs/);

    unlinkSync(fixture.dispatchPath);
    write(fixture.verdictPath, "VERDICT: PASS\nAll acceptance checks passed.\n");
    const prepared = runGate(prepareArgs(fixture, evidenceFile(fixture)));
    assert.equal(prepared.status, 0, prepared.output);
    const checked = runGate(checkArgs(fixture));
    assert.equal(checked.status, 0, checked.output);
    assert.equal(git(fixture.coordinator, ["rev-parse", "old-history"]).toLowerCase(), oldHistory);
    assert.equal(
      git(fixture.coordinator, ["ls-tree", "-r", "--name-only", "old-history", "--", `.rope/issues/${SLUG}/manifest.json`]),
      `.rope/issues/${SLUG}/manifest.json`,
    );
  } finally {
    fixture.cleanup();
  }
});

test("E1 any other issue manifest in HEAD/index or candidate blocks prepare, check-only, push, and publish", () => {
  const otherPath = ".rope/issues/other-issue/manifest.json";
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.coordinator, otherPath), "{}\n");
      git(fixture.coordinator, ["add", otherPath]);
      git(fixture.coordinator, ["commit", "-m", "track other manifest"]);
      // Re-point candidate to new main so only HEAD/index/target trigger.
      git(fixture.coordinator, ["worktree", "remove", "--force", fixture.candidate]);
      git(fixture.coordinator, ["branch", "-D", "feature"]);
      git(fixture.coordinator, ["worktree", "add", "-b", "feature", fixture.candidate, "main"]);
      write(join(fixture.candidate, "src", "impl.js"), "export const value = 2;\n");
      git(fixture.candidate, ["add", "src/impl.js"]);
      git(fixture.candidate, ["commit", "-m", "candidate change"]);
      fixture.candidateSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
      fixture.verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      fixture.trackedDispatch();

      const preflight = runGate(["preflight", "--coordinator", fixture.coordinator, "--issue", SLUG]);
      assert.equal(preflight.status, 1, preflight.output);
      assert.match(preflight.output, /FAIL MANIFEST/);
      assert.match(preflight.output, /other-issue\/manifest\.json/);

      const check = runGate(checkArgs(fixture));
      assert.equal(check.status, 1, check.output);
      assert.match(check.output, /FAIL MANIFEST: .*other-issue\/manifest\.json/);

      const push = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval(fixture, { action: "push", sha: fixture.beforeSha })]);
      assert.equal(push.status, 1, push.output);
      assert.match(push.output, /FAIL MANIFEST: .*other-issue\/manifest\.json/);

      const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
      git(fixture.coordinator, ["tag", "v1.2.3", head]);
      const publish = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", approval(fixture, { action: "publish", sha: head, version: "1.2.3", tag: "v1.2.3" }),
      ]);
      assert.equal(publish.status, 1, publish.output);
      assert.match(publish.output, /FAIL MANIFEST: .*other-issue\/manifest\.json/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.candidate, otherPath), "{}\n");
      git(fixture.candidate, ["add", otherPath]);
      git(fixture.candidate, ["commit", "-m", "candidate carries other manifest"]);
      fixture.candidateSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
      fixture.verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      fixture.trackedDispatch();
      unlinkSync(fixture.dispatchPath);
      unlinkSync(fixture.verdictPath);
      write(fixture.verdictPath, "VERDICT: PASS\nAll acceptance checks passed.\n");

      const prepare = runGate(prepareArgs(fixture, evidenceFile(fixture)));
      assert.equal(prepare.status, 1, prepare.output);
      assert.match(prepare.output, /FAIL MANIFEST: .*candidate .*other-issue\/manifest\.json/);
      assert.equal(existsSync(fixture.dispatchPath), false);

      fixture.trackedDispatch();
      const check = runGate(checkArgs(fixture));
      assert.equal(check.status, 1, check.output);
      assert.match(check.output, /FAIL MANIFEST: .*candidate .*other-issue\/manifest\.json/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E1 merge only runs from actual clean main checkout and leaves detached/dirty ref and index untouched", () => {
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      git(fixture.coordinator, ["checkout", "--detach", "main"]);
      const refBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const indexBefore = git(fixture.coordinator, ["write-tree"]);
      const checked = runGate(checkArgs(fixture));
      assert.equal(checked.status, 1, checked.output);
      assert.match(checked.output, /FAIL F1: coordinator checkout is on detached HEAD, not configured main branch main/);
      const merged = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approval(fixture)]);
      assert.equal(merged.status, 1, merged.output);
      assert.match(merged.output, /FAIL F1: .*detached HEAD/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), refBefore);
      assert.equal(git(fixture.coordinator, ["write-tree"]), indexBefore);
      assert.equal(git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase(), refBefore);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 99;\n");
      const refBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const indexBefore = git(fixture.coordinator, ["write-tree"]);
      const checked = runGate(checkArgs(fixture));
      assert.equal(checked.status, 1, checked.output);
      assert.match(checked.output, /FAIL F1: /);
      const merged = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approval(fixture)]);
      assert.equal(merged.status, 1, merged.output);
      assert.match(merged.output, /FAIL F1: /);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), refBefore);
      assert.equal(git(fixture.coordinator, ["write-tree"]), indexBefore);
      assert.equal(readFileSync(join(fixture.coordinator, "src", "impl.js"), "utf8"), "export const value = 99;\n");
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      const merged = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approval(fixture)]);
      assert.equal(merged.status, 0, merged.output);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
      assert.match(merged.output, /MERGED main/);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      git(fixture.coordinator, ["checkout", "-b", "other"]);
      const refBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const merged = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approval(fixture)]);
      assert.equal(merged.status, 1, merged.output);
      assert.match(merged.output, /FAIL F1: coordinator checkout is on other, not configured main branch main/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), refBefore);
    } finally {
      fixture.cleanup();
    }
  }
});
