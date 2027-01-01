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
  git(coordinator, ["worktree", "add", "-b", "feature", candidate, "main"]);
  write(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  git(candidate, ["add", "src/impl.js"]);
  git(candidate, ["commit", "-m", "candidate change"]);
  const candidateSha = git(candidate, ["rev-parse", "HEAD"]).toLowerCase();
  write(dispatchPath, JSON.stringify({
    issue: SLUG,
    candidateSha,
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
    model: "test-model",
    seats: { executor: 1, verifier: 1 },
    segment: "slice-1",
  }, null, 2));
  write(join(issueDir, `verdict-${candidateSha}.md`), ["VERDICT: PASS", "", "raw verifier output"].join("\n"));
  return {
    root,
    coordinator,
    candidate,
    issueDir,
    manifestPath,
    dispatchPath,
    candidateSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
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

  const missingField = makePrepareFixture("VERDICT: PASS\n");
  try {
    writePrepareEvidence(missingField, { handles: { executor: "exec-1" } });
    const result = runGate(prepareArgs(missingField));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL EVIDENCE: evidence\.handles\.verifier is required/);
    assert.equal(existsSync(missingField.dispatchPath), false);
    assert.equal(readFileSync(missingField.verdictPath, "utf8"), "VERDICT: PASS\n");
  } finally {
    missingField.cleanup();
  }
});
