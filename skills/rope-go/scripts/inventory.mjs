#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";

const SCHEMA_VERSION = 1;

function git(cwd, args) {
  const result = spawnSync("git", ["--no-optional-locks", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
    },
  });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: (result.stdout ?? "").replace(/\r?\n$/, ""),
    stderr: (result.stderr ?? "").trim(),
    error: result.error ? result.error.message : "",
  };
}

function diagnosticText(result) {
  const text = result.stderr || result.error || `git exited ${result.status}`;
  return text.length > 500 ? `${text.slice(0, 500)}...` : text;
}

function parseWorktreeList(text) {
  const entries = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (line === "") {
      if (current) entries.push(current);
      current = null;
      continue;
    }
    const splitAt = line.indexOf(" ");
    const key = splitAt === -1 ? line : line.slice(0, splitAt);
    const value = splitAt === -1 ? "" : line.slice(splitAt + 1);
    if (key === "worktree") {
      if (current) entries.push(current);
      current = {
        path: value,
        head: null,
        branchRef: null,
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
      };
    } else if (current) {
      if (key === "HEAD") current.head = value || null;
      else if (key === "branch") current.branchRef = value || null;
      else if (key === "detached") current.detached = true;
      else if (key === "bare") current.bare = true;
      else if (key === "locked") {
        current.locked = true;
        current.lockReason = value || null;
      } else if (key === "prunable") {
        current.prunable = true;
        current.prunableReason = value || null;
      }
    }
  }
  if (current) entries.push(current);
  return entries;
}

function parseBranches(text) {
  const branches = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const [ref, name, head, upstreamRef, upstreamShort] = line.split("\t");
    branches.push({
      ref,
      name,
      head,
      upstreamRef: upstreamRef || null,
      upstreamShort: upstreamShort || null,
    });
  }
  return branches;
}

function resolveCommit(repo, revision) {
  const result = git(repo, ["rev-parse", "--verify", `${revision}^{commit}`]);
  return result.ok ? result.stdout.trim() : null;
}

