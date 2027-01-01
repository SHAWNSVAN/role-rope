#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WORKTREE_OVERRIDE = "AGENTS.override.md";
const ACTIONS = ["merge"];
const HEX64 = /^[a-f0-9]{64}$/i;
const HEX_OBJECT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const ISSUE_MANIFEST_RE = /^\.rope\/issues\/[^/]+\/manifest\.json$/;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function parseIsoTime(value) {
  if (typeof value !== "string") return null;
  const match = ISO_TIME.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offset = match[7];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (offset !== "Z") {
    const offsetHour = Number(offset.slice(1, 3));
    const offsetMinute = Number(offset.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return null;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isWildcardValue(value) {
  return typeof value === "string" && value.trim() === "*";
}

function validateSeat(value, label) {
  if (!isObject(value)) {
    return `config.${label} must be an object with host, model, thinking`;
  }
  for (const field of ["host", "model", "thinking"]) {
    if (!isNonEmptyString(value[field])) {
      return `config.${label}.${field} must be a non-empty string`;
    }
  }
  return null;
}

function validateAgentsShape(agents) {
  if (!isObject(agents)) {
    return "config.agents must be an object with executor, executorText, orchestrator, and verifier seats";
  }
  for (const role of ["executor", "executorText", "orchestrator"]) {
    const failure = validateSeat(agents[role], `agents.${role}`);
    if (failure) return failure;
  }
  if (!Array.isArray(agents.verifier) || agents.verifier.length === 0) {
    return "config.agents.verifier must be a non-empty ordered array of seats";
  }
  for (let index = 0; index < agents.verifier.length; index += 1) {
    const failure = validateSeat(agents.verifier[index], `agents.verifier[${index}]`);
    if (failure) return failure;
  }
  return null;
}

function validateDispatchShape(dispatch) {
  if (!isObject(dispatch)) {
    return "config.dispatch must be an object with command, agent, promptPrefix, closeCommand, and resumeCommand";
  }
  for (const field of ["command", "agent", "promptPrefix", "closeCommand", "resumeCommand"]) {
    if (!isNonEmptyString(dispatch[field])) {
      return `config.dispatch.${field} must be a non-empty string`;
    }
  }
  return null;
}

function validateDeliveryShape(delivery) {
  if (delivery === undefined) return null;
  if (!isObject(delivery)) return "config.delivery must be an object";
  for (const field of ["mainBranch"]) {
    if (delivery[field] !== undefined && !isNonEmptyString(delivery[field])) {
      return `config.delivery.${field} must be a non-empty string`;
    }
  }
  return null;
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function normalizeRelPath(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim().replace(/\\/g, "/");
  if (isAbsolute(raw)) return null;
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.includes("..")) return null;
  return parts.join("/");
}

function samePath(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readBuffer(path) {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

function loadJson(path, label) {
  const text = readText(path);
  if (text === null) return { ok: false, error: `missing ${label}` };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: `invalid JSON in ${label}: ${error.message}` };
  }
}

export function validateConfig(value, options = {}) {
  if (!isObject(value)) return { ok: false, error: "config must be a JSON object" };
  if (options.roleKitOnly) {
    if (!isObject(value.agents)) {
      return {
        ok: false,
        error:
          "config.agents is required; run rope-init to ask the user for coding/reasoning executor, text/office executor, orchestrator, and verifier seats while keeping existing config values",
      };
    }
    if (!isObject(value.dispatch)) {
      return {
        ok: false,
        error:
          "config.dispatch is required; run rope-init to choose a detected dispatch preset (or the advanced custom path) while keeping existing config values",
      };
    }
    const agentFailure = validateAgentsShape(value.agents);
    if (agentFailure) return { ok: false, error: agentFailure };
    const dispatchFailure = validateDispatchShape(value.dispatch);
    if (dispatchFailure) return { ok: false, error: dispatchFailure };
    const deliveryFailure = validateDeliveryShape(value.delivery);
    if (deliveryFailure) return { ok: false, error: deliveryFailure };
    return { ok: true, config: value };
  }
  if (typeof value.check !== "string") {
    return {
      ok: false,
      error: "config.check must be a string (leave it empty when the project has no runnable check)",
    };
  }
  let checkScripts = value.checkScripts ?? [];
  if (!Array.isArray(checkScripts)) {
    return { ok: false, error: "config.checkScripts must be an array of repo-relative paths" };
  }
  checkScripts = checkScripts.map((entry) => normalizeRelPath(entry));
  if (checkScripts.some((entry) => entry === null)) {
    return { ok: false, error: "config.checkScripts entries must be repo-relative paths" };
  }
  let seats = value.seats ?? { executor: 1, verifier: 1 };
  if (!isObject(seats)) {
    return { ok: false, error: "config.seats must be an object" };
  }
  let worktreeSetup = value.worktreeSetup ?? "host-managed";
  if (typeof worktreeSetup !== "string" || !worktreeSetup.trim()) {
    return { ok: false, error: "config.worktreeSetup must be a non-empty string" };
  }
  if (value.agents !== undefined) {
    const agentFailure = validateAgentsShape(value.agents);
    if (agentFailure) return { ok: false, error: agentFailure };
  }
  if (value.dispatch !== undefined) {
    const dispatchFailure = validateDispatchShape(value.dispatch);
    if (dispatchFailure) return { ok: false, error: dispatchFailure };
  }
  const deliveryFailure = validateDeliveryShape(value.delivery);
  if (deliveryFailure) return { ok: false, error: deliveryFailure };
  const delivery = value.delivery ?? {};
  return {
    ok: true,
    config: {
      check: value.check,
      checkScripts,
      seats,
      worktreeSetup,
      agents: value.agents,
      dispatch: value.dispatch,
      delivery: {
        mainBranch: delivery.mainBranch ?? "main",
      },
    },
  };
}

function validateManifest(value, expectedSlug) {
  if (!isObject(value)) return { ok: false, error: "manifest must be a JSON object" };
  if (typeof value.issue !== "string" || !value.issue.trim()) {
    return { ok: false, error: "manifest.issue must be a non-empty string" };
  }
  if (expectedSlug && value.issue !== expectedSlug) {
    return { ok: false, error: `manifest.issue ${value.issue} does not match ${expectedSlug}` };
  }
  if (!Array.isArray(value.criteria)) {
    return { ok: false, error: "manifest.criteria must be an array" };
  }
  const criteria = [];
  for (let index = 0; index < value.criteria.length; index += 1) {
    const item = value.criteria[index];
    if (!isObject(item)) {
      return { ok: false, error: `manifest.criteria[${index}] must be an object` };
    }
    const rel = normalizeRelPath(item.path);
    if (!rel) {
      return { ok: false, error: `manifest.criteria[${index}].path must be a repo-relative path` };
    }
    if (typeof item.blob !== "string" || !HEX_OBJECT.test(item.blob)) {
      return { ok: false, error: `manifest.criteria[${index}].blob must be a 40 or 64 hex git blob hash` };
    }
    criteria.push({ path: rel, blob: item.blob.toLowerCase() });
  }
  if (!Array.isArray(value.acceptance)) {
    return { ok: false, error: "manifest.acceptance must be an array" };
  }
  if (!isObject(value.budget)) {
    return { ok: false, error: "manifest.budget must be an object" };
  }
  return {
    ok: true,
    manifest: {
      issue: value.issue,
      criteria,
      acceptance: value.acceptance,
      budget: value.budget,
    },
  };
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return {
    status: result.status,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
    error: result.error ? result.error.message : "",
  };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command };
  const valueFlags = new Set([
    "--repo",
    "--issue",
    "--coordinator",
    "--candidate-sha",
    "--target-branch",
    "--evidence",
    "--config",
    "--evidence-root",
  ]);
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--check-only") {
      throw new Error(
        "--check-only is removed with the local merge gate; precheck with preflight, bind acceptance with prepare, and merge with explicit --repo <target-worktree> --target-branch <branch> --candidate-sha <full-sha>",
      );
    }
    if (flag === "--candidate") {
      throw new Error(
        "--candidate <path> is removed; merge consumes the exact accepted SHA via --candidate-sha <full 40- or 64-character commit SHA>",
      );
    }
    if (flag === "--waive" || flag === "--reason") {
      throw new Error(`${flag} is removed with the local merge gate; local merge consumes only an accepted exact SHA`);
    }
    if (!valueFlags.has(flag)) throw new Error(`unknown argument: ${flag}`);
    if (index + 1 >= rest.length) throw new Error(`missing value for ${flag}`);
    const value = rest[++index];
    switch (flag) {
      case "--repo":
        opts.repo = value;
        break;
      case "--issue":
        opts.issue = value;
        break;
      case "--coordinator":
        opts.coordinator = value;
        break;
      case "--candidate-sha":
        opts.candidateSha = value;
        break;
      case "--target-branch":
        opts.targetBranch = value;
        break;
      case "--evidence":
        opts.evidence = value;
        break;
      case "--config":
        opts.config = value;
        break;
      case "--evidence-root":
        opts.evidenceRoot = value;
        break;
    }
  }
  return opts;
}

