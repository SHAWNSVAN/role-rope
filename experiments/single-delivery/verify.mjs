import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const GATE = new URL("../../skills/rope-go/scripts/delivery-gate.mjs", import.meta.url).pathname;
const GATE_SHA256 = sha256(readFileSync(GATE));
const SLUG = "workflow-demo";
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
function defaultHostRecord() {
  return {
    ok: true,
    result: {
      dispatch: { id: "ctx-ver-1", taskId: "task-ver-1", assigneeHandle: "ver-1", status: "completed", failureCount: 0, lastFailure: null, terminationReason: null },
      worker: {
        dispatchId: "ctx-ver-1", state: "succeeded", stage: "settled", agentTerminalHandle: "ver-1",
        startOptions: { launch: { requested: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" }, effective: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" } } },
      },
      projection: { stage: { worker: "succeeded", dispatch: "completed" }, outcome: "succeeded" },
    },
  };
}
function sha256(data) { return createHash("sha256").update(data).digest("hex"); }
function git(cwd, args) {
  const r = spawnSync("git", args, {
    cwd, encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Gate Test", GIT_AUTHOR_EMAIL: "gate@example.test", GIT_COMMITTER_NAME: "Gate Test", GIT_COMMITTER_EMAIL: "gate@example.test", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  if (r.status !== 0) throw new Error(`${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}
function gitBlobSha(text) { return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex"); }
function runGate(args, extraEnv = null) {
  const t0 = performance.now();
  const result = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8", ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}) });
  const ms = performance.now() - t0;
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}`, stdout: result.stdout ?? "", stderr: result.stderr ?? "", ms };
}
function runGateAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [GATE, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => resolve({ status, output: out }));
  });
}
function write(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
function makeFixture({ check = 'node -e "process.exit(0)"' } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wf-gate-"));
  const resolvedCheck = typeof check === "function" ? check(root) : check;
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");
  mkdirSync(coordinator, { recursive: true });
  git(coordinator, ["init", "-b", "main"]);
  write(join(coordinator, ".rope", "config.json"), JSON.stringify({
    check: resolvedCheck, checkScripts: ["scripts/check.mjs"], seats: { executor: 1, verifier: 1 }, worktreeSetup: "host-managed", ...AGENT_CONFIG,
  }, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  const criteriaBlob = gitBlobSha(criteriaText);
  const manifest = { issue: SLUG, criteria: [{ path: "docs/criteria.md", blob: criteriaBlob }], acceptance: ["merge gate passes"], budget: { maxRounds: 2 } };
  git(coordinator, ["add", "."]);
  git(coordinator, ["commit", "-m", "base"]);
  const baseSha = git(coordinator, ["rev-parse", "HEAD"]).toLowerCase();
  write(manifestPath, JSON.stringify(manifest, null, 2));
  write(join(coordinator, ".rope", "host-record.json"), JSON.stringify(defaultHostRecord(), null, 2));
  write(join(coordinator, ".rope", "host-verify.mjs"), 'import { readFileSync } from "node:fs";\nconst record = JSON.parse(readFileSync(new URL("./host-record.json", import.meta.url), "utf8"));\nprocess.stdout.write(JSON.stringify(record));\n');
  git(coordinator, ["worktree", "add", "-b", "feature", candidate, "main"]);
  write(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  git(candidate, ["add", "src/impl.js"]);
  git(candidate, ["commit", "-m", "candidate change"]);
  const candidateSha = git(candidate, ["rev-parse", "HEAD"]).toLowerCase();
  const manifestSha = sha256(readFileSync(manifestPath));
  return { root, coordinator, candidate, issueDir, manifestPath, dispatchPath, candidateSha, manifestSha, baseSha, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
function prepareFixture(fixture, { check = null } = {}) {
  const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
  if (existsSync(fixture.dispatchPath)) unlinkSync(fixture.dispatchPath);
  if (existsSync(verdictPath)) unlinkSync(verdictPath);
  write(verdictPath, "VERDICT: PASS\nAll acceptance checks passed.\n");
  const evidencePath = join(fixture.root, "prepare-evidence.json");
  const evidence = {
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
    verifierReceipt: { dispatchId: "ctx-ver-1", taskId: "task-ver-1", handle: "ver-1", host: "verify-a", agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
    seats: { executor: 1, verifier: 1 }, model: "test-model", segment: "slice-1",
    authorization: { actions: ["merge"], approvedBy: "user:gate-test", quote: "I approve this delivery action.", approvedAt: new Date().toISOString() },
  };
  write(evidencePath, JSON.stringify(evidence, null, 2));
  const prepared = runGate(["prepare", "--coordinator", fixture.coordinator, "--issue", SLUG, "--candidate-sha", fixture.candidateSha, "--evidence", evidencePath]);
  const approvalPath = join(fixture.issueDir, "approval-merge.json");
  return { prepared, approvalPath, verdictPath, evidencePath };
}
function issueFiles(fixture) {
  return readdirSync(fixture.issueDir).sort().map((name) => {
    const p = join(fixture.issueDir, name);
    let h = null;
    try { h = sha256(readFileSync(p)); } catch {}
    return `${name}:${h}`;
  });
}
function passLines(output) {
  return output.split(/\r?\n/).filter((line) => /^(PASS|FAIL|SKIP|HINT|MERGED|PASS CHECK ONLY)/.test(line));
}
function g5Lines(output) {
  return output.split(/\r?\n/).filter((line) => /^(PASS|FAIL|SKIP) G5:/.test(line));
}
function issueDiff(before, after) {
  return {
    addedOrChanged: after.filter((x) => !before.includes(x)),
    removed: before.filter((x) => !after.includes(x)),
  };
}

const results = {
  meta: {
    baseCommit: "6a6fbddf782d9ed247f1e165d8630a7f8aab9602",
    gatePath: "skills/rope-go/scripts/delivery-gate.mjs",
    gateSha256: GATE_SHA256,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
  },
};

// 1) Baseline: prepare -> check-only -> merge
{
  const fixture = makeFixture({ check: (root) => `node -e 'require("fs").appendFileSync(${JSON.stringify(join(root, "baseline-runs.log"))}, "run" + String.fromCharCode(10))'` });
  try {
    const runLog = join(fixture.root, "baseline-runs.log");
    writeFileSync(runLog, "");
    const { prepared, approvalPath, verdictPath } = prepareFixture(fixture);
    const afterPrepare = issueFiles(fixture);
    const approvalBytes = readFileSync(approvalPath);
    const verdictBytes = readFileSync(verdictPath);
    const checkOnly = runGate(["merge", "--check-only", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG]);
    const afterCheckOnly = issueFiles(fixture);
    const merge = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approvalPath]);
    const runs = readFileSync(runLog, "utf8").trim().split("\n").filter(Boolean).length;
    const intentPath = join(fixture.issueDir, `intent-merge-${fixture.candidateSha}.json`);
    const receiptPath = join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`);
    results.baseline = {
      prepareStatus: prepared.status,
      approvalPath,
      checkOnly: { status: checkOnly.status, ms: Math.round(checkOnly.ms), lines: passLines(checkOnly.output), g5Lines: g5Lines(checkOnly.output) },
      merge: { status: merge.status, ms: Math.round(merge.ms), lines: passLines(merge.output), g5Lines: g5Lines(merge.output) },
      gateInvocations: 2,
      g5Evaluations: g5Lines(checkOnly.output).length + g5Lines(merge.output).length,
      totalDeliveryMs: Math.round(checkOnly.ms + merge.ms),
      checkRuns: runs,
      mainAfter: git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(),
      candidateSha: fixture.candidateSha,
      approvalUnchanged: readFileSync(approvalPath).equals(approvalBytes),
      verdictUnchanged: readFileSync(verdictPath).equals(verdictBytes),
      checkOnlyChangedIssueFiles: JSON.stringify(afterPrepare) !== JSON.stringify(afterCheckOnly),
      checkOnlyDiff: issueDiff(afterPrepare, afterCheckOnly),
      intentExists: existsSync(intentPath),
      receiptExists: existsSync(receiptPath),
      intent: existsSync(intentPath) ? JSON.parse(readFileSync(intentPath, "utf8")) : null,
      receipt: existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, "utf8")) : null,
      outputCheckIdsCheckOnly: [...checkOnly.output.matchAll(/^(PASS|FAIL|SKIP) (\w+)/gm)].map((m) => `${m[1]} ${m[2]}`),
      outputCheckIdsMerge: [...merge.output.matchAll(/^(PASS|FAIL|SKIP) (\w+)/gm)].map((m) => `${m[1]} ${m[2]}`),
    };
  } finally { fixture.cleanup(); }
}

