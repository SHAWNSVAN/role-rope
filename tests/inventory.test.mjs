import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const INVENTORY = fileURLToPath(new URL("../skills/rope-go/scripts/inventory.mjs", import.meta.url));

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

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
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

function runInventoryJson(repo, extraArgs = []) {
  const result = runInventory(repo, [...extraArgs, "--json"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

function writeNested(root, rel, content) {
  const dest = join(root, rel);
  mkdirSync(join(dest, ".."), { recursive: true });
  writeFileSync(dest, content);
  return dest;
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

test("inventory closeout summary reports reusable evidence, waivers, repeat failures, and cleanup preview read-only", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-closeout-summary-")));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, ["init", "--bare", "-q", origin]);
  git(root, ["init", "-q", "-b", "main", repo]);
  git(repo, ["remote", "add", "origin", origin]);
  commitFile(repo, "base.txt", "base\n", "base");
  git(repo, ["push", "-qu", "origin", "main"]);

  writeNested(repo, "tests/guard.test.mjs", "import test from 'node:test';\n");
  writeNested(repo, ".rope/issues/demo/prd.md", "# PRD\n");
  writeNested(repo, ".rope/issues/demo/tasks.md", "# Tasks\n");
  writeNested(repo, ".rope/issues/demo/e2e.md", "# E2E\n");
  writeNested(repo, ".rope/issues/demo/verify.md", "# Verify\n");
  writeNested(repo, ".rope/issues/demo/task-review.md", "# Review\n");
  writeNested(repo, ".rope/issues/demo/dispatch.json", "{\n  \"issue\": \"demo\"\n}\n");
  writeNested(
    repo,
    ".rope/issues/demo/approval-merge.json",
    "{\n  \"action\": \"merge\",\n  \"approvedBy\": \"owner\"\n}\n",
  );
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "issue artifacts"]);
  const currentSha = git(repo, ["rev-parse", "HEAD"]);
  const staleSha = "a".repeat(40);

  writeNested(
    repo,
    ".rope/issues/demo/waivers.json",
    JSON.stringify(
      [
        { checkId: "G3", reason: "fixture flake", candidateSha: currentSha, waivedAt: "2026-01-01T00:00:00Z" },
        { checkId: "H1", reason: "stale candidate", candidateSha: staleSha, waivedAt: "2026-01-01T00:00:00Z" },
      ],
      null,
      2,
    ) + "\n",
  );
  writeNested(
    repo,
    ".rope/issues/demo/check-cache.json",
    JSON.stringify(
      {
        schemaVersion: 1,
        checkId: "G5",
        result: "PASS",
        candidateSha: currentSha,
        fingerprint: {
          candidateSha: currentSha,
          checkCommand: "npm test",
          execution: { mode: "candidate-worktree", directory: repo },
          config: {},
          checkScripts: [],
          checkScriptFiles: {},
          worktreeState: {},
          environment: "env",
          toolchain: [],
        },
      },
      null,
      2,
    ) + "\n",
  );
  writeNested(
    repo,
    `.rope/issues/demo/verdict-${currentSha}.md`,
    [
      `Candidate-SHA: ${currentSha}`,
      `Manifest-SHA256: ${"c".repeat(64)}`,
      "Verifier-Handle: verifier-a",
      "",
      "VERDICT: PASS -- recorded evidence",
      "",
    ].join("\n"),
  );
  writeNested(
    repo,
    ".rope/issues/demo/repeated-failures.json",
    JSON.stringify(
      [
        {
          signature: "cmd A exit 1",
          occurrence: "1",
          evidence: "logs/a-first.log",
          disposition: "recorded",
          validation: "recorded first occurrence",
        },
        {
          signature: "cmd A exit 1",
          occurrence: "2",
          evidence: "logs/a-second.log",
          same_class_basis: "same failing assertion line 12",
          disposition: "check-ticket:tests/guard.test.mjs",
          validation: "node --test tests/guard.test.mjs",
        },
        {
          signature: "cmd B exit 2",
          occurrence: "1",
          evidence: "logs/b.log",
          disposition: "recorded",
          validation: "different class starts a new first occurrence",
        },
        {
          signature: "none recorded",
          occurrence: "no-repeat",
          evidence: "logs/scan.log",
          disposition: "recorded",
          validation: "no recorded signature matched",
        },
        {
          signature: "cmd C exit 3",
          occurrence: "2",
          evidence: "logs/c-second.log",
          same_class_basis: "same external timeout",
          disposition: "unchanged:external transient with no repository check",
          validation: "monitored logs; no runnable check applies",
        },
        {
          signature: "unseen second signature",
          occurrence: "2",
          evidence: "logs/d-second.log",
          same_class_basis: "reviewer recorded the class comparison",
          disposition: "check:node --test tests/guard.test.mjs",
          validation: "guard test runs in the quick tier",
        },
      ],
      null,
      2,
    ) + "\n",
  );
  git(repo, ["add", ".rope"]);
  git(repo, ["commit", "-qm", "closeout artifacts"]);

  const wtMerged = join(root, "wt-merged");
  git(repo, ["branch", "--track", "feature-merged", "origin/main"]);
  git(repo, ["worktree", "add", "-q", wtMerged, "feature-merged"]);

  const before = snapshotRepo(repo);
  const waiversBefore = readFileSync(join(repo, ".rope/issues/demo/waivers.json"), "utf8");
  const approvalBefore = readFileSync(join(repo, ".rope/issues/demo/approval-merge.json"), "utf8");
  const result = runInventoryJson(repo, ["--issue", "demo", "--candidate-sha", currentSha]);
  const after = snapshotRepo(repo);
  assert.deepEqual(after, before, "closeout summary must not mutate refs, worktrees, or HEAD");
  assert.equal(readFileSync(join(repo, ".rope/issues/demo/waivers.json"), "utf8"), waiversBefore);
  assert.equal(readFileSync(join(repo, ".rope/issues/demo/approval-merge.json"), "utf8"), approvalBefore);
  assert.ok(existsSync(wtMerged), "cleanup preview must not remove worktrees");

  assert.equal(result.readOnly, true);
  assert.equal(result.status, "ok");
  assert.ok(result.cleanupPreview.actions.some((action) => action.path === wtMerged));
  assert.equal(result.cleanupPreview.mode, "preview-only");
  assert.equal(result.cleanupPreview.deletes, false);
  assert.equal(result.cleanupPreview.requiresConfirmation, true);

  const closeout = result.closeout;
  assert.equal(closeout.issue, "demo");
  assert.equal(closeout.readOnly, true);
  assert.equal(closeout.deletes, false);
  assert.equal(closeout.status, "ok");
  assert.equal(closeout.nextStep, null);
  assert.deepEqual(closeout.diagnostics, []);
  assert.deepEqual(closeout.candidateSha, currentSha);

  const pointerPaths = closeout.evidence.pointers.map((pointer) => pointer.path);
  for (const rel of [
    ".rope/issues/demo/prd.md",
    ".rope/issues/demo/tasks.md",
    ".rope/issues/demo/e2e.md",
    ".rope/issues/demo/verify.md",
    ".rope/issues/demo/task-review.md",
    ".rope/issues/demo/dispatch.json",
    ".rope/issues/demo/approval-merge.json",
    ".rope/issues/demo/waivers.json",
    ".rope/issues/demo/check-cache.json",
    `.rope/issues/demo/verdict-${currentSha}.md`,
    ".rope/issues/demo/repeated-failures.json",
  ]) {
    assert.ok(pointerPaths.includes(rel), `missing evidence pointer ${rel}`);
  }
  assert.equal(
    closeout.evidence.pointers.find((pointer) => pointer.path === ".rope/issues/demo/verify.md").kind,
    "report",
  );

  assert.equal(closeout.waivers.present, true);
  assert.equal(closeout.waivers.source, ".rope/issues/demo/waivers.json");
  assert.equal(closeout.waivers.records.length, 2);
  assert.equal(closeout.waivers.records[0].checkId, "G3");
  assert.equal(closeout.waivers.records[0].reason, "fixture flake");
  assert.equal(closeout.waivers.records[0].candidateSha, currentSha);
  assert.equal(closeout.waivers.records[0].candidateMatches, true);
  assert.equal(closeout.waivers.records[1].checkId, "H1");
  assert.equal(closeout.waivers.records[1].candidateMatches, false);

  assert.equal(closeout.checkCache.present, true);
  assert.equal(closeout.checkCache.result, "PASS");
  assert.equal(closeout.checkCache.candidateSha, currentSha);
  assert.equal(closeout.checkCache.candidateMatches, true);
  assert.equal(closeout.checkCache.source, ".rope/issues/demo/check-cache.json");

  assert.equal(closeout.verdicts.length, 1);
  assert.equal(closeout.verdicts[0].candidateSha, currentSha);
  assert.equal(closeout.verdicts[0].verdict, "PASS");
  assert.equal(closeout.verdicts[0].verifierHandle, "verifier-a");
  assert.equal(closeout.verdicts[0].candidateMatches, true);
  assert.equal(closeout.verdicts[0].headerPresent, true);
  assert.equal(closeout.verdicts[0].bindingSource, "header");
  assert.equal(closeout.verdicts[0].valid, true);
  assert.equal(closeout.verdicts[0].digestMatches, null);

  const failures = closeout.repeatedFailures.records;
  assert.equal(closeout.repeatedFailures.source, ".rope/issues/demo/repeated-failures.json");
  assert.equal(failures.length, 6);
  assert.deepEqual(failures.map((record) => record.occurrence), ["1", "2", "1", "no-repeat", "2", "2"]);
  assert.equal(failures[1].disposition, "check-ticket:tests/guard.test.mjs");
  assert.equal(failures[4].disposition, "unchanged:external transient with no repository check");
  assert.equal(failures[5].signature, "unseen second signature");
  assert.ok(!("same_class" in failures[5]), "script must list fields without inferring semantic sameness");
  assert.ok(failures.every((record) => record.valid === true));

  assert.ok(closeout.manualJudgment.some((item) => /same-class/i.test(item)));
  assert.ok(closeout.manualJudgment.some((item) => /waiver/i.test(item)));
  assert.ok(closeout.manualJudgment.some((item) => /cleanup/i.test(item)));
});

test("inventory closeout summary reports headerless digest-bound controlled verdicts as valid", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-closeout-headerless-")));
  const repo = join(root, "repo");
  git(root, ["init", "-q", "-b", "main", repo]);
  commitFile(repo, "base.txt", "base\n", "base");
  const currentSha = git(repo, ["rev-parse", "HEAD"]);
  writeNested(repo, ".rope/issues/demo/prd.md", "# PRD\n");

  const raw = Buffer.from("# 验收结论\n\n验收通过\n全部验收项通过\n", "utf8");
  const verdictPath = `.rope/issues/demo/verdict-${currentSha}.md`;
  const writeDispatch = (digest) =>
    writeNested(
      repo,
      ".rope/issues/demo/dispatch.json",
      JSON.stringify(
        {
          issue: "demo",
          candidateSha: currentSha,
          manifestSha256: "c".repeat(64),
          handles: { executor: "exec-a", verifier: "verifier-a", orchestrator: "orch-a" },
          verdictSha256: digest,
        },
        null,
        2,
      ) + "\n",
    );
  writeNested(repo, verdictPath, raw);
  writeDispatch(sha256(raw));

  const result = runInventoryJson(repo, ["--issue", "demo", "--candidate-sha", currentSha]);
  assert.equal(result.readOnly, true);
  assert.equal(result.closeout.status, "ok");
  assert.deepEqual(result.closeout.diagnostics, []);
  const verdict = result.closeout.verdicts[0];
  assert.equal(verdict.headerPresent, false);
  assert.equal(verdict.bindingSource, "dispatch-verdictSha256");
  assert.equal(verdict.digestMatches, true);
  assert.equal(verdict.candidateSha, currentSha);
  assert.equal(verdict.candidateMatches, true);
  assert.equal(verdict.verifierHandle, "verifier-a");
  assert.equal(verdict.verdict, "PASS");
  assert.equal(verdict.valid, true);
  assert.ok(!result.closeout.diagnostics.some((item) => item.code === "verdict-unparseable"));

  const quoted = Buffer.from("```\n验收通过\n```\n", "utf8");
  writeNested(repo, verdictPath, quoted);
  writeDispatch(sha256(quoted));
  const rejected = runInventoryJson(repo, ["--issue", "demo", "--candidate-sha", currentSha]);
  assert.equal(rejected.closeout.diagnostics.some((item) => item.code === "verdict-unparseable"), true);
  assert.equal(rejected.closeout.verdicts[0].valid, false);
  assert.equal(rejected.closeout.verdicts[0].verdict, null);

  rmSync(root, { recursive: true, force: true });
});

