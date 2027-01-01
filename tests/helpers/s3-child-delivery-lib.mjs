import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..", "..");
export const GATE = join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs");
export const BRIEF_SOURCE = join(ROOT, "skills", "rope-init", "scripts", "prepare-worktree-brief.mjs");
export const SLUG = "s3-e4-child";
const VERIFIER_HANDLE = "structworker_s3_e4_verifier";

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function git(cwd, args, { allowFailure = false } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "S3 E4 Test",
      GIT_AUTHOR_EMAIL: "s3-e4@example.test",
      GIT_COMMITTER_NAME: "S3 E4 Test",
      GIT_COMMITTER_EMAIL: "s3-e4@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  if (!allowFailure && result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr || result.stdout}`);
  }
  return result;
}

export function writeFile(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function gitBlobSha(text) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
}

export function baseEvidence() {
  return {
    handles: { executor: "exec-s3-e4", orchestrator: "orch-s3-e4", verifier: VERIFIER_HANDLE },
    seats: { executor: 1, verifier: 1 },
    model: "test-model",
    segment: "s3-e4",
  };
}

export function authorization(overrides = {}) {
  return {
    actions: ["merge"],
    approvedBy: "user:s3-e4",
    quote: "Authorize the local simulated child delivery.",
    approvedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeManagement(root, label, candidateSha, manifestText) {
  const mgmt = join(root, `mgmt${label}`);
  const issueDir = join(mgmt, ".rope", "issues", SLUG);
  const configPath = join(mgmt, "config.json");
  const roles = ["executor", "verifier", "orchestrator"];
  for (const role of roles) {
    writeFile(join(mgmt, ".rope", "roles", `${role}.md`), `# ${role}\n\nExternal role contract ${role}.\n`);
  }
  cpSync(BRIEF_SOURCE, join(mgmt, ".rope", "scripts", "prepare-worktree-brief.mjs"));
  writeFile(join(issueDir, "manifest.json"), manifestText);
  writeFile(join(issueDir, "tasks.md"), "# E4 Task\n\nDeliver the child repository through external evidence.\n");
  const checkScript = join(mgmt, "check.mjs");
  writeFile(
    checkScript,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(mgmt, "check-cwd.txt"))}, process.cwd());\n`,
  );
  const config = {
    check: `node ${JSON.stringify(checkScript)}`,
    checkScripts: [],
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
      executorText: { host: "text-host", model: "provider/text-model", thinking: "medium" },
      orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
      verifier: [{ host: "codebuddy", model: "hy4.1-flash-paid", thinking: "high" }],
    },
    dispatch: {
      command: "test-dispatch",
      agent: "test-agent",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --dispatch <dispatch_id>",
      resumeCommand: "test-resume --dispatch <dispatch_id>",
    },
    delivery: {
      mainBranch: "main",
    },
  };
  writeFile(configPath, JSON.stringify(config, null, 2));
  return { mgmt, issueDir, configPath, issueFile: join(issueDir, "tasks.md") };
}

export function makeE4Fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-s3-e4-")));
  const source = join(root, "source");
  mkdirSync(source, { recursive: true });
  git(source, ["init", "-b", "main"]);
  writeFile(
    join(source, "AGENTS.md"),
    "# E4 Child\n\n## 多代理流程\n\n- Remove this section.\n\n## Rules\n\n- Keep this line.\n",
  );
  const criteriaText = "# criteria\nacceptance\n";
  writeFile(join(source, "docs", "criteria.md"), criteriaText);
  writeFile(join(source, "scripts", "check.mjs"), "process.exit(0);\n");
  writeFile(join(source, "src", "impl.js"), "export const value = 1;\n");
  git(source, ["add", "."]);
  git(source, ["commit", "-m", "base"]);
  git(source, ["checkout", "-b", "feature"]);
  writeFile(join(source, "src", "impl.js"), "export const value = 2;\n");
  git(source, ["add", "src/impl.js"]);
  git(source, ["commit", "-m", "candidate change"]);
  const candidateSha = git(source, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
  git(source, ["checkout", "main"]);
  const baseSha = git(source, ["rev-parse", "main"]).stdout.trim().toLowerCase();

  const manifest = {
    issue: SLUG,
    criteria: [{ path: "docs/criteria.md", blob: gitBlobSha(criteriaText) }],
    acceptance: ["external child delivery passes"],
    budget: { maxRounds: 2 },
  };
  const manifestText = JSON.stringify(manifest, null, 2);

  const parent = join(root, "parent");
  mkdirSync(parent, { recursive: true });
  git(parent, ["init", "-b", "main"]);
  writeFile(join(parent, "AGENTS.md"), "# Parent Repo\n\n## Rules\n\n- Keep parent config and markers unchanged.\n");
  writeFile(join(parent, ".rope", "config.json"), JSON.stringify({ check: "node parent-check.mjs", checkScripts: [] }, null, 2));
  writeFile(join(parent, ".rope", "check-cache.json"), JSON.stringify({ sentinel: "parent-check-marker" }));
  writeFile(join(parent, ".rope", "issues", "parent-issue", "manifest.json"), JSON.stringify({ issue: "parent-issue" }));
  git(parent, ["add", "."]);
  git(parent, ["commit", "-m", "parent baseline"]);

  const repos = {};
  for (const label of ["A", "B"]) {
    const repo = join(root, `repo${label}`);
    const remote = join(root, `remote${label}.git`);
    git(root, ["clone", "--no-hardlinks", "--branch", "main", source, repo]);
    git(root, ["init", "--bare", remote]);
    git(repo, ["remote", "set-url", "origin", remote]);
    git(repo, ["push", "origin", "main"]);
    const verifierWorktree = join(root, `verifier${label}`);
    git(repo, ["worktree", "add", "--detach", verifierWorktree, candidateSha]);
    const managed = makeManagement(root, label, candidateSha, manifestText);
    repos[label] = {
      label,
      repo,
      remote,
      verifierWorktree,
      ...managed,
      evidencePath: join(root, `evidence${label}.json`),
      verdictPath: join(managed.issueDir, `verdict-${candidateSha}.md`),
      bindingPath: join(managed.issueDir, "repo-binding.json"),
    };
  }

  const initialParent = snapshotParent(parent);

  const fixture = {
    root,
    parent,
    source,
    slug: SLUG,
    baseSha,
    candidateSha,
    repos,
    initialParent,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
  return fixture;
}

export function snapshotParent(parent) {
  return {
    head: git(parent, ["rev-parse", "HEAD"]).stdout.trim(),
    refs: git(parent, ["show-ref"]).stdout.trim(),
    status: git(parent, ["status", "--porcelain"]).stdout.trim(),
    config: readFileSync(join(parent, ".rope", "config.json")),
    checkCache: readFileSync(join(parent, ".rope", "check-cache.json")),
  };
}

export function assertParentUnchanged(assert, fixture) {
  const now = snapshotParent(fixture.parent);
  assert.equal(now.head, fixture.initialParent.head);
  assert.equal(now.refs, fixture.initialParent.refs);
  assert.equal(now.status, fixture.initialParent.status);
  assert.deepEqual(now.config, fixture.initialParent.config);
  assert.deepEqual(now.checkCache, fixture.initialParent.checkCache);
  assert.equal(existsSync(join(fixture.parent, ".rope", "issues", fixture.slug)), false);
}

export function runGate(args, { cwd } = {}) {
  const result = spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: "utf8" });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function spawnAsync(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let error = null;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (spawnError) => { error = spawnError; });
    child.on("close", (status, signal) => resolve({ status, signal: signal ?? null, stdout, stderr, error }));
  });
}

export async function runGateAsync(args, { cwd } = {}) {
  const result = await spawnAsync(process.execPath, [GATE, ...args], { cwd });
  return {
    status: result.status,
    signal: result.signal,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function writeDispatchSpec(fixture, entry, role) {
  const lines = [
    `Delivery tool: \`${realpathSync(GATE)}\``,
    `Target repo: \`${realpathSync(entry.repo)}\``,
    `Delivery config: \`${realpathSync(entry.configPath)}\``,
    `Evidence root: \`${realpathSync(entry.mgmt)}\``,
    `Issue slug: \`${SLUG}\``,
  ];
  if (role === "verifier") {
    lines.push(
      `Merge evidence: write the final independent verdict directly to \`${entry.verdictPath}\` for candidate \`${fixture.candidateSha}\`.`,
    );
  }
  const specPath = join(entry.mgmt, `dispatch-spec-${role}.md`);
  writeFileSync(specPath, `${lines.join("\n")}\n`);
  return specPath;
}