// 2) Single merge after prepare/approval
{
  const fixture = makeFixture({ check: (root) => `node -e 'require("fs").appendFileSync(${JSON.stringify(join(root, "single-runs.log"))}, "run" + String.fromCharCode(10))'` });
  try {
    const runLog = join(fixture.root, "single-runs.log");
    writeFileSync(runLog, "");
    const { prepared, approvalPath, verdictPath } = prepareFixture(fixture);
    const afterPrepare = issueFiles(fixture);
    const approvalBytes = readFileSync(approvalPath);
    const verdictBytes = readFileSync(verdictPath);
    const t0 = performance.now();
    const merge = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approvalPath]);
    const totalMs = performance.now() - t0;
    const runs = readFileSync(runLog, "utf8").trim().split("\n").filter(Boolean).length;
    const intentPath = join(fixture.issueDir, `intent-merge-${fixture.candidateSha}.json`);
    const receiptPath = join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`);
    results.single = {
      prepareStatus: prepared.status,
      merge: { status: merge.status, ms: Math.round(merge.ms), lines: passLines(merge.output), g5Lines: g5Lines(merge.output) },
      totalDeliveryMs: Math.round(totalMs),
      gateInvocations: 1,
      g5Evaluations: g5Lines(merge.output).length,
      checkRuns: runs,
      mainAfter: git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(),
      candidateSha: fixture.candidateSha,
      approvalUnchanged: readFileSync(approvalPath).equals(approvalBytes),
      verdictUnchanged: readFileSync(verdictPath).equals(verdictBytes),
      intentExists: existsSync(intentPath),
      receiptExists: existsSync(receiptPath),
      intent: existsSync(intentPath) ? JSON.parse(readFileSync(intentPath, "utf8")) : null,
      receipt: existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, "utf8")) : null,
      outputCheckIdsMerge: [...merge.output.matchAll(/^(PASS|FAIL|SKIP) (\w+)/gm)].map((m) => `${m[1]} ${m[2]}`),
    };
  } finally { fixture.cleanup(); }
}

// 3) Failure no side effects: tampered acceptance and failing G5
{
  const fixture = makeFixture();
  try {
    const { approvalPath, verdictPath } = prepareFixture(fixture);
    write(verdictPath, "VERDICT: PASS\nTampered acceptance.\n");
    const beforeMain = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const beforeFiles = issueFiles(fixture);
    const approvalBytes = readFileSync(approvalPath);
    const bad = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approvalPath]);
    const afterFiles = issueFiles(fixture);
    results.failureTamperedAcceptance = {
      status: bad.status,
      lines: passLines(bad.output),
      g5Lines: g5Lines(bad.output),
      mainUnchanged: git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase() === beforeMain,
      filesUnchanged: JSON.stringify(beforeFiles) === JSON.stringify(afterFiles),
      issueDiff: issueDiff(beforeFiles, afterFiles),
      approvalUnchanged: readFileSync(approvalPath).equals(approvalBytes),
      intentExists: existsSync(join(fixture.issueDir, `intent-merge-${fixture.candidateSha}.json`)),
      receiptExists: existsSync(join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`)),
    };
  } finally { fixture.cleanup(); }
}
{
  const fixture = makeFixture({ check: 'node -e "process.exit(7)"' });
  try {
    const { approvalPath } = prepareFixture(fixture);
    const beforeMain = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const beforeFiles = issueFiles(fixture);
    const bad = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approvalPath]);
    const afterFiles = issueFiles(fixture);
    results.failureG5 = {
      status: bad.status,
      lines: passLines(bad.output),
      g5Lines: g5Lines(bad.output),
      mainUnchanged: git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase() === beforeMain,
      issueDiff: issueDiff(beforeFiles, afterFiles),
      intentExists: existsSync(join(fixture.issueDir, `intent-merge-${fixture.candidateSha}.json`)),
      receiptExists: existsSync(join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`)),
    };
  } finally { fixture.cleanup(); }
}
{
  const fixture = makeFixture();
  try {
    const { approvalPath } = prepareFixture(fixture);
    const beforeMain = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const beforeFiles = issueFiles(fixture);
    const bad = runGate(["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG]);
    const afterFiles = issueFiles(fixture);
    results.failureMissingApproval = {
      status: bad.status,
      lines: passLines(bad.output),
      g5Lines: g5Lines(bad.output),
      mainUnchanged: git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase() === beforeMain,
      issueDiff: issueDiff(beforeFiles, afterFiles),
      intentExists: existsSync(join(fixture.issueDir, `intent-merge-${fixture.candidateSha}.json`)),
      receiptExists: existsSync(join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`)),
      approvalPath,
    };
  } finally { fixture.cleanup(); }
}

// 4) Concurrent single merge
{
  const fixture = makeFixture({ check: 'node -e "setTimeout(() => process.exit(0), 250)"' });
  try {
    const { approvalPath } = prepareFixture(fixture);
    const args = ["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", approvalPath];
    const [one, two] = await Promise.all([runGateAsync(args), runGateAsync(args)]);
    results.concurrentMerge = {
      statuses: [one.status, two.status].sort(),
      lines: [passLines(one.output), passLines(two.output)],
      g5Lines: [g5Lines(one.output), g5Lines(two.output)],
      mainAfter: git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(),
      candidateSha: fixture.candidateSha,
      intentCount: readdirSync(fixture.issueDir).filter((n) => n.startsWith("intent-merge-")).length,
      receiptCount: readdirSync(fixture.issueDir).filter((n) => n.startsWith("receipt-merge-")).length,
    };
  } finally { fixture.cleanup(); }
}

console.log(JSON.stringify(results, null, 2));