test("inventory closeout summary diagnoses digest mismatch and conflicting headers without blocking authorization", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-closeout-verdict-diag-")));
  const repo = join(root, "repo");
  git(root, ["init", "-q", "-b", "main", repo]);
  commitFile(repo, "base.txt", "base\n", "base");
  const currentSha = git(repo, ["rev-parse", "HEAD"]);
  writeNested(repo, ".rope/issues/demo/prd.md", "# PRD\n");
  writeNested(repo, ".rope/issues/demo/approval-merge.json", "{\n  \"action\": \"merge\"\n}\n");
  const approvalBefore = readFileSync(join(repo, ".rope/issues/demo/approval-merge.json"), "utf8");
  const before = snapshotRepo(repo);

  writeNested(repo, `.rope/issues/demo/verdict-${currentSha}.md`, "验收通过\n");
  writeNested(
    repo,
    ".rope/issues/demo/dispatch.json",
    JSON.stringify(
      {
        issue: "demo",
        candidateSha: currentSha,
        manifestSha256: "c".repeat(64),
        handles: { executor: "exec-a", verifier: "verifier-a" },
        verdictSha256: "f".repeat(64),
      },
      null,
      2,
    ) + "\n",
  );
  const mismatch = runInventoryJson(repo, ["--issue", "demo", "--candidate-sha", currentSha]);
  assert.equal(mismatch.status, "indeterminate");
  assert.ok(mismatch.closeout.diagnostics.some((item) => item.code === "verdict-digest-mismatch"));
  assert.equal(mismatch.closeout.verdicts[0].digestMatches, false);
  assert.equal(mismatch.closeout.verdicts[0].bindingSource, null);
  assert.equal(mismatch.closeout.verdicts[0].valid, false);
  assert.ok(!mismatch.closeout.diagnostics.some((item) => item.code === "verdict-unparseable"));

  writeNested(
    repo,
    ".rope/issues/demo/dispatch.json",
    JSON.stringify({ issue: "demo" }, null, 2) + "\n",
  );
  writeNested(
    repo,
    `.rope/issues/demo/verdict-${currentSha}.md`,
    [
      `Candidate-SHA: ${currentSha}`,
      `Candidate-SHA: ${"b".repeat(40)}`,
      `Manifest-SHA256: ${"c".repeat(64)}`,
      "Verifier-Handle: verifier-a",
      "",
      "VERDICT: PASS",
      "",
    ].join("\n"),
  );
  const conflict = runInventoryJson(repo, ["--issue", "demo", "--candidate-sha", currentSha]);
  assert.ok(conflict.closeout.diagnostics.some((item) => item.code === "verdict-header-conflict"));
  const conflicted = conflict.closeout.verdicts[0];
  assert.deepEqual(conflicted.headerConflicts, ["Candidate-SHA"]);
  assert.equal(conflicted.bindingSource, null);
  assert.equal(conflicted.valid, false);
  assert.equal(conflict.status, "indeterminate");
  assert.equal(conflict.readOnly, true);
  assert.deepEqual(snapshotRepo(repo), before);
  assert.equal(readFileSync(join(repo, ".rope/issues/demo/approval-merge.json"), "utf8"), approvalBefore);

  rmSync(root, { recursive: true, force: true });
});