export function runBrief(fixture, label, role = "verifier") {
  const entry = fixture.repos[label];
  const worktree = role === "verifier" ? entry.verifierWorktree : entry.repo;
  const script = join(entry.mgmt, ".rope", "scripts", "prepare-worktree-brief.mjs");
  const result = spawnSync(
    process.execPath,
    [script, worktree, role, entry.issueFile],
    { cwd: entry.mgmt, encoding: "utf8" },
  );
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    briefPath: join(worktree, "AGENTS.override.md"),
    specPath: writeDispatchSpec(fixture, entry, role),
  };
}

export async function runBriefAsync(fixture, label, role = "verifier") {
  const entry = fixture.repos[label];
  const worktree = role === "verifier" ? entry.verifierWorktree : entry.repo;
  const script = join(entry.mgmt, ".rope", "scripts", "prepare-worktree-brief.mjs");
  const result = await spawnAsync(
    process.execPath,
    [script, worktree, role, entry.issueFile],
    { cwd: entry.mgmt },
  );
  return {
    status: result.status,
    signal: result.signal,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    briefPath: join(worktree, "AGENTS.override.md"),
    specPath: writeDispatchSpec(fixture, entry, role),
  };
}

export function externalArgs(fixture, label, extra = []) {
  const entry = fixture.repos[label];
  return ["--repo", entry.repo, "--config", entry.configPath, "--evidence-root", entry.mgmt, ...extra];
}

