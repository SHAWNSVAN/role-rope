import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GATE = join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs");
const SLUG = "gate-demo";
const AGENT_CONFIG = {
  agents: {
    executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
    executorText: { host: "text-host", model: "provider/text-executor-model", thinking: "medium" },
    orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
    verifier: [{ host: "verify-a", model: "provider/verifier-a", thinking: "medium" }],
  },
  dispatch: {
    command: "test-dispatch --worktree",
    agent: "test-agent",
    promptPrefix: "Read AGENTS.override.md first.",
    closeCommand: "test-close --handle <id>",
    resumeCommand: "test-resume --stopped",
    verifyReceiptCommand: "node .rope/host-verify.mjs <dispatch_id> <task_id> <handle>",
  },
};

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Gate Test",
      GIT_AUTHOR_EMAIL: "gate@example.test",
      GIT_COMMITTER_NAME: "Gate Test",
      GIT_COMMITTER_EMAIL: "gate@example.test",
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

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function runGate(args) {
  const result = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8" });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function makeFixture({ check = 'node -e "process.exit(0)"', delivery = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "repair-v2-"));
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");
  mkdirSync(coordinator, { recursive: true });
  git(coordinator, ["init", "-b", "main"]);
  const config = {
    check,
    checkScripts: ["scripts/check.mjs"],
    seats: { executor: 1, verifier: 1 },
    worktreeSetup: "host-managed",
    ...AGENT_CONFIG,
  };
  if (delivery) config.delivery = delivery;
  write(join(coordinator, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  const manifest = {
    issue: SLUG,
    criteria: [{ path: "docs/criteria.md", blob: gitBlobSha(criteriaText) }],
    acceptance: ["merge gate passes"],
    budget: { maxRounds: 2 },
  };
  git(coordinator, ["add", "."]);
  git(coordinator, ["commit", "-m", "base"]);
  write(manifestPath, JSON.stringify(manifest, null, 2));
  write(
    join(coordinator, ".rope", "host-record.json"),
    JSON.stringify(
      {
        ok: true,
        result: {
          dispatch: {
            id: "ctx-ver-1",
            taskId: "task-ver-1",
            assigneeHandle: "ver-1",
            status: "completed",
            failureCount: 0,
            lastFailure: null,
            terminationReason: null,
          },
          worker: {
            dispatchId: "ctx-ver-1",
            state: "succeeded",
            stage: "settled",
            agentTerminalHandle: "ver-1",
            startOptions: {
              launch: {
                effective: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
              },
            },
          },
          projection: { stage: { worker: "succeeded", dispatch: "completed" }, outcome: "succeeded" },
        },
      },
      null,
      2,
    ),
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
  const candidateSha = git(candidate, ["rev-parse", "HEAD"]).toLowerCase();
  const manifestSha = sha256(readFileSync(manifestPath));
  write(dispatchPath, JSON.stringify({
    issue: SLUG,
    candidateSha,
    manifestSha256: manifestSha,
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: "ver-1",
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
    },
    model: "test-model",
    seats: { executor: 1, verifier: 1 },
    segment: "slice-1",
  }, null, 2));
  write(join(issueDir, `verdict-${candidateSha}.md`), [
    `Candidate-SHA: ${candidateSha}`,
    `Manifest-SHA256: ${manifestSha}`,
    "Verifier-Handle: ver-1",
    "VERDICT: PASS",
    "",
    "raw verifier output",
  ].join("\n"));
  return {
    root,
    coordinator,
    candidate,
    issueDir,
    manifestPath,
    dispatchPath,
    candidateSha,
    manifestSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function writeApproval(fixture, overrides = {}) {
  const { fileName = "approval.json", ...fields } = overrides;
  const approvalPath = join(fixture.issueDir, fileName);
  write(approvalPath, JSON.stringify({
    action: "merge",
    sha: fixture.candidateSha,
    approvedBy: "user:gate-test",
    quote: "I approve this delivery action.",
    approvedAt: new Date().toISOString(),
    targetBranch: "main",
    ...fields,
  }, null, 2));
  return approvalPath;
}

function makePublishFixture({ check = 'node -e "process.exit(0)"', delivery = {} } = {}) {
  const fixture = makeFixture({
    check,
    delivery: {
      versionCommand: "node -e \"console.log('1.2.3')\"",
      publishCommand: "node -e \"require('fs').writeFileSync('published.txt', 'ok')\"",
      ...delivery,
    },
  });
  const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
  git(fixture.coordinator, ["tag", "v1.2.3", head]);
  writeAcceptance(fixture, head);
  return { ...fixture, head };
}

function writeAcceptance(fixture, sha) {
  const verdict = [
    `Candidate-SHA: ${sha}`,
    `Manifest-SHA256: ${fixture.manifestSha}`,
    "Verifier-Handle: ver-1",
    "VERDICT: PASS",
    "",
    "fresh independent verifier pass",
  ].join("\n");
  write(join(fixture.issueDir, `verdict-${sha}.md`), verdict);
  const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
  dispatch.candidateSha = sha;
  dispatch.manifestSha256 = fixture.manifestSha;
  dispatch.verdictSha256 = sha256(verdict);
  dispatch.projectCheck = manualProjectCheckRecord(fixture.coordinator, sha, verdict);
  write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
}

function manualProjectCheckRecord(coordinator, sha, verdictText) {
  const configBytes = readFileSync(join(coordinator, ".rope", "config.json"));
  const command = JSON.parse(configBytes.toString("utf8")).check ?? "";
  const configured = typeof command === "string" && command.trim().length > 0;
  return {
    schema: 1,
    candidateSha: sha,
    configSha256: sha256(configBytes),
    command,
    verdictSha256: sha256(verdictText),
    result: configured ? "passed" : "not-configured",
    exitCode: configured ? 0 : null,
    signal: null,
  };
}

function publishApproval(fixture, overrides = {}) {
  return writeApproval(fixture, {
    action: "publish",
    sha: fixture.head,
    version: "1.2.3",
    tag: "v1.2.3",
    ...overrides,
  });
}

function makePrepareFixture(rawVerdict) {
  const fixture = makeFixture();
  unlinkSync(fixture.dispatchPath);
  const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
  unlinkSync(verdictPath);
  writeFileSync(verdictPath, rawVerdict);
  const verdictSourcePath = join(fixture.root, "verifier-report.md");
  writeFileSync(verdictSourcePath, rawVerdict);
  const evidencePath = join(fixture.root, "evidence.json");
  return { ...fixture, verdictPath, verdictSourcePath, evidencePath };
}

function writePrepareEvidence(fixture, overrides = {}) {
  const { authorization, ...rest } = overrides;
  const evidence = {
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: "ver-1",
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
    },
    seats: { executor: 1, verifier: 1 },
    model: "test-model",
    segment: "slice-1",
    ...rest,
  };
  if (authorization !== undefined) evidence.authorization = authorization;
  write(fixture.evidencePath, JSON.stringify(evidence, null, 2));
  return fixture.evidencePath;
}

function prepareArgs(fixture) {
  return [
    "prepare",
    "--coordinator", fixture.coordinator,
    "--issue", SLUG,
    "--candidate-sha", fixture.candidateSha,
    "--evidence", fixture.evidencePath,
  ];
}

test("missing, non-string, and failing configured checks still fail publish without publishing", () => {
  for (const mutate of [
    (config) => { delete config.check; },
    (config) => { config.check = 7; },
  ]) {
    const fixture = makePublishFixture();
    try {
      const configPath = join(fixture.coordinator, ".rope", "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      mutate(config);
      write(configPath, JSON.stringify(config, null, 2));
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL (G5|CHECK|CONFIG|config)/);
      assert.match(result.output, /config\.check must be a string/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  const failingPublish = makePublishFixture({ check: 'node -e "process.exit(4)"' });
  try {
    const result = runGate([
      "publish",
      "--coordinator", failingPublish.coordinator,
      "--approval", publishApproval(failingPublish),
    ]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL CHECK/);
    assert.equal(existsSync(join(failingPublish.coordinator, "published.txt")), false);
  } finally {
    failingPublish.cleanup();
  }
});

test("publish continues on empty config.check with explicit notice and no check PASS", () => {
  const fixture = makePublishFixture({ check: "" });
  try {
    const result = runGate([
      "publish",
      "--coordinator", fixture.coordinator,
      "--approval", publishApproval(fixture),
    ]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /SKIP CHECK: 未配置项目检查/);
    assert.doesNotMatch(result.output, /PASS CHECK/);
    assert.match(result.output, /PUBLISHED 1\.2\.3 \(v1\.2\.3\)/);
    assert.equal(readFileSync(join(fixture.coordinator, "published.txt"), "utf8"), "ok");
  } finally {
    fixture.cleanup();
  }

  const unauthorized = makePublishFixture({ check: "" });
  try {
    const result = runGate(["publish", "--coordinator", unauthorized.coordinator]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL APPROVAL/);
    assert.equal(existsSync(join(unauthorized.coordinator, "published.txt")), false);
  } finally {
    unauthorized.cleanup();
  }
});

test("prepare tolerates format-only heading/blank verdict variations with advisory notice", () => {
  for (const { rawVerdict, advisory } of [
    { rawVerdict: "# Verifier Report\n\nVERDICT: PASS\nAll acceptance checks passed.\n", advisory: true },
    { rawVerdict: "VERDICT: PASS -- all acceptance checks passed\n", advisory: false },
    { rawVerdict: "\r\n## 验证结论\r\n\r\nVERDICT: PASS\r\nreason\r\n", advisory: true },
    { rawVerdict: "# 验收结论\n\n验收通过\n全部验收项通过\n", advisory: true },
    { rawVerdict: "**verdict：pass**\nreason\n", advisory: false },
    { rawVerdict: "VERDICT : pass -- reason\n", advisory: false },
    { rawVerdict: "验收通过 -- 全部验收项通过\n", advisory: false },
    { rawVerdict: "VERDICT: **PASS**\nreason\n", advisory: false },
    { rawVerdict: "## VERDICT: PASS\nreason\n", advisory: false },
  ]) {
    const fixture = makePrepareFixture(rawVerdict);
    try {
      writePrepareEvidence(fixture);
      const prepared = runGate(prepareArgs(fixture));
      assert.equal(prepared.status, 0, prepared.output);
      if (advisory) assert.match(prepared.output, /FORMAT \(advisory\)/);
      const verdictPath = fixture.verdictPath;
      const rawBytes = Buffer.from(rawVerdict, "utf8");
      assert.ok(readFileSync(verdictPath).equals(rawBytes));
      const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
      assert.equal(dispatch.verdictSha256, sha256(rawBytes));

    } finally {
      fixture.cleanup();
    }
  }
});

test("verdict format rejects empty, quoted, example, fake, and conflicting reports", () => {
  const invalidReports = [
    "",
    "> VERDICT: PASS\n",
    "```\nVERDICT: PASS\n```\n",
    "VERDICT: PASS (transcribed)\n",
    "Example:\nVERDICT: PASS\n",
    "VERDICT: PASS\nVERDICT: FAIL\n",
    "VERDICT: PASS\n\nVERDICT: PASS\n",
    "    VERDICT: PASS\n",
    "`VERDICT: PASS`\n",
    "Body quote:\nVERDICT: PASS\n",
    "验收通过\n验收不通过\n",
    "> 验收通过\n",
    "- 验收通过\n",
    "    验收通过\n",
    "`验收通过`\n",
    "Example:\n验收通过\n",
    "验收通过 (transcribed)\n",
    "报告结论：验收通过\n",
    "The report looks acceptable and should pass all acceptance checks.\n",
  ];
  for (const rawVerdict of invalidReports) {
    const fixture = makePrepareFixture(rawVerdict);
    try {
      writePrepareEvidence(fixture);
      const result = runGate(prepareArgs(fixture));
      assert.equal(result.status, 1, `${JSON.stringify(rawVerdict)}\n${result.output}`);
      assert.match(result.output, /FAIL VERDICT/);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.equal(readFileSync(fixture.verdictPath, "utf8"), rawVerdict);
    } finally {
      fixture.cleanup();
    }
  }

  const noHandle = makePrepareFixture("VERDICT: PASS\n");
  try {
    writePrepareEvidence(noHandle, { handles: { executor: "exec-1", verifier: "" } });
    const result = runGate(prepareArgs(noHandle));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL EVIDENCE/);
    assert.equal(existsSync(noHandle.dispatchPath), false);
    assert.equal(readFileSync(noHandle.verdictPath, "utf8"), "VERDICT: PASS\n");
  } finally {
    noHandle.cleanup();
  }
});
