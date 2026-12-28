import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INVENTORY = new URL("../skills/rope-go/scripts/inventory.mjs", import.meta.url).pathname;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Inventory Test",
  GIT_AUTHOR_EMAIL: "inventory@example.test",
  GIT_COMMITTER_NAME: "Inventory Test",
  GIT_COMMITTER_EMAIL: "inventory@example.test",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function write(cwd, name, content) {
  writeFileSync(join(cwd, name), content);
}

function commitFile(cwd, name, content, message) {
  write(cwd, name, content);
  git(cwd, ["add", name]);
  git(cwd, ["commit", "-qm", message]);
}

function runInventory(repo, extraArgs = []) {
  const result = spawnSync(process.execPath, [INVENTORY, "--repo", repo, ...extraArgs], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function runInventoryJson(repo) {
  const result = runInventory(repo, ["--json"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

function snapshotRepo(repo) {
  return {
    refs: git(repo, ["show-ref"]),
    worktrees: git(repo, ["worktree", "list", "--porcelain"]),
    head: git(repo, ["rev-parse", "HEAD"]),
  };
}

function worktreeFor(result, path) {
  const entry = result.worktrees.find((item) => item.path === path);
  assert.ok(entry, `missing worktree entry for ${path}`);
  return entry;
}

function branchFor(result, name) {
  const entry = result.branches.find((item) => item.name === name);
  assert.ok(entry, `missing branch entry for ${name}`);
  return entry;
}

function actionTargets(result) {
  return result.cleanupPreview.actions.map((action) => action.target);
}

test("inventory distinguishes state classes without mutating refs or worktrees", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-inventory-")));
  const origin = join(root, "origin.git");
  const main = join(root, "main");

  git(root, ["init", "--bare", "-q", origin]);
  git(root, ["init", "-q", "-b", "main", main]);
  git(main, ["remote", "add", "origin", origin]);
  commitFile(main, "shared.txt", "base\n", "base");
  git(main, ["push", "-qu", "origin", "main"]);

  // clean merged: committed, pushed to upstream, merged into main, clean worktree
  const wtClean = join(root, "wt-clean-merged");
  git(main, ["worktree", "add", "-q", "-b", "feature-clean", wtClean, "main"]);
  commitFile(wtClean, "feature.txt", "feature\n", "feature");
  git(wtClean, ["push", "-qu", "origin", "feature-clean"]);
  git(main, ["merge", "-q", "--no-ff", "feature-clean", "-m", "merge feature-clean"]);
  git(main, ["push", "-q", "origin", "main"]);

  // dirty: merged into a resolved upstream but worktree has local changes
  const wtDirty = join(root, "wt-dirty");
  git(main, ["worktree", "add", "-q", "-b", "feature-dirty", wtDirty, "main"]);
  commitFile(wtDirty, "dirty-committed.txt", "committed\n", "dirty branch commit");
  git(wtDirty, ["push", "-qu", "origin", "feature-dirty"]);
  write(wtDirty, "dirty-local.txt", "local change\n");

  // detached-only unique commit: no branch, no upstream, not in base
  const wtDetached = join(root, "wt-detached");
  git(main, ["worktree", "add", "-q", "--detach", wtDetached, "main"]);
  commitFile(wtDetached, "detached.txt", "detached\n", "detached unique");

  // absent upstream: clean and merged into base, but no upstream must not be deletable
  const wtNoUpstream = join(root, "wt-local");
  git(main, ["worktree", "add", "-q", "-b", "local-only", wtNoUpstream, "main"]);

  // diverged: local commit and a different upstream commit
  const wtDiverged = join(root, "wt-diverged");
  git(main, ["worktree", "add", "-q", "-b", "feature-diverged", wtDiverged, "main"]);
  commitFile(wtDiverged, "diverged-local.txt", "local\n", "diverged local");
  git(wtDiverged, ["push", "-qu", "origin", "feature-diverged"]);
  const divergedBase = git(wtDiverged, ["rev-parse", "HEAD"]);
  const helper = join(root, "helper");
  git(main, ["worktree", "add", "-q", "--detach", helper, divergedBase]);
  commitFile(helper, "diverged-remote.txt", "remote\n", "diverged remote");
  const remoteSha = git(helper, ["rev-parse", "HEAD"]);
  git(helper, ["push", "-q", "origin", `${remoteSha}:refs/heads/feature-diverged`]);
  git(main, ["worktree", "remove", helper]);
  commitFile(wtDiverged, "diverged-local-2.txt", "local2\n", "diverged local second");

  // indeterminate: missing worktree directory and configured-but-unresolvable upstream
  const wtMissing = join(root, "wt-missing");
  git(main, ["worktree", "add", "-q", "-b", "feature-missing", wtMissing, "main"]);
  rmSync(wtMissing, { recursive: true, force: true });

  const wtStale = join(root, "wt-stale");
  git(main, ["worktree", "add", "-q", "-b", "feature-stale", wtStale, "main"]);
  git(main, ["config", "branch.feature-stale.remote", "origin"]);
  git(main, ["config", "branch.feature-stale.merge", "refs/heads/stale-gone"]);

  assert.ok(existsSync(wtClean));
  const before = snapshotRepo(main);

  const result = runInventoryJson(main);

  const after = snapshotRepo(main);
  assert.deepEqual(after, before, "inventory must not change refs or worktree list");
  assert.ok(existsSync(wtClean), "preview must not remove clean candidate worktree");

  assert.equal(result.schemaVersion, 1);
  assert.equal(result.command, "inventory");
  assert.equal(result.readOnly, true);
  assert.equal(result.repo, main);
  assert.equal(result.status, "indeterminate");
  assert.equal(result.cleanupPreview.mode, "preview-only");
  assert.equal(result.cleanupPreview.deletes, false);
  assert.equal(result.cleanupPreview.requiresConfirmation, true);

  const clean = worktreeFor(result, wtClean);
  assert.equal(clean.cleanliness, "clean");
  assert.equal(clean.upstream.configured, true);
  assert.equal(clean.upstream.resolved, true);
  assert.equal(clean.commits.relation, "merged");
  assert.equal(clean.commits.ahead, 0);
  assert.equal(clean.disposition, "candidate");
  assert.equal(branchFor(result, "feature-clean").disposition, "candidate");

  const dirty = worktreeFor(result, wtDirty);
  assert.equal(dirty.cleanliness, "dirty");
  assert.ok(dirty.dirtyCount >= 1);
  assert.equal(dirty.upstream.resolved, true);
  assert.equal(dirty.commits.relation, "merged");
  assert.equal(dirty.disposition, "keep");
  assert.ok(dirty.reasons.includes("dirty"));

  const detached = worktreeFor(result, wtDetached);
  assert.equal(detached.detached, true);
  assert.equal(detached.branch, null);
  assert.equal(detached.upstream.configured, false);
  assert.equal(detached.commits.relation, "unique");
  assert.equal(detached.commits.ahead, 1);
  assert.equal(detached.disposition, "keep");
  assert.ok(detached.reasons.includes("unique-commits"));
  assert.ok(detached.reasons.includes("no-upstream"));

  const noUpstream = worktreeFor(result, wtNoUpstream);
  assert.equal(noUpstream.cleanliness, "clean");
  assert.equal(noUpstream.upstream.configured, false);
  assert.equal(noUpstream.commits.relation, "merged");
  assert.equal(noUpstream.disposition, "keep");
  assert.ok(noUpstream.reasons.includes("no-upstream"));
  const localBranch = branchFor(result, "local-only");
  assert.equal(localBranch.upstream.configured, false);
  assert.equal(localBranch.disposition, "keep");
  assert.ok(localBranch.reasons.includes("no-upstream"));

  const diverged = worktreeFor(result, wtDiverged);
  assert.equal(diverged.cleanliness, "clean");
  assert.equal(diverged.upstream.resolved, true);
  assert.equal(diverged.commits.relation, "diverged");
  assert.equal(diverged.commits.ahead, 1);
  assert.equal(diverged.commits.behind, 1);
  assert.equal(diverged.disposition, "keep");
  assert.ok(diverged.reasons.includes("diverged"));
  assert.equal(branchFor(result, "feature-diverged").disposition, "keep");

  const missing = worktreeFor(result, wtMissing);
  assert.equal(missing.cleanliness, "unknown");
  assert.equal(missing.disposition, "unknown");
  assert.ok(missing.reasons.includes("cleanliness-unknown"));

  const stale = worktreeFor(result, wtStale);
  assert.equal(stale.upstream.configured, true);
  assert.equal(stale.upstream.resolved, false);
  assert.equal(stale.commits.relation, "unknown");
  assert.equal(stale.disposition, "unknown");
  assert.ok(stale.reasons.includes("upstream-unresolvable"));
  assert.ok(stale.reasons.includes("commit-relation-unknown"));
  assert.equal(branchFor(result, "feature-stale").disposition, "unknown");

  const mainWorktree = worktreeFor(result, main);
  assert.equal(mainWorktree.main, true);
  assert.equal(mainWorktree.disposition, "keep");
  assert.ok(mainWorktree.reasons.includes("main-worktree"));

  const targets = actionTargets(result);
  assert.ok(targets.includes(wtClean));
  assert.ok(targets.includes("refs/heads/feature-clean"));
  for (const forbidden of [wtDirty, wtDetached, wtNoUpstream, wtDiverged, wtMissing, wtStale, main]) {
    assert.ok(!targets.includes(forbidden), `${forbidden} must not be a cleanup candidate`);
  }
  assert.ok(!targets.includes("refs/heads/local-only"));
  assert.ok(!targets.includes("refs/heads/feature-dirty"));
  assert.ok(!targets.includes("refs/heads/feature-diverged"));

  assert.ok(result.diagnostics.some((item) => item.code === "worktree-path-missing"));
  assert.ok(result.diagnostics.some((item) => item.code === "upstream-unresolvable"));
  assert.ok(result.cleanupPreview.kept.some((item) => item.kind === "worktree" && item.target === wtDirty));
  assert.ok(result.cleanupPreview.unknown.some((item) => item.kind === "worktree" && item.target === wtMissing));
  assert.ok(result.nextStep);

  rmSync(root, { recursive: true, force: true });
});

test("inventory reports ok for a clean determinate repository", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-inventory-clean-")));
  const origin = join(root, "origin.git");
  const main = join(root, "main");
  git(root, ["init", "--bare", "-q", origin]);
  git(root, ["init", "-q", "-b", "main", main]);
  git(main, ["remote", "add", "origin", origin]);
  commitFile(main, "base.txt", "base\n", "base");
  git(main, ["push", "-qu", "origin", "main"]);

  const before = snapshotRepo(main);
  const result = runInventoryJson(main);
  assert.deepEqual(snapshotRepo(main), before);
  assert.equal(result.status, "ok");
  assert.equal(result.nextStep, null);
  assert.deepEqual(result.cleanupPreview.actions, []);
  assert.equal(result.cleanupPreview.summary.cleanupCandidates, 0);

  rmSync(root, { recursive: true, force: true });
});

test("inventory reports non-git path as indeterminate without failing", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rope-inventory-nongit-")));
  const result = runInventoryJson(dir);
  assert.equal(result.status, "indeterminate");
  assert.equal(result.readOnly, true);
  assert.deepEqual(result.worktrees, []);
  assert.deepEqual(result.branches, []);
  assert.deepEqual(result.cleanupPreview.actions, []);
  assert.equal(result.diagnostics[0].code, "not-a-git-repository");
  assert.ok(result.nextStep);

  const args = runInventory(dir, ["--bogus"]);
  assert.equal(args.status, 2);
  assert.match(args.stderr, /FAIL ARGS/);

  rmSync(dir, { recursive: true, force: true });
});
