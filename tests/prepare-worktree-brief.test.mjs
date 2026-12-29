import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BRIEF_SOURCE = join(ROOT, "skills", "rope-init", "scripts", "prepare-worktree-brief.mjs");
const ROLES = ["executor", "verifier", "orchestrator"];
const AGENTS_TEXT = `# Project Rules

## 开发

- Preserve this line.

## 多代理流程

- Dispatching detail to remove.

### 多代理子节

- Nested detail to remove.

\`\`\`md
## 多代理流程
fake heading inside fence
\`\`\`

## 交付

- Keep this section.
`;
const ISSUE_TEXT = "# Task Issue\n\nDo the thing exactly.\n";

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Brief Test",
      GIT_AUTHOR_EMAIL: "brief@example.test",
      GIT_COMMITTER_NAME: "Brief Test",
      GIT_COMMITTER_EMAIL: "brief@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function roleText(role) {
  return `# ${role}\n\nRole-specific contract for ${role}.\n`;
}

function makeFixture(entries = { "AGENTS.md": AGENTS_TEXT }) {
  const root = mkdtempSync(join(tmpdir(), "prepare-brief-"));
  const project = join(root, "project");
  const worktree = join(root, "worktree");
  const issueFile = join(project, ".rope", "issues", "demo", "task.md");
  mkdirSync(project, { recursive: true });
  git(project, ["init", "-b", "main"]);
  for (const [name, body] of Object.entries(entries)) write(join(project, name), body);
  git(project, ["add", "-A"]);
  git(project, ["commit", "-m", "base"]);
  git(project, ["worktree", "add", "-b", "task", worktree, "main"]);
  for (const role of ROLES) {
    write(join(project, ".rope", "roles", `${role}.md`), roleText(role));
  }
  write(join(project, ".rope", "scripts", "prepare-worktree-brief.mjs"), readFileSync(BRIEF_SOURCE, "utf8"));
  write(issueFile, ISSUE_TEXT);
  return {
    root,
    project,
    worktree,
    issueFile,
    script: join(project, ".rope", "scripts", "prepare-worktree-brief.mjs"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function runBrief(fixture, args) {
  const result = spawnSync(process.execPath, [fixture.script, ...args], { encoding: "utf8" });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

test("prepare-worktree-brief builds inline override for all sub-roles", () => {
  const fixture = makeFixture();
  try {
    assert.throws(() => statSync(join(fixture.worktree, ".rope")), "worktree must not contain uncommitted .rope");
    for (const role of ROLES) {
      const base = role === "executor" ? "abc123" : null;
      const args = [fixture.worktree, role, fixture.issueFile];
      if (base) args.push(base);
      const result = runBrief(fixture, args);
      assert.equal(result.status, 0, result.output);
      const override = readFileSync(join(fixture.worktree, "AGENTS.override.md"), "utf8");
      assert.match(override, /^# Project Rules/);
      assert.match(override, /## 开发\n\n- Preserve this line\./);
      assert.match(override, /## 交付\n\n- Keep this section\./);
      assert.doesNotMatch(override, /## 多代理流程/);
      assert.doesNotMatch(override, /Dispatching detail to remove/);
      assert.doesNotMatch(override, /Nested detail to remove/);
      assert.doesNotMatch(override, /fake heading inside fence/);
      assert.ok(override.includes(`## Role contract\n\n${roleText(role)}`));
      assert.ok(override.includes(`## Task\n\n${ISSUE_TEXT}`));
      if (base) {
        assert.match(override, /Base: abc123/);
      } else {
        assert.doesNotMatch(override, /Base:/);
      }
      assert.ok(override.indexOf("## 开发") < override.indexOf("## 交付"));
      assert.ok(override.indexOf("## 交付") < override.indexOf("## Role contract"));
      assert.ok(override.indexOf("## Role contract") < override.indexOf("## Task"));
      assert.equal(readFileSync(join(fixture.worktree, "AGENTS.md"), "utf8"), AGENTS_TEXT);
    }
  } finally {
    fixture.cleanup();
  }
});

test("prepare-worktree-brief overwrites untracked override but refuses tracked override", () => {
  const fixture = makeFixture();
  try {
    const dest = join(fixture.worktree, "AGENTS.override.md");
    write(dest, "stale untracked brief\n");
    const first = runBrief(fixture, [fixture.worktree, "executor", fixture.issueFile]);
    assert.equal(first.status, 0, first.output);
    assert.match(readFileSync(dest, "utf8"), /## Role contract/);

    git(fixture.worktree, ["add", "-f", "AGENTS.override.md"]);
    git(fixture.worktree, ["commit", "-m", "track override"]);
    const tracked = readFileSync(dest, "utf8");
    const refused = runBrief(fixture, [fixture.worktree, "executor", fixture.issueFile]);
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.output, /refusing to overwrite tracked AGENTS\.override\.md/);
    assert.equal(readFileSync(dest, "utf8"), tracked);
  } finally {
    fixture.cleanup();
  }
});

test("prepare-worktree-brief selects the same entry file as the installer", () => {
  const claudeOnly = makeFixture({ "CLAUDE.md": AGENTS_TEXT });
  try {
    const result = runBrief(claudeOnly, [claudeOnly.worktree, "executor", claudeOnly.issueFile]);
    assert.equal(result.status, 0, result.output);
    const override = readFileSync(join(claudeOnly.worktree, "AGENTS.override.md"), "utf8");
    assert.match(override, /^# Project Rules/);
    assert.match(override, /## 开发\n\n- Preserve this line\./);
    assert.doesNotMatch(override, /## 多代理流程/);
    assert.match(override, /## Role contract/);
    assert.throws(() => statSync(join(claudeOnly.worktree, "AGENTS.md")));
    assert.equal(readFileSync(join(claudeOnly.worktree, "CLAUDE.md"), "utf8"), AGENTS_TEXT);
  } finally {
    claudeOnly.cleanup();
  }

  const dual = makeFixture({
    "AGENTS.md": AGENTS_TEXT,
    "CLAUDE.md": "# Claude Rules\n\n- claude-only marker\n",
  });
  try {
    const result = runBrief(dual, [dual.worktree, "verifier", dual.issueFile]);
    assert.equal(result.status, 0, result.output);
    const override = readFileSync(join(dual.worktree, "AGENTS.override.md"), "utf8");
    assert.match(override, /^# Project Rules/);
    assert.doesNotMatch(override, /claude-only marker/);
  } finally {
    dual.cleanup();
  }
});

test("prepare-worktree-brief excludes the override in shared local git exclude", () => {
  const fixture = makeFixture();
  try {
    const excludePath = join(fixture.project, ".git", "info", "exclude");
    const existing = "# keep local entries\nlocal-only.txt";
    write(excludePath, existing);
    const projectBefore = git(fixture.project, ["status", "--porcelain"]);

    const first = runBrief(fixture, [fixture.worktree, "executor", fixture.issueFile]);
    assert.equal(first.status, 0, first.output);
    const afterFirst = readFileSync(excludePath, "utf8");
    assert.ok(afterFirst.startsWith(existing));
    assert.equal(afterFirst.split(/\r?\n/).filter((line) => line.trim() === "/AGENTS.override.md").length, 1);

    const second = runBrief(fixture, [fixture.worktree, "executor", fixture.issueFile]);
    assert.equal(second.status, 0, second.output);
    assert.equal(readFileSync(excludePath, "utf8"), afterFirst);

    const staged = git(fixture.worktree, ["add", "-A"]);
    assert.equal(staged, "");
    assert.equal(git(fixture.worktree, ["diff", "--cached", "--name-only"]), "");
    assert.equal(git(fixture.worktree, ["status", "--porcelain"]), "");
    assert.equal(git(fixture.project, ["diff", "--name-only"]), "");
    assert.equal(git(fixture.project, ["status", "--porcelain"]), projectBefore);
    assert.equal(readFileSync(join(fixture.worktree, "AGENTS.md"), "utf8"), AGENTS_TEXT);
  } finally {
    fixture.cleanup();
  }
});

test("prepare-worktree-brief external delivery context renders canonical Verifier verdict path", () => {
  const fixture = makeFixture();
  try {
    const configFile = join(fixture.project, "delivery-config.json");
    write(configFile, "{}\n");
    const head = git(fixture.worktree, ["rev-parse", "HEAD"]);
    const realProject = realpathSync(fixture.project);
    const realWorktree = realpathSync(fixture.worktree);
    const realConfig = realpathSync(configFile);
    const args = [
      fixture.worktree,
      "verifier",
      fixture.issueFile,
      "--tool",
      BRIEF_SOURCE,
      "--repo",
      fixture.worktree,
      "--config",
      configFile,
      "--evidence-root",
      fixture.project,
    ];
    const result = runBrief(fixture, args);
    assert.equal(result.status, 0, result.output);
    const override = readFileSync(join(fixture.worktree, "AGENTS.override.md"), "utf8");
    assert.ok(override.includes(`Delivery tool: \`${BRIEF_SOURCE}\``));
    assert.ok(override.includes(`Target repo: \`${realWorktree}\``));
    assert.ok(override.includes(`Delivery config: \`${realConfig}\``));
    assert.ok(override.includes(`Evidence root: \`${realProject}\``));
    assert.ok(override.includes(`Issue slug: \`demo\``));
    const verdict = join(realProject, ".rope", "issues", "demo", `verdict-${head}.md`);
    assert.ok(
      override.includes(
        `Merge evidence: write the final independent verdict directly to \`${verdict}\` for candidate \`${head}\`.`,
      ),
    );

    const partial = runBrief(fixture, args.slice(0, -2));
    assert.equal(partial.status, 1, partial.output);
    assert.match(partial.output, /--tool, --repo, --config, and --evidence-root must be passed together/);
  } finally {
    fixture.cleanup();
  }
});

test("prepare-worktree-brief rejects invalid role, missing input, and empty issue", () => {
  const fixture = makeFixture();
  try {
    const invalidRole = runBrief(fixture, [fixture.worktree, "coordinator", fixture.issueFile]);
    assert.equal(invalidRole.status, 1, invalidRole.output);
    assert.match(invalidRole.output, /role must be one of executor, verifier, orchestrator/);

    const missingIssue = runBrief(fixture, [
      fixture.worktree,
      "executor",
      join(fixture.project, "does-not-exist.md"),
    ]);
    assert.equal(missingIssue.status, 1, missingIssue.output);
    assert.match(missingIssue.output, /cannot read issue file/);

    const emptyIssue = join(fixture.project, "empty.md");
    write(emptyIssue, " \n");
    const empty = runBrief(fixture, [fixture.worktree, "verifier", emptyIssue]);
    assert.equal(empty.status, 1, empty.output);
    assert.match(empty.output, /issue file is empty/);
  } finally {
    fixture.cleanup();
  }
});

test("prepare-worktree-brief source stays generic and repository-agnostic", () => {
  const source = readFileSync(BRIEF_SOURCE, "utf8");
  for (const needle of ["pi-extensions", "role-rope", "/Users/", "magpie"]) {
    assert.ok(!source.includes(needle), `prepare-worktree-brief.mjs must not contain ${needle}`);
  }
  assert.doesNotMatch(source, /\borca\b/i);
  assert.doesNotMatch(source, /\bpi\b/);
});