function requireOpt(opts, name) {
  if (!opts[name]) throw new Error(`missing required argument --${name}`);
  return opts[name];
}

function resolveExternalFlags(opts) {
  const hasConfig = opts.config !== undefined;
  const hasEvidenceRoot = opts.evidenceRoot !== undefined;
  if (hasConfig !== hasEvidenceRoot) {
    throw new Error("external mode requires --config <file> and --evidence-root <root> together");
  }
  return hasConfig;
}

function resolveRepo(opts) {
  const value = opts.coordinator ?? opts.repo;
  if (!value) throw new Error("missing required argument --coordinator <path> (or --repo <path>)");
  return resolve(value);
}

function resolveContext(opts) {
  const external = resolveExternalFlags(opts);
  const value = opts.coordinator ?? opts.repo;
  if (!value) {
    if (external) throw new Error("external mode requires explicit target repository --repo <path>");
    throw new Error("missing required argument --coordinator <path> (or --repo <path>)");
  }
  const repo = resolve(value);
  const configPath = external ? resolve(opts.config) : join(repo, ".rope", "config.json");
  const evidenceRoot = external ? resolve(opts.evidenceRoot) : repo;
  return {
    external,
    repo,
    configPath,
    evidenceRoot,
    issueDir(slug) {
      return join(evidenceRoot, ".rope", "issues", slug);
    },
  };
}

function loadConfig(context) {
  const path = context.configPath;
  const label = context.external ? `config ${path}` : ".rope/config.json";
  const bytes = readBuffer(path);
  if (bytes === null) return { ok: false, error: `missing ${label}`, path };
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    return { ok: false, error: `invalid JSON in ${label}: ${error.message}`, path };
  }
  const validated = validateConfig(value);
  if (!validated.ok) return { ok: false, error: validated.error, path };
  return {
    ok: true,
    config: validated.config,
    path,
    bytes,
    fingerprint: { exists: true, sha256: sha256(bytes) },
  };
}

function gitCommonDir(repo) {
  const result = git(["rev-parse", "--git-common-dir"], repo);
  if (result.status !== 0 || !result.stdout) {
    throw new Error(`cannot resolve git common-dir for ${repo}: ${result.stderr || result.error || result.stdout}`);
  }
  const raw = result.stdout;
  const absolute = isAbsolute(raw) ? raw : resolve(repo, raw);
  return realpathSync(absolute);
}

function computeBindingIdentity(context) {
  return { repoCommonDir: gitCommonDir(context.repo) };
}

function bindingPathFor(issueDir) {
  return join(issueDir, "repo-binding.json");
}

function readRepoBinding(issueDir) {
  const path = bindingPathFor(issueDir);
  if (!existsSync(path)) return { ok: true, exists: false, path };
  const loaded = loadJson(path, "repository binding");
  if (!loaded.ok || !isObject(loaded.value)) {
    return {
      ok: false,
      exists: true,
      path,
      error: `invalid repository binding ${path}: ${loaded.ok ? "not an object" : loaded.error}`,
    };
  }
  const value = loaded.value;
  if (value.schema !== 1 || !isNonEmptyString(value.repoCommonDir)) {
    return {
      ok: false,
      exists: true,
      path,
      error: `invalid repository binding ${path}: expected schema 1 and repoCommonDir`,
    };
  }
  return {
    ok: true,
    exists: true,
    path,
    binding: { schema: 1, repoCommonDir: value.repoCommonDir },
  };
}

function bindingBytes(identity) {
  return Buffer.from(
    JSON.stringify(
      {
        schema: 1,
        repoCommonDir: identity.repoCommonDir,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
}

function verifyEvidenceBinding(context, config, issueDir, { required = false } = {}) {
  if (!context.external) return { ok: true, identity: null, exists: false };
  if (!config.ok) {
    return {
      ok: false,
      error: `cannot verify repository binding without valid config: ${config.error}`,
      hint: "fix the configured config file and re-run in external mode",
      identity: null,
    };
  }
  const identity = computeBindingIdentity(context);
  const loaded = readRepoBinding(issueDir);
  if (!loaded.ok) {
    return {
      ok: false,
      error: loaded.error,
      hint: "repair or archive the issue repository binding, then re-prepare evidence in external mode",
      identity,
    };
  }
  if (!loaded.exists) {
    if (required) {
      return {
        ok: false,
        error: `missing repository binding ${loaded.path} for target ${identity.repoCommonDir}`,
        hint: "run prepare in external mode after fresh Verifier acceptance, or archive old issue evidence and re-prepare",
        identity,
      };
    }
    return { ok: true, identity, exists: false };
  }
  if (loaded.binding.repoCommonDir !== identity.repoCommonDir) {
    return {
      ok: false,
      error: `repository binding mismatch: evidence is bound to ${loaded.binding.repoCommonDir}, current target is ${identity.repoCommonDir}`,
      hint: "old evidence is rejected after repo move/reclone; archive old evidence, re-accept with an independent Verifier, and re-run prepare in external mode",
      identity,
    };
  }
  return { ok: true, identity, exists: true };
}

function uniqueJoin(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim()))].join("; ");
}

function untrackedPath(line) {
  if (!line.startsWith("?? ")) return null;
  let candidate = line.slice(3);
  if (candidate.startsWith('"') && candidate.endsWith('"')) {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  return normalizeRelPath(candidate);
}

function untrackedOverrideLine(line) {
  return untrackedPath(line) === WORKTREE_OVERRIDE;
}

function issueManifestPathsFromList(output) {
  if (!output) return [];
  return [
    ...new Set(
      output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => ISSUE_MANIFEST_RE.test(line)),
    ),
  ];
}

