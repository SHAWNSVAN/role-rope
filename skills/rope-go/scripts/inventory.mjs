#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

const SCHEMA_VERSION = 1;
const MANUAL_JUDGMENT_SCOPE = [
  "same-class comparison between recorded failure signatures and evidence",
  "waiver applicability after prose, check, command, candidate, or input changes",
  "prose-to-check replacement sufficiency and duplicate active-instruction search",
  "whether a cleanup candidate is approved for removal",
];

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matchesCandidate(recordSha, candidateSha) {
  if (!candidateSha || !nonEmptyString(recordSha)) return null;
  return recordSha.trim().toLowerCase() === candidateSha;
}

function closeoutSkeleton(issue) {
  const prefix = `.rope/issues/${issue}`;
  return {
    issue,
    mode: "read-only",
    readOnly: true,
    deletes: false,
    status: "ok",
    statusReason: null,
    nextStep: null,
    candidateSha: null,
    diagnostics: [],
    manualJudgment: [...MANUAL_JUDGMENT_SCOPE],
    evidence: { issueDir: prefix, pointers: [] },
    waivers: { source: `${prefix}/waivers.json`, present: false, status: "absent", records: [] },
    checkCache: {
      source: `${prefix}/check-cache.json`,
      present: false,
      status: "absent",
      checkId: null,
      result: null,
      candidateSha: null,
      candidateMatches: null,
      fingerprint: null,
    },
    verdicts: [],
    repeatedFailures: { source: `${prefix}/repeated-failures.json`, present: false, status: "absent", records: [] },
  };
}

function finishCloseout(closeout, diagnostics, nextSteps) {
  closeout.diagnostics = diagnostics;
  closeout.status = diagnostics.length > 0 ? "indeterminate" : "ok";
  closeout.statusReason = diagnostics.length > 0 ? "some-closeout-input-could-not-be-determined" : null;
  closeout.nextStep =
    diagnostics.length > 0
      ? [...new Set(nextSteps)].filter(Boolean).join(" ") || "Review closeout diagnostics; no files, refs, or worktrees were changed."
      : null;
  return closeout;
}