test("inventory closeout summary preserves invalid-input diagnostics and nextStep without blocking authorization", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rope-closeout-invalid-")));
  const repo = join(root, "repo");
  git(root, ["init", "-q", "-b", "main", repo]);
  commitFile(repo, "base.txt", "base\n", "base");
  writeNested(repo, "tests/guard.test.mjs", "import test from 'node:test';\n");
  writeNested(repo, ".rope/issues/demo/prd.md", "# PRD\n");
  writeNested(repo, ".rope/issues/demo/approval.json", "{\n  \"action\": \"merge\",\n  \"approvedBy\": \"owner\"\n}\n");
  writeNested(repo, ".rope/issues/demo/waivers.json", "{not valid json\n");
  writeNested(repo, ".rope/issues/demo/check-cache.json", JSON.stringify({ schemaVersion: 2, checkId: "G5" }));
  writeNested(
    repo,
    ".rope/issues/demo/repeated-failures.json",
    JSON.stringify([
      {
        signature: "cmd A exit 1",
        occurrence: "2",
        evidence: "logs/a-second.log",
        disposition: "recorded",
        validation: "",
      },
      {
        signature: "cmd B exit 2",
        occurrence: "2",
        evidence: "logs/b-second.log",
        same_class_basis: "same failing line",
        disposition: "check-ticket:tests/missing.test.mjs",
        validation: "node --test tests/missing.test.mjs",
      },
    ]),
  );
  const approvalBefore = readFileSync(join(repo, ".rope/issues/demo/approval.json"), "utf8");
  const waiversBefore = readFileSync(join(repo, ".rope/issues/demo/waivers.json"), "utf8");
  const before = snapshotRepo(repo);

  const result = runInventoryJson(repo, ["--issue", "demo"]);
  assert.deepEqual(snapshotRepo(repo), before);
  assert.equal(readFileSync(join(repo, ".rope/issues/demo/approval.json"), "utf8"), approvalBefore);
  assert.equal(readFileSync(join(repo, ".rope/issues/demo/waivers.json"), "utf8"), waiversBefore);

  assert.equal(result.readOnly, true);
  assert.equal(result.status, "indeterminate");
  assert.ok(result.nextStep);
  assert.equal(result.cleanupPreview.mode, "preview-only");
  assert.equal(result.cleanupPreview.deletes, false);
  const codes = new Set(result.diagnostics.map((item) => item.code));
  for (const code of [
    "waivers-invalid",
    "check-cache-invalid",
    "repeated-failure-missing-field",
    "repeated-failure-second-not-runnable",
    "repeated-failure-check-ticket-missing",
  ]) {
    assert.ok(codes.has(code), `missing diagnostic ${code}`);
  }
  const closeout = result.closeout;
  assert.equal(closeout.status, "indeterminate");
  assert.ok(closeout.nextStep);
  assert.equal(closeout.waivers.status, "invalid");
  assert.equal(closeout.checkCache.status, "invalid");
  assert.equal(closeout.repeatedFailures.records.length, 2);
  assert.ok(closeout.evidence.pointers.some((pointer) => pointer.path === ".rope/issues/demo/approval.json"));

  const missingIssue = runInventoryJson(repo, ["--issue", "missing-slug"]);
  assert.equal(missingIssue.status, "indeterminate");
  assert.ok(missingIssue.diagnostics.some((item) => item.code === "issue-dir-missing"));
  assert.ok(missingIssue.nextStep);
  assert.ok(missingIssue.closeout.nextStep);

  const invalidRepo = runInventory(join(root, "missing-repo"), ["--issue", "demo", "--json"]);
  assert.equal(invalidRepo.status, 0, invalidRepo.stderr || invalidRepo.stdout);
  assert.equal(invalidRepo.stderr, "");
  const invalidRepoData = JSON.parse(invalidRepo.stdout);
  assert.equal(invalidRepoData.readOnly, true);
  assert.equal(invalidRepoData.diagnostics[0].code, "repo-path-invalid");
  assert.ok(invalidRepoData.nextStep);
  assert.ok(invalidRepoData.closeout.nextStep);
  assert.ok(Array.isArray(invalidRepoData.closeout.manualJudgment));

  rmSync(root, { recursive: true, force: true });
});