function manifestTreePaths(repo, rev) {
  const listed = git(["ls-tree", "-r", "--name-only", rev, "--", ".rope/issues"], repo);
  if (listed.status !== 0) {
    return { ok: false, error: listed.stderr || listed.error || listed.stdout };
  }
  return { ok: true, paths: issueManifestPathsFromList(listed.stdout) };
}

function manifestIndexPaths(repo) {
  const listed = git(["ls-files", "--", ".rope/issues"], repo);
  if (listed.status !== 0) {
    return { ok: false, error: listed.stderr || listed.error || listed.stdout };
  }
  return { ok: true, paths: issueManifestPathsFromList(listed.stdout) };
}

function checkManifestInvariant(repo, { mainBranch = null, candidateSha = null } = {}) {
  const reasons = [];
  const hints = [];
  const add = (reason, hint) => {
    if (reason) reasons.push(reason);
    if (hint) hints.push(hint);
  };
  const untrackedHint =
    "keep .rope/issues/<slug>/manifest.json coordinator-side and untracked; remove committed copies from target and candidate history, then re-verify";
  const index = manifestIndexPaths(repo);
  if (!index.ok) {
    add(
      `cannot inspect Git index for protected manifests: ${index.error}`,
      "verify the coordinator repository index is readable, then re-run the gate",
    );
  } else if (index.paths.length > 0) {
    add(`coordinator Git index tracks protected manifest path(s): ${index.paths.join(", ")}`, untrackedHint);
  }
  const head = manifestTreePaths(repo, "HEAD");
  if (!head.ok) {
    add(
      `cannot inspect HEAD tree for protected manifests: ${head.error}`,
      "verify the coordinator HEAD commit is readable, then re-run the gate",
    );
  } else if (head.paths.length > 0) {
    add(`HEAD commits protected manifest path(s): ${head.paths.join(", ")}`, untrackedHint);
  }
  if (mainBranch) {
    const target = git(["rev-parse", "--verify", `refs/heads/${mainBranch}^{commit}`], repo);
    if (target.status === 0 && HEX_OBJECT.test(target.stdout)) {
      const tree = manifestTreePaths(repo, target.stdout.toLowerCase());
      if (!tree.ok) {
        add(
          `cannot inspect target branch ${mainBranch} for protected manifests: ${tree.error}`,
          "verify the configured main branch is readable, then re-run the gate",
        );
      } else if (tree.paths.length > 0) {
        add(`target branch ${mainBranch} commits protected manifest path(s): ${tree.paths.join(", ")}`, untrackedHint);
      }
    }
  }
  if (candidateSha) {
    const candidate = manifestTreePaths(repo, candidateSha);
    if (!candidate.ok) {
      add(
        `cannot inspect candidate ${candidateSha} for protected manifests: ${candidate.error}`,
        "verify the candidate commit is reachable, then re-run the gate",
      );
    } else if (candidate.paths.length > 0) {
      add(
        `candidate ${candidateSha} contains protected manifest path(s): ${candidate.paths.join(", ")}`,
        "remove .rope/issues/*/manifest.json from candidate commits, rebase on the cleaned target, and re-verify the exact new candidate SHA",
      );
    }
  }
  return { ok: reasons.length === 0, reasons, hints };
}

function resolveCandidateContext(opts, coordinator) {
  const candidatePath = opts.candidate ? resolve(opts.candidate) : null;
  const shaArg = opts.candidateSha ? opts.candidateSha.trim().toLowerCase() : null;
  const errors = [];
  const addError = (reason, hint) => errors.push({ reason, hint });
  const fail = (checkBlockedReason) => ({
    ok: false,
    errors,
    error: uniqueJoin(errors.map((entry) => entry.reason)),
    candidateSha: null,
    candidateDir: null,
    checkBlockedReason,
  });
  if (!candidatePath && !shaArg) {
    addError(
      "provide --candidate <path> or --candidate-sha <sha>",
      "pass --candidate <isolated worktree> or --candidate-sha <full commit SHA>"
    );
    return fail("candidate not provided; project check not run");
  }
  if (shaArg && !HEX_OBJECT.test(shaArg)) {
    addError(
      `--candidate-sha must be a full 40 or 64 hex commit SHA: ${opts.candidateSha}`,
      "pass the exact full 40 or 64 hex commit SHA of the candidate"
    );
    return fail("candidate SHA argument is invalid; project check not run");
  }
  if (!candidatePath) {
    const resolved = git(["rev-parse", "--verify", `${shaArg}^{commit}`], coordinator);
    if (resolved.status !== 0 || !resolved.stdout) {
      addError(
        `cannot resolve candidate SHA ${shaArg}: ${resolved.stderr || resolved.error || resolved.stdout}`,
        "verify the candidate commit exists in the repository, then re-run the gate"
      );
      return fail("candidate SHA cannot be resolved; project check not run");
    }
    return {
      ok: true,
      errors,
      error: null,
      candidateSha: resolved.stdout.toLowerCase(),
      candidateDir: null,
      checkBlockedReason: null,
    };
  }
  if (samePath(candidatePath, coordinator)) {
    addError(
      `candidate path is the coordinator main worktree (${candidatePath}); refusing to run gate on main`,
      "run the gate against an isolated candidate worktree or --candidate-sha, not the main worktree"
    );
    return fail("candidate path is the main worktree; project check not run");
  }
  const candidateTop = git(["rev-parse", "--show-toplevel"], candidatePath);
  if (candidateTop.status !== 0 || !candidateTop.stdout) {
    addError(
      `cannot read candidate worktree ${candidatePath}: ${candidateTop.stderr || candidateTop.error || candidateTop.stdout}`,
      "pass a valid Git worktree path for --candidate"
    );
    return fail("candidate worktree cannot be read; project check not run");
  }
  const coordinatorTop = git(["rev-parse", "--show-toplevel"], coordinator);
  if (coordinatorTop.status === 0 && samePath(candidateTop.stdout, coordinatorTop.stdout)) {
    addError(
      `candidate path is the coordinator main worktree (${coordinatorTop.stdout}); refusing to run gate on main`,
      "run the gate against an isolated candidate worktree or --candidate-sha, not the main worktree"
    );
    return fail("candidate path is the main worktree; project check not run");
  }
  const head = git(["rev-parse", "HEAD"], candidatePath);
  if (head.status !== 0 || !HEX_OBJECT.test(head.stdout)) {
    addError(
      `cannot read candidate HEAD: ${head.stderr || head.error || head.stdout}`,
      "verify the candidate worktree has a valid commit HEAD"
    );
    return fail("candidate HEAD cannot be read; project check not run");
  }
  const headSha = head.stdout.toLowerCase();
  let headMismatch = false;
  let candidateSha = headSha;
  if (shaArg && headSha !== shaArg) {
    headMismatch = true;
    addError(
      `candidate worktree HEAD ${headSha} does not match --candidate-sha ${shaArg}`,
      "check out the candidate SHA in the worktree or pass the matching --candidate-sha"
    );
    const requested = git(["rev-parse", "--verify", `${shaArg}^{commit}`], coordinator);
    if (requested.status === 0 && HEX_OBJECT.test(requested.stdout)) {
      candidateSha = requested.stdout.toLowerCase();
    }
  }
  const status = git(["status", "--porcelain", "--untracked-files=all"], candidatePath);
  let statusFailure = false;
  let dirty = false;
  if (status.status !== 0) {
    statusFailure = true;
    addError(
      `cannot read candidate worktree status: ${status.stderr || status.error}`,
      "ensure the candidate worktree is readable, then re-run the gate"
    );
  } else {
    const statusLines = status.stdout
      ? status.stdout.split(/\r?\n/).filter(Boolean).filter((line) => !untrackedOverrideLine(line))
      : [];
    if (statusLines.length > 0) {
      dirty = true;
      const sample = statusLines.slice(0, 5).join(", ");
      addError(
        `candidate worktree is dirty (worktree+index including untracked): ${sample}${statusLines.length > 5 ? ", ..." : ""}`,
        "commit or remove candidate worktree changes (AGENTS.override.md is ignored), then re-run the gate"
      );
    }
  }
  const blockedReasons = [];
  if (headMismatch) blockedReasons.push("candidate worktree HEAD does not match --candidate-sha");
  if (dirty) blockedReasons.push("candidate worktree is dirty");
  if (statusFailure) blockedReasons.push("candidate worktree status is unreadable");
  const ok = errors.length === 0;
  return {
    ok,
    errors,
    error: ok ? null : uniqueJoin(errors.map((entry) => entry.reason)),
    candidateSha,
    candidateDir: ok ? candidatePath : null,
    checkBlockedReason: blockedReasons.length > 0 ? `${blockedReasons.join("; ")}; project check not run` : null,
  };
}