function listIssueFiles(dir, prefix = "") {
  const files = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listIssueFiles(abs, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

function artifactKind(rel) {
  if (rel === "manifest.json") return "manifest";
  if (["prd.md", "tasks.md", "e2e.md", "map.md"].includes(rel)) return "issue-doc";
  if (rel === "verify.md" || rel === "task-review.md") return "report";
  if (rel === "dispatch.json") return "dispatch";
  if (/^approval(?:-[a-z]+)?\.json$/.test(rel)) return "approval";
  if (rel === "waivers.json") return "waivers";
  if (rel === "check-cache.json") return "check-cache";
  if (rel === "repeated-failures.json") return "repeated-failures";
  if (/^verdict-[0-9a-f]+\.md$/i.test(rel)) return "verdict";
  if (/report/i.test(rel) && rel.endsWith(".md")) return "report";
  return "artifact";
}

function resolveInsideRepo(repoPath, target) {
  const cleaned = target.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || isAbsolute(cleaned) || cleaned.split("/").includes("..")) return null;
  const abs = resolve(repoPath, cleaned);
  const rootWithSep = repoPath.endsWith("/") ? repoPath : `${repoPath}/`;
  return abs.startsWith(rootWithSep) ? abs : null;
}

function looksLikePathTarget(target) {
  return !/\s/.test(target) && (target.includes("/") || /\.[A-Za-z0-9]+$/.test(target) || target.startsWith("."));
}

function parseOccurrence(value) {
  if (value === 1 || value === "1") return "1";
  if (value === 2 || value === "2") return "2";
  if (value === "no-repeat") return "no-repeat";
  return null;
}

const VERDICT_METADATA_KEYS = new Set(["Candidate-SHA", "Manifest-SHA256", "Verifier-Handle"]);
const VERDICT_KEYWORD_LINE = /^VERDICT\s*[:：]\s*(.+)$/i;
const VERDICT_TOKEN_LINE = /^(PASS|FAIL)$/i;
const VERDICT_CN_LINE = /^(验收通过|验收失败|验收不通过|验收未通过)$/;

function isFenceLine(line) {
  return /^\s{0,3}(?:```|~~~)/.test(line);
}

function isQuotedOrCodeLine(line) {
  return /^\s{0,3}>/.test(line) || /^\s{0,3}(?:[-*+]|\d+\.)\s+/.test(line) || /^(?:\t| {4})/.test(line);
}

function stripMarkdownWrapping(value) {
  let text = value.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const marker of ["**", "__", "*", "_"]) {
      if (text.length > marker.length * 2 && text.startsWith(marker) && text.endsWith(marker)) {
        text = text.slice(marker.length, text.length - marker.length).trim();
        changed = true;
        break;
      }
    }
  }
  return text;
}

function normalizeConclusionLine(line) {
  let value = line.trim().replace(/^#{1,6}\s+/, "");
  value = stripMarkdownWrapping(value);
  const separator = /\s+--\s+/.exec(value);
  let head = value;
  if (separator) {
    head = value.slice(0, separator.index);
    if (!value.slice(separator.index + separator[0].length).trim()) return null;
  }
  head = stripMarkdownWrapping(head.trim());
  const keyword = VERDICT_KEYWORD_LINE.exec(head);
  if (keyword) {
    const token = stripMarkdownWrapping(keyword[1].trim());
    return VERDICT_TOKEN_LINE.test(token) ? token.toUpperCase() : null;
  }
  const token = VERDICT_TOKEN_LINE.exec(head);
  if (token) return token[1].toUpperCase();
  if (VERDICT_CN_LINE.test(head)) return head === "验收通过" ? "PASS" : "FAIL";
  return null;
}

function formalVerdictLine(line) {
  return isQuotedOrCodeLine(line) ? null : normalizeConclusionLine(line);
}

function allowedLeadingTitle(line) {
  if (isQuotedOrCodeLine(line)) return false;
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) return true;
  if (trimmed.length > 160) return false;
  if (/[:：;；。.!?！？]$/.test(trimmed)) return false;
  if (/\b(?:example|sample|quote|quoted|transcrib\w*|excerpt)\b|示例|引用|转述|摘录|举例/i.test(trimmed)) return false;
  return true;
}

function parseVerdictReport(lines) {
  const content = [];
  let inFence = false;
  for (const line of lines) {
    if (isFenceLine(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) content.push(line);
  }
  let firstIndex = -1;
  let firstVerdict = null;
  let leadingTitles = 0;
  for (let index = 0; index < content.length; index += 1) {
    const line = content[index];
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const verdict = formalVerdictLine(line);
    if (verdict) {
      firstIndex = index;
      firstVerdict = verdict;
      break;
    }
    if (/VERDICT\s*:/i.test(trimmed)) {
      return { ok: false, error: `non-formal verdict line before conclusion: ${JSON.stringify(trimmed)}` };
    }
    if (!allowedLeadingTitle(line)) {
      return { ok: false, error: `text before formal verdict conclusion is not a heading/title: ${JSON.stringify(trimmed)}` };
    }
    leadingTitles += 1;
    if (leadingTitles > 3) return { ok: false, error: "too many non-conclusion lines before formal verdict conclusion" };
  }
  if (firstIndex === -1) {
    const hasContent = content.some((line) => line.trim() !== "");
    return {
      ok: false,
      error: hasContent ? "missing formal verdict conclusion line" : "missing verdict line in empty report",
    };
  }
  for (let index = firstIndex + 1; index < content.length; index += 1) {
    if (content[index].trim() === "") continue;
    const additional = formalVerdictLine(content[index]);
    if (!additional) break;
    if (additional !== firstVerdict) {
      return { ok: false, error: `conflicting verdict lines: ${firstVerdict} and ${additional}` };
    }
    return { ok: false, error: `multiple verdict lines: ${additional}` };
  }
  return { ok: true, verdict: firstVerdict };
}

function parseVerdictHeader(text) {
  const lines = text.split(/\r?\n/);
  const entries = new Map();
  const conflicts = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    const match = /^([A-Za-z0-9-]+):[ \t]*(.*)$/.exec(line);
    if (!match || !VERDICT_METADATA_KEYS.has(match[1])) break;
    const key = match[1];
    const value = match[2].trim();
    if (entries.has(key)) {
      if (entries.get(key) !== value && !conflicts.includes(key)) conflicts.push(key);
    } else {
      entries.set(key, value);
    }
    index += 1;
  }
  return { entries, conflicts, hasHeader: entries.size > 0, bodyLines: lines.slice(index) };
}

function parseVerdictDocument(text) {
  const header = parseVerdictHeader(text);
  return { header, outcome: parseVerdictReport(header.bodyLines) };
}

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

function emptyResult(repo, diagnostics, nextStep, issue = null) {
  const result = {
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
    closeout: null,
  };
  if (issue) {
    const closeout = closeoutSkeleton(issue);
    closeout.status = "indeterminate";
    closeout.statusReason = "repository-not-inspectable";
    closeout.nextStep = nextStep;
    closeout.diagnostics = diagnostics.map((item) => ({ ...item }));
    result.closeout = closeout;
  }
  return result;
}

function summarizeCloseout(repoPath, issue, candidateShaArg) {
  const closeout = closeoutSkeleton(issue);
  closeout.candidateSha = nonEmptyString(candidateShaArg) ? candidateShaArg.trim().toLowerCase() : null;
  const diagnostics = [];
  const nextSteps = [];
  const diag = (code, scope, message, nextStep) => {
    diagnostics.push({ code, scope, message });
    if (nextStep) nextSteps.push(nextStep);
  };
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(issue) || issue.includes("..")) {
    diag(
      "issue-slug-invalid",
      issue,
      "issue slug contains invalid path characters",
      "Pass --issue with a single .rope/issues/<slug> directory name; no files, refs, or worktrees were changed.",
    );
    return finishCloseout(closeout, diagnostics, nextSteps);
  }
  const issueDirRel = `.rope/issues/${issue}`;
  const issueDir = join(repoPath, ".rope", "issues", issue);
  let issueDirOk = false;
  try {
    issueDirOk = existsSync(issueDir) && statSync(issueDir).isDirectory();
  } catch {
    issueDirOk = false;
  }
  if (!issueDirOk) {
    diag(
      "issue-dir-missing",
      issueDirRel,
      "issue directory does not exist or is not a directory",
      "Pass --issue with an existing .rope/issues/<slug> directory; no files, refs, or worktrees were changed.",
    );
    return finishCloseout(closeout, diagnostics, nextSteps);
  }
  let relFiles;
  try {
    relFiles = listIssueFiles(issueDir);
  } catch (error) {
    diag(
      "issue-dir-unreadable",
      issueDirRel,
      `cannot list issue artifacts: ${error.message}`,
      "Make the issue directory readable and rerun inventory; no files, refs, or worktrees were changed.",
    );
    return finishCloseout(closeout, diagnostics, nextSteps);
  }
  closeout.evidence.pointers = relFiles.map((rel) => ({
    kind: artifactKind(rel),
    path: `${issueDirRel}/${rel}`,
    exists: true,
  }));

  const waiversPath = join(issueDir, "waivers.json");
  const waiversSource = `${issueDirRel}/waivers.json`;
  closeout.waivers.source = waiversSource;
  if (existsSync(waiversPath)) {
    closeout.waivers.present = true;
    let parsed = null;
    try {
      parsed = JSON.parse(readFileSync(waiversPath, "utf8"));
    } catch (error) {
      closeout.waivers.status = "invalid";
      diag(
        "waivers-invalid",
        waiversSource,
        `cannot parse waivers.json: ${error.message}`,
        "Fix waivers.json JSON/shape and rerun inventory; delivery authorization remains governed by delivery-gate, not this summary.",
      );
    }
    if (closeout.waivers.status !== "invalid") {
      const records = Array.isArray(parsed)
        ? parsed
        : isObject(parsed) && Array.isArray(parsed.waivers)
          ? parsed.waivers
          : null;
      if (!records) {
        closeout.waivers.status = "invalid";
        diag(
          "waivers-invalid",
          waiversSource,
          "waivers.json must be an array or { waivers: [] }",
          "Fix waivers.json shape and rerun inventory; delivery authorization remains governed by delivery-gate, not this summary.",
        );
      } else {
        let incomplete = false;
        closeout.waivers.records = records.map((record, index) => {
          if (!isObject(record)) {
            incomplete = true;
            diag(
              "waiver-invalid-record",
              `${waiversSource}[${index}]`,
              "waiver record must be an object",
              "Replace the invalid waiver record; no files were changed.",
            );
            return { checkId: null, reason: null, candidateSha: null, waivedAt: null, candidateMatches: null, valid: false };
          }
          const rawId = record.checkId ?? record.check;
          const checkId = nonEmptyString(rawId) ? rawId.trim().toUpperCase() : null;
          const reason = nonEmptyString(record.reason) ? record.reason : null;
          const recordSha = nonEmptyString(record.candidateSha) ? record.candidateSha.trim().toLowerCase() : null;
          if (!checkId) {
            incomplete = true;
            diag(
              "waiver-missing-check",
              `${waiversSource}[${index}]`,
              "waiver record has no checkId",
              "Record checkId and reason on every waiver entry; no files were changed.",
            );
          }
          if (!reason) {
            incomplete = true;
            diag(
              "waiver-missing-reason",
              `${waiversSource}[${index}]`,
              "waiver record has no reason",
              "Record why each check was waived; waiver applicability remains manual judgment.",
            );
          }
          if (!recordSha) {
            incomplete = true;
            diag(
              "waiver-missing-candidate",
              `${waiversSource}[${index}]`,
              "waiver record has no candidateSha",
              "Record the waived candidate SHA and recheck applicability after candidate or input changes.",
            );
          }
          return {
            checkId,
            reason,
            candidateSha: recordSha,
            waivedAt: nonEmptyString(record.waivedAt) ? record.waivedAt : null,
            candidateMatches: matchesCandidate(recordSha, closeout.candidateSha),
            valid: Boolean(checkId && reason && recordSha),
          };
        });
        closeout.waivers.status = incomplete ? "incomplete" : "ok";
      }
    }
  }

  const checkCachePath = join(issueDir, "check-cache.json");
  const checkCacheSource = `${issueDirRel}/check-cache.json`;
  closeout.checkCache.source = checkCacheSource;
  if (existsSync(checkCachePath)) {
    closeout.checkCache.present = true;
    let parsed = null;
    let parseError = null;
    try {
      parsed = JSON.parse(readFileSync(checkCachePath, "utf8"));
    } catch (error) {
      parseError = error.message;
    }
    const fingerprint = isObject(parsed) && isObject(parsed.fingerprint) ? parsed.fingerprint : null;
    const shapeOk =
      parseError === null &&
      isObject(parsed) &&
      parsed.schemaVersion === 1 &&
      parsed.checkId === "G5" &&
      parsed.result === "PASS" &&
      fingerprint !== null;
    if (!shapeOk) {
      closeout.checkCache.status = "invalid";
      diag(
        "check-cache-invalid",
        checkCacheSource,
        parseError
          ? `cannot parse check-cache.json: ${parseError}`
          : "check-cache.json must have schemaVersion 1, checkId G5, result PASS, and a fingerprint object",
        "Regenerate check-cache.json through delivery-gate or leave it out; delivery authorization remains governed by delivery-gate.",
      );
    } else {
      const recordSha = nonEmptyString(parsed.candidateSha)
        ? parsed.candidateSha.trim().toLowerCase()
        : nonEmptyString(fingerprint.candidateSha)
          ? fingerprint.candidateSha.trim().toLowerCase()
          : null;
      closeout.checkCache.status = "ok";
      closeout.checkCache.checkId = parsed.checkId;
      closeout.checkCache.result = parsed.result;
      closeout.checkCache.candidateSha = recordSha;
      closeout.checkCache.candidateMatches = matchesCandidate(recordSha, closeout.candidateSha);
      closeout.checkCache.fingerprint = {
        candidateSha: nonEmptyString(fingerprint.candidateSha) ? fingerprint.candidateSha.trim().toLowerCase() : null,
        checkCommand: nonEmptyString(fingerprint.checkCommand) ? fingerprint.checkCommand : null,
        executionMode:
          isObject(fingerprint.execution) && nonEmptyString(fingerprint.execution.mode)
            ? fingerprint.execution.mode
            : null,
        environment: nonEmptyString(fingerprint.environment) ? fingerprint.environment : null,
      };
    }
  }

  let dispatch = null;
  const dispatchPath = join(issueDir, "dispatch.json");
  if (existsSync(dispatchPath)) {
    try {
      const parsed = JSON.parse(readFileSync(dispatchPath, "utf8"));
      if (isObject(parsed)) dispatch = parsed;
    } catch {
      dispatch = null;
    }
  }
  const dispatchCandidate =
    isObject(dispatch) && nonEmptyString(dispatch.candidateSha) ? dispatch.candidateSha.trim().toLowerCase() : null;
  const dispatchManifest =
    isObject(dispatch) && nonEmptyString(dispatch.manifestSha256) ? dispatch.manifestSha256.trim().toLowerCase() : null;
  const dispatchVerifier =
    isObject(dispatch) && isObject(dispatch.handles) && nonEmptyString(dispatch.handles.verifier)
      ? dispatch.handles.verifier.trim()
      : null;
  const dispatchDigest =
    isObject(dispatch) && typeof dispatch.verdictSha256 === "string" ? dispatch.verdictSha256.trim().toLowerCase() : null;
  const dispatchDigestValid = dispatchDigest !== null && /^[0-9a-f]{64}$/.test(dispatchDigest);

  for (const rel of relFiles.filter((file) => /^verdict-[0-9a-f]+\.md$/i.test(file))) {
    const source = `${issueDirRel}/${rel}`;
    const abs = join(issueDir, rel);
    let bytes = null;
    try {
      bytes = readFileSync(abs);
    } catch (error) {
      diag(
        "verdict-unreadable",
        source,
        `cannot read verdict report: ${error.message}`,
        "Keep verifier report files readable; no files, refs, or worktrees were changed.",
      );
    }
    if (bytes === null) continue;
    const doc = parseVerdictDocument(bytes.toString("utf8"));
    const header = doc.header;
    const headerValue = (key, normalize) => {
      const value = header.entries.get(key);
      return nonEmptyString(value) ? normalize(value.trim()) : null;
    };
    const headerCandidate = headerValue("Candidate-SHA", (value) => value.toLowerCase());
    const headerManifest = headerValue("Manifest-SHA256", (value) => value.toLowerCase());
    const headerVerifier = headerValue("Verifier-Handle", (value) => value);
    const candidateSha = header.hasHeader ? headerCandidate : dispatchCandidate;
    const manifestSha256 = header.hasHeader ? headerManifest : dispatchManifest;
    const verifierHandle = header.hasHeader ? headerVerifier : dispatchVerifier;
    const actualDigest = sha256(bytes);
    const digestMatches = dispatchDigest === null ? null : dispatchDigestValid && actualDigest === dispatchDigest;
    const headerConflictFree = header.conflicts.length === 0;
    const bindingSource = header.hasHeader
      ? headerConflictFree
        ? "header"
        : null
      : digestMatches === true
        ? "dispatch-verdictSha256"
        : null;
    const missingHeaderFields = header.hasHeader
      ? ["Candidate-SHA", "Manifest-SHA256", "Verifier-Handle"].filter((key) => !nonEmptyString(header.entries.get(key)))
      : [];
    const bindingOk = header.hasHeader
      ? headerConflictFree && missingHeaderFields.length === 0
      : digestMatches === true;
    const valid = doc.outcome.ok && bindingOk && (dispatchDigest === null || digestMatches === true);
    if (!doc.outcome.ok) {
      diag(
        "verdict-unparseable",
        source,
        `verdict conclusion is not parseable: ${doc.outcome.error}`,
        "Record one unambiguous formal verdict conclusion; quoted, code, example, and conflicting lines are not conclusions.",
      );
    }
    if (header.conflicts.length > 0) {
      diag(
        "verdict-header-conflict",
        source,
        `verdict metadata header has conflicting values for ${header.conflicts.join(", ")}`,
        "Keep one unambiguous value per metadata key; delivery authorization remains governed by delivery-gate.",
      );
    }
    if (header.hasHeader && missingHeaderFields.length > 0) {
      diag(
        "verdict-binding-incomplete",
        source,
        `verdict metadata header is missing ${missingHeaderFields.join(", ")}`,
        "Record complete verdict header metadata or bind a headerless report by dispatch verdictSha256 via prepare.",
      );
    }
    if (!header.hasHeader && dispatchDigest === null) {
      diag(
        "verdict-binding-missing",
        source,
        "headerless verdict has no dispatch.json verdictSha256 digest binding",
        "Bind a headerless report through prepare with dispatch.json verdictSha256, or record the metadata header.",
      );
    }
    if (dispatchDigest !== null && digestMatches === false) {
      diag(
        "verdict-digest-mismatch",
        source,
        dispatchDigestValid
          ? `verdict sha256 (${actualDigest}) does not match dispatch.json verdictSha256 (${dispatchDigest})`
          : `dispatch.json verdictSha256 is not 64 hex characters: ${dispatchDigest}`,
        "Keep the prepared verdict bytes or regenerate dispatch.json and verdict evidence together with prepare; delivery authorization remains governed by delivery-gate.",
      );
    }
    closeout.verdicts.push({
      source,
      headerPresent: header.hasHeader,
      candidateSha,
      manifestSha256,
      verifierHandle,
      verdict: doc.outcome.ok ? doc.outcome.verdict : null,
      candidateMatches: matchesCandidate(candidateSha, closeout.candidateSha),
      bindingSource,
      digestMatches,
      headerConflicts: header.conflicts,
      valid,
    });
  }

  const repeatedPath = join(issueDir, "repeated-failures.json");
  const repeatedSource = `${issueDirRel}/repeated-failures.json`;
  closeout.repeatedFailures.source = repeatedSource;
  if (existsSync(repeatedPath)) {
    closeout.repeatedFailures.present = true;
    let parsed = null;
    let parseError = null;
    try {
      parsed = JSON.parse(readFileSync(repeatedPath, "utf8"));
    } catch (error) {
      parseError = error.message;
    }
    if (parseError !== null) {
      closeout.repeatedFailures.status = "invalid";
      diag(
        "repeated-failures-invalid",
        repeatedSource,
        `cannot parse repeated-failures.json: ${parseError}`,
        "Fix repeated-failures.json JSON/shape; same-class decisions and runnable checks remain manual judgment.",
      );
    } else {
      const records = Array.isArray(parsed)
        ? parsed
        : isObject(parsed) && Array.isArray(parsed.failures)
          ? parsed.failures
          : isObject(parsed) && Array.isArray(parsed.repeatedFailures)
            ? parsed.repeatedFailures
            : null;
      if (!records) {
        closeout.repeatedFailures.status = "invalid";
        diag(
          "repeated-failures-invalid",
          repeatedSource,
          "repeated-failures.json must be an array or { failures: [] }",
          "Fix repeated-failures.json shape; same-class decisions and runnable checks remain manual judgment.",
        );
      } else {
        let incomplete = false;
        closeout.repeatedFailures.records = records.map((record, index) => {
          const scope = `${repeatedSource}[${index}]`;
          let valid = true;
          const flag = (code, message, nextStep) => {
            incomplete = true;
            valid = false;
            diag(code, scope, message, nextStep);
          };
          const facts = isObject(record)
            ? {
                index,
                signature: nonEmptyString(record.signature) ? record.signature : null,
                occurrence: parseOccurrence(record.occurrence),
                evidence: record.evidence ?? null,
                same_class_basis: record.same_class_basis ?? null,
                disposition: nonEmptyString(record.disposition) ? record.disposition.trim() : null,
                validation: record.validation ?? null,
              }
            : {
                index,
                signature: null,
                occurrence: null,
                evidence: null,
                same_class_basis: null,
                disposition: null,
                validation: null,
              };
          if (!isObject(record)) {
            flag(
              "repeated-failure-invalid-record",
              "repeated-failure record must be an object",
              "Replace the invalid repeated-failure record; no files were changed.",
            );
            return { ...facts, valid: false };
          }
          const { occurrence, disposition } = facts;
          if (!occurrence) {
            flag(
              "repeated-failure-invalid-occurrence",
              "repeated-failure occurrence must be 1, 2, or no-repeat",
              "Record occurrence as 1, 2, or no-repeat; no files were changed.",
            );
          }
          if (!facts.signature) {
            flag(
              "repeated-failure-missing-field",
              "repeated-failure record is missing signature",
              "Record the normalized failure signature; the script does not infer semantic sameness.",
            );
          }
          if (!nonEmptyString(record.evidence)) {
            flag(
              "repeated-failure-missing-field",
              "repeated-failure record is missing evidence",
              "Record an evidence pointer or artifact path; no files were changed.",
            );
          }
          if (!disposition) {
            flag(
              "repeated-failure-missing-field",
              "repeated-failure record is missing disposition",
              "Record disposition as recorded, check-ticket:<path>, check:<path or command>, or unchanged:<reason>.",
            );
          }
          if (occurrence === "2") {
            if (!nonEmptyString(record.same_class_basis)) {
              flag(
                "repeated-failure-missing-field",
                "second occurrence is missing same_class_basis",
                "Record the comparison facts that make the two failures the same class; the script does not decide sameness.",
              );
            }
            if (!nonEmptyString(record.validation)) {
              flag(
                "repeated-failure-missing-field",
                "second occurrence is missing validation",
                "Record how the check ticket/check proves recurrence or why it remains unchanged.",
              );
            }
            const pathMissing = (target) => {
              const abs = resolveInsideRepo(repoPath, target);
              return !abs || !existsSync(abs);
            };
            if (disposition) {
              if (disposition.startsWith("check-ticket:")) {
                const target = disposition.slice("check-ticket:".length).trim();
                if (!target) {
                  flag(
                    "repeated-failure-second-not-runnable",
                    "second occurrence check-ticket: requires a ticket path",
                    "Reference a runnable check ticket with path and validation command, or record unchanged:<reason>.",
                  );
                } else if (pathMissing(target)) {
                  flag(
                    "repeated-failure-check-ticket-missing",
                    `second occurrence check ticket path does not exist: ${target}`,
                    "Create or correct the runnable check ticket path, or record unchanged:<reason>.",
                  );
                }
              } else if (disposition.startsWith("check:")) {
                const target = disposition.slice("check:".length).trim();
                if (!target) {
                  flag(
                    "repeated-failure-second-not-runnable",
                    "second occurrence check: requires a path or command",
                    "Reference a runnable test, guard, script, or check command with validation.",
                  );
                } else if (looksLikePathTarget(target) && pathMissing(target)) {
                  flag(
                    "repeated-failure-check-missing",
                    `second occurrence runnable check path does not exist: ${target}`,
                    "Correct the runnable check path or record unchanged:<reason>.",
                  );
                }
              } else if (disposition.startsWith("unchanged:")) {
                const reason = disposition.slice("unchanged:".length).trim();
                if (!reason) {
                  flag(
                    "repeated-failure-second-not-runnable",
                    "second occurrence unchanged: requires a reason",
                    "Record why the failure remains unchanged, or land it on a runnable check.",
                  );
                }
              } else {
                flag(
                  "repeated-failure-second-not-runnable",
                  `second occurrence disposition must land on a runnable check or unchanged reason: ${disposition}`,
                  "Use check-ticket:<path>, check:<path or command>, or unchanged:<reason> for a same-class second occurrence.",
                );
              }
            }
          }
          return { ...facts, valid };
        });
        closeout.repeatedFailures.status = incomplete ? "incomplete" : "ok";
      }
    }
  }

  return finishCloseout(closeout, diagnostics, nextSteps);
}

function inventory(repo, options = {}) {
  const diagnostics = [];
  if (!existsSync(repo) || !statSync(repo).isDirectory()) {
    return emptyResult(
      repo,
      [{ code: "repo-path-invalid", scope: repo, message: "repo path does not exist or is not a directory" }],
      "Pass --repo with an absolute path to a readable git repository; no refs or worktrees were changed.",
      options.issue ?? null,
    );
  }
  const repoPath = realpathSync(repo);
  const repoCheck = git(repoPath, ["rev-parse", "--git-dir"]);
  if (!repoCheck.ok) {
    return emptyResult(
      repoPath,
      [{ code: "not-a-git-repository", scope: repoPath, message: diagnosticText(repoCheck) }],
      "Run the command against a git repository worktree or bare repository; no refs or worktrees were changed.",
      options.issue ?? null,
    );
  }

  const worktreeList = git(repoPath, ["worktree", "list", "--porcelain"]);
  if (!worktreeList.ok) {
    return emptyResult(
      repoPath,
      [{ code: "git-worktree-list-failed", scope: repoPath, message: diagnosticText(worktreeList) }],
      "Check git repository integrity with `git worktree list --porcelain`; no refs or worktrees were changed.",
      options.issue ?? null,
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
      options.issue ?? null,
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

  const result = {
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
    closeout: null,
  };
  if (options.issue) {
    const closeout = summarizeCloseout(repoPath, options.issue, options.candidateSha);
    result.closeout = closeout;
    if (closeout.diagnostics.length > 0) {
      result.diagnostics.push(...closeout.diagnostics);
      if (result.status === "ok") {
        result.status = "indeterminate";
        result.statusReason = "some-closeout-input-could-not-be-determined";
      }
      result.nextStep = result.nextStep ? `${result.nextStep} ${closeout.nextStep}` : closeout.nextStep;
    }
  }
  return result;
}

function usage() {
  return [
    "Usage: node skills/rope-go/scripts/inventory.mjs --repo <path> [--issue <slug>] [--candidate-sha <sha>] [--json]",
    "",
    "Read-only branch, worktree, cleanup preview, and optional issue closeout summary.",
    "Never deletes or mutates refs, worktrees, working trees, waivers, or approvals.",
    "Absent or unresolvable upstreams are never treated as cleanup candidates.",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = { repo: null, json: false, help: false, issue: null, candidateSha: null };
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
    if (arg === "--issue") {
      if (index + 1 >= argv.length) throw new Error("missing value for --issue");
      opts.issue = argv[++index];
      continue;
    }
    if (arg === "--candidate-sha") {
      if (index + 1 >= argv.length) throw new Error("missing value for --candidate-sha");
      opts.candidateSha = argv[++index];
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
  if (result.closeout) {
    const closeout = result.closeout;
    lines.push(`closeout summary ${closeout.issue} (read-only): ${closeout.status}`);
    lines.push(`  evidence pointers: ${closeout.evidence.pointers.length}`);
    lines.push(`  waivers: ${closeout.waivers.status} (${closeout.waivers.records.length})`);
    lines.push(`  check cache: ${closeout.checkCache.status}`);
    lines.push(`  verdicts: ${closeout.verdicts.length}`);
    lines.push(`  repeated failures: ${closeout.repeatedFailures.status} (${closeout.repeatedFailures.records.length})`);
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
  const result = inventory(repo, { issue: opts.issue, candidateSha: opts.candidateSha });
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else console.log(renderText(result));
  return 0;
}

process.exitCode = await main();
