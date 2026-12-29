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

function checkArgs(fixture) {
  return [
    "merge", "--check-only",
    "--coordinator", fixture.coordinator,
    "--candidate", fixture.candidate,
    "--issue", SLUG,
  ];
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
  write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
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

test("empty config.check reports 未配置项目检查 without PASS, cache reuse, or weakened safety", () => {
  const fixture = makeFixture({ check: "" });
  try {
    const cachePath = join(fixture.issueDir, "check-cache.json");
    write(cachePath, JSON.stringify({ stale: true }));

    const emptyCheck = runGate(checkArgs(fixture));
    assert.equal(emptyCheck.status, 0, emptyCheck.output);
    assert.match(emptyCheck.output, /SKIP G5: 未配置项目检查/);
    assert.doesNotMatch(emptyCheck.output, /PASS G5/);
    assert.doesNotMatch(emptyCheck.output, /reused/);
    assert.equal(existsSync(cachePath), false);

    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", writeApproval(fixture),
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, /SKIP G5: 未配置项目检查/);
    assert.doesNotMatch(merged.output, /PASS G5/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }

  const noVerdict = makeFixture({ check: "" });
  try {
    rmSync(join(noVerdict.issueDir, `verdict-${noVerdict.candidateSha}.md`), { force: true });
    const missing = runGate(checkArgs(noVerdict));
    assert.equal(missing.status, 1, missing.output);
    assert.match(missing.output, /FAIL G1/);
    assert.match(missing.output, /SKIP G5: 未配置项目检查/);
  } finally {
    noVerdict.cleanup();
  }

  const noApproval = makeFixture({ check: "" });
  try {
    const merge = runGate([
      "merge",
      "--coordinator", noApproval.coordinator,
      "--candidate", noApproval.candidate,
      "--issue", SLUG,
    ]);
    assert.equal(merge.status, 1, merge.output);
    assert.match(merge.output, /FAIL APPROVAL/);
  } finally {
    noApproval.cleanup();
  }
});

test("missing, non-string, and failing configured checks still fail merge and publish", () => {
  for (const mutate of [
    (config) => { delete config.check; },
    (config) => { config.check = 7; },
  ]) {
    const fixture = makeFixture();
    try {
      const configPath = join(fixture.coordinator, ".rope", "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      mutate(config);
      write(configPath, JSON.stringify(config, null, 2));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL G5/);
      assert.match(result.output, /config\.check must be a string/);
    } finally {
      fixture.cleanup();
    }
  }

  const failingMerge = makeFixture({ check: 'node -e "console.error(\'boom\'); process.exit(3)"' });
  try {
    const result = runGate(checkArgs(failingMerge));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL G5/);
    assert.match(result.output, /exit 3/);
  } finally {
    failingMerge.cleanup();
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

test("prepare and evaluate tolerate format-only heading/blank verdict variations with advisory notice", () => {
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

      const checked = runGate(checkArgs(fixture));
      assert.equal(checked.status, 0, checked.output);
      assert.match(checked.output, /PASS G1/);
      if (advisory) assert.match(checked.output, /FORMAT \(advisory\)/);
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

  const forged = makeFixture();
  try {
    write(join(forged.issueDir, `verdict-${forged.candidateSha}.md`), "> VERDICT: PASS\n");
    const result = runGate(checkArgs(forged));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL G1/);
  } finally {
    forged.cleanup();
  }

  const bodyQuote = makeFixture();
  try {
    const verdictPath = join(bodyQuote.issueDir, `verdict-${bodyQuote.candidateSha}.md`);
    const original = readFileSync(verdictPath, "utf8");
    write(verdictPath, original.replace("VERDICT: PASS\n", "VERDICT: PASS\nreason\nBody quote:\nVERDICT: FAIL\n"));
    const result = runGate(checkArgs(bodyQuote));
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /PASS G1/);
  } finally {
    bodyQuote.cleanup();
  }

  const unbound = makeFixture();
  try {
    const verdictPath = join(unbound.issueDir, `verdict-${unbound.candidateSha}.md`);
    write(verdictPath, readFileSync(verdictPath, "utf8").replace(/Verifier-Handle: ver-1\n/, ""));
    const result = runGate(checkArgs(unbound));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL H1/);
    assert.match(result.output, /PASS G1/);
  } finally {
    unbound.cleanup();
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

test("distributed role docs use host-injected protocol without duplicated Orca CLI, flags, or wait mechanics", () => {
  const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
  const shippedDocs = [
    "skills/rope-init/references/templates.md",
    "skills/rope-init/references/role-kit-config.md",
    "skills/rope-init/references/role-kit/AGENTS.md",
    "skills/rope-init/references/role-kit/roles/coordinator.md",
    "skills/rope-init/references/role-kit/roles/orchestrator.md",
    "skills/rope-init/references/role-kit/roles/executor.md",
    "skills/rope-init/references/role-kit/roles/verifier.md",
    "skills/rope-go/SKILL.md",
    "skills/rope-go/references/execution-rules.md",
  ];
  const forbidden = /orca\s+orchestration|orca\s+worktree|worker-show|worker-list|worker-read|worker-release|run-show|task-list|request-show|--timeout-ms|--retry-request|--wait\b|worker-auto-release|有界阻塞等待/;
  for (const rel of shippedDocs) {
    const body = read(rel);
    assert.doesNotMatch(body, forbidden, rel);
    assert.doesNotMatch(body, /\bpi(?:-agent)?\s+plugin\b|Pi 插件已安装/i, rel);
    assert.doesNotMatch(body, /\/Users\//, rel);
  }
  const roleKitConfig = read("skills/rope-init/references/role-kit-config.md");
  const templates = read("skills/rope-init/references/templates.md");
  const entry = read("skills/rope-init/references/role-kit/AGENTS.md");
  const coordinator = read("skills/rope-init/references/role-kit/roles/coordinator.md");
  const orchestrator = read("skills/rope-init/references/role-kit/roles/orchestrator.md");
  const verifier = read("skills/rope-init/references/role-kit/roles/verifier.md");
  const executor = read("skills/rope-init/references/role-kit/roles/executor.md");
  assert.doesNotMatch(roleKitConfig, /orca\b/i);
  assert.doesNotMatch(templates, /orca\b/i);
  assert.match(roleKitConfig, /host-injected native\s+orchestration protocol/i);
  assert.match(roleKitConfig, /report `blocked`/);
  assert.match(roleKitConfig, /never invent task\/dispatch identifiers/);
  assert.match(roleKitConfig, /未配置项目检查/);
  assert.match(templates, /host-injected native orchestration protocol/);
  assert.match(templates, /report `blocked`/);
  assert.match(templates, /never invent task\/dispatch identifiers/);
  assert.match(entry, /宿主原生注入的编排协议/);
  assert.match(entry, /报告 `blocked`/);
  assert.match(entry, /不凭空造 task\/dispatch 标识或信号/);
  assert.match(coordinator, /宿主原生注入的编排协议/);
  assert.match(coordinator, /报告 `blocked`/);
  assert.match(orchestrator, /宿主原生注入的编排协议/);
  assert.match(orchestrator, /报告 `blocked`/);
  assert.match(verifier, /没有可用宿主协议时报告 `blocked`/);
  assert.match(executor, /没有可用宿主协议时报告 `blocked`/);
});

test("manual Coordinator entry uses rendered host commands while dispatched roles stay on injected protocol", () => {
  const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
  const coordinator = read("skills/rope-init/references/role-kit/roles/coordinator.md");
  for (const placeholder of [
    "{{dispatch.command}}",
    "{{dispatch.closeCommand}}",
    "{{dispatch.resumeCommand}}",
  ]) {
    assert.ok(coordinator.includes(placeholder), `coordinator must use rendered ${placeholder}`);
  }
  assert.match(coordinator, /手动启动的 Coordinator 没有宿主派发的 worker preamble/);
  assert.match(coordinator, /仍可独立协调/);
  assert.match(coordinator, /配置的启动命令中第一个可执行项就是宿主编排 CLI/);
  assert.match(coordinator, /子命令的 `--help`/);
  assert.match(coordinator, /当前宿主的工作区、当前终端和原生 Run 绑定/);
  assert.match(coordinator, /收到宿主通知时执行通知给出的命令/);
  assert.match(coordinator, /原生状态、输出和恢复入口/);
  assert.match(coordinator, /确认一次送达/);
  assert.match(coordinator, /结束本轮等待宿主原生唤醒/);
  assert.match(coordinator, /只有实际需要的宿主能力不可用[\s\S]*报告 `blocked`/);
  assert.match(coordinator, /不依赖可选插件/);
  assert.doesNotMatch(coordinator, /orca\s+orchestration|--environment|--dispatch-id|--wait\b/i);

  for (const rel of [
    "skills/rope-init/references/templates.md",
    "skills/rope-init/references/role-kit-config.md",
    "skills/rope-init/references/role-kit/AGENTS.md",
  ]) {
    const body = read(rel);
    assert.match(body, /manually launched Coordinator|手动启动的 Coordinator/i, rel);
    assert.match(body, /Coordinator\s+role\s+document|角色文档/i, rel);
    assert.match(body, /host-injected native\s+orchestration protocol|宿主原生注入的编排协议/i, rel);
    assert.match(body, /host-dispatched roles|宿主派发 worker/i, rel);
  }

  for (const rel of [
    "skills/rope-init/references/role-kit/roles/executor.md",
    "skills/rope-init/references/role-kit/roles/verifier.md",
  ]) {
    const body = read(rel);
    assert.match(body, /宿主注入|宿主原生编排协议/, rel);
    assert.match(body, /没有可用宿主协议时报告 `blocked`/, rel);
    assert.doesNotMatch(body, /manual(?:ly)?[- ]launched Coordinator|worker preamble|\{\{dispatch\.(?:command|closeCommand|resumeCommand)\}\}/i, rel);
  }
});

test("manual Coordinator missing-signal and report-mismatch recovery uses rendered host commands, not the injected protocol", () => {
  const coordinator = readFileSync(
    join(ROOT, "skills/rope-init/references/role-kit/roles/coordinator.md"),
    "utf8",
  );
  const line = coordinator.split("\n").find((entry) => entry.includes("没有收到信号"));
  assert.ok(line, "coordinator must define missing-signal, unknown-status, and report-mismatch recovery");
  assert.match(line, /状态不明/);
  assert.match(line, /信号与报告不一致/);
  assert.match(line, /手动启动的 Coordinator/);
  assert.match(line, /手动启动与宿主编排/);
  assert.match(line, /--help/);
  assert.match(line, /原生状态/);
  assert.match(line, /输出/);
  assert.match(line, /恢复入口/);
  assert.match(line, /宿主派发的 worker/);
  assert.match(line, /宿主原生注入的编排协议/);
  assert.match(line, /人工提示上的 worker 是健康等待，不是失败/);
  assert.match(line, /失联不等于失败/);
  assert.match(line, /恢复前核实残留进程和工作区/);
});

test("manual Coordinator lost command-response recovery uses rendered host CLI help and native state or output, not the injected protocol", () => {
  const coordinator = readFileSync(
    join(ROOT, "skills/rope-init/references/role-kit/roles/coordinator.md"),
    "utf8",
  );
  const line = coordinator.split("\n").find((entry) => entry.includes("响应丢失"));
  assert.ok(line, "coordinator must define lost-response recovery for dispatch, release, send, and check commands");
  assert.match(line, /派发、释放、发送或检查命令/);
  assert.match(line, /手动启动的 Coordinator/);
  assert.match(line, /宿主 CLI 帮助/);
  assert.match(line, /原生状态\/输出/);
  assert.match(line, /幂等恢复/);
  assert.match(line, /宿主派发的 worker/);
  assert.match(line, /宿主原生注入的编排协议/);
  assert.match(line, /不要盲目重复动作/);
});

test("blocked conditions require injected protocol only for dispatched workers while manual Coordinators need rendered host capability", () => {
  const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
  const templates = read("skills/rope-init/references/templates.md");
  const roleKitConfig = read("skills/rope-init/references/role-kit-config.md");
  const entry = read("skills/rope-init/references/role-kit/AGENTS.md");
  const coordinator = read("skills/rope-init/references/role-kit/roles/coordinator.md");

  const englishSentence = (body, needle) => {
    const normalized = body.replace(/\s+/g, " ");
    const idx = normalized.indexOf(needle);
    assert.ok(idx >= 0, `missing ${needle}`);
    const start = normalized.lastIndexOf(".", idx - 1) + 1;
    const end = normalized.indexOf(".", idx);
    return normalized.slice(start, end < 0 ? undefined : end + 1);
  };

  for (const [label, body] of [["templates", templates], ["role-kit-config", roleKitConfig]]) {
    const sentence = englishSentence(body, "report `blocked`");
    assert.match(sentence, /host-dispatched (?:role|worker)/i, label);
    assert.match(sentence, /no usable host-injected protocol/i, label);
    assert.match(sentence, /manually launched Coordinator/i, label);
    assert.match(sentence, /rendered configuration commands/i, label);
    assert.match(sentence, /required .*host capability|host capability required/i, label);
    assert.match(body, /never invent task\/dispatch identifiers or signals/i, label);
  }

  const entrySentence = entry.split("。").find((sentence) => sentence.includes("报告 `blocked`"));
  assert.ok(entrySentence, "entry doc must define the blocked condition");
  assert.match(entrySentence, /宿主派发 worker/);
  assert.match(entrySentence, /注入协议/);
  assert.match(entrySentence, /手动启动的 Coordinator/);
  assert.match(entrySentence, /渲染配置/);
  assert.match(entrySentence, /宿主能力/);

  const manualCapability = coordinator
    .split("\n")
    .find((line) => line.includes("只有实际需要的宿主能力不可用"));
  assert.ok(manualCapability, "manual Coordinator must block only when a required host capability is unavailable");
  assert.match(manualCapability, /宿主派发的 worker/);
  assert.match(manualCapability, /宿主注入的原生编排协议/);
  assert.match(manualCapability, /缺失该协议时同样报告 `blocked`/);

  for (const rel of ["executor", "verifier"]) {
    const body = read(`skills/rope-init/references/role-kit/roles/${rel}.md`);
    assert.match(body, /没有可用宿主协议时报告 `blocked`/, rel);
    assert.doesNotMatch(body, /manual(?:ly)?[- ]launched Coordinator|\{\{dispatch\.(?:command|closeCommand|resumeCommand)\}\}/i, rel);
  }
  const orchestrator = read("skills/rope-init/references/role-kit/roles/orchestrator.md");
  assert.match(orchestrator, /宿主没有可用协议时报告 `blocked`/);
});