function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function cleanupTempCheckWorktree(coordinator, dir) {
  git(["worktree", "remove", "--force", dir], coordinator);
  git(["worktree", "prune"], coordinator);
  rmSync(dir, { recursive: true, force: true });
}

function executeConfiguredProjectCheck({ context, config, candidateSha, verdictSha256 }) {
  const command = config.config.check;
  const baseRecord = {
    schema: 1,
    candidateSha,
    configSha256: config.fingerprint.sha256,
    command,
    verdictSha256,
  };
  if (!command.trim()) {
    return {
      ok: true,
      record: {
        ...baseRecord,
        result: "not-configured",
        exitCode: null,
        signal: null,
      },
    };
  }
  let tempDir = null;
  try {
    const base = mkdtempSync(join(tmpdir(), "delivery-gate-check-"));
    rmSync(base, { recursive: true, force: true });
    tempDir = base;
    const added = git(["worktree", "add", "--detach", tempDir, candidateSha], context.repo);
    if (added.status !== 0) {
      return {
        ok: false,
        error: `cannot create isolated candidate worktree at ${candidateSha}: ${added.stderr || added.error || added.stdout}`,
        hint: "verify the candidate commit is reachable and Git worktrees are usable, then re-run prepare",
      };
    }
    let run;
    try {
      run = spawnSync(command, {
        cwd: tempDir,
        shell: true,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch (error) {
      return {
        ok: false,
        error: `project check failed to start: ${error.message}`,
        hint: "fix the configured project check command or its launch environment, then re-run prepare",
      };
    }
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
    const tail = output.length > 800 ? output.slice(-800) : output;
    if (run.error) {
      return {
        ok: false,
        error: `project check failed to start: ${run.error.message}`,
        hint: "fix the configured project check command or its launch environment, then re-run prepare",
      };
    }
    if (run.signal || run.status === null) {
      const status = run.signal ? `signal ${run.signal}` : "no exit status";
      return {
        ok: false,
        error: `project check failed (${status})${tail ? `: ${tail}` : ""}`,
        hint: "fix the configured project check failure, then re-run prepare",
      };
    }
    if (run.status !== 0) {
      return {
        ok: false,
        error: `project check failed (exit ${run.status})${tail ? `: ${tail}` : ""}`,
        hint: "fix the configured project check failure, then re-run prepare",
      };
    }
    return {
      ok: true,
      record: {
        ...baseRecord,
        result: "passed",
        exitCode: 0,
        signal: null,
      },
    };
  } finally {
    if (tempDir) cleanupTempCheckWorktree(context.repo, tempDir);
  }
}

function validateApprovalValue(approval, expected) {
  if (!isObject(approval)) return { ok: false, error: "approval must be a JSON object" };
  const errors = [];
  const notices = [];
  for (const field of ["action", "sha", "approvedBy", "quote", "approvedAt"]) {
    if (!isNonEmptyString(approval[field])) {
      errors.push(`approval.${field} must be a non-empty string`);
    }
  }
  if (isWildcardValue(approval.approvedBy) || isWildcardValue(approval.quote)) {
    errors.push("approval approvedBy and quote must contain real user authorization, not a wildcard");
  }
  if (isNonEmptyString(approval.action)) {
    if (!ACTIONS.includes(approval.action)) {
      errors.push(`approval.action must be merge: ${approval.action}`);
    } else if (approval.action !== expected.action) {
      errors.push(`approval action ${approval.action} does not match ${expected.action}`);
    }
  }
  let sha = null;
  if (isNonEmptyString(approval.sha)) {
    const rawSha = approval.sha.trim();
    if (!HEX_OBJECT.test(rawSha)) {
      errors.push(`approval.sha must be a full 40 or 64 hex commit SHA: ${approval.sha}`);
    } else {
      sha = rawSha.toLowerCase();
      if (sha !== expected.sha.toLowerCase()) {
        errors.push(`approval sha ${sha} does not match expected ${expected.sha.toLowerCase()}`);
      }
    }
  }
  let targetBranch = approval.targetBranch;
  if (targetBranch === undefined) {
    targetBranch = expected.mainBranch;
    notices.push(`approval.targetBranch omitted; defaulted to configured main branch ${expected.mainBranch}`);
  }
  if (!isNonEmptyString(targetBranch)) {
    errors.push("approval.targetBranch must be a non-empty string");
  } else if (targetBranch !== expected.mainBranch) {
    errors.push(`approval targetBranch ${targetBranch} does not match main branch ${expected.mainBranch}`);
  }
  if (isNonEmptyString(approval.approvedAt)) {
    const approvedAt = approval.approvedAt.trim();
    if (parseIsoTime(approvedAt) === null) {
      errors.push(`approval.approvedAt must be a valid ISO time: ${approval.approvedAt}`);
    }
  }
  if (approval.expiresAt !== undefined) {
    if (!isNonEmptyString(approval.expiresAt)) {
      errors.push("approval.expiresAt must be a valid ISO time");
    } else {
      const expiresAt = approval.expiresAt.trim();
      const expiresAtMs = parseIsoTime(expiresAt);
      if (expiresAtMs === null) {
        errors.push(`approval.expiresAt must be a valid ISO time: ${approval.expiresAt}`);
      } else if (expiresAtMs <= Date.now()) {
        errors.push(`approval expired at ${expiresAt}`);
      }
    }
  }
  if (errors.length > 0) return { ok: false, error: uniqueJoin(errors) };
  return {
    ok: true,
    notices,
    approval: {
      ...approval,
      sha,
      targetBranch,
      approvedBy: approval.approvedBy.trim(),
      quote: approval.quote.trim(),
      approvedAt: approval.approvedAt.trim(),
    },
  };
}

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
    if (VERDICT_TOKEN_LINE.test(token)) return token.toUpperCase();
    return null;
  }
  const token = VERDICT_TOKEN_LINE.exec(head);
  if (token) return token[1].toUpperCase();
  if (VERDICT_CN_LINE.test(head)) return head === "验收通过" ? "PASS" : "FAIL";
  return null;
}

function formalVerdictLine(line) {
  if (isQuotedOrCodeLine(line)) return null;
  return normalizeConclusionLine(line);
}

function allowedLeadingTitle(line) {
  if (isQuotedOrCodeLine(line)) return false;
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) return true;
  if (trimmed.length > 160) return false;
  if (/[:：;；。.!?！？]$/.test(trimmed)) return false;
  if (/\b(?:example|sample|quote|quoted|transcrib\w*|excerpt)\b|示例|引用|转述|摘录|举例/i.test(trimmed)) {
    return false;
  }
  return true;
}

