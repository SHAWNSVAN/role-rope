import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLOSEOUT = join(ROOT, "skills", "rope-clear", "references", "closeout-and-pruning.md");

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Closeout Test",
  GIT_AUTHOR_EMAIL: "closeout@example.test",
  GIT_COMMITTER_NAME: "Closeout Test",
  GIT_COMMITTER_EMAIL: "closeout@example.test",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function read(rel) {
  return readFileSync(join(ROOT, rel), "utf8");
}

test("closeout reference exposes first, second, ordinary, evidence, waiver, and cleanup contracts", () => {
  const body = readFileSync(CLOSEOUT, "utf8");
  for (const pattern of [
    /First occurrence/i,
    /Second occurrence/i,
    /No repeat failure/i,
    /failure signature/i,
    /evidence/i,
    /same class/i,
    /scripts?[\s\S]{0,140}never[\s\S]{0,100}(infer|guess)/i,
    /never infer semantic sameness/i,
    /runnable check/i,
    /manual judgment/i,
    /repeated-failures\.json/,
    /check ticket\/check/i,
    /remains unchanged/i,
    /Reuse recorded evidence/i,
    /waivers\.json/,
    /check-cache\.json/,
    /do not re-run/i,
    /verdictSha256/,
    /headerless/i,
    /Prose superseded by checks/i,
    /replacement check/i,
    /duplicate active re-check instruction/i,
    /node skills\/rope-go\/scripts\/inventory\.mjs --repo <path> --json/,
    /inventory\.mjs --repo <path> --issue <slug>/i,
    /never deletes/i,
    /Missing or unresolvable upstream is never a cleanup\s+candidate/i,
    /raw diagnostics/i,
    /nextStep/,
    /continue the normal flow/i,
  ]) {
    assert.match(body, pattern);
  }
  assert.doesNotMatch(body, /ADR[ \t]+\d+/);
  assert.ok(!body.includes("/Users/"), "closeout reference must stay distribution-safe");
});

test("finish, clear, and go docs wire the shared closeout contract and report all failure paths", () => {
  const finish = read("skills/rope-finish/SKILL.md");
  const checklist = read("skills/rope-finish/references/finish-checklist.md");
  const verify = read("skills/rope-finish/references/verify-rules.md");
  const clear = read("skills/rope-clear/SKILL.md");
  const currentDocs = read("skills/rope-clear/references/current-docs.md");
  const rules = read("skills/rope-go/references/execution-rules.md");

  for (const [label, body] of [
    ["rope-finish", finish],
    ["rope-clear", clear],
    ["current-docs", currentDocs],
  ]) {
    assert.match(body, /closeout-and-pruning\.md/, `${label} must link the shared closeout reference`);
  }
  assert.match(checklist, /closeout-and-pruning\.md/);
  assert.match(finish, /cleanup-preview-read-only/);
  assert.match(clear, /cleanup-preview-read-only/);
  assert.match(finish, /repeated-failures/);
  assert.match(checklist, /Evidence reused:/);
  assert.match(checklist, /Waivers:/);
  assert.match(checklist, /Repeat failures:/);
  assert.match(checklist, /Cleanup preview:/);
  assert.match(checklist, /repeated-failure/i);
  assert.match(verify, /Evidence, waivers, repeat failures/);
  assert.match(rules, /closeout-and-pruning\.md#repeated-failures/);
  assert.match(rules, /nextStep/);
  assert.match(rules, /--issue/);
  assert.match(finish, /closeout summary/i);
  assert.match(checklist, /closeout summary/i);
  assert.match(clear, /closeout summary/i);
  assert.match(checklist, /manual judgment/i);
});

test("pruned duplicate prose is replaced by canonical pointers while smoke keeps core structure checks", () => {
  const finish = read("skills/rope-finish/SKILL.md");
  const checklist = read("skills/rope-finish/references/finish-checklist.md");
  const verify = read("skills/rope-finish/references/verify-rules.md");
  const smoke = read("tests/smoke.test.mjs");

  assert.match(checklist, /current-docs\.md#maintain-one-owner/);
  assert.ok(!checklist.includes("- Stable term -> `.rope/GLOSSARY.md`"), "duplicate routing list must be removed");
  assert.ok(!finish.includes("- update `.rope/specs/` for implementation contracts"), "duplicate routing list must be removed");
  assert.ok(!finish.includes("Do not re-run green E2E items"), "duplicate re-check instruction must be replaced by the shared pointer");
  assert.ok(!checklist.includes("finish does not re-run validation that go/verify"), "duplicate re-check instruction must be replaced by the shared pointer");
  assert.ok(!verify.includes("never\nre-run"), "duplicate re-check instruction must be replaced by the shared pointer");
  assert.match(smoke, /every relative reference inside a skill resolves from its installed directory/);
  assert.match(smoke, /skill text stays self-contained and has no dangling ADR numbers/);
});

test("documented inventory command previews cleanup and preserves failure diagnostics without mutation", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-closeout-")));
  try {
    const origin = join(root, "origin.git");
    const repo = join(root, "repo");
    git(root, ["init", "-q", "--bare", origin]);
    git(root, ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "base.txt"), "base\n");
    git(repo, ["add", "base.txt"]);
    git(repo, ["commit", "-qm", "base"]);
    git(repo, ["remote", "add", "origin", origin]);
    git(repo, ["push", "-qu", "origin", "main"]);

    const wtMerged = join(root, "wt-merged");
    const wtLocal = join(root, "wt-local");
    git(repo, ["branch", "--track", "feature-merged", "origin/main"]);
    git(repo, ["worktree", "add", "-q", wtMerged, "feature-merged"]);
    git(repo, ["worktree", "add", "-q", "-b", "local-only", wtLocal, "main"]);

    const beforeRefs = git(repo, ["show-ref"]);
    const beforeWorktrees = git(repo, ["worktree", "list", "--porcelain"]);
    const run = spawnSync("node", ["skills/rope-go/scripts/inventory.mjs", "--repo", repo, "--json"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.equal(run.stderr, "");
    const data = JSON.parse(run.stdout);
    assert.equal(data.status, "ok");
    assert.equal(data.cleanupPreview.mode, "preview-only");
    assert.equal(data.cleanupPreview.deletes, false);
    assert.equal(data.cleanupPreview.requiresConfirmation, true);

    const merged = data.worktrees.find((entry) => entry.branch === "feature-merged");
    const local = data.worktrees.find((entry) => entry.branch === "local-only");
    assert.equal(merged.disposition, "candidate");
    assert.equal(local.disposition, "keep");
    assert.ok(local.reasons.includes("no-upstream"));
    assert.ok(!data.cleanupPreview.actions.some((action) => action.path === local.path));
    assert.ok(existsSync(wtMerged));
    assert.ok(existsSync(wtLocal));
    assert.equal(git(repo, ["show-ref"]), beforeRefs);
    assert.equal(git(repo, ["worktree", "list", "--porcelain"]), beforeWorktrees);

    const nonGit = join(root, "not-git");
    mkdirSync(nonGit);
    const failure = spawnSync("node", ["skills/rope-go/scripts/inventory.mjs", "--repo", nonGit, "--json"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(failure.status, 0, "inventory failure must not break normal flow");
    const failed = JSON.parse(failure.stdout);
    assert.equal(failed.status, "indeterminate");
    assert.equal(failed.readOnly, true);
    assert.equal(failed.diagnostics[0].code, "not-a-git-repository");
    assert.ok(failed.diagnostics[0].message.length > 0);
    assert.ok(failed.nextStep);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
