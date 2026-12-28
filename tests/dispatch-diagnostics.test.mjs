import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIAGNOSTICS = fileURLToPath(new URL("../skills/rope-go/scripts/dispatch-diagnostics.mjs", import.meta.url));

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Diagnostics Test",
  GIT_AUTHOR_EMAIL: "diagnostics@example.test",
  GIT_COMMITTER_NAME: "Diagnostics Test",
  GIT_COMMITTER_EMAIL: "diagnostics@example.test",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function writeFile(root, rel, content) {
  const dest = join(root, rel);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, content);
  return dest;
}

function snapshotTree(root) {
  const tree = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === ".git") continue;
      const abs = join(dir, name);
      const rel = abs.slice(root.length + 1);
      if (statSync(abs).isDirectory()) walk(abs);
      else tree[rel] = readFileSync(abs).toString("base64");
    }
  };
  walk(root);
  return tree;
}

function snapshotRepo(repo) {
  return {
    refs: git(repo, ["show-ref"]),
    head: git(repo, ["rev-parse", "HEAD"]),
    status: git(repo, ["status", "--porcelain"]),
    tree: snapshotTree(repo),
  };
}

function makeFakeCommands(root) {
  const fakeBin = join(root, "fake-bin");
  mkdirSync(fakeBin, { recursive: true });
  const marker = join(root, "command-invoked.log");
  for (const command of ["orca", "git"]) {
    const file = join(fakeBin, command);
    writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$0 $*" >> "${marker}"\n`);
    chmodSync(file, 0o755);
  }
  return { fakeBin, marker };
}

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), "rope-dispatch-diagnostics-"));
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "Diagnostics Test"]);
  git(repo, ["config", "user.email", "diagnostics@example.test"]);
  return { root, repo };
}

function addBasePackage(repo, { missing = [] } = {}) {
  if (!missing.includes("prd.md")) writeFile(repo, ".rope/issues/demo/prd.md", "# Demo issue\n\n## Behavior Contract\n\n- Demo\n");
  if (!missing.includes("e2e.md")) writeFile(repo, ".rope/issues/demo/e2e.md", "# Demo E2E\n\n- pending\n");
  writeFile(repo, ".rope/issues/demo/map.md", "src/demo.mjs | 2026-12-28 | seeded\n");
  writeFile(repo, "artifacts/s1-evidence.txt", "captured evidence output\n");
}