function parseVerdictReport(lines) {
  const notices = [];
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
  let leadingBlank = false;
  let leadingTitles = 0;
  for (let index = 0; index < content.length; index += 1) {
    const line = content[index];
    const trimmed = line.trim();
    if (trimmed === "") {
      leadingBlank = true;
      continue;
    }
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
      return {
        ok: false,
        error: `text before formal verdict conclusion is not a heading/title: ${JSON.stringify(trimmed)}`,
      };
    }
    leadingTitles += 1;
    if (leadingTitles > 3) {
      return { ok: false, error: "too many non-conclusion lines before formal verdict conclusion" };
    }
  }
  if (firstIndex === -1) {
    const hasContent = content.some((line) => line.trim() !== "");
    return {
      ok: false,
      error: hasContent ? "missing formal VERDICT: PASS or VERDICT: FAIL conclusion line" : "missing verdict line in empty report",
    };
  }
  if (leadingTitles > 0) {
    notices.push(
      `verdict conclusion was preceded by ${leadingTitles} title/heading line(s); treated as format-only decoration`,
    );
  } else if (leadingBlank) {
    notices.push("verdict conclusion was preceded by blank line(s); treated as format-only spacing");
  }
  for (let index = firstIndex + 1; index < content.length; index += 1) {
    if (content[index].trim() === "") continue;
    const additional = formalVerdictLine(content[index]);
    if (!additional) break;
    if (additional !== firstVerdict) {
      return { ok: false, error: `conflicting verdict lines: VERDICT: ${firstVerdict} and VERDICT: ${additional}` };
    }
    return { ok: false, error: `multiple verdict lines: VERDICT: ${additional}` };
  }
  return { ok: true, verdict: firstVerdict, notices };
}

function parseVerdictDocument(text) {
  const outcome = parseVerdictReport(text.split(/\r?\n/));
  return { outcome, notices: outcome.notices ?? [] };
}

function validatePrepareEvidence(value) {
  if (!isObject(value)) return { ok: false, error: "evidence must be a JSON object" };
  for (const field of ["handles", "seats", "model", "segment"]) {
    if (value[field] === undefined || value[field] === null) {
      return { ok: false, error: `evidence.${field} is required; refill the evidence JSON` };
    }
  }
  if (!isObject(value.handles)) return { ok: false, error: "evidence.handles must be an object" };
  for (const role of ["executor", "verifier"]) {
    if (value.handles[role] === undefined || value.handles[role] === null) {
      return { ok: false, error: `evidence.handles.${role} is required; refill the evidence JSON` };
    }
  }
  if (value.verdictFile !== undefined) {
    return {
      ok: false,
      error:
        "evidence.verdictFile is not accepted: prepare does not accept coordinator-supplied report paths; the independent Verifier must write the canonical handoff file directly at .rope/issues/<slug>/verdict-<candidateSha>.md",
      hint: "have the independent Verifier write .rope/issues/<slug>/verdict-<candidateSha>.md directly, then re-run prepare with evidence that omits verdictFile",
    };
  }
  for (const reserved of ["projectCheck", "check", "checkResult", "checkPassed", "configCheck"]) {
    if (Object.prototype.hasOwnProperty.call(value, reserved)) {
      return {
        ok: false,
        error: `evidence.${reserved} is not accepted: prepare executes the configured project check against the exact candidate SHA in an isolated candidate worktree; evidence cannot supply check results`,
        hint: `remove evidence.${reserved}, then re-run prepare so it runs config.check itself`,
      };
    }
  }
  return {
    ok: true,
    evidence: {
      handles: value.handles,
      seats: value.seats,
      model: value.model,
      segment: value.segment,
      authorization: value.authorization ?? null,
    },
  };
}

