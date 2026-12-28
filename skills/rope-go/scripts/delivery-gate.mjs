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
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CHECK_IDS = ["G1", "G2", "G3", "G4", "G5", "H1", "F1"];
const WORKTREE_OVERRIDE = "AGENTS.override.md";
const ACTIONS = ["merge", "push", "publish"];
const CHECK_CACHE_FILE = "check-cache.json";
const CHECK_CACHE_SCHEMA = 1;
const HEX64 = /^[a-f0-9]{64}$/i;
const HEX_OBJECT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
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
  for (const field of ["mainBranch", "remote", "publishCommand", "versionCommand", "tagPrefix"]) {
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
        remote: delivery.remote ?? "origin",
        publishCommand: delivery.publishCommand,
        versionCommand: delivery.versionCommand,
        tagPrefix: delivery.tagPrefix ?? "v",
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
  const opts = { command, waivers: [] };
  const valueFlags = new Set([
    "--repo",
    "--issue",
    "--coordinator",
    "--candidate",
    "--candidate-sha",
    "--target-branch",
    "--approval",
    "--evidence",
    "--reason",
    "--waive",
  ]);
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--check-only") {
      opts.checkOnly = true;
      continue;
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
      case "--candidate":
        opts.candidate = value;
        break;
      case "--candidate-sha":
        opts.candidateSha = value;
        break;
      case "--target-branch":
        opts.targetBranch = value;
        break;
      case "--approval":
        opts.approval = value;
        break;
      case "--evidence":
        opts.evidence = value;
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

function resolveRepo(opts) {
  const value = opts.coordinator ?? opts.repo;
  if (!value) throw new Error("missing required argument --coordinator <path> (or --repo <path>)");
  return resolve(value);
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
  const repo = resolveRepo(opts);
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
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (line.trim() === "") continue;
    const match = /^([A-Za-z0-9-]+):[ \t]*(.*)$/.exec(line);
    if (!match || !VERDICT_METADATA_KEYS.has(match[1])) break;
    if (match[1] === key) return match[2].trim();
  }
  return null;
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

function localUntrackedLine(line) {
  const rel = untrackedPath(line);
  if (!rel) return false;
  return rel === WORKTREE_OVERRIDE || rel === ".rope" || rel.startsWith(".rope/");
}

function resolveCandidateContext(opts, coordinator) {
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
    ? status.stdout.split(/\r?\n/).filter(Boolean).filter((line) => !untrackedOverrideLine(line))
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

function realpathOrResolve(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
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

function fileFingerprint(path) {
  const bytes = readBuffer(path);
  return bytes === null ? { exists: false, sha256: null } : { exists: true, sha256: sha256(bytes) };
}

function statFingerprint(path) {
  try {
    const info = statSync(path);
    return {
      path: realpathOrResolve(path),
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      ino: info.ino,
    };
  } catch {
    return null;
  }
}

function environmentFingerprint() {
  const serialized = Object.keys(process.env)
    .sort()
    .map((key) => `${key}\u0000${process.env[key] ?? ""}`)
    .join("\u0001");
  return sha256(serialized);
}

function resolveCommandExecutable(command, cwd) {
  const match = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*("([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  if (!match) return null;
  const token = match[2] ?? match[3] ?? match[4];
  if (!token) return null;
  if (token.includes("/") || (process.platform === "win32" && token.includes("\\"))) {
    const candidate = isAbsolute(token) ? token : resolve(cwd, token);
    return existsSync(candidate) ? realpathOrResolve(candidate) : null;
  }
  const pathEnv = process.env.PATH ?? process.env.Path ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = resolve(dir, token);
    try {
      if (statSync(candidate).isFile()) return realpathSync(candidate);
    } catch {
      continue;
    }
  }
  return null;
}

function toolchainFingerprint(command, cwd) {
  const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
  const executable = resolveCommandExecutable(command, cwd);
  return {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    nodeExecutable: statFingerprint(process.execPath),
    shell: statFingerprint(shell),
    commandExecutable: executable ? statFingerprint(executable) : null,
  };
}

function checkWorktreeFingerprint(candidateDir) {
  if (!candidateDir) {
    return {
      provable: true,
      reason: null,
      kind: "detached-worktree",
      mode: "clean-tree-at-candidate-sha",
      override: { exists: false, sha256: null },
      untracked: [],
      ignored: [],
    };
  }
  const status = git(["status", "--porcelain", "--untracked-files=all"], candidateDir);
  if (status.status !== 0) {
    return { provable: false, reason: "cannot read candidate worktree status" };
  }
  const lines = status.stdout ? status.stdout.split(/\r?\n/).filter(Boolean) : [];
  const unexpected = lines.filter((line) => !untrackedOverrideLine(line));
  if (unexpected.length > 0) {
    return {
      provable: false,
      reason: `candidate worktree changed: ${unexpected.slice(0, 5).join(", ")}`,
    };
  }
  const ignored = git(["ls-files", "--others", "--ignored", "--exclude-standard"], candidateDir);
  if (ignored.status !== 0) {
    return { provable: false, reason: "cannot inspect ignored files in candidate worktree" };
  }
  const ignoredFiles = ignored.stdout ? ignored.stdout.split(/\r?\n/).filter(Boolean) : [];
  if (ignoredFiles.length > 0) {
    return {
      provable: false,
      reason: `ignored files present: ${ignoredFiles.slice(0, 5).join(", ")}`,
    };
  }
  const overridePath = join(candidateDir, WORKTREE_OVERRIDE);
  return {
    provable: true,
    reason: null,
    kind: "candidate-worktree",
    mode: "clean-tracked-tree",
    override: existsSync(overridePath) ? fileFingerprint(overridePath) : { exists: false, sha256: null },
    untracked: lines.map((line) => untrackedPath(line)).filter(Boolean),
    ignored: [],
  };
}

function collectCheckFingerprint({ config, coordinator, candidateSha, candidateDir, runDir }) {
  const worktree = checkWorktreeFingerprint(candidateDir);
  const checkScriptFiles = config.config.checkScripts.map((rel) => ({
    path: rel,
    execution: fileFingerprint(join(runDir, rel)),
    coordinator: fileFingerprint(join(coordinator, rel)),
  }));
  return {
    provable: worktree.provable,
    reason: worktree.reason,
    fingerprint: {
      schemaVersion: CHECK_CACHE_SCHEMA,
      candidateSha,
      checkCommand: config.config.check,
      checkScripts: config.config.checkScripts,
      execution: {
        mode: candidateDir ? "candidate-worktree" : "detached-worktree",
        coordinatorRoot: realpathOrResolve(coordinator),
        directory: candidateDir ? realpathOrResolve(candidateDir) : `detached:${candidateSha}`,
      },
      config: {
        coordinator: fileFingerprint(config.path),
        execution: fileFingerprint(join(runDir, ".rope", "config.json")),
      },
      checkScriptFiles,
      worktreeState: worktree,
      environment: environmentFingerprint(),
      toolchain: toolchainFingerprint(config.config.check, runDir),
    },
  };
}

function readCheckCache(path) {
  const text = readText(path);
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    if (!isObject(value)) return null;
    if (value.schemaVersion !== CHECK_CACHE_SCHEMA) return null;
    if (value.checkId !== "G5" || value.result !== "PASS") return null;
    if (!isObject(value.fingerprint)) return null;
    return value;
  } catch {
    return null;
  }
}

function cacheMismatchReason(record, fingerprint) {
  if (!record) return "no cached project check PASS";
  const old = record.fingerprint;
  if (old.candidateSha !== fingerprint.candidateSha) return "candidate SHA changed";
  if (old.checkCommand !== fingerprint.checkCommand) return "resolved check command changed";
  if (stableSerialize(old.execution) !== stableSerialize(fingerprint.execution)) {
    return "execution directory changed";
  }
  if (stableSerialize(old.config) !== stableSerialize(fingerprint.config)) return "config changed";
  if (
    stableSerialize(old.checkScripts) !== stableSerialize(fingerprint.checkScripts) ||
    stableSerialize(old.checkScriptFiles) !== stableSerialize(fingerprint.checkScriptFiles)
  ) {
    return "check scripts changed";
  }
  if (stableSerialize(old.worktreeState) !== stableSerialize(fingerprint.worktreeState)) {
    return "worktree state changed";
  }
  if (old.environment !== fingerprint.environment) return "environment variables changed";
  if (stableSerialize(old.toolchain) !== stableSerialize(fingerprint.toolchain)) return "toolchain changed";
  return "cached fingerprint no longer matches";
}

function writeCheckCache(path, candidateSha, fingerprint) {
  try {
    writeFileSync(
      path,
      JSON.stringify(
        {
          schemaVersion: CHECK_CACHE_SCHEMA,
          checkId: "G5",
          result: "PASS",
          candidateSha,
          fingerprint,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    return true;
  } catch {
    return false;
  }
}

function clearCheckCache(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    return;
  }
}

async function evaluate(opts, options = {}) {
  const coordinator = resolveRepo(opts);
  const slug = requireOpt(opts, "issue");
  const issueDir = join(coordinator, ".rope", "issues", slug);
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");

  const config = loadConfig(coordinator);
  const candidateCtx = resolveCandidateContext(opts, coordinator);
  if (!candidateCtx.ok) {
    console.log(`FAIL CANDIDATE: ${candidateCtx.error}`);
    return { ok: false, candidateSha: null };
  }
  const candidateSha = candidateCtx.candidateSha;
  const candidateDir = candidateCtx.candidateDir;

  let approval = null;
  const formatNotices = [];
  if (options.requireApproval) {
    const checked = validateApproval(opts, {
      action: "merge",
      sha: candidateSha,
      mainBranch: options.mainBranch,
    });
    if (!checked.ok) {
      console.log(`FAIL APPROVAL: ${checked.error}`);
      return { ok: false, candidateSha };
    }
    approval = checked.approval;
    for (const notice of checked.notices ?? []) formatNotices.push(notice);
    console.log(`PASS APPROVAL: merge approved by ${approval.approvedBy}`);
  }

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
  const add = (id, ok, reason, meta = {}) => results.push({ id, ok, reason, ...meta });

  {
    const verdictText = readText(verdictPath);
    if (verdictText === null) {
      add("G1", false, `missing ${verdictName}`);
    } else {
      const extracted = extractVerdictReportLines(verdictText);
      for (const notice of extracted.notices) formatNotices.push(notice);
      const outcome = parseVerdictReport(extracted.lines);
      for (const notice of outcome.notices ?? []) formatNotices.push(notice);
      if (!outcome.ok) {
        add("G1", false, `${verdictName}: ${outcome.error}`);
      } else if (outcome.verdict !== "PASS") {
        add("G1", false, `${verdictName} has VERDICT: ${outcome.verdict}`);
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
      const dispatchCandidate = dispatch.value.candidateSha;
      if (
        dispatchCandidate !== undefined &&
        (typeof dispatchCandidate !== "string" || dispatchCandidate.trim().toLowerCase() !== candidateSha)
      ) {
        add(
          "G2",
          false,
          `dispatch.json candidateSha ${String(dispatchCandidate)} does not match candidate ${candidateSha}`,
        );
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
    } else if (!config.config.check.trim()) {
      clearCheckCache(join(issueDir, CHECK_CACHE_FILE));
      add("G5", false, "未配置项目检查 (config.check is empty; no project check configured)", {
        skipped: true,
      });
    } else {
      let tempDir = null;
      try {
        let runDir = candidateDir;
        if (!runDir) {
          const base = mkdtempSync(join(tmpdir(), "delivery-gate-wt-"));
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
          const cachePath = join(issueDir, CHECK_CACHE_FILE);
          const collected = collectCheckFingerprint({
            config,
            coordinator,
            candidateSha,
            candidateDir,
            runDir,
          });
          const cached = readCheckCache(cachePath);
          const hit =
            collected.provable &&
            cached !== null &&
            typeof cached.candidateSha === "string" &&
            cached.candidateSha.toLowerCase() === candidateSha &&
            stableSerialize(cached.fingerprint) === stableSerialize(collected.fingerprint);
          if (hit) {
            add(
              "G5",
              true,
              `project check PASS reused for ${candidateSha}; command/config/scripts/execution directory/worktree/env/toolchain unchanged`,
            );
          } else {
            const missReason = collected.provable
              ? cacheMismatchReason(cached, collected.fingerprint)
              : collected.reason;
            const run = spawnSync(config.config.check, {
              cwd: runDir,
              shell: true,
              encoding: "utf8",
            });
            if (run.status === 0) {
              const saved = collected.provable
                ? writeCheckCache(cachePath, candidateSha, collected.fingerprint)
                : false;
              if (!collected.provable) clearCheckCache(cachePath);
              add(
                "G5",
                true,
                `check command exited 0 (cache miss: ${missReason})${collected.provable && !saved ? " (cache not saved)" : ""}`,
              );
            } else {
              clearCheckCache(cachePath);
              const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
              const tail = output.length > 800 ? output.slice(-800) : output;
              const status = run.status === null ? `signal ${run.signal}` : `exit ${run.status}`;
              const error = run.error ? ` (${run.error.message})` : "";
              add(
                "G5",
                false,
                `check command failed (${status})${error}${tail ? `: ${tail}` : ""} (cache miss: ${missReason})`,
              );
            }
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
      const verdictCandidate = parseVerdictMetadata(verdictText, "Candidate-SHA");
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
      } else if (verdictCandidate === null) {
        failure = "verdict file has no Candidate-SHA: line";
      } else if (verdictCandidate.toLowerCase() !== candidateSha.toLowerCase()) {
        failure = `verdict Candidate-SHA (${verdictCandidate}) does not match candidate ${candidateSha}`;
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

  for (const notice of formatNotices) {
    console.log(`FORMAT (advisory): ${notice}`);
  }

  const failures = [];
  for (const result of results) {
    if (result.skipped) {
      console.log(`SKIP ${result.id}: ${result.reason}`);
      continue;
    }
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
    console.log(`delivery-gate failed: ${failures.join(", ")}`);
    return { ok: false, candidateSha };
  }
  return { ok: true, candidateSha, approval };
}

function validateApproval(opts, expected) {
  if (!opts.approval) return { ok: false, error: "missing required argument --approval <file>" };
  const loaded = loadJson(resolve(opts.approval), "approval file");
  if (!loaded.ok) return loaded;
  return validateApprovalValue(loaded.value, expected);
}

function validateApprovalValue(approval, expected) {
  if (!isObject(approval)) return { ok: false, error: "approval must be a JSON object" };
  for (const field of ["action", "sha", "approvedBy", "quote", "approvedAt"]) {
    if (!isNonEmptyString(approval[field])) {
      return { ok: false, error: `approval.${field} must be a non-empty string` };
    }
  }
  if (isWildcardValue(approval.approvedBy) || isWildcardValue(approval.quote)) {
    return { ok: false, error: "approval approvedBy and quote must contain real user authorization, not a wildcard" };
  }
  if (!ACTIONS.includes(approval.action)) {
    return { ok: false, error: `approval.action must be one of merge, push, publish: ${approval.action}` };
  }
  if (approval.action !== expected.action) {
    return { ok: false, error: `approval action ${approval.action} does not match ${expected.action}` };
  }
  const notices = [];
  const sha = approval.sha.trim().toLowerCase();
  if (!HEX_OBJECT.test(approval.sha.trim())) {
    return { ok: false, error: `approval.sha must be a full 40 or 64 hex commit SHA: ${approval.sha}` };
  }
  if (sha !== expected.sha.toLowerCase()) {
    return { ok: false, error: `approval sha ${sha} does not match expected ${expected.sha.toLowerCase()}` };
  }
  let targetBranch = approval.targetBranch;
  if (targetBranch === undefined) {
    targetBranch = expected.mainBranch;
    notices.push(`approval.targetBranch omitted; defaulted to configured main branch ${expected.mainBranch}`);
  }
  if (!isNonEmptyString(targetBranch)) {
    return { ok: false, error: "approval.targetBranch must be a non-empty string" };
  }
  if (targetBranch !== expected.mainBranch) {
    return {
      ok: false,
      error: `approval targetBranch ${targetBranch} does not match main branch ${expected.mainBranch}`,
    };
  }
  const approvedAt = approval.approvedAt.trim();
  if (parseIsoTime(approvedAt) === null) {
    return { ok: false, error: `approval.approvedAt must be a valid ISO time: ${approval.approvedAt}` };
  }
  if (approval.expiresAt !== undefined) {
    if (!isNonEmptyString(approval.expiresAt)) {
      return { ok: false, error: "approval.expiresAt must be a valid ISO time" };
    }
    const expiresAt = approval.expiresAt.trim();
    const expiresAtMs = parseIsoTime(expiresAt);
    if (expiresAtMs === null) {
      return { ok: false, error: `approval.expiresAt must be a valid ISO time: ${approval.expiresAt}` };
    }
    if (expiresAtMs <= Date.now()) {
      return { ok: false, error: `approval expired at ${expiresAt}` };
    }
  }
  return {
    ok: true,
    notices,
    approval: {
      ...approval,
      sha,
      targetBranch,
      approvedBy: approval.approvedBy.trim(),
      quote: approval.quote.trim(),
      approvedAt,
    },
  };
}

const VERDICT_METADATA_KEYS = new Set(["Candidate-SHA", "Manifest-SHA256", "Verifier-Handle"]);
const VERDICT_CONCLUSION = /^VERDICT:\s*(PASS|FAIL)(?:\s+--\s+\S.*)?$/;

function isFenceLine(line) {
  return /^\s{0,3}(?:```|~~~)/.test(line);
}

function isQuotedOrCodeLine(line) {
  return /^\s{0,3}>/.test(line) || /^\s{0,3}(?:[-*+]|\d+\.)\s+/.test(line) || /^(?:\t| {4})/.test(line);
}

function formalVerdictLine(line) {
  if (isQuotedOrCodeLine(line)) return null;
  const match = VERDICT_CONCLUSION.exec(line.trim());
  return match ? match[1] : null;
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

function extractVerdictReportLines(text) {
  const lines = text.split(/\r?\n/);
  let index = 0;
  let skippedBlank = false;
  const notices = [];
  while (index < lines.length) {
    if (lines[index].trim() === "") {
      skippedBlank = true;
      index += 1;
      continue;
    }
    const match = /^([A-Za-z0-9-]+):/.exec(lines[index]);
    if (!match || !VERDICT_METADATA_KEYS.has(match[1])) break;
    index += 1;
  }
  if (skippedBlank && index < lines.length) {
    notices.push("verdict has blank line(s) in or after its metadata header");
  }
  return { lines: lines.slice(index), notices };
}

function parseVerdictBuffer(buffer) {
  return parseVerdictReport(buffer.toString("utf8").split(/\r?\n/));
}

function validatePrepareEvidence(value) {
  if (!isObject(value)) return { ok: false, error: "evidence must be a JSON object" };
  if (!isObject(value.handles)) return { ok: false, error: "evidence.handles must be an object" };
  const handles = {};
  for (const role of ["executor", "verifier"]) {
    if (!isNonEmptyString(value.handles[role])) {
      return { ok: false, error: `evidence.handles.${role} must be a non-empty string` };
    }
    handles[role] = value.handles[role].trim();
  }
  if (value.handles.orchestrator !== undefined && value.handles.orchestrator !== null) {
    if (!isNonEmptyString(value.handles.orchestrator)) {
      return { ok: false, error: "evidence.handles.orchestrator must be a non-empty string when present" };
    }
    handles.orchestrator = value.handles.orchestrator.trim();
  } else {
    handles.orchestrator = null;
  }
  if (handles.verifier === handles.executor) {
    return { ok: false, error: "evidence.handles.verifier must differ from evidence.handles.executor" };
  }
  if (handles.orchestrator !== null && handles.verifier === handles.orchestrator) {
    return { ok: false, error: "evidence.handles.verifier must differ from evidence.handles.orchestrator" };
  }
  if (!isObject(value.seats)) return { ok: false, error: "evidence.seats must be an object" };
  if (!isNonEmptyString(value.model)) return { ok: false, error: "evidence.model must be a non-empty string" };
  if (!isNonEmptyString(value.segment)) return { ok: false, error: "evidence.segment must be a non-empty string" };
  if (!isNonEmptyString(value.verdictFile)) {
    return { ok: false, error: "evidence.verdictFile must be a non-empty path string" };
  }

  let authorization = null;
  if (value.authorization !== undefined && value.authorization !== null) {
    const raw = value.authorization;
    if (!isObject(raw)) return { ok: false, error: "evidence.authorization must be an object" };
    if (!Array.isArray(raw.actions) || raw.actions.length === 0) {
      return { ok: false, error: "evidence.authorization.actions must be a non-empty array" };
    }
    const actions = [];
    for (const action of raw.actions) {
      if (typeof action !== "string" || !ACTIONS.includes(action)) {
        return { ok: false, error: `unknown authorization action: ${String(action)}` };
      }
      if (actions.includes(action)) {
        return { ok: false, error: `duplicate authorization action: ${action}` };
      }
      actions.push(action);
    }
    for (const field of ["approvedBy", "quote", "approvedAt"]) {
      if (!isNonEmptyString(raw[field])) {
        return { ok: false, error: `evidence.authorization.${field} must be a non-empty string` };
      }
    }
    if (isWildcardValue(raw.approvedBy) || isWildcardValue(raw.quote)) {
      return {
        ok: false,
        error: "evidence.authorization approvedBy and quote must contain real user authorization, not a wildcard",
      };
    }
    const approvedAt = raw.approvedAt.trim();
    if (parseIsoTime(approvedAt) === null) {
      return { ok: false, error: `evidence.authorization.approvedAt must be a valid ISO time: ${raw.approvedAt}` };
    }
    let expiresAt;
    if (raw.expiresAt !== undefined) {
      if (!isNonEmptyString(raw.expiresAt)) {
        return { ok: false, error: "evidence.authorization.expiresAt must be a valid ISO time" };
      }
      expiresAt = raw.expiresAt.trim();
      if (parseIsoTime(expiresAt) === null) {
        return { ok: false, error: `evidence.authorization.expiresAt must be a valid ISO time: ${raw.expiresAt}` };
      }
    }
    let version;
    let tag;
    if (raw.version !== undefined) {
      if (!isNonEmptyString(raw.version)) {
        return { ok: false, error: "evidence.authorization.version must be a non-empty string" };
      }
      version = raw.version.trim();
    }
    if (raw.tag !== undefined) {
      if (!isNonEmptyString(raw.tag)) {
        return { ok: false, error: "evidence.authorization.tag must be a non-empty string" };
      }
      tag = raw.tag.trim();
    }
    if (actions.includes("publish") && (!version || !tag)) {
      return { ok: false, error: "evidence.authorization for publish requires non-empty version and tag" };
    }
    authorization = {
      actions,
      approvedBy: raw.approvedBy.trim(),
      quote: raw.quote.trim(),
      approvedAt,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(tag !== undefined ? { tag } : {}),
    };
  }
  return {
    ok: true,
    evidence: {
      handles,
      seats: value.seats,
      model: value.model,
      segment: value.segment,
      verdictFile: value.verdictFile,
      authorization,
    },
  };
}

function runPrepare(opts) {
  const coordinator = resolveRepo(opts);
  const slug = requireOpt(opts, "issue");
  const candidateArg = requireOpt(opts, "candidateSha");
  const evidencePathArg = requireOpt(opts, "evidence");
  const config = loadConfig(coordinator);
  if (!config.ok) {
    console.log(`FAIL CONFIG: ${config.error}`);
    return 1;
  }
  const loadedEvidence = loadJson(resolve(evidencePathArg), "evidence file");
  if (!loadedEvidence.ok) {
    console.log(`FAIL EVIDENCE: ${loadedEvidence.error}`);
    return 1;
  }
  const validatedEvidence = validatePrepareEvidence(loadedEvidence.value);
  if (!validatedEvidence.ok) {
    console.log(`FAIL EVIDENCE: ${validatedEvidence.error}`);
    return 1;
  }
  const evidence = validatedEvidence.evidence;
  const candidate = resolveCandidateContext({ candidateSha: candidateArg }, coordinator);
  if (!candidate.ok) {
    console.log(`FAIL CANDIDATE: ${candidate.error}`);
    return 1;
  }
  const candidateSha = candidate.candidateSha;
  const issueDir = join(coordinator, ".rope", "issues", slug);
  const manifestPath = join(issueDir, "manifest.json");
  const manifestBytes = readBuffer(manifestPath);
  if (manifestBytes === null) {
    console.log("FAIL MANIFEST: missing manifest.json");
    return 1;
  }
  const loadedManifest = loadJson(manifestPath, "manifest.json");
  if (!loadedManifest.ok) {
    console.log(`FAIL MANIFEST: ${loadedManifest.error}`);
    return 1;
  }
  const validatedManifest = validateManifest(loadedManifest.value, slug);
  if (!validatedManifest.ok) {
    console.log(`FAIL MANIFEST: ${validatedManifest.error}`);
    return 1;
  }
  for (const criterion of validatedManifest.manifest.criteria) {
    const blobResult = git(["rev-parse", `${candidateSha}:${criterion.path}`], coordinator);
    if (blobResult.status !== 0 || !HEX_OBJECT.test(blobResult.stdout)) {
      console.log(`FAIL MANIFEST: criteria path missing in candidate ${candidateSha}: ${criterion.path}`);
      return 1;
    }
    const actual = blobResult.stdout.toLowerCase();
    if (actual !== criterion.blob) {
      console.log(
        `FAIL MANIFEST: criteria blob mismatch for ${criterion.path}: expected ${criterion.blob} actual ${actual}`,
      );
      return 1;
    }
  }
  const manifestSha = sha256(manifestBytes);
  const verdictSource = readBuffer(resolve(evidence.verdictFile));
  if (verdictSource === null) {
    console.log(`FAIL VERDICT: missing verifier report ${evidence.verdictFile}`);
    return 1;
  }
  const verdictOutcome = parseVerdictBuffer(verdictSource);
  if (!verdictOutcome.ok) {
    console.log(`FAIL VERDICT: ${verdictOutcome.error}`);
    return 1;
  }
  const verdictNotices = verdictOutcome.notices ?? [];

  const outputs = [];
  outputs.push({
    path: join(issueDir, "dispatch.json"),
    bytes: Buffer.from(
      JSON.stringify(
        {
          issue: slug,
          candidateSha,
          manifestSha256: manifestSha,
          handles: evidence.handles,
          model: evidence.model,
          seats: evidence.seats,
          segment: evidence.segment,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    ),
  });
  const verdictHeader = Buffer.from(
    `Candidate-SHA: ${candidateSha}\nManifest-SHA256: ${manifestSha}\nVerifier-Handle: ${evidence.handles.verifier}\n`,
    "utf8",
  );
  outputs.push({
    path: join(issueDir, `verdict-${candidateSha}.md`),
    bytes: Buffer.concat([verdictHeader, verdictSource]),
  });
  if (evidence.authorization) {
    for (const action of evidence.authorization.actions) {
      const approval = {
        action,
        sha: candidateSha,
        approvedBy: evidence.authorization.approvedBy,
        quote: evidence.authorization.quote,
        approvedAt: evidence.authorization.approvedAt,
        targetBranch: config.config.delivery.mainBranch,
      };
      if (evidence.authorization.expiresAt !== undefined) approval.expiresAt = evidence.authorization.expiresAt;
      if (action === "publish") {
        approval.version = evidence.authorization.version;
        approval.tag = evidence.authorization.tag;
      }
      const validatedApproval = validateApprovalValue(approval, {
        action,
        sha: candidateSha,
        mainBranch: config.config.delivery.mainBranch,
      });
      if (!validatedApproval.ok) {
        console.log(`FAIL APPROVAL: ${validatedApproval.error}`);
        return 1;
      }
      outputs.push({
        path: join(issueDir, `approval-${action}.json`),
        bytes: Buffer.from(JSON.stringify(approval, null, 2) + "\n", "utf8"),
      });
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
      console.log(`FAIL PREPARE: cannot read existing evidence file ${output.path}`);
      return 1;
    }
    if (!existing.equals(output.bytes)) {
      console.log(`FAIL PREPARE: refusing to overwrite existing evidence with different content: ${output.path}`);
      return 1;
    }
  }
  try {
    mkdirSync(issueDir, { recursive: true });
    for (const output of pending) writeFileSync(output.path, output.bytes);
  } catch (error) {
    console.log(`FAIL PREPARE: cannot write evidence: ${error.message}`);
    return 1;
  }
  for (const notice of verdictNotices) console.log(`FORMAT (advisory): ${notice}`);
  const written = outputs.map((output) => output.path.slice(issueDir.length + 1));
  console.log(`PASS PREPARE: ${candidateSha} ${written.join(", ")}`);
  return 0;
}

function validateMainCheckout(repo, mainBranch) {
  const current = git(["symbolic-ref", "--quiet", "--short", "HEAD"], repo);
  const branch = current.status === 0 ? current.stdout : "";
  if (branch !== mainBranch) {
    console.log(`FAIL BRANCH: current branch ${branch || "detached HEAD"} is not main branch ${mainBranch}`);
    return false;
  }
  console.log(`PASS BRANCH: current branch is ${mainBranch}`);
  const status = git(["status", "--porcelain", "--untracked-files=all"], repo);
  if (status.status !== 0) {
    console.log(`FAIL CLEAN: cannot read worktree status: ${status.stderr || status.error}`);
    return false;
  }
  const lines = status.stdout
    ? status.stdout.split(/\r?\n/).filter(Boolean).filter((line) => !localUntrackedLine(line))
    : [];
  if (lines.length > 0) {
    const sample = lines.slice(0, 5).join(", ");
    console.log(`FAIL CLEAN: main worktree is dirty (tracked changes or untracked files): ${sample}`);
    return false;
  }
  console.log("PASS CLEAN: main worktree is clean");
  return true;
}

async function runMerge(opts) {
  const coordinator = resolveRepo(opts);
  const config = loadConfig(coordinator);
  const mainBranch = config.ok ? config.config.delivery.mainBranch : "main";
  const targetBranch = opts.targetBranch ?? mainBranch;
  if (targetBranch !== mainBranch) {
    console.log(`FAIL BRANCH: target branch ${targetBranch} is not the configured main branch ${mainBranch}`);
    return 1;
  }
  const outcome = await evaluate(opts, {
    targetBranch: mainBranch,
    requireApproval: !opts.checkOnly,
    mainBranch,
  });
  if (!outcome.ok) return 1;

  if (opts.checkOnly) {
    console.log(`PASS CHECK ONLY: candidate ${outcome.candidateSha} satisfies gate checks`);
    return 0;
  }

  const targetRef = `refs/heads/${mainBranch}`;
  const targetCommit = git(["rev-parse", "--verify", targetRef], coordinator);
  if (targetCommit.status !== 0) {
    console.log(`FAIL MERGE: target branch ${mainBranch} not found: ${targetCommit.stderr || targetCommit.error}`);
    return 1;
  }
  const ancestor = git(["merge-base", "--is-ancestor", targetCommit.stdout, outcome.candidateSha], coordinator);
  if (ancestor.status !== 0) {
    console.log(`FAIL MERGE: ${mainBranch} cannot fast-forward to ${outcome.candidateSha}`);
    return 1;
  }

  const current = git(["symbolic-ref", "--quiet", "--short", "HEAD"], coordinator);
  if (current.status === 0 && current.stdout === mainBranch) {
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
  console.log(`MERGED ${mainBranch} ${targetCommit.stdout} -> ${outcome.candidateSha}`);
  return 0;
}

function runPush(opts) {
  const repo = resolveRepo(opts);
  const config = loadConfig(repo);
  if (!config.ok) {
    console.log(`FAIL CONFIG: ${config.error}`);
    return 1;
  }
  const { mainBranch, remote } = config.config.delivery;
  if (!validateMainCheckout(repo, mainBranch)) return 1;
  const head = git(["rev-parse", "HEAD"], repo);
  if (head.status !== 0 || !HEX_OBJECT.test(head.stdout)) {
    console.log(`FAIL HEAD: cannot read HEAD: ${head.stderr || head.error || head.stdout}`);
    return 1;
  }
  const approval = validateApproval(opts, { action: "push", sha: head.stdout, mainBranch });
  if (!approval.ok) {
    console.log(`FAIL APPROVAL: ${approval.error}`);
    return 1;
  }
  console.log(`PASS APPROVAL: push approved by ${approval.approval.approvedBy}`);
  const pushed = git(["push", remote, mainBranch], repo);
  if (pushed.status !== 0) {
    console.log(`FAIL PUSH: git push ${remote} ${mainBranch} failed: ${pushed.stderr || pushed.error || pushed.stdout}`);
    return 1;
  }
  console.log(`PUSHED ${mainBranch} to ${remote}`);
  return 0;
}

function runPublish(opts) {
  const repo = resolveRepo(opts);
  const config = loadConfig(repo);
  if (!config.ok) {
    console.log(`FAIL CONFIG: ${config.error}`);
    return 1;
  }
  const { mainBranch, publishCommand, versionCommand, tagPrefix } = config.config.delivery;
  if (!validateMainCheckout(repo, mainBranch)) return 1;
  const head = git(["rev-parse", "HEAD"], repo);
  if (head.status !== 0 || !HEX_OBJECT.test(head.stdout)) {
    console.log(`FAIL HEAD: cannot read HEAD: ${head.stderr || head.error || head.stdout}`);
    return 1;
  }
  const approval = validateApproval(opts, { action: "publish", sha: head.stdout, mainBranch });
  if (!approval.ok) {
    console.log(`FAIL APPROVAL: ${approval.error}`);
    return 1;
  }
  console.log(`PASS APPROVAL: publish approved by ${approval.approval.approvedBy}`);
  let missingCommand = false;
  if (!isNonEmptyString(versionCommand)) {
    console.log("FAIL VERSION: config.delivery.versionCommand is required for publish");
    missingCommand = true;
  }
  if (!isNonEmptyString(publishCommand)) {
    console.log("FAIL PUBLISH: config.delivery.publishCommand is required for publish");
    missingCommand = true;
  }
  if (missingCommand) return 1;
  const approvedVersion = isNonEmptyString(approval.approval.version)
    ? approval.approval.version.trim()
    : null;
  if (!approvedVersion) {
    console.log("FAIL VERSION: approval.version must be a non-empty string");
    return 1;
  }
  const approvedTag = isNonEmptyString(approval.approval.tag) ? approval.approval.tag.trim() : null;
  if (!approvedTag) {
    console.log("FAIL TAG: approval.tag must be a non-empty string");
    return 1;
  }

  const versionRun = spawnSync(versionCommand, { cwd: repo, shell: true, encoding: "utf8" });
  if (versionRun.status !== 0) {
    const output = `${versionRun.stdout ?? ""}${versionRun.stderr ?? ""}`.trim();
    const tail = output.length > 800 ? output.slice(-800) : output;
    const status = versionRun.status === null ? `signal ${versionRun.signal}` : `exit ${versionRun.status}`;
    console.log(`FAIL VERSION: versionCommand failed (${status})${tail ? `: ${tail}` : ""}`);
    return 1;
  }
  const version = (versionRun.stdout ?? "").trim();
  if (version !== approvedVersion) {
    console.log(`FAIL VERSION: approval.version ${approvedVersion} does not match versionCommand output ${version}`);
    return 1;
  }
  console.log(`PASS VERSION: ${version}`);

  const expectedTag = `${tagPrefix}${approvedVersion}`;
  if (approvedTag !== expectedTag) {
    console.log(`FAIL TAG: approval.tag ${approvedTag} does not match expected ${expectedTag}`);
    return 1;
  }
  const tagCommit = git(["rev-parse", "--verify", `refs/tags/${approvedTag}^{commit}`], repo);
  if (tagCommit.status !== 0 || !HEX_OBJECT.test(tagCommit.stdout)) {
    console.log(`FAIL TAG: tag ${approvedTag} does not exist`);
    return 1;
  }
  if (tagCommit.stdout.toLowerCase() !== head.stdout.toLowerCase()) {
    console.log(`FAIL TAG: tag ${approvedTag} points to ${tagCommit.stdout} not HEAD ${head.stdout}`);
    return 1;
  }
  console.log(`PASS TAG: ${approvedTag} points to HEAD`);
  if (!config.config.check.trim()) {
    console.log("SKIP CHECK: 未配置项目检查 (config.check is empty; no project check configured)");
  } else {
    const checkRun = spawnSync(config.config.check, { cwd: repo, shell: true, encoding: "utf8" });
    if (checkRun.status !== 0) {
      const output = `${checkRun.stdout ?? ""}${checkRun.stderr ?? ""}`.trim();
      const tail = output.length > 800 ? output.slice(-800) : output;
      const status = checkRun.status === null ? `signal ${checkRun.signal}` : `exit ${checkRun.status}`;
      console.log(`FAIL CHECK: check command failed (${status})${tail ? `: ${tail}` : ""}`);
      return 1;
    }
    console.log("PASS CHECK: check command exited 0");
  }

  const publishRun = spawnSync(publishCommand, { cwd: repo, shell: true, encoding: "utf8" });
  if (publishRun.status !== 0) {
    const output = `${publishRun.stdout ?? ""}${publishRun.stderr ?? ""}`.trim();
    const tail = output.length > 800 ? output.slice(-800) : output;
    const status = publishRun.status === null ? `signal ${publishRun.signal}` : `exit ${publishRun.status}`;
    console.log(`FAIL PUBLISH: publishCommand failed (${status})${tail ? `: ${tail}` : ""}`);
    return 1;
  }
  console.log(`PUBLISHED ${approvedVersion} (${approvedTag})`);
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
    if (opts.command === "prepare") return runPrepare(opts);
    if (opts.command === "merge") return await runMerge(opts);
    if (opts.command === "push") return runPush(opts);
    if (opts.command === "publish") return runPublish(opts);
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
