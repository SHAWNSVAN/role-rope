#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const CHECK_IDS = ["G1", "G2", "G3", "G4", "G5", "H1", "F1"];
const HEX64 = /^[a-f0-9]{64}$/i;
const HEX_OBJECT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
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
    return "config.agents must be an object with executor, orchestrator, and verifier seats";
  }
  for (const role of ["executor", "orchestrator"]) {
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
    return "config.dispatch must be an object with command, agent, overrideFile, promptPrefix, closeCommand, and resumeCommand";
  }
  for (const field of ["command", "agent", "overrideFile", "promptPrefix", "closeCommand", "resumeCommand"]) {
    if (!isNonEmptyString(dispatch[field])) {
      return `config.dispatch.${field} must be a non-empty string`;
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

function validateConfig(value) {
  if (!isObject(value)) return { ok: false, error: "config must be a JSON object" };
  if (typeof value.check !== "string" || !value.check.trim()) {
    return { ok: false, error: "config.check must be a non-empty string" };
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
  return {
    ok: true,
    config: {
      check: value.check,
      checkScripts,
      seats,
      worktreeSetup,
      agents: value.agents,
      dispatch: value.dispatch,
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
  const opts = { command, waivers: [] };
  const valueFlags = new Set([
    "--repo",
    "--issue",
    "--coordinator",
    "--candidate",
    "--candidate-sha",
    "--target-branch",
    "--reason",
    "--waive",
  ]);
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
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
      case "--candidate":
        opts.candidate = value;
        break;
      case "--candidate-sha":
        opts.candidateSha = value;
        break;
      case "--target-branch":
        opts.targetBranch = value;
        break;
      case "--waive": {
        const id = value.trim().toUpperCase();
        if (!CHECK_IDS.includes(id)) throw new Error(`unknown check id for --waive: ${value}`);
        opts.waivers.push({ checkId: id, reason: null });
        break;
      }
      case "--reason": {
        const record = opts.waivers[opts.waivers.length - 1];
        if (!record || record.reason !== null) {
          throw new Error("--reason must follow --waive <check-id>");
        }
        if (!value.trim()) throw new Error("--reason must be non-empty");
        record.reason = value;
        break;
      }
    }
  }
  for (const record of opts.waivers) {
    if (!record.reason) throw new Error(`--waive ${record.checkId} requires --reason <text>`);
  }
  return opts;
}

function requireOpt(opts, name) {
  if (!opts[name]) throw new Error(`missing required argument --${name}`);
  return opts[name];
}

function loadConfig(coordinator) {
  const path = join(coordinator, ".rope", "config.json");
  const loaded = loadJson(path, ".rope/config.json");
  if (!loaded.ok) return { ok: false, error: loaded.error, path };
  const validated = validateConfig(loaded.value);
  if (!validated.ok) return { ok: false, error: validated.error, path };
  return { ok: true, config: validated.config, path };
}

function runDryRun(opts) {
  const repo = resolve(requireOpt(opts, "repo"));
  const config = loadConfig(repo);
  if (!config.ok) {
    console.log(`FAIL config: ${config.error}`);
    return 1;
  }
  console.log("PASS config");

  const validateOne = (slug, manifestPath) => {
    const loaded = loadJson(manifestPath, `.rope/issues/${slug}/manifest.json`);
    if (!loaded.ok) return loaded;
    return validateManifest(loaded.value, slug);
  };

  const slugs = [];
  if (opts.issue) {
    slugs.push(opts.issue);
  } else {
    const issuesDir = join(repo, ".rope", "issues");
    try {
      for (const entry of readdirSync(issuesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (existsSync(join(issuesDir, entry.name, "manifest.json"))) {
          slugs.push(entry.name);
        }
      }
    } catch {
      // No issues directory: config-only dry-run still passes.
    }
  }

  let failed = false;
  for (const slug of slugs) {
    const manifestPath = join(repo, ".rope", "issues", slug, "manifest.json");
    const validated = validateOne(slug, manifestPath);
    if (!validated.ok) {
      console.log(`FAIL manifest ${slug}: ${validated.error}`);
      failed = true;
    } else {
      console.log(`PASS manifest ${slug}`);
    }
  }
  return failed ? 1 : 0;
}

function loadWaiverRecords(path) {
  if (!existsSync(path)) return { ok: true, records: [] };
  const loaded = loadJson(path, "waivers.json");
  if (!loaded.ok) return loaded;
  const value = loaded.value;
  const records = Array.isArray(value) ? value : isObject(value) && Array.isArray(value.waivers) ? value.waivers : null;
  if (!records) return { ok: false, error: "waivers.json must be an array or { waivers: [] }" };
  return { ok: true, records };
}

function recordCheckId(record) {
  const id = record && (record.checkId ?? record.check);
  return typeof id === "string" ? id.toUpperCase() : "";
}

function recordCandidateSha(record) {
  return record && typeof record.candidateSha === "string" ? record.candidateSha.toLowerCase() : "";
}

function writeWaivers(opts, issueDir, candidateSha) {
  if (opts.waivers.length === 0) return { ok: true };
  const path = join(issueDir, "waivers.json");
  const loaded = loadWaiverRecords(path);
  if (!loaded.ok) return loaded;
  const records = loaded.records.slice();
  const timestamp = new Date().toISOString();
  for (const waiver of opts.waivers) {
    const exists = records.some(
      (record) => recordCheckId(record) === waiver.checkId && recordCandidateSha(record) === candidateSha,
    );
    if (exists) continue;
    records.push({
      checkId: waiver.checkId,
      reason: waiver.reason,
      candidateSha,
      waivedAt: timestamp,
    });
  }
  try {
    mkdirSync(issueDir, { recursive: true });
    writeFileSync(path, JSON.stringify(records, null, 2) + "\n");
  } catch (error) {
    return { ok: false, error: `cannot write ${path}: ${error.message}` };
  }
  return { ok: true };
}

function waiverReasons(path, candidateSha) {
  const loaded = loadWaiverRecords(path);
  const reasons = new Map();
  if (!loaded.ok) return { ok: false, error: loaded.error, reasons };
  for (const record of loaded.records) {
    if (recordCandidateSha(record) !== candidateSha) continue;
    const id = recordCheckId(record);
    if (!CHECK_IDS.includes(id)) continue;
    if (typeof record.reason === "string" && record.reason.trim()) {
      reasons.set(id, record.reason);
    }
  }
  return { ok: true, reasons };
}

function parseVerdictMetadata(text, key) {
  const pattern = new RegExp(`^${key}:[ \\t]*(.*)$`, "m");
  const match = text.match(pattern);
  if (!match) return null;
  return match[1].trim();
}

function untrackedOverrideLine(line, overrideRelPath) {
  if (!overrideRelPath || !line.startsWith("?? ")) return false;
  let candidate = line.slice(3);
  if (candidate.startsWith('"') && candidate.endsWith('"')) {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return false;
    }
  }
  return normalizeRelPath(candidate) === overrideRelPath;
}

function resolveCandidateContext(opts, coordinator, overrideFile = null) {
  const overrideRelPath = normalizeRelPath(overrideFile);
  const candidatePath = opts.candidate ? resolve(opts.candidate) : null;
  const shaArg = opts.candidateSha ? opts.candidateSha.trim().toLowerCase() : null;
  if (!candidatePath && !shaArg) {
    return { ok: false, error: "provide --candidate <path> or --candidate-sha <sha>" };
  }
  if (shaArg && !HEX_OBJECT.test(shaArg)) {
    return {
      ok: false,
      error: `--candidate-sha must be a full 40 or 64 hex commit SHA: ${opts.candidateSha}`,
    };
  }
  if (!candidatePath) {
    const resolved = git(["rev-parse", "--verify", `${shaArg}^{commit}`], coordinator);
    if (resolved.status !== 0 || !resolved.stdout) {
      return {
        ok: false,
        error: `cannot resolve candidate SHA ${shaArg}: ${resolved.stderr || resolved.error || resolved.stdout}`,
      };
    }
    return { ok: true, candidateSha: resolved.stdout.toLowerCase(), candidateDir: null };
  }
  if (samePath(candidatePath, coordinator)) {
    return {
      ok: false,
      error: `candidate path is the coordinator main worktree (${candidatePath}); refusing to run gate on main`,
    };
  }
  const candidateTop = git(["rev-parse", "--show-toplevel"], candidatePath);
  if (candidateTop.status !== 0 || !candidateTop.stdout) {
    return {
      ok: false,
      error: `cannot read candidate worktree ${candidatePath}: ${candidateTop.stderr || candidateTop.error || candidateTop.stdout}`,
    };
  }
  const coordinatorTop = git(["rev-parse", "--show-toplevel"], coordinator);
  if (coordinatorTop.status === 0 && samePath(candidateTop.stdout, coordinatorTop.stdout)) {
    return {
      ok: false,
      error: `candidate path is the coordinator main worktree (${coordinatorTop.stdout}); refusing to run gate on main`,
    };
  }
  const head = git(["rev-parse", "HEAD"], candidatePath);
  if (head.status !== 0 || !HEX_OBJECT.test(head.stdout)) {
    return {
      ok: false,
      error: `cannot read candidate HEAD: ${head.stderr || head.error || head.stdout}`,
    };
  }
  const headSha = head.stdout.toLowerCase();
  if (shaArg && headSha !== shaArg) {
    return {
      ok: false,
      error: `candidate worktree HEAD ${headSha} does not match --candidate-sha ${shaArg}`,
    };
  }
  const status = git(["status", "--porcelain", "--untracked-files=all"], candidatePath);
  if (status.status !== 0) {
    return {
      ok: false,
      error: `cannot read candidate worktree status: ${status.stderr || status.error}`,
    };
  }
  const statusLines = status.stdout
    ? status.stdout.split(/\r?\n/).filter(Boolean).filter((line) => !untrackedOverrideLine(line, overrideRelPath))
    : [];
  if (statusLines.length > 0) {
    const sample = statusLines.slice(0, 5).join(", ");
    return {
      ok: false,
      error: `candidate worktree is dirty (worktree+index including untracked): ${sample}${statusLines.length > 5 ? ", ..." : ""}`,
    };
  }
  return { ok: true, candidateSha: headSha, candidateDir: candidatePath };
}

function cleanupTempWorktree(coordinator, dir) {
  git(["worktree", "remove", "--force", dir], coordinator);
  git(["worktree", "prune"], coordinator);
  rmSync(dir, { recursive: true, force: true });
}

async function evaluate(opts, options = {}) {
  const coordinator = resolve(requireOpt(opts, "coordinator"));
  const slug = requireOpt(opts, "issue");
  const issueDir = join(coordinator, ".rope", "issues", slug);
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");

  const config = loadConfig(coordinator);
  const overrideFile =
    config.ok && config.config.dispatch && isNonEmptyString(config.config.dispatch.overrideFile)
      ? config.config.dispatch.overrideFile
      : null;
  const candidateCtx = resolveCandidateContext(opts, coordinator, overrideFile);
  if (!candidateCtx.ok) {
    console.log(`FAIL CANDIDATE: ${candidateCtx.error}`);
    return { ok: false, candidateSha: null };
  }
  const candidateSha = candidateCtx.candidateSha;
  const candidateDir = candidateCtx.candidateDir;

  if (opts.waivers.length > 0) {
    const written = writeWaivers(opts, issueDir, candidateSha);
    if (!written.ok) {
      console.log(`FAIL WAIVER: ${written.error}`);
      return { ok: false, candidateSha };
    }
  }

  const waivers = waiverReasons(join(issueDir, "waivers.json"), candidateSha);
  if (!waivers.ok) {
    console.log(`FAIL WAIVER: ${waivers.error}`);
    return { ok: false, candidateSha };
  }
  const verdictName = `verdict-${candidateSha}.md`;
  const verdictPath = join(issueDir, verdictName);
  const results = [];
  const add = (id, ok, reason) => results.push({ id, ok, reason });

  {
    const verdictText = readText(verdictPath);
    if (verdictText === null) {
      add("G1", false, `missing ${verdictName}`);
    } else {
      const lines = verdictText.split(/\r?\n/);
      if (!lines.some((line) => line.trim() === "VERDICT: PASS")) {
        add("G1", false, `${verdictName} has no raw VERDICT: PASS line`);
      } else {
        add("G1", true, `verdict ${verdictName} has VERDICT: PASS`);
      }
    }
  }

  {
    const manifestBytes = readBuffer(manifestPath);
    const dispatch = loadJson(dispatchPath, "dispatch.json");
    if (manifestBytes === null) {
      add("G2", false, "missing manifest.json");
    } else if (!dispatch.ok) {
      add("G2", false, dispatch.error);
    } else if (!isObject(dispatch.value)) {
      add("G2", false, "dispatch.json must be a JSON object");
    } else {
      const expected = dispatch.value.manifestSha256;
      if (typeof expected !== "string" || !HEX64.test(expected)) {
        add("G2", false, "dispatch.json manifestSha256 is missing or not 64 hex characters");
      } else {
        const actual = sha256(manifestBytes);
        if (actual !== expected.toLowerCase()) {
          add("G2", false, `manifest sha256 mismatch: current ${actual} != dispatch ${expected.toLowerCase()}`);
        } else {
          add("G2", true, `manifest sha256 matches dispatch (${actual})`);
        }
      }
    }
  }

  {
    const loaded = loadJson(manifestPath, "manifest.json");
    if (!loaded.ok) {
      add("G3", false, loaded.error);
    } else {
      const validated = validateManifest(loaded.value, slug);
      if (!validated.ok) {
        add("G3", false, validated.error);
      } else {
        let failure = null;
        for (const criterion of validated.manifest.criteria) {
          const blobResult = git(["rev-parse", `${candidateSha}:${criterion.path}`], coordinator);
          if (blobResult.status !== 0 || !HEX_OBJECT.test(blobResult.stdout)) {
            failure = `criteria path missing in candidate ${candidateSha}: ${criterion.path}`;
            break;
          }
          const actual = blobResult.stdout.toLowerCase();
          if (actual !== criterion.blob) {
            failure = `criteria blob mismatch for ${criterion.path}: expected ${criterion.blob} actual ${actual}`;
            break;
          }
        }
        if (failure) add("G3", false, failure);
        else add("G3", true, `${validated.manifest.criteria.length} criteria blobs match`);
      }
    }
  }

  {
    if (!config.ok) {
      add("G4", false, config.error);
    } else {
      const targetRef = options.targetBranch ?? "HEAD";
      const targetCommit = git(["rev-parse", "--verify", `${targetRef}^{commit}`], coordinator);
      if (targetCommit.status !== 0) {
        add("G4", false, `cannot resolve target ref ${targetRef}: ${targetCommit.stderr || targetCommit.error}`);
      } else {
        const mergeBase = git(["merge-base", targetCommit.stdout, candidateSha], coordinator);
        if (mergeBase.status !== 0 || !mergeBase.stdout) {
          add("G4", false, `cannot find merge-base between ${targetRef} and candidate: ${mergeBase.stderr || mergeBase.error}`);
        } else {
          const diff = git(["diff", "--name-only", `${mergeBase.stdout}..${candidateSha}`], coordinator);
          if (diff.status !== 0) {
            add("G4", false, `git diff failed: ${diff.stderr || diff.error}`);
          } else {
            const changed = diff.stdout
              ? diff.stdout.split(/\r?\n/).map((line) => normalizeRelPath(line)).filter(Boolean)
              : [];
            const protectedPaths = new Set([
              ".rope/config.json",
              `.rope/issues/${slug}/manifest.json`,
              ...config.config.checkScripts,
            ]);
            const hits = changed.filter((path) => protectedPaths.has(path));
            if (hits.length > 0) {
              add("G4", false, `candidate modified protected files: ${hits.join(", ")}`);
            } else {
              add("G4", true, `candidate diff does not touch ${protectedPaths.size} protected path(s)`);
            }
          }
        }
      }
    }
  }

  {
    if (!config.ok) {
      add("G5", false, config.error);
    } else {
      let tempDir = null;
      try {
        let runDir = candidateDir;
        if (!runDir) {
          const base = mkdtempSync(join(tmpdir(), "merge-gate-wt-"));
          rmSync(base, { recursive: true, force: true });
          tempDir = base;
          const added = git(["worktree", "add", "--detach", base, candidateSha], coordinator);
          if (added.status !== 0) {
            add(
              "G5",
              false,
              `cannot create temporary worktree at ${candidateSha}: ${added.stderr || added.error || added.stdout}`,
            );
          } else {
            runDir = base;
          }
        }
        if (runDir) {
          const run = spawnSync(config.config.check, {
            cwd: runDir,
            shell: true,
            encoding: "utf8",
          });
          if (run.status === 0) {
            add("G5", true, "check command exited 0");
          } else {
            const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
            const tail = output.length > 800 ? output.slice(-800) : output;
            const status = run.status === null ? `signal ${run.signal}` : `exit ${run.status}`;
            const error = run.error ? ` (${run.error.message})` : "";
            add("G5", false, `check command failed (${status})${error}${tail ? `: ${tail}` : ""}`);
          }
        }
      } finally {
        if (tempDir) cleanupTempWorktree(coordinator, tempDir);
      }
    }
  }

  {
    const dispatch = loadJson(dispatchPath, "dispatch.json");
    const verdictText = readText(verdictPath);
    if (!dispatch.ok) {
      add("H1", false, dispatch.error);
    } else if (!isObject(dispatch.value)) {
      add("H1", false, "dispatch.json must be a JSON object");
    } else if (!isObject(dispatch.value.handles)) {
      add("H1", false, "dispatch.json handles must be an object");
    } else if (verdictText === null) {
      add("H1", false, `missing ${verdictName}`);
    } else {
      const handles = dispatch.value.handles;
      const verifier = handles.verifier;
      const executor = handles.executor;
      const orchestrator = handles.orchestrator;
      const verdictHandle = parseVerdictMetadata(verdictText, "Verifier-Handle");
      const verdictManifest = parseVerdictMetadata(verdictText, "Manifest-SHA256");
      let failure = null;
      if (typeof verifier !== "string" || !verifier.trim()) {
        failure = "dispatch.json handles.verifier is missing";
      } else if (!verdictHandle) {
        failure = "verdict file has no Verifier-Handle: line";
      } else if (verdictHandle !== verifier.trim()) {
        failure = `verdict Verifier-Handle (${verdictHandle}) does not match dispatch verifier (${verifier.trim()})`;
      } else if (typeof executor === "string" && executor.trim() && verdictHandle === executor.trim()) {
        failure = `verifier handle (${verdictHandle}) equals executor handle`;
      } else if (typeof orchestrator === "string" && orchestrator.trim() && verdictHandle === orchestrator.trim()) {
        failure = `verifier handle (${verdictHandle}) equals orchestrator handle`;
      } else if (verdictManifest === null) {
        failure = "verdict file has no Manifest-SHA256: line";
      } else if (!HEX64.test(verdictManifest)) {
        failure = `verdict Manifest-SHA256 is not 64 hex characters: ${verdictManifest}`;
      } else {
        const anchor = dispatch.value.manifestSha256;
        if (typeof anchor !== "string" || !HEX64.test(anchor)) {
          failure = "dispatch.json manifestSha256 is missing or not 64 hex characters";
        } else if (verdictManifest.toLowerCase() !== anchor.toLowerCase()) {
          failure = `verdict Manifest-SHA256 (${verdictManifest.toLowerCase()}) does not match dispatch manifestSha256 (${anchor.toLowerCase()})`;
        }
      }
      if (failure) add("H1", false, failure);
      else add("H1", true, `verifier handle ${verdictHandle} is distinct and matches dispatch`);
    }
  }

  {
    const targetRef = options.targetBranch ?? "HEAD";
    const targetCommit = git(["rev-parse", "--verify", `${targetRef}^{commit}`], coordinator);
    if (targetCommit.status !== 0 || !HEX_OBJECT.test(targetCommit.stdout)) {
      add("F1", false, `cannot resolve target ref ${targetRef}: ${targetCommit.stderr || targetCommit.error}`);
    } else {
      const ancestor = git(["merge-base", "--is-ancestor", targetCommit.stdout, candidateSha], coordinator);
      if (ancestor.status !== 0) {
        add(
          "F1",
          false,
          `target ${targetRef} (${targetCommit.stdout}) is not an ancestor of candidate ${candidateSha}; rebase candidate onto ${targetRef} and re-verify`,
        );
      } else {
        const status = git(["status", "--porcelain", "--untracked-files=no"], coordinator);
        if (status.status !== 0) {
          add("F1", false, `cannot read coordinator checkout status: ${status.stderr || status.error}`);
        } else if (status.stdout) {
          const changes = status.stdout.split(/\r?\n/).filter(Boolean).slice(0, 5).join(", ");
          add(
            "F1",
            false,
            `coordinator main checkout has staged/unstaged tracked changes: ${changes}; clean it before merging`,
          );
        } else {
          add("F1", true, `target ${targetRef} is an ancestor of candidate and coordinator checkout is clean`);
        }
      }
    }
  }

  const failures = [];
  for (const result of results) {
    if (result.ok) {
      console.log(`PASS ${result.id}: ${result.reason}`);
      continue;
    }
    const waiver = waivers.reasons.get(result.id);
    if (waiver) {
      console.log(`PASS ${result.id} (waived: ${waiver}): ${result.reason}`);
      continue;
    }
    console.log(`FAIL ${result.id}: ${result.reason}`);
    failures.push(result.id);
  }

  if (failures.length > 0) {
    console.log(`merge-gate failed: ${failures.join(", ")}`);
    return { ok: false, candidateSha };
  }
  return { ok: true, candidateSha };
}

async function runCheck(opts) {
  const outcome = await evaluate(opts);
  return outcome.ok ? 0 : 1;
}

async function runMerge(opts) {
  const targetBranch = requireOpt(opts, "targetBranch");
  const coordinator = resolve(opts.coordinator);
  const outcome = await evaluate(opts, { targetBranch });
  if (!outcome.ok) return 1;

  const targetRef = `refs/heads/${targetBranch}`;
  const targetCommit = git(["rev-parse", "--verify", targetRef], coordinator);
  if (targetCommit.status !== 0) {
    console.log(`FAIL MERGE: target branch ${targetBranch} not found: ${targetCommit.stderr || targetCommit.error}`);
    return 1;
  }
  const ancestor = git(["merge-base", "--is-ancestor", targetCommit.stdout, outcome.candidateSha], coordinator);
  if (ancestor.status !== 0) {
    console.log(`FAIL MERGE: ${targetBranch} cannot fast-forward to ${outcome.candidateSha}`);
    return 1;
  }

  const current = git(["symbolic-ref", "--quiet", "--short", "HEAD"], coordinator);
  if (current.status === 0 && current.stdout === targetBranch) {
    const merged = git(["merge", "--ff-only", outcome.candidateSha], coordinator);
    if (merged.status !== 0) {
      console.log(`FAIL MERGE: git merge --ff-only failed: ${merged.stderr || merged.error || merged.stdout}`);
      return 1;
    }
  } else {
    const updated = git(["update-ref", targetRef, outcome.candidateSha, targetCommit.stdout], coordinator);
    if (updated.status !== 0) {
      console.log(`FAIL MERGE: update-ref failed: ${updated.stderr || updated.error}`);
      return 1;
    }
  }
  console.log(`MERGED ${targetBranch} ${targetCommit.stdout} -> ${outcome.candidateSha}`);
  return 0;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.log(`FAIL ARGS: ${error.message}`);
    return 1;
  }
  try {
    if (opts.command === "dry-run") return runDryRun(opts);
    if (opts.command === "check") return await runCheck(opts);
    if (opts.command === "merge") return await runMerge(opts);
    console.log(`FAIL ARGS: unknown subcommand: ${opts.command ?? ""}`);
    return 1;
  } catch (error) {
    console.log(`FAIL ARGS: ${error.message}`);
    return 1;
  }
}

process.exitCode = await main();