function runPrepare(opts, getConfig) {
  const context = resolveContext(opts);
  const coordinator = context.repo;
  const slug = requireOpt(opts, "issue");
  const candidateArg = requireOpt(opts, "candidateSha");
  const evidencePathArg = requireOpt(opts, "evidence");
  const issueDir = context.issueDir(slug);
  const failures = [];
  const addFailure = (label, message, hint) => failures.push({ label, message, hint });
  const config = getConfig(context);
  if (!config.ok) {
    addFailure(
      "CONFIG",
      config.error,
      "fix .rope/config.json fields named in the error, then re-run prepare",
    );
  }
  let bindingIdentity = null;
  if (context.external && config.ok) {
    const identity = computeBindingIdentity(context);
    const existingBinding = readRepoBinding(issueDir);
    if (!existingBinding.ok) {
      addFailure(
        "BINDING",
        existingBinding.error,
        "repair or archive the issue repository binding, then re-prepare evidence in external mode",
      );
    } else if (existingBinding.exists && existingBinding.binding.repoCommonDir !== identity.repoCommonDir) {
      addFailure(
        "BINDING",
        `repository binding mismatch: evidence is bound to ${existingBinding.binding.repoCommonDir}, current target is ${identity.repoCommonDir}`,
        "old evidence is rejected after repo move/reclone; archive old evidence, re-accept with an independent Verifier, and re-prepare in external mode",
      );
    } else {
      bindingIdentity = identity;
    }
  }

  let evidence = null;
  const loadedEvidence = loadJson(resolve(evidencePathArg), "evidence file");
  if (!loadedEvidence.ok) {
    addFailure("EVIDENCE", loadedEvidence.error, "provide coordinator-supplied evidence JSON");
  } else {
    const validatedEvidence = validatePrepareEvidence(loadedEvidence.value);
    if (!validatedEvidence.ok) {
      addFailure(
        "EVIDENCE",
        validatedEvidence.error,
        validatedEvidence.hint ??
          "refill evidence with required handles, seats, model, and segment; omit verdictFile and check-claim fields",
      );
    } else {
      evidence = validatedEvidence.evidence;
    }
  }

  const candidate = resolveCandidateContext({ candidateSha: candidateArg }, coordinator);
  const candidateSha = candidate.ok ? candidate.candidateSha : null;
  if (!candidate.ok) {
    addFailure(
      "CANDIDATE",
      candidate.error,
      uniqueJoin((candidate.errors ?? []).map((entry) => entry.hint)) ||
        "pass the exact full candidate commit SHA",
    );
  }

  const manifestPath = join(issueDir, "manifest.json");
  const manifestBytes = readBuffer(manifestPath);
  const loadedManifest = loadJson(manifestPath, "manifest.json");
  const manifestInvariant = checkManifestInvariant(coordinator, {
    mainBranch: config.ok ? config.config.delivery.mainBranch : null,
    candidateSha,
  });
  if (!manifestInvariant.ok) {
    addFailure("MANIFEST", uniqueJoin(manifestInvariant.reasons), uniqueJoin(manifestInvariant.hints));
  }
  let validatedManifest = null;
  if (manifestBytes === null) {
    addFailure(
      "MANIFEST",
      "missing manifest.json",
      "restore coordinator-side .rope/issues/<slug>/manifest.json",
    );
  } else if (!loadedManifest.ok) {
    addFailure("MANIFEST", loadedManifest.error, "fix manifest.json JSON syntax");
  } else {
    const validated = validateManifest(loadedManifest.value, slug);
    if (!validated.ok) {
      addFailure(
        "MANIFEST",
        validated.error,
        "fix manifest.json shape: issue, criteria path/blob, acceptance array, and budget object",
      );
    } else {
      validatedManifest = validated.manifest;
      if (!candidateSha) {
        addFailure(
          "MANIFEST",
          "cannot verify criteria blobs without a resolved candidate SHA",
          "resolve the exact candidate commit and re-run prepare",
        );
      } else {
        const blobReasons = [];
        const blobHints = [];
        for (const criterion of validatedManifest.criteria) {
          const blobResult = git(["rev-parse", `${candidateSha}:${criterion.path}`], coordinator);
          if (blobResult.status !== 0 || !HEX_OBJECT.test(blobResult.stdout)) {
            blobReasons.push(`criteria path missing in candidate ${candidateSha}: ${criterion.path}`);
            blobHints.push("restore the criteria file in the candidate or verify against an updated manifest");
            continue;
          }
          const actual = blobResult.stdout.toLowerCase();
          if (actual !== criterion.blob) {
            blobReasons.push(
              `criteria blob mismatch for ${criterion.path}: expected ${criterion.blob} actual ${actual}`,
            );
            blobHints.push("align candidate criteria files with the manifest blobs, then re-run prepare");
          }
        }
        if (blobReasons.length > 0) {
          addFailure("MANIFEST", uniqueJoin(blobReasons), uniqueJoin(blobHints));
        }
      }
    }
  }

  let verdictSource = null;
  let verdictNotices = [];
  let verdictOk = false;
  let verdictDoc = null;
  if (evidence && candidateSha) {
    const canonicalVerdictPath = join(issueDir, `verdict-${candidateSha}.md`);
    verdictSource = readBuffer(canonicalVerdictPath);
    if (verdictSource === null) {
      addFailure(
        "VERDICT",
        `missing canonical verifier handoff .rope/issues/${slug}/verdict-${candidateSha}.md`,
        "have the independent Verifier write the final report directly to the canonical handoff path; prepare never creates, copies, or rewrites the verdict file",
      );
    } else {
      const verdictText = verdictSource.toString("utf8");
      verdictDoc = parseVerdictDocument(verdictText);
      verdictNotices = verdictDoc.notices;
      if (!verdictDoc.outcome.ok) {
        addFailure(
          "VERDICT",
          verdictDoc.outcome.error,
          "record one unambiguous formal VERDICT: PASS or VERDICT: FAIL conclusion in the Verifier report",
        );
      } else {
        verdictOk = true;
      }
    }
  }

  const approvalOutputs = [];
  let approvalsValid = true;
  if (evidence?.authorization) {
    if (!candidateSha) {
      approvalsValid = false;
      addFailure(
        "APPROVAL",
        "cannot validate authorization without a resolved candidate SHA",
        "resolve the exact candidate commit and re-run prepare",
      );
    } else if (!config.ok) {
      approvalsValid = false;
      addFailure(
        "APPROVAL",
        "cannot validate authorization targetBranch without valid config.delivery.mainBranch",
        "fix .rope/config.json delivery fields and re-run prepare",
      );
    } else {
      for (const action of evidence.authorization.actions) {
        const approval = {
          action,
          sha: candidateSha,
          approvedBy: evidence.authorization.approvedBy,
          quote: evidence.authorization.quote,
          approvedAt: evidence.authorization.approvedAt,
          targetBranch: config.config.delivery.mainBranch,
        };
        if (evidence.authorization.expiresAt !== undefined) {
          approval.expiresAt = evidence.authorization.expiresAt;
        }
        const validatedApproval = validateApprovalValue(approval, {
          action,
          sha: candidateSha,
          mainBranch: config.config.delivery.mainBranch,
        });
        if (!validatedApproval.ok) {
          approvalsValid = false;
          addFailure(
            "APPROVAL",
            validatedApproval.error,
            "record real user authorization bound to this exact action, candidate SHA, and configured main branch",
          );
          continue;
        }
        approvalOutputs.push({
          path: join(issueDir, `approval-${action}.json`),
          bytes: Buffer.from(JSON.stringify(approval, null, 2) + "\n", "utf8"),
        });
      }
    }
  }

  let projectCheckRecord = null;
  if (
    failures.length === 0 &&
    config.ok &&
    candidate.ok &&
    evidence &&
    candidateSha &&
    validatedManifest &&
    verdictOk &&
    verdictSource &&
    approvalsValid
  ) {
    const verdictDigest = sha256(verdictSource);
    const projectCheck = executeConfiguredProjectCheck({
      context,
      config,
      candidateSha,
      verdictSha256: verdictDigest,
    });
    if (!projectCheck.ok) {
      addFailure("CHECK", projectCheck.error, projectCheck.hint);
    } else {
      projectCheckRecord = projectCheck.record;
    }
  }

  const outputs = [];
  if (
    evidence &&
    candidateSha &&
    validatedManifest &&
    verdictOk &&
    verdictSource &&
    projectCheckRecord
  ) {
    const verdictDigest = sha256(verdictSource);
    const newDispatchBytes = Buffer.from(
      JSON.stringify(
        {
          issue: slug,
          candidateSha,
          handles: evidence.handles,
          model: evidence.model,
          seats: evidence.seats,
          segment: evidence.segment,
          verdictSha256: verdictDigest,
          projectCheck: projectCheckRecord,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    outputs.push({
      path: join(issueDir, "dispatch.json"),
      bytes: newDispatchBytes,
    });
    if (evidence.authorization && approvalsValid) {
      outputs.push(...approvalOutputs);
    }
  }
  if (context.external && bindingIdentity) {
    const bindingPath = bindingPathFor(issueDir);
    const bytes = bindingBytes(bindingIdentity);
    const existing = existsSync(bindingPath) ? readBuffer(bindingPath) : null;
    if (existing === null || existing.equals(bytes)) {
      outputs.push({ path: bindingPath, bytes });
    }
  }

  const pending = [];
  for (const output of outputs) {
    if (!existsSync(output.path)) {
      pending.push(output);
      continue;
    }
    const existing = readBuffer(output.path);
    if (existing === null) {
      addFailure(
        "PREPARE",
        `cannot read existing evidence file ${output.path}`,
        "ensure existing evidence files are readable, then re-run prepare",
      );
      continue;
    }
    if (!existing.equals(output.bytes)) {
      if (output.allowReplaceExisting) {
        pending.push(output);
        continue;
      }
      addFailure(
        "PREPARE",
        `refusing to overwrite existing evidence with different content: ${output.path}`,
        "keep existing evidence or prepare a new candidate/issue evidence set; prepare never rewrites existing evidence",
      );
    }
  }

  if (failures.length > 0) {
    for (const failure of failures) {
      console.log(`FAIL ${failure.label}: ${failure.message}`);
      if (failure.hint) console.log(`HINT ${failure.label}: ${failure.hint}`);
    }
    return 1;
  }
  try {
    mkdirSync(issueDir, { recursive: true });
    for (const output of pending) writeFileSync(output.path, output.bytes);
  } catch (error) {
    console.log(`FAIL PREPARE: cannot write evidence: ${error.message}`);
    console.log("HINT PREPARE: fix the coordinator evidence directory or permissions, then re-run prepare");
    return 1;
  }
  const written = outputs.map((output) => output.path.slice(issueDir.length + 1));
  console.log(`PASS PREPARE: ${candidateSha} ${written.join(", ")}`);
  for (const notice of verdictNotices) console.log(`FORMAT (advisory): ${notice}`);
  return 0;
}

function gitRaw(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: (result.stderr ?? "").trim(),
    error: result.error ? result.error.message : "",
  };
}

function statusEntryKinds(xy) {
  const kinds = [];
  if (xy[0] !== ".") kinds.push("staged");
  if (xy[1] !== ".") kinds.push("unstaged");
  return kinds.length > 0 ? kinds.join("/") : "changed";
}

function parseWorktreeStatus(output) {
  const tokens = output.split("\0");
  const entries = [];
  let branch = null;
  let head = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token.startsWith("# branch.head ")) {
      branch = token.slice("# branch.head ".length);
      continue;
    }
    if (token.startsWith("# branch.oid ")) {
      head = token.slice("# branch.oid ".length);
      continue;
    }
    if (token.startsWith("# ")) continue;
    if (token.startsWith("? ")) {
      entries.push({ kind: "untracked", path: token.slice(2) });
      continue;
    }
    if (token.startsWith("! ")) continue;
    const ordinary = /^1 ([^\s]{2}) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) ([\s\S]*)$/.exec(token);
    if (ordinary) {
      entries.push({ kind: statusEntryKinds(ordinary[1]), path: ordinary[8] });
      continue;
    }
    const renamed = /^2 ([^\s]{2}) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) ([\s\S]*)$/.exec(token);
    if (renamed) {
      const origPath = index + 1 < tokens.length ? tokens[index + 1] : null;
      index += 1;
      entries.push({ kind: statusEntryKinds(renamed[1]), path: renamed[9], origPath });
      continue;
    }
    const unmerged = /^u ([^\s]{2}) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) ([\s\S]*)$/.exec(token);
    if (unmerged) {
      entries.push({ kind: "unmerged", path: unmerged[10] });
      continue;
    }
    entries.push({ kind: "changed", path: token.replace(/^[^ ]+ /, "") });
  }
  return { branch, head, entries };
}