function runDiagnostics(args, fakeBin) {
  const result = spawnSync(process.execPath, [DIAGNOSTICS, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, PATH: fakeBin },
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function assertAdvisoryOutput(output) {
  assert.doesNotMatch(output, /\b(pass|passed|fail|failed|verdict|accepted|acceptance)\b/i);
}

test("dispatch diagnostics reports a complete package without findings, mutation, or worker dispatch", () => {
  const { root, repo } = makeRepo();
  try {
    addBasePackage(repo);
    const tasks = `# Demo Tasks

## Slice S1: Alpha

- Status: pending
- Scope: \`src/alpha/**\`
- Owned files: \`src/alpha/one.mjs\`
- Constraint IDs: D1
- Required reading: \`.rope/specs/demo.md\`
- Required evidence: S1-E1 command output, S1-A1 landing record
- Public behavior: Alpha works.

## Slice S2: Beta

- Status: pending
- Scope: \`src/beta/**\`
- Owned files: \`src/beta/two.mjs\`
- Constraint IDs: D1
- Required reading: \`.rope/specs/demo.md\`
- Required evidence: S2-E1 focused output
- Public behavior: Beta works.
`;
    writeFile(repo, ".rope/issues/demo/tasks.md", tasks);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "fixture package"]);

    const brief = writeFile(repo, "brief-s1.md", `Issue: .rope/issues/demo/prd.md
Slice: S1 Alpha
Public behavior: Alpha works.
Behavior Contract: Alpha reads input and returns a deterministic result.
Constraint IDs: D1
Required reading: .rope/specs/demo.md
TDD mode: required
Expected return shape: summary, paths, red/green evidence, Return Gate payload
Required evidence: S1-E1, S1-A1
Map path: .rope/issues/demo/map.md
Scope: src/alpha/one.mjs
`);
    const returned = writeFile(repo, "return-s1.md", `| Evidence item (id) | Required by | Returned output/path | verdict |
| --- | --- | --- | --- |
| S1-E1 | B2 | artifacts/s1-evidence.txt | ok |
| S1-A1 | D1 | pasted landing record | ok |
`);
    const { fakeBin, marker } = makeFakeCommands(root);
    const before = snapshotRepo(repo);
    const commonArgs = [
      "--repo", repo,
      "--issue", "demo",
      "--brief", brief,
      "--map", ".rope/issues/demo/map.md",
      "--slice", "S1",
      "--return", returned,
    ];

    const jsonRun = runDiagnostics([...commonArgs, "--json"], fakeBin);
    assert.equal(jsonRun.status, 0, jsonRun.stderr || jsonRun.stdout);
    assert.equal(jsonRun.stderr, "");
    const data = JSON.parse(jsonRun.stdout);
    assert.equal(data.advisory, true);
    assert.equal(data.mechanical, true);
    assert.equal(data.mutates, false);
    assert.equal(data.schedules, false);
    assert.deepEqual(data.findings, []);
    assert.deepEqual(data.returnGate.requiredEvidence, ["S1-E1", "S1-A1"]);
    assert.deepEqual(data.returnGate.missing, []);
    assert.equal(data.returnGate.returnedEvidence.every((row) => row.hasOutput), true);
    assert.match(data.summary, /advisory/i);
    assertAdvisoryOutput(jsonRun.stdout);

    const textRun = runDiagnostics(commonArgs, fakeBin);
    assert.equal(textRun.status, 0, textRun.stderr || textRun.stdout);
    assert.match(textRun.stdout, /findings: none/);
    assert.match(textRun.stdout, /advisory/i);
    assert.match(textRun.stdout, /next step:/);
    assertAdvisoryOutput(textRun.stdout);

    assert.deepEqual(snapshotRepo(repo), before);
    assert.equal(existsSync(marker), false, "diagnostics must not start workers or spawn commands");

    const source = readFileSync(DIAGNOSTICS, "utf8");
    assert.doesNotMatch(source, /child_process|\bspawn\b|\bexec(?:File|Sync)?\b|orca\s+orchestration/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dispatch diagnostics reports empty brief, missing fields, overlapping scopes, bad paths, and missing return items", () => {
  const { root, repo } = makeRepo();
  try {
    addBasePackage(repo, { missing: ["e2e.md"] });
    writeFile(repo, ".rope/issues/demo/tasks.md", `# Demo Tasks

## Slice S1: Alpha

- Status: pending
- Scope: \`src/shared/a.mjs\`
- Owned files: \`src/shared/a.mjs\`
- Constraint IDs: D1
- Required reading: .rope/specs/demo.md
- Required evidence: S1-E1, S1-E2, S1-E3
- Public behavior: Alpha works.

## Slice S2: Beta

- Status: pending
- Scope: \`src/shared/**\`
- Owned files: \`src/shared/b.mjs\`
- Required reading: .rope/specs/demo.md
- Required evidence: S2-E1
- Public behavior: Beta works.
`);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "fixture package"]);

    const brief = writeFile(repo, "incomplete-brief.md", `Issue: .rope/issues/demo/prd.md
Slice: S1 Alpha
Behavior Contract: Alpha reads input.
Constraint IDs: D1
Required reading: .rope/specs/demo.md
TDD mode: required
Expected return shape: summary and paths
Required evidence: S1-E1, S1-E2, S1-E3
Map path: .rope/issues/demo/missing-map.md
Scope: src/shared/a.mjs
`);
    const emptyBrief = writeFile(repo, "empty-brief.md", "   \n\t\n");
    const returned = writeFile(repo, "return-incomplete.md", `| Evidence item (id) | Required by | Returned output/path | verdict |
| --- | --- | --- | --- |
| S1-E1 | B2 | (missing) | bounce |
| S1-E2 | B2 | artifacts/not-produced.txt | bounce |
`);
    const { fakeBin, marker } = makeFakeCommands(root);
    const before = snapshotRepo(repo);

    const run = runDiagnostics([
      "--repo", repo,
      "--issue", "demo",
      "--brief", brief,
      "--brief", emptyBrief,
      "--slice", "S1",
      "--return", returned,
      "--json",
    ], fakeBin);
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const data = JSON.parse(run.stdout);
    const codes = new Set(data.findings.map((finding) => finding.code));
    assert.ok(codes.has("empty-brief"));
    assert.ok(codes.has("missing-required-field"));
    assert.ok(codes.has("overlapping-write-scope"));
    assert.ok(codes.has("missing-path"));
    assert.ok(codes.has("missing-return-evidence"));
    assert.ok(codes.has("missing-return-artifact"));

    const missingFieldNames = data.findings
      .filter((finding) => finding.code === "missing-required-field")
      .map((finding) => finding.details.field);
    assert.ok(missingFieldNames.includes("Public behavior"));
    assert.ok(missingFieldNames.includes("Constraint IDs"));
    assert.ok(data.findings.some((finding) => finding.code === "empty-brief" && finding.details.path.endsWith("empty-brief.md")));
    assert.ok(data.findings.some((finding) => finding.code === "missing-path" && finding.message.includes("e2e.md")));
    assert.ok(data.findings.some((finding) => finding.code === "missing-path" && finding.message.includes("missing-map.md")));
    assert.ok(data.findings.some((finding) => finding.code === "overlapping-write-scope" && finding.details.slices.includes("S1") && finding.details.slices.includes("S2")));
    assert.deepEqual(data.returnGate.missing.sort(), ["S1-E1", "S1-E3"]);
    assert.deepEqual(data.returnGate.missingArtifacts, [{ id: "S1-E2", path: "artifacts/not-produced.txt" }]);
    assert.equal(data.nextSteps.some((step) => /overlapping slices/i.test(step)), true);
    assert.match(data.summary, /mechanical finding/i);
    assertAdvisoryOutput(run.stdout);

    assert.deepEqual(snapshotRepo(repo), before);
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dispatch diagnostics reports missing package and invalid map paths with a zero exit contract", () => {
  const { root, repo } = makeRepo();
  try {
    git(repo, ["commit", "--allow-empty", "-qm", "empty fixture"]);
    const emptyBrief = writeFile(repo, "empty-brief.md", "\n");
    const { fakeBin, marker } = makeFakeCommands(root);
    const before = snapshotRepo(repo);

    const run = runDiagnostics([
      "--repo", repo,
      "--issue", "missing-slug",
      "--brief", emptyBrief,
      "--map", "../outside-map.md",
      "--json",
    ], fakeBin);
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.equal(run.stderr, "");
    const data = JSON.parse(run.stdout);
    const codes = new Set(data.findings.map((finding) => finding.code));
    assert.ok(codes.has("empty-brief"));
    assert.ok(codes.has("missing-path"));
    assert.ok(codes.has("invalid-path"));
    assert.ok(data.findings.some((finding) => finding.code === "invalid-path" && finding.details.path === "../outside-map.md"));
    assert.equal(data.issue.exists, false);
    assertAdvisoryOutput(run.stdout);

    assert.deepEqual(snapshotRepo(repo), before);
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
