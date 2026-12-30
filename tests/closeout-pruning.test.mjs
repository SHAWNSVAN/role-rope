import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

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