function describeWorktreeEntries(entries) {
  return entries
    .map((entry) => {
      const path = JSON.stringify(entry.path);
      if (entry.origPath) {
        return `${entry.kind} ${path} (from ${JSON.stringify(entry.origPath)})`;
      }
      return `${entry.kind} ${path}`;
    })
    .join(", ");
}

async function runMerge(opts) {
  const fail = (label, reason, hint) => {
    console.log(`FAIL ${label}: ${reason}`);
    if (hint) console.log(`HINT ${label}: ${hint}`);
    return 1;
  };

  const rejectedFlags = [
    opts.issue && "--issue",
    opts.approval && "--approval",
    opts.evidence && "--evidence",
    opts.file && "--file",
    opts.payloadFile && "--payload-file",
    opts.evidenceFile && "--evidence-file",
    opts.intent && "--intent",
    opts.config !== undefined && "--config",
    opts.evidenceRoot !== undefined && "--evidence-root",
  ].filter(Boolean);
  if (rejectedFlags.length > 0) {
    return fail(
      "ARGS",
      `merge accepts only --repo/--coordinator, --target-branch, and --candidate-sha; unsupported flags: ${rejectedFlags.join(", ")}`,
      "pass the target worktree, target branch, and independently accepted full commit SHA",
    );
  }
  if (typeof opts.targetBranch !== "string" || opts.targetBranch.length === 0) {
    return fail(
      "ARGS",
      "missing required argument --target-branch <branch>",
      "pass the checked-out target branch explicitly, for example --target-branch main",
    );
  }
  if (typeof opts.candidateSha !== "string" || opts.candidateSha.length === 0) {
    return fail(
      "ARGS",
      "missing required argument --candidate-sha <full commit SHA>",
      "pass the exact full 40- or 64-character SHA accepted by the independent verifier",
    );
  }
  if (!HEX_OBJECT.test(opts.candidateSha)) {
    return fail(
      "CANDIDATE",
      `--candidate-sha must be a full 40- or 64-character commit SHA, not a branch, tag, or abbreviated SHA: ${opts.candidateSha}`,
      "pass the exact full commit SHA produced by independent acceptance; mutable refs and abbreviated SHAs are rejected",
    );
  }

  const candidateSha = opts.candidateSha.toLowerCase();
  const target = resolveRepo(opts);
  const targetBranch = opts.targetBranch;

  const statusArgs = [
    "status",
    "--porcelain=v2",
    "--branch",
    "--untracked-files=all",
    "--ignored=no",
    "-z",
  ];
  const beforeResult = gitRaw(statusArgs, target);
  if (beforeResult.status !== 0) {
    const detail = beforeResult.stderr || beforeResult.error || beforeResult.stdout.trim();
    return fail(
      "WORKTREE",
      `cannot read target worktree ${target}: ${detail}`,
      "pass --repo/--coordinator pointing to the target worktree; merge never falls back to the caller working directory",
    );
  }

  const verified = gitRaw(
    ["rev-parse", "--verify", "--end-of-options", `${candidateSha}^{commit}`],
    target,
  );
  const verifiedSha = verified.stdout.trim().toLowerCase();
  if (verified.status !== 0 || !HEX_OBJECT.test(verifiedSha) || verifiedSha !== candidateSha) {
    const detail = verified.stderr || verified.error || verified.stdout.trim() || "no such commit";
    return fail(
      "CANDIDATE",
      `${candidateSha} is not an exact commit object in target worktree ${target}: ${detail}`,
      "tag objects, trees, blobs, missing objects, and peeled commits different from the supplied SHA are rejected",
    );
  }
  const before = parseWorktreeStatus(beforeResult.stdout);
  let precheckFailed = false;
  if (!before.branch || before.branch !== targetBranch) {
    console.log(
      `FAIL BRANCH: target worktree ${target} is on ${JSON.stringify(before.branch ?? "unknown")}, expected ${JSON.stringify(targetBranch)}`,
    );
    console.log(`HINT BRANCH: check out ${JSON.stringify(targetBranch)} in the target worktree and re-run`);
    precheckFailed = true;
  }
  if (before.entries.length > 0) {
    console.log(
      `FAIL WORKTREE: target worktree ${target} on ${JSON.stringify(before.branch ?? "unknown")} is not clean: ${describeWorktreeEntries(before.entries)}`,
    );
    console.log(
      "HINT WORKTREE: commit, stash, or remove the listed paths in the target worktree; merge refuses staged, unstaged, and untracked files and will not modify or clean them",
    );
    precheckFailed = true;
  }
  if (!before.head || !HEX_OBJECT.test(before.head)) {
    console.log(`FAIL HEAD: target worktree ${target} has no resolvable commit HEAD: ${before.head ?? "unknown"}`);
    console.log("HINT HEAD: create or check out the target branch at an existing commit and re-run");
    precheckFailed = true;
  }
  if (precheckFailed) return 1;

  const beforeHead = before.head.toLowerCase();
  const ancestor = gitRaw(["merge-base", "--is-ancestor", beforeHead, candidateSha], target);
  if (ancestor.status !== 0) {
    const detail =
      ancestor.status === 1
        ? `target branch ${targetBranch} at ${beforeHead} is not an ancestor of ${candidateSha} (target already ahead or diverged)`
        : `git merge-base --is-ancestor failed: ${ancestor.stderr || ancestor.error || ancestor.stdout}`;
    return fail(
      "FAST-FORWARD",
      detail,
      "rebase or re-verify the exact candidate SHA on the current target HEAD; only fast-forward merges are allowed",
    );
  }

  const merged = gitRaw(["merge", "--ff-only", "--no-overwrite-ignore", candidateSha], target);
  if (merged.status !== 0) {
    const detail = merged.stderr || merged.error || merged.stdout || "git merge failed";
    return fail(
      "MERGE",
      `git merge --ff-only --no-overwrite-ignore ${candidateSha} failed: ${detail}`,
      "inspect the target worktree; merge does not create merge commits, clean files, or overwrite ignored/untracked files",
    );
  }

  const afterResult = gitRaw(statusArgs, target);
  if (afterResult.status !== 0) {
    const detail = afterResult.stderr || afterResult.error || afterResult.stdout.trim();
    return fail(
      "HEAD",
      `cannot verify final HEAD in target worktree ${target}: ${detail}`,
      "inspect the target worktree manually; success is reported only after reading the final HEAD",
    );
  }
  const after = parseWorktreeStatus(afterResult.stdout);
  let postcheckFailed = false;
  if (!after.head || !HEX_OBJECT.test(after.head) || after.head.toLowerCase() !== candidateSha) {
    console.log(
      `FAIL HEAD: final HEAD ${after.head ?? "unknown"} in target worktree ${target} is not the accepted candidate ${candidateSha}`,
    );
    console.log("HINT HEAD: a concurrent ref change or failed fast-forward moved HEAD away from the accepted candidate; inspect the target worktree");
    postcheckFailed = true;
  }
  if (!after.branch || after.branch !== targetBranch) {
    console.log(
      `FAIL BRANCH: final branch ${JSON.stringify(after.branch ?? "unknown")} in target worktree ${target} is not ${JSON.stringify(targetBranch)}`,
    );
    console.log("HINT BRANCH: a concurrent checkout changed the target branch; inspect the target worktree before retrying");
    postcheckFailed = true;
  }
  if (after.entries.length > 0) {
    console.log(
      `FAIL WORKTREE: target worktree ${target} is not clean after fast-forward: ${describeWorktreeEntries(after.entries)}`,
    );
    console.log("HINT WORKTREE: a concurrent change left files behind; merge did not clean or overwrite them");
    postcheckFailed = true;
  }
  if (postcheckFailed) return 1;

  console.log(`MERGED ${targetBranch} ${beforeHead} -> ${candidateSha}`);
  return 0;
}