export function writeExternalEvidence(fixture, label, overrides = {}) {
  const entry = fixture.repos[label];
  const evidence = { ...baseEvidence(), ...overrides };
  writeFile(entry.evidencePath, JSON.stringify(evidence, null, 2));
  return entry.evidencePath;
}

export function writeVerdict(fixture, label, text = "VERDICT: PASS\nAll acceptance checks passed.\n") {
  const entry = fixture.repos[label];
  writeFile(entry.verdictPath, text);
  return entry.verdictPath;
}

export function prepareExternal(fixture, label, evidenceOverrides = {}) {
  const entry = fixture.repos[label];
  const evidencePath = writeExternalEvidence(fixture, label, evidenceOverrides);
  return runGate(
    [
      "prepare",
      ...externalArgs(fixture, label, [
        "--issue",
        fixture.slug,
        "--candidate-sha",
        fixture.candidateSha,
        "--evidence",
        evidencePath,
      ]),
    ],
    { cwd: fixture.parent },
  );
}

export function preflightExternal(fixture, label, repoOverride = null) {
  const entry = fixture.repos[label];
  return runGate(
    [
      "preflight",
      "--repo", repoOverride ?? entry.repo,
      "--config", entry.configPath,
      "--evidence-root", entry.mgmt,
      "--issue", fixture.slug,
    ],
    { cwd: fixture.parent },
  );
}

export async function prepareExternalAsync(fixture, label, evidenceOverrides = {}) {
  const evidencePath = writeExternalEvidence(fixture, label, evidenceOverrides);
  return runGateAsync(
    [
      "prepare",
      ...externalArgs(fixture, label, [
        "--issue",
        fixture.slug,
        "--candidate-sha",
        fixture.candidateSha,
        "--evidence",
        evidencePath,
      ]),
    ],
    { cwd: fixture.parent },
  );
}

export async function preflightExternalAsync(fixture, label, repoOverride = null) {
  const entry = fixture.repos[label];
  return runGateAsync(
    [
      "preflight",
      "--repo", repoOverride ?? entry.repo,
      "--config", entry.configPath,
      "--evidence-root", entry.mgmt,
      "--issue", fixture.slug,
    ],
    { cwd: fixture.parent },
  );
}

export function issueHasNoRope(entry) {
  return !existsSync(join(entry.repo, ".rope")) && !existsSync(join(entry.verifierWorktree, ".rope"));
}