function resolveBase(repo) {
  const localCandidates = [
    { ref: "refs/heads/main", short: "main", source: "local-main" },
    { ref: "refs/heads/master", short: "master", source: "local-master" },
  ];
  for (const candidate of localCandidates) {
    const commit = resolveCommit(repo, candidate.ref);
    if (commit) return { ...candidate, commit };
  }
  const originHead = git(repo, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (originHead.ok && originHead.stdout) {
    const ref = originHead.stdout.trim();
    const commit = resolveCommit(repo, ref);
    if (commit) {
      const short = ref.startsWith("refs/remotes/") ? ref.slice("refs/remotes/".length) : ref;
      return { ref, short, source: "origin-head", commit };
    }
  }
  return null;
}

function inspectUpstream(repo, branch) {
  if (!branch || !branch.upstreamRef) {
    return { configured: false, ref: null, short: null, resolved: false };
  }
  const commit = resolveCommit(repo, branch.upstreamRef);
  return {
    configured: true,
    ref: branch.upstreamRef,
    short: branch.upstreamShort || branch.upstreamRef,
    resolved: Boolean(commit),
  };
}

function compareCommits(repo, headCommit, comparisonRef, comparisonCommit) {
  if (!headCommit) {
    return {
      relation: "unknown",
      comparisonRef,
      ahead: null,
      behind: null,
      reason: "head-unresolvable",
    };
  }
  if (!comparisonCommit) {
    return {
      relation: "unknown",
      comparisonRef,
      ahead: null,
      behind: null,
      reason: "comparison-ref-unresolvable",
    };
  }
  const counts = git(repo, ["rev-list", "--left-right", "--count", `${comparisonCommit}...${headCommit}`]);
  if (!counts.ok) {
    return {
      relation: "unknown",
      comparisonRef,
      ahead: null,
      behind: null,
      reason: diagnosticText(counts),
    };
  }
  const match = /^(\d+)\s+(\d+)$/.exec(counts.stdout.trim());
  if (!match) {
    return {
      relation: "unknown",
      comparisonRef,
      ahead: null,
      behind: null,
      reason: `unexpected rev-list output: ${counts.stdout.trim()}`,
    };
  }
  const behind = Number(match[1]);
  const ahead = Number(match[2]);
  let relation = "merged";
  if (ahead > 0) relation = behind > 0 ? "diverged" : "unique";
  return { relation, comparisonRef, ahead, behind, reason: null };
}

function inspectCleanliness(entry) {
  if (entry.bare) {
    return { cleanliness: "not-applicable", dirtyCount: 0, dirtySample: [] };
  }
  if (!existsSync(entry.path) || !statSync(entry.path).isDirectory()) {
    return {
      cleanliness: "unknown",
      dirtyCount: null,
      dirtySample: [],
      diagnostic: {
        code: "worktree-path-missing",
        scope: entry.path,
        message: "worktree path is missing or not a directory",
      },
    };
  }
  const status = git(entry.path, ["status", "--porcelain=v1", "--untracked-files=all"]);
  if (!status.ok) {
    return {
      cleanliness: "unknown",
      dirtyCount: null,
      dirtySample: [],
      diagnostic: {
        code: "git-status-failed",
        scope: entry.path,
        message: diagnosticText(status),
      },
    };
  }
  const lines = status.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  return {
    cleanliness: lines.length === 0 ? "clean" : "dirty",
    dirtyCount: lines.length,
    dirtySample: lines.slice(0, 5),
  };
}

function buildCommitFacts(repo, head, upstream, base) {
  const headCommit = head ? resolveCommit(repo, head) : null;
  if (upstream.configured) {
    const upstreamCommit = upstream.resolved ? resolveCommit(repo, upstream.ref) : null;
    return compareCommits(repo, headCommit, upstream.ref, upstreamCommit);
  }
  if (base) return compareCommits(repo, headCommit, base.ref, base.commit);
  return {
    relation: "unknown",
    comparisonRef: null,
    ahead: null,
    behind: null,
    reason: "no-comparison-ref",
  };
}

function statusReasons({ cleanliness, upstream, commits, blockers }) {
  const reasons = [];
  if (cleanliness === "clean") reasons.push("clean");
  else if (cleanliness === "dirty") reasons.push("dirty");
  else if (cleanliness === "unknown") reasons.push("cleanliness-unknown");
  else if (cleanliness === "not-applicable") reasons.push("no-worktree");
  if (upstream.configured && upstream.resolved) reasons.push("upstream-resolved");
  else if (upstream.configured) reasons.push("upstream-unresolvable");
  else reasons.push("no-upstream");
  if (commits.relation === "merged") reasons.push("merged");
  else if (commits.relation === "unique") reasons.push("unique-commits");
  else if (commits.relation === "diverged") reasons.push("diverged");
  else reasons.push("commit-relation-unknown");
  for (const blocker of blockers) reasons.push(blocker);
  return [...new Set(reasons)];
}

function classifyWorktree(entry, facts) {
  if (entry.bare) {
    return {
      disposition: "keep",
      reasons: ["no-worktree", "bare"],
      diagnostic: null,
    };
  }
  const blockers = [];
  if (facts.isMain) blockers.push("main-worktree");
  if (entry.locked) blockers.push("locked");
  if (entry.prunable) blockers.push("prunable");
  if (facts.cleanliness === "dirty") blockers.push("dirty");
  if (facts.cleanliness === "unknown") blockers.push("cleanliness-unknown");
  if (!facts.upstream.configured) blockers.push("no-upstream");
  else if (!facts.upstream.resolved) blockers.push("upstream-unresolvable");
  if (facts.commits.relation === "unknown") blockers.push("commit-relation-unknown");
  else if (facts.commits.relation === "unique") blockers.push("unique-commits");
  else if (facts.commits.relation === "diverged") blockers.push("diverged");
  const indeterminate =
    facts.cleanliness === "unknown" ||
    facts.commits.relation === "unknown" ||
    (facts.upstream.configured && !facts.upstream.resolved);
  let disposition = "candidate";
  if (indeterminate) disposition = "unknown";
  else if (blockers.length > 0) disposition = "keep";
  return {
    disposition,
    reasons: statusReasons({ ...facts, blockers }),
    diagnostic: facts.diagnostic ?? null,
  };
}

function classifyBranch(branch, facts, checkedOutWorktrees, base) {
  const blockers = [];
  if (!facts.upstream.configured) blockers.push("no-upstream");
  else if (!facts.upstream.resolved) blockers.push("upstream-unresolvable");
  if (facts.commits.relation === "unique") blockers.push("unique-commits");
  else if (facts.commits.relation === "diverged") blockers.push("diverged");
  else if (facts.commits.relation === "unknown") blockers.push("commit-relation-unknown");
  if (base && branch.ref === base.ref) blockers.push("base-branch");
  const checkedOutUnknown = checkedOutWorktrees.some((entry) => entry.disposition === "unknown");
  const checkedOutKept = checkedOutWorktrees.some((entry) => entry.disposition === "keep");
  if (checkedOutUnknown) blockers.push("checked-out-in-unknown");
  else if (checkedOutKept) blockers.push("checked-out");
  const indeterminate =
    facts.commits.relation === "unknown" ||
    (facts.upstream.configured && !facts.upstream.resolved) ||
    checkedOutUnknown;
  let disposition = "candidate";
  if (indeterminate) disposition = "unknown";
  else if (blockers.length > 0) disposition = "keep";
  return {
    disposition,
    reasons: statusReasons({ cleanliness: "not-applicable", ...facts, blockers }).filter(
      (reason) => reason !== "no-worktree",
    ),
  };
}

function emptyResult(repo, diagnostics, nextStep) {
  return {
    schemaVersion: SCHEMA_VERSION,
    command: "inventory",
    readOnly: true,
    repo,
    status: "indeterminate",
    statusReason: "repository-not-inspectable",
    nextStep,
    diagnostics,
    base: null,
    worktrees: [],
    branches: [],
    cleanupPreview: {
      mode: "preview-only",
      deletes: false,
      requiresConfirmation: true,
      actions: [],
      kept: [],
      unknown: [],
      summary: {
        worktrees: 0,
        branches: 0,
        cleanupCandidates: 0,
        kept: 0,
        unknown: 0,
      },
    },
  };
}

function inventory(repo) {
  const diagnostics = [];
  if (!existsSync(repo) || !statSync(repo).isDirectory()) {
    return emptyResult(
      repo,
      [{ code: "repo-path-invalid", scope: repo, message: "repo path does not exist or is not a directory" }],
      "Pass --repo with an absolute path to a readable git repository; no refs or worktrees were changed.",
    );
  }
  const repoPath = realpathSync(repo);
  const repoCheck = git(repoPath, ["rev-parse", "--git-dir"]);
  if (!repoCheck.ok) {
    return emptyResult(
      repoPath,
      [{ code: "not-a-git-repository", scope: repoPath, message: diagnosticText(repoCheck) }],
      "Run the command against a git repository worktree or bare repository; no refs or worktrees were changed.",
    );
  }

  const worktreeList = git(repoPath, ["worktree", "list", "--porcelain"]);
  if (!worktreeList.ok) {
    return emptyResult(
      repoPath,
      [{ code: "git-worktree-list-failed", scope: repoPath, message: diagnosticText(worktreeList) }],
      "Check git repository integrity with `git worktree list --porcelain`; no refs or worktrees were changed.",
    );
  }
  const branchList = git(repoPath, [
    "for-each-ref",
    "--sort=refname",
    "--format=%(refname)%09%(refname:short)%09%(objectname)%09%(upstream)%09%(upstream:short)",
    "refs/heads",
  ]);
  if (!branchList.ok) {
    return emptyResult(
      repoPath,
      [{ code: "git-for-each-ref-failed", scope: repoPath, message: diagnosticText(branchList) }],
      "Check git refs with `git for-each-ref refs/heads`; no refs or worktrees were changed.",
    );
  }

  const base = resolveBase(repoPath);
  const rawBranches = parseBranches(branchList.stdout);
  const branchByRef = new Map(rawBranches.map((branch) => [branch.ref, branch]));
  const rawWorktrees = parseWorktreeList(worktreeList.stdout);

  const worktrees = rawWorktrees.map((entry, index) => {
    const isMain = index === 0;
    const branch = entry.branchRef ? branchByRef.get(entry.branchRef) : null;
    const cleanliness = inspectCleanliness(entry);
    if (cleanliness.diagnostic) diagnostics.push(cleanliness.diagnostic);
    const upstream = inspectUpstream(repoPath, branch);
    if (upstream.configured && !upstream.resolved) {
      diagnostics.push({
        code: "upstream-unresolvable",
        scope: entry.path,
        message: `configured upstream ${upstream.ref} is missing or not a commit`,
      });
    }
    const commits = buildCommitFacts(repoPath, entry.head, upstream, base);
    if (commits.relation === "unknown") {
      diagnostics.push({
        code: "commit-relation-unknown",
        scope: entry.path,
        message: `cannot compare HEAD ${entry.head ?? "(none)"} with ${commits.comparisonRef ?? "(no base ref)"}: ${commits.reason ?? "unknown reason"}`,
      });
    }
    const facts = { isMain, cleanliness: cleanliness.cleanliness, upstream, commits };
    const classification = classifyWorktree(entry, {
      ...facts,
      diagnostic: cleanliness.diagnostic ?? null,
    });
    return {
      path: entry.path,
      head: entry.head,
      branch: branch ? branch.name : null,
      branchRef: entry.branchRef,
      detached: entry.detached,
      bare: entry.bare,
      main: isMain,
      locked: entry.locked,
      lockReason: entry.lockReason,
      prunable: entry.prunable,
      prunableReason: entry.prunableReason,
      cleanliness: cleanliness.cleanliness,
      dirtyCount: cleanliness.dirtyCount,
      dirtySample: cleanliness.dirtySample,
      upstream,
      commits,
      disposition: classification.disposition,
      reasons: classification.reasons,
    };
  });

  const worktreesByBranchRef = new Map();
  for (const entry of worktrees) {
    if (!entry.branchRef) continue;
    const list = worktreesByBranchRef.get(entry.branchRef) ?? [];
    list.push(entry);
    worktreesByBranchRef.set(entry.branchRef, list);
  }

  const branches = rawBranches.map((branch) => {
    const upstream = inspectUpstream(repoPath, branch);
    if (upstream.configured && !upstream.resolved) {
      diagnostics.push({
        code: "upstream-unresolvable",
        scope: branch.ref,
        message: `configured upstream ${upstream.ref} is missing or not a commit`,
      });
    }
    const commits = buildCommitFacts(repoPath, branch.head, upstream, base);
    if (commits.relation === "unknown") {
      diagnostics.push({
        code: "commit-relation-unknown",
        scope: branch.ref,
        message: `cannot compare HEAD ${branch.head ?? "(none)"} with ${commits.comparisonRef ?? "(no base ref)"}: ${commits.reason ?? "unknown reason"}`,
      });
    }
    const checkedOut = worktreesByBranchRef.get(branch.ref) ?? [];
    const classification = classifyBranch(
      branch,
      { upstream, commits },
      checkedOut,
      base,
    );
    return {
      ref: branch.ref,
      name: branch.name,
      head: branch.head,
      checkedOutIn: checkedOut.map((entry) => entry.path),
      upstream,
      commits,
      disposition: classification.disposition,
      reasons: classification.reasons,
    };
  });

  const statusIsIndeterminate =
    diagnostics.length > 0 ||
    worktrees.some((entry) => entry.disposition === "unknown") ||
    branches.some((entry) => entry.disposition === "unknown");

  const actions = [];
  const kept = [];
  const unknown = [];
  for (const entry of worktrees) {
    const target = entry.path;
    if (entry.disposition === "candidate") {
      actions.push({
        kind: "worktree",
        action: "remove-worktree",
        target,
        path: entry.path,
        branch: entry.branch,
        head: entry.head,
        reasons: entry.reasons,
      });
    } else if (entry.disposition === "unknown") {
      unknown.push({
        kind: "worktree",
        target,
        path: entry.path,
        branch: entry.branch,
        reasons: entry.reasons,
      });
    } else {
      kept.push({
        kind: "worktree",
        target,
        path: entry.path,
        branch: entry.branch,
        reasons: entry.reasons,
      });
    }
  }
  for (const entry of branches) {
    const target = entry.ref;
    if (entry.disposition === "candidate") {
      actions.push({
        kind: "branch",
        action: "delete-branch",
        target,
        ref: entry.ref,
        name: entry.name,
        head: entry.head,
        reasons: entry.reasons,
      });
    } else if (entry.disposition === "unknown") {
      unknown.push({
        kind: "branch",
        target,
        ref: entry.ref,
        name: entry.name,
        reasons: entry.reasons,
      });
    } else {
      kept.push({
        kind: "branch",
        target,
        ref: entry.ref,
        name: entry.name,
        reasons: entry.reasons,
      });
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    command: "inventory",
    readOnly: true,
    repo: repoPath,
    status: statusIsIndeterminate ? "indeterminate" : "ok",
    statusReason: statusIsIndeterminate ? "some-state-could-not-be-determined" : null,
    nextStep: statusIsIndeterminate
      ? "Review diagnostics and resolve missing worktrees or upstream refs before treating unknown entries as cleanup candidates; no refs or worktrees were changed."
      : null,
    diagnostics,
    base: base ? { ref: base.ref, short: base.short, source: base.source } : null,
    worktrees,
    branches,
    cleanupPreview: {
      mode: "preview-only",
      deletes: false,
      requiresConfirmation: true,
      actions,
      kept,
      unknown,
      summary: {
        worktrees: worktrees.length,
        branches: branches.length,
        cleanupCandidates: actions.length,
        kept: kept.length,
        unknown: unknown.length,
      },
    },
  };
}

function usage() {
  return [
    "Usage: node skills/rope-go/scripts/inventory.mjs --repo <path> [--json]",
    "",
    "Read-only branch and worktree inventory with a cleanup preview.",
    "Never deletes or mutates refs, worktrees, or working trees.",
    "Absent or unresolvable upstreams are never treated as cleanup candidates.",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = { repo: null, json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "--repo") {
      if (index + 1 >= argv.length) throw new Error("missing value for --repo");
      opts.repo = argv[++index];
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (!opts.help && !opts.repo) throw new Error("missing required --repo <path>");
  return opts;
}

function renderText(result) {
  const lines = [];
  lines.push(`Inventory (read-only) of ${result.repo}`);
  lines.push(`status: ${result.status}`);
  lines.push(`base: ${result.base ? `${result.base.short} (${result.base.ref})` : "none"}`);
  for (const entry of result.worktrees) {
    const branch = entry.branch ?? (entry.detached ? "detached" : "(bare)");
    lines.push(
      `worktree ${branch} ${entry.path}: ${entry.disposition} [${entry.reasons.join(", ")}]`,
    );
  }
  for (const entry of result.branches) {
    lines.push(`branch ${entry.name}: ${entry.disposition} [${entry.reasons.join(", ")}]`);
  }
  lines.push("cleanup preview (no changes made):");
  if (result.cleanupPreview.actions.length === 0) {
    lines.push("  (no cleanup candidates)");
  }
  for (const action of result.cleanupPreview.actions) {
    lines.push(`  ${action.action} ${action.path ? action.path : action.ref}`);
  }
  if (result.diagnostics.length > 0) {
    lines.push("diagnostics:");
    for (const item of result.diagnostics) {
      lines.push(`  ${item.code} ${item.scope}: ${item.message}`);
    }
  }
  if (result.nextStep) lines.push(`next step: ${result.nextStep}`);
  return lines.join("\n");
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`FAIL ARGS: ${error.message}\n${usage()}`);
    return 2;
  }
  if (opts.help) {
    console.log(usage());
    return 0;
  }
  const repo = resolve(process.cwd(), opts.repo);
  const result = inventory(repo);
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else console.log(renderText(result));
  return 0;
}

process.exitCode = await main();