function runPreflight(opts, getConfig) {
  const context = resolveContext(opts);
  const coordinator = context.repo;
  const slug = opts.issue;
  const config = getConfig(context);
  let failed = false;
  if (!config.ok) {
    console.log(`FAIL config: ${config.error}`);
    console.log("HINT config: fix the .rope/config.json fields named in the error and re-run preflight");
    failed = true;
  } else {
    console.log("PASS config");
  }
  const protectedPaths = [".rope/config.json", ...(config.ok ? config.config.checkScripts : [])];
  if (!slug) {
    if (config.ok) console.log(`PASS PROTECTED: precheck ${protectedPaths.join(", ")}`);
    return failed ? 1 : 0;
  }
  const issueDir = context.issueDir(slug);
  if (context.external && config.ok) {
    const binding = verifyEvidenceBinding(context, config, issueDir, {
      required: existsSync(join(issueDir, "dispatch.json")),
    });
    if (!binding.ok) {
      console.log(`FAIL BINDING: ${binding.error}`);
      console.log(`HINT BINDING: ${binding.hint}`);
      return 1;
    }
  }

  const issueRel = `.rope/issues/${slug}/manifest.json`;
  if (config.ok) {
    console.log(`PASS PROTECTED: precheck ${[...protectedPaths, issueRel].join(", ")}`);
  }
  const actualManifestPath = join(issueDir, "manifest.json");
  const loaded = loadJson(actualManifestPath, issueRel);
  if (!loaded.ok) {
    console.log(`FAIL MANIFEST ${slug}: ${loaded.error}`);
    console.log(`HINT MANIFEST ${slug}: keep coordinator-side ${issueRel} readable and re-run preflight`);
    return 1;
  }
  const validated = validateManifest(loaded.value, slug);
  if (!validated.ok) {
    console.log(`FAIL MANIFEST ${slug}: ${validated.error}`);
    console.log(`HINT MANIFEST ${slug}: fix ${issueRel} shape, paths, or blob hashes and re-run preflight`);
    return 1;
  }
  const invariant = checkManifestInvariant(coordinator, {
    mainBranch: config.ok ? config.config.delivery.mainBranch : "main",
  });
  if (!invariant.ok) {
    console.log(`FAIL MANIFEST ${slug}: ${uniqueJoin(invariant.reasons)}`);
    console.log(
      `HINT MANIFEST ${slug}: keep ${issueRel} coordinator-side and untracked; remove committed copies from target HEAD/index or target branch, then re-run preflight`,
    );
    return 1;
  }
  console.log(`PASS MANIFEST ${slug}: coordinator-side manifest verified`);
  return failed ? 1 : 0;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.log(`FAIL ARGS: ${error.message}`);
    return 1;
  }
  const getConfig = loadConfig;
  try {
    if (opts.command === "preflight") return runPreflight(opts, getConfig);
    if (opts.command === "prepare") return runPrepare(opts, getConfig);
    if (opts.command === "merge") return await runMerge(opts);
    console.log(`FAIL ARGS: unknown subcommand: ${opts.command ?? ""}`);
    return 1;
  } catch (error) {
    console.log(`FAIL ARGS: ${error.message}`);
    return 1;
  }
}

function isMainModule() {
  const arg = process.argv[1];
  if (!arg) return false;
  const own = fileURLToPath(import.meta.url);
  try {
    return resolve(arg) === resolve(own) || realpathSync(arg) === realpathSync(own);
  } catch {
    return resolve(arg) === resolve(own);
  }
}

if (isMainModule()) {
  process.exitCode = await main();
}
