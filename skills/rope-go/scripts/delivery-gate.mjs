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
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WORKTREE_OVERRIDE = "AGENTS.override.md";
const ACTIONS = ["merge", "push", "publish"];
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
  if (value.transport !== undefined && !isNonEmptyString(value.transport)) {
    return `config.${label}.transport must be a non-empty string when present`;
  }
  return null;
}

function validateHeterogeneitySeat(seat, label) {
  if (!isObject(seat)) {
    return `config.${label} must be an object with host and model`;
  }
  for (const field of ["host", "model"]) {
    if (!isNonEmptyString(seat[field])) {
      return `config.${label}.${field} must be a non-empty string`;
    }
  }
  return null;
}

function heterogeneityKey(seat) {
  return `${seat.host.trim()}\u0000${seat.model.trim()}`;
}

function validateHeterogeneityShape(heterogeneity) {
  if (heterogeneity === undefined) return null;
  if (!isObject(heterogeneity)) {
    return "config.heterogeneity must be an object with optional families and pairs";
  }
  const seatFamilies = new Map();
  if (heterogeneity.families !== undefined) {
    if (!isObject(heterogeneity.families)) {
      return "config.heterogeneity.families must be an object mapping family names to seat arrays";
    }
    for (const [family, seats] of Object.entries(heterogeneity.families)) {
      if (!isNonEmptyString(family)) {
        return "config.heterogeneity.families family names must be non-empty strings";
      }
      if (!Array.isArray(seats) || seats.length === 0) {
        return `config.heterogeneity.families.${family} must be a non-empty array of seats`;
      }
      for (let index = 0; index < seats.length; index += 1) {
        const label = `heterogeneity.families.${family}[${index}]`;
        const failure = validateHeterogeneitySeat(seats[index], label);
        if (failure) return failure;
        const key = heterogeneityKey(seats[index]);
        const previous = seatFamilies.get(key);
        if (previous !== undefined && previous !== family) {
          return `config.heterogeneity.families.${family}[${index}] conflicts with config.heterogeneity.families.${previous}: seat ${seats[index].host}/${seats[index].model} must not appear in multiple families`;
        }
        if (previous === undefined) seatFamilies.set(key, family);
      }
    }
  }
  if (heterogeneity.pairs !== undefined) {
    if (!Array.isArray(heterogeneity.pairs)) {
      return "config.heterogeneity.pairs must be an array of paired seat identities";
    }
    for (let index = 0; index < heterogeneity.pairs.length; index += 1) {
      const pair = heterogeneity.pairs[index];
      if (!isObject(pair)) {
        return `config.heterogeneity.pairs[${index}] must be an object with a and b seats`;
      }
      for (const side of ["a", "b"]) {
        const failure = validateHeterogeneitySeat(pair[side], `heterogeneity.pairs[${index}].${side}`);
        if (failure) return failure;
      }
      const leftKey = heterogeneityKey(pair.a);
      const rightKey = heterogeneityKey(pair.b);
      if (leftKey === rightKey) {
        return `config.heterogeneity.pairs[${index}] must pair two different seat identities`;
      }
      const leftFamily = seatFamilies.get(leftKey);
      const rightFamily = seatFamilies.get(rightKey);
      if (leftFamily !== undefined && leftFamily === rightFamily) {
        return `config.heterogeneity.pairs[${index}] conflicts with config.heterogeneity.families.${leftFamily}: pair seats ${pair.a.host}/${pair.a.model} and ${pair.b.host}/${pair.b.model} are already in the same family`;
      }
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

const TRANSPORT_PLACEHOLDERS = ["host", "model", "thinking", "spec", "specFile", "worktree", "repo"];
const CAPABILITY_CONTAINS_PLACEHOLDERS = ["host", "model", "thinking"];

function isScalarSelectorValue(value) {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function validateDotPath(value, label) {
  if (!isNonEmptyString(value)) {
    return `config.${label} must be a non-empty dot path string`;
  }
  if (value.trim() !== value || value.split(".").some((segment) => segment.length === 0)) {
    return `config.${label} must be a non-empty dot path string`;
  }
  return null;
}

function validateTemplatePlaceholders(text, allowed, label) {
  const found = text.match(/\{[^{}]*\}/g) ?? [];
  for (const token of found) {
    const name = token.slice(1, -1);
    if (!allowed.includes(name)) {
      return `config.${label} contains unsupported placeholder ${token}`;
    }
  }
  return null;
}

function validateTransportArgList(value, label, options = {}) {
  if (!Array.isArray(value) || (!options.allowEmpty && value.length === 0)) {
    return `config.${label} must be ${options.allowEmpty ? "an" : "a non-empty"} array of strings`;
  }
  for (let index = 0; index < value.length; index += 1) {
    if (typeof value[index] !== "string") {
      return `config.${label}[${index}] must be a string`;
    }
    const placeholderFailure = validateTemplatePlaceholders(
      value[index],
      TRANSPORT_PLACEHOLDERS,
      `${label}[${index}]`
    );
    if (placeholderFailure) return placeholderFailure;
  }
  return null;
}

function validateSelectorObject(value, label, required) {
  if (value === undefined && !required) return null;
  if (!isObject(value) || Object.keys(value).length === 0) {
    return `config.${label} must be a non-empty object mapping dot paths to scalar values`;
  }
  for (const [dotPath, expected] of Object.entries(value)) {
    const pathFailure = validateDotPath(dotPath, `${label} path "${dotPath}"`);
    if (pathFailure) return pathFailure;
    if (!isScalarSelectorValue(expected)) {
      return `config.${label}.${dotPath} must be a scalar value`;
    }
  }
  return null;
}

function validateEffectiveSeatField(value, label) {
  if (isNonEmptyString(value)) {
    return validateDotPath(value, label);
  }
  if (!isObject(value)) {
    return `config.${label} must be a dot path string or a {join, separator} object`;
  }
  for (const key of Object.keys(value)) {
    if (!["join", "separator"].includes(key)) {
      return `config.${label}.${key} is not a supported effectiveSeat field option`;
    }
  }
  if (!Array.isArray(value.join) || value.join.length === 0) {
    return `config.${label}.join must be a non-empty array of dot path strings`;
  }
  for (let index = 0; index < value.join.length; index += 1) {
    const pathFailure = validateDotPath(value.join[index], `${label}.join[${index}]`);
    if (pathFailure) return pathFailure;
  }
  if (!isNonEmptyString(value.separator)) {
    return `config.${label}.separator must be a non-empty string`;
  }
  return null;
}

function validateTransportReceipt(receipt, label) {
  if (!isObject(receipt)) {
    return `config.${label} is required and must be an object`;
  }
  if (receipt.format !== "json") {
    return `config.${label}.format must be "json"`;
  }
  if (!isObject(receipt.effectiveSeat)) {
    return `config.${label}.effectiveSeat is required and must be an object with model and optional host/thinking`;
  }
  for (const key of Object.keys(receipt.effectiveSeat)) {
    if (!["model", "host", "thinking"].includes(key)) {
      return `config.${label}.effectiveSeat.${key} is not a supported field (use model, host, or thinking)`;
    }
  }
  if (receipt.effectiveSeat.model === undefined) {
    return `config.${label}.effectiveSeat.model is required`;
  }
  for (const field of ["model", "host", "thinking"]) {
    if (receipt.effectiveSeat[field] === undefined) continue;
    const fieldFailure = validateEffectiveSeatField(
      receipt.effectiveSeat[field],
      `${label}.effectiveSeat.${field}`
    );
    if (fieldFailure) return fieldFailure;
  }
  const selectorFields = [
    ["resultSelector", true],
    ["successSelector", true],
    ["failureSelector", false],
    ["seatUnavailableSelector", false],
  ];
  for (const [field, required] of selectorFields) {
    const selectorFailure = validateSelectorObject(
      receipt[field],
      `${label}.${field}`,
      required
    );
    if (selectorFailure) return selectorFailure;
  }
  for (const field of ["sessionIdPath", "resultPath"]) {
    if (receipt[field] === undefined) continue;
    const pathFailure = validateDotPath(receipt[field], `${label}.${field}`);
    if (pathFailure) return pathFailure;
  }
  return null;
}

function validateTransport(name, transport) {
  const label = `transports.${name}`;
  if (!isObject(transport)) {
    return `config.${label} must be an object`;
  }
  if (transport.kind !== "one-shot-cli") {
    return `config.${label}.kind must be "one-shot-cli"`;
  }
  if (!isNonEmptyString(transport.command)) {
    return `config.${label}.command must be a non-empty string`;
  }
  const argsFailure = validateTransportArgList(transport.args, `${label}.args`);
  if (argsFailure) return argsFailure;
  if (!transport.args.some((arg) => arg.includes("{model}"))) {
    return `config.${label}.args must include the {model} placeholder`;
  }
  if (!transport.args.some((arg) => arg.includes("{thinking}"))) {
    return `config.${label}.args must include the {thinking} placeholder`;
  }
  if (
    !transport.args.some((arg) => arg.includes("{spec}") || arg.includes("{specFile}"))
  ) {
    return `config.${label}.args must include {spec} or {specFile} so the spec is passed to the CLI`;
  }
  if (transport.timeoutMs !== undefined) {
    if (
      !Number.isInteger(transport.timeoutMs) ||
      transport.timeoutMs < 1000 ||
      transport.timeoutMs > 1800000
    ) {
      return `config.${label}.timeoutMs must be an integer between 1000 and 1800000`;
    }
  }
  if (!isObject(transport.capability)) {
    return `config.${label}.capability is required and must be an object`;
  }
  if (!isNonEmptyString(transport.capability.command)) {
    return `config.${label}.capability.command must be a non-empty string`;
  }
  const capabilityArgsFailure = validateTransportArgList(
    transport.capability.args,
    `${label}.capability.args`,
    { allowEmpty: true }
  );
  if (capabilityArgsFailure) return capabilityArgsFailure;
  if (!Array.isArray(transport.capability.contains) || transport.capability.contains.length === 0) {
    return `config.${label}.capability.contains must be a non-empty array of strings`;
  }
  for (let index = 0; index < transport.capability.contains.length; index += 1) {
    const token = transport.capability.contains[index];
    if (!isNonEmptyString(token)) {
      return `config.${label}.capability.contains[${index}] must be a non-empty string`;
    }
    const placeholderFailure = validateTemplatePlaceholders(
      token,
      CAPABILITY_CONTAINS_PLACEHOLDERS,
      `${label}.capability.contains[${index}]`
    );
    if (placeholderFailure) return placeholderFailure;
    const expandedSample = token.replace(/\{(host|model|thinking)\}/g, "x");
    if (!isNonEmptyString(expandedSample)) {
      return `config.${label}.capability.contains[${index}] must expand to a non-empty token`;
    }
  }
  return validateTransportReceipt(transport.receipt, `${label}.receipt`);
}

function validateTransportsShape(transports) {
  if (transports === undefined) return null;
  if (!isObject(transports)) {
    return "config.transports must be an object mapping non-empty names to transport definitions";
  }
  for (const [name, transport] of Object.entries(transports)) {
    if (!isNonEmptyString(name)) {
      return "config.transports names must be non-empty strings";
    }
    const failure = validateTransport(name, transport);
    if (failure) return failure;
  }
  return null;
}

function validateSeatTransportRefs(agents, transports) {
  if (!isObject(agents)) return null;
  const labels = [
    ["executor", agents.executor],
    ["executorText", agents.executorText],
    ["orchestrator", agents.orchestrator],
    ...(Array.isArray(agents.verifier)
      ? agents.verifier.map((seat, index) => [`verifier[${index}]`, seat])
      : []),
  ];
  for (const [label, seat] of labels) {
    if (!isObject(seat) || seat.transport === undefined) continue;
    if (!isObject(transports) || !Object.hasOwn(transports, seat.transport)) {
      return `config.agents.${label}.transport references unknown transport "${seat.transport}"`;
    }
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
  if (dispatch.verifyReceiptCommand !== undefined && !isNonEmptyString(dispatch.verifyReceiptCommand)) {
    return "config.dispatch.verifyReceiptCommand must be a non-empty string when present";
  }
  return null;
}

function normalizeDocPath(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim().replace(/\\/g, "/");
  if (raw.includes("*")) return null;
  if (raw.endsWith("/")) {
    const base = normalizeRelPath(raw.slice(0, -1));
    return base ? `${base}/` : null;
  }
  return normalizeRelPath(raw);
}

function validateDeliveryShape(delivery) {
  if (delivery === undefined) return null;
  if (!isObject(delivery)) return "config.delivery must be an object";
  for (const field of ["mainBranch", "remote", "publishCommand", "versionCommand", "tagPrefix"]) {
    if (delivery[field] !== undefined && !isNonEmptyString(delivery[field])) {
      return `config.delivery.${field} must be a non-empty string`;
    }
  }
  if (delivery.docPaths !== undefined) {
    if (!Array.isArray(delivery.docPaths)) {
      return "config.delivery.docPaths must be an array of repo-relative paths";
    }
    for (let index = 0; index < delivery.docPaths.length; index += 1) {
      if (!normalizeDocPath(delivery.docPaths[index])) {
        return `config.delivery.docPaths[${index}] must be a non-empty repo-relative path without traversal or wildcards`;
      }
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
    const transportsFailure = validateTransportsShape(value.transports);
    if (transportsFailure) return { ok: false, error: transportsFailure };
    const agentFailure = validateAgentsShape(value.agents);
    if (agentFailure) return { ok: false, error: agentFailure };
    const transportRefFailure = validateSeatTransportRefs(value.agents, value.transports);
    if (transportRefFailure) return { ok: false, error: transportRefFailure };
    const dispatchFailure = validateDispatchShape(value.dispatch);
    if (dispatchFailure) return { ok: false, error: dispatchFailure };
    const deliveryFailure = validateDeliveryShape(value.delivery);
    if (deliveryFailure) return { ok: false, error: deliveryFailure };
    const heterogeneityFailure = validateHeterogeneityShape(value.heterogeneity);
    if (heterogeneityFailure) return { ok: false, error: heterogeneityFailure };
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
  const transportsFailure = validateTransportsShape(value.transports);
  if (transportsFailure) return { ok: false, error: transportsFailure };
  if (value.agents !== undefined) {
    const agentFailure = validateAgentsShape(value.agents);
    if (agentFailure) return { ok: false, error: agentFailure };
    const transportRefFailure = validateSeatTransportRefs(value.agents, value.transports);
    if (transportRefFailure) return { ok: false, error: transportRefFailure };
  }
  if (value.dispatch !== undefined) {
    const dispatchFailure = validateDispatchShape(value.dispatch);
    if (dispatchFailure) return { ok: false, error: dispatchFailure };
  }
  const deliveryFailure = validateDeliveryShape(value.delivery);
  if (deliveryFailure) return { ok: false, error: deliveryFailure };
  const heterogeneityFailure = validateHeterogeneityShape(value.heterogeneity);
  if (heterogeneityFailure) return { ok: false, error: heterogeneityFailure };
  const delivery = value.delivery ?? {};
  return {
    ok: true,
    config: {
      check: value.check,
      checkScripts,
      seats,
      worktreeSetup,
      agents: value.agents,
      transports: value.transports,
      dispatch: value.dispatch,
      heterogeneity: value.heterogeneity,
      delivery: {
        mainBranch: delivery.mainBranch ?? "main",
        remote: delivery.remote ?? "origin",
        publishCommand: delivery.publishCommand,
        versionCommand: delivery.versionCommand,
        tagPrefix: delivery.tagPrefix ?? "v",
        docPaths: delivery.docPaths === undefined ? null : delivery.docPaths.map(normalizeDocPath),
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
    "--approval",
    "--evidence",
    "--file",
    "--payload-file",
    "--evidence-file",
    "--intent",
    "--config",
    "--evidence-root",
  ]);
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--check-only") {
      throw new Error(
        "--check-only is removed with the local merge gate; preview config/manifest with preflight or dry-run, bind acceptance with prepare, and merge with explicit --repo <target-worktree> --target-branch <branch> --candidate-sha <full-sha>",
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
      case "--approval":
        opts.approval = value;
        break;
      case "--evidence":
        opts.evidence = value;
        break;
      case "--file":
        opts.file = value;
        break;
      case "--payload-file":
        opts.payloadFile = value;
        break;
      case "--evidence-file":
        opts.evidenceFile = value;
        break;
      case "--intent":
        opts.intent = value;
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

function resolveIssueContext(opts, context, extraPath = null) {
  const issuesDir = join(context.evidenceRoot, ".rope", "issues");
  let slug = opts.issue ?? null;
  if (extraPath) {
    const resolvedPath = resolve(extraPath);
    const enclosing = dirname(resolvedPath);
    if (dirname(enclosing) === resolve(issuesDir)) {
      const pathSlug = basename(enclosing);
      if (slug && slug !== pathSlug) {
        return {
          slug,
          issueDir: context.issueDir(slug),
          error: `approval path ${resolvedPath} is under issue ${pathSlug}, not issue ${slug}`,
        };
      }
      slug = slug ?? pathSlug;
    }
  }
  if (!slug) {
    try {
      const candidates = readdirSync(issuesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(issuesDir, entry.name, "manifest.json")))
        .map((entry) => entry.name);
      if (candidates.length === 1) slug = candidates[0];
    } catch {
      // no issue evidence directory available
    }
  }
  if (!slug) return { slug: null, issueDir: null, error: null };
  const issueDir = context.issueDir(slug);
  if (extraPath && !samePath(dirname(resolve(extraPath)), issueDir)) {
    return {
      slug,
      issueDir,
      error: `approval path ${resolve(extraPath)} is outside issue evidence directory ${issueDir}`,
    };
  }
  return { slug, issueDir, error: null };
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

function createConfigLoader() {
  let cached = null;
  return (context) => {
    if (cached === null) cached = loadConfig(context);
    return cached;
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

function computeBindingIdentity(context, config) {
  return {
    repoCommonDir: gitCommonDir(context.repo),
    configSha256: config.ok ? config.fingerprint.sha256 : null,
  };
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
  if (
    value.schema !== 1 ||
    !isNonEmptyString(value.repoCommonDir) ||
    typeof value.configSha256 !== "string" ||
    !HEX64.test(value.configSha256)
  ) {
    return {
      ok: false,
      exists: true,
      path,
      error: `invalid repository binding ${path}: expected schema 1, repoCommonDir, and 64-hex configSha256`,
    };
  }
  return {
    ok: true,
    exists: true,
    path,
    binding: {
      schema: 1,
      repoCommonDir: value.repoCommonDir,
      configSha256: value.configSha256.toLowerCase(),
    },
  };
}

function bindingBytes(identity) {
  return Buffer.from(
    JSON.stringify(
      {
        schema: 1,
        repoCommonDir: identity.repoCommonDir,
        configSha256: identity.configSha256,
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
      error: `cannot verify repository/config binding without valid config: ${config.error}`,
      hint: "fix the configured config file and re-run in external mode",
      identity: null,
    };
  }
  const identity = computeBindingIdentity(context, config);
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
        error: `missing repository/config binding ${loaded.path} for target ${identity.repoCommonDir} and config ${identity.configSha256}`,
        hint: "run prepare in external mode after fresh Verifier acceptance, or archive old issue evidence and re-prepare",
        identity,
      };
    }
    return { ok: true, identity, exists: false };
  }
  if (
    loaded.binding.repoCommonDir !== identity.repoCommonDir ||
    loaded.binding.configSha256 !== identity.configSha256
  ) {
    return {
      ok: false,
      error: `repository/config binding mismatch: evidence is bound to ${loaded.binding.repoCommonDir} config ${loaded.binding.configSha256}, current target is ${identity.repoCommonDir} config ${identity.configSha256}`,
      hint: "old evidence is rejected after repo move/reclone or config byte change; archive old evidence, re-accept with an independent Verifier, and re-run prepare in external mode",
      identity,
    };
  }
  return { ok: true, identity, exists: true };
}

function bindingFields(identity) {
  return identity
    ? { repoBinding: { repoCommonDir: identity.repoCommonDir, configSha256: identity.configSha256 } }
    : {};
}

function verifyIntentBinding(intent, identity) {
  if (!identity) return { ok: true };
  const recorded = intent?.repoBinding;
  if (
    !isObject(recorded) ||
    recorded.repoCommonDir !== identity.repoCommonDir ||
    recorded.configSha256 !== identity.configSha256
  ) {
    return {
      ok: false,
      error: `intent repository/config binding does not match current target ${identity.repoCommonDir} config ${identity.configSha256}`,
    };
  }
  return { ok: true };
}

function uniqueJoin(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim()))].join("; ");
}

function runDryRun(opts, getConfig) {
  const context = resolveContext(opts);
  const config = getConfig(context);
  let failed = false;
  if (!config.ok) {
    console.log(`FAIL config: ${config.error}`);
    console.log("HINT config: fix the .rope/config.json fields named in the error and re-run dry-run");
    failed = true;
  } else {
    console.log("PASS config");
  }

  const validateOne = (slug, manifestPath) => {
    const loaded = loadJson(manifestPath, `.rope/issues/${slug}/manifest.json`);
    if (!loaded.ok) return loaded;
    return validateManifest(loaded.value, slug);
  };

  const slugs = [];
  if (opts.issue) {
    slugs.push(opts.issue);
  } else {
    const issuesDir = join(context.evidenceRoot, ".rope", "issues");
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

  for (const slug of slugs) {
    if (context.external && config.ok) {
      const binding = verifyEvidenceBinding(context, config, context.issueDir(slug), { required: false });
      if (!binding.ok) {
        console.log(`FAIL BINDING: ${binding.error}`);
        console.log(`HINT BINDING: ${binding.hint}`);
        failed = true;
        continue;
      }
    }
    const manifestPath = context.issueDir(slug) + "/manifest.json";
    const validated = validateOne(slug, manifestPath);
    if (!validated.ok) {
      console.log(`FAIL manifest ${slug}: ${validated.error}`);
      console.log(`HINT manifest ${slug}: fix .rope/issues/${slug}/manifest.json shape, paths, or blob hashes and re-run dry-run`);
      failed = true;
    } else {
      console.log(`PASS manifest ${slug}`);
    }
  }
  return failed ? 1 : 0;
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

function validateVerifierReceipt(value, label = "evidence.verifierReceipt") {
  if (!isObject(value)) {
    return { ok: false, error: `${label} must be an object copied from the host verifier dispatch receipt` };
  }
  const receipt = {};
  for (const field of ["dispatchId", "taskId", "handle"]) {
    if (!isNonEmptyString(value[field])) {
      return { ok: false, error: `${label}.${field} must be a non-empty string from the host verifier dispatch receipt` };
    }
    receipt[field] = value[field].trim();
  }
  for (const field of ["host", "agent", "model", "effort"]) {
    if (value[field] === undefined || value[field] === null) continue;
    if (!isNonEmptyString(value[field])) {
      return { ok: false, error: `${label}.${field} must be a non-empty string when present` };
    }
    receipt[field] = value[field].trim();
  }
  return { ok: true, receipt };
}

function normalizeVerifiedDispatch(value) {
  if (!isObject(value)) {
    return { ok: false, error: "authoritative host dispatch lookup did not return a JSON object" };
  }
  if (value.ok !== true) {
    const detail =
      isObject(value.error) && typeof value.error.message === "string"
        ? `: ${value.error.message}`
        : typeof value.error === "string"
          ? `: ${value.error}`
          : "";
    return {
      ok: false,
      error: `authoritative host dispatch lookup returned ok=${JSON.stringify(value.ok)}${detail}`,
      hint: "query a real, host-settled verifier dispatch through the read-only host lookup command",
    };
  }
  const result = isObject(value.result) ? value.result : {};
  const dispatch = isObject(result.dispatch) ? result.dispatch : isObject(value.dispatch) ? value.dispatch : {};
  const worker = isObject(result.worker) ? result.worker : isObject(value.worker) ? value.worker : {};
  const projection = isObject(result.projection)
    ? result.projection
    : isObject(value.projection)
      ? value.projection
      : null;
  const dispatchId = isNonEmptyString(dispatch.id)
    ? dispatch.id.trim()
    : isNonEmptyString(dispatch.dispatchId)
      ? dispatch.dispatchId.trim()
      : isNonEmptyString(result.dispatchId)
        ? result.dispatchId.trim()
        : isNonEmptyString(value.dispatchId)
          ? value.dispatchId.trim()
          : null;
  const taskId = isNonEmptyString(dispatch.taskId)
    ? dispatch.taskId.trim()
    : isNonEmptyString(dispatch.task_id)
      ? dispatch.task_id.trim()
      : isNonEmptyString(result.taskId)
        ? result.taskId.trim()
        : isNonEmptyString(result.task_id)
          ? result.task_id.trim()
          : isNonEmptyString(value.taskId)
            ? value.taskId.trim()
            : null;
  const handle = isNonEmptyString(worker.agentTerminalHandle)
    ? worker.agentTerminalHandle.trim()
    : isNonEmptyString(dispatch.assigneeHandle)
      ? dispatch.assigneeHandle.trim()
      : isNonEmptyString(worker.handle)
        ? worker.handle.trim()
        : isNonEmptyString(result.agentTerminalHandle)
          ? result.agentTerminalHandle.trim()
          : isNonEmptyString(result.handle)
            ? result.handle.trim()
            : isNonEmptyString(value.handle)
              ? value.handle.trim()
              : null;
  const launch = isObject(worker.startOptions) && isObject(worker.startOptions.launch)
    ? worker.startOptions.launch
    : isObject(result.startOptions) && isObject(result.startOptions.launch)
      ? result.startOptions.launch
      : isObject(value.startOptions) && isObject(value.startOptions.launch)
        ? value.startOptions.launch
        : isObject(result.launch)
          ? result.launch
          : isObject(value.launch)
            ? value.launch
            : null;
  const effective = launch && isObject(launch.effective)
    ? launch.effective
    : isObject(result.effective)
      ? result.effective
      : isObject(value.effective)
        ? value.effective
        : null;
  const agent = effective && isNonEmptyString(effective.agent)
    ? effective.agent.trim()
    : isNonEmptyString(result.agent)
      ? result.agent.trim()
      : null;
  const model = effective && isNonEmptyString(effective.model)
    ? effective.model.trim()
    : isNonEmptyString(result.model)
      ? result.model.trim()
      : null;
  const effort = effective && isNonEmptyString(effective.effort)
    ? effective.effort.trim()
    : isNonEmptyString(result.effort)
      ? result.effort.trim()
      : null;
  const dispatchStatus = dispatch.status ?? result.status ?? value.status;
  const failureCount = dispatch.failureCount ?? result.failureCount ?? value.failureCount;
  const lastFailure = dispatch.lastFailure ?? result.lastFailure ?? value.lastFailure;
  const terminationReason =
    dispatch.terminationReason ?? result.terminationReason ?? value.terminationReason;
  const workerState =
    worker.state ?? result.workerState ?? result.state ?? value.workerState ?? value.state;
  const stage = projection && isObject(projection.stage) ? projection.stage : null;
  const stageWorker = stage && typeof stage.worker === "string" ? stage.worker : null;
  const stageDispatch = stage && typeof stage.dispatch === "string" ? stage.dispatch : null;
  const outcome = projection && typeof projection.outcome === "string" ? projection.outcome : null;

  if (!dispatchId || !taskId || !handle) {
    return {
      ok: false,
      error: "authoritative host dispatch lookup record is missing dispatchId, taskId, or host handle",
      hint: "emit the host dispatch id, task id, and issued worker handle from the read-only lookup",
    };
  }
  if (dispatchStatus !== "completed") {
    return {
      ok: false,
      error: `authoritative host dispatch status is ${JSON.stringify(dispatchStatus ?? null)}, not completed`,
      hint: "only a host-completed and settled verifier dispatch may back acceptance",
    };
  }
  if (failureCount !== undefined && failureCount !== null && failureCount !== 0) {
    return {
      ok: false,
      error: `authoritative host dispatch has failureCount=${JSON.stringify(failureCount)}`,
      hint: "running, failed, stopped, or unknown dispatch records cannot back acceptance",
    };
  }
  if (lastFailure !== undefined && lastFailure !== null && lastFailure !== "") {
    return {
      ok: false,
      error: `authoritative host dispatch records lastFailure=${JSON.stringify(lastFailure)}`,
      hint: "running, failed, stopped, or unknown dispatch records cannot back acceptance",
    };
  }
  if (terminationReason !== undefined && terminationReason !== null && terminationReason !== "") {
    return {
      ok: false,
      error: `authoritative host dispatch records terminationReason=${JSON.stringify(terminationReason)}`,
      hint: "running, failed, stopped, or unknown dispatch records cannot back acceptance",
    };
  }
  if (workerState !== "succeeded") {
    return {
      ok: false,
      error: `authoritative host worker state is ${JSON.stringify(workerState ?? null)}, not succeeded`,
      hint: "wait for host completion and settlement before binding acceptance",
    };
  }
  if (!projection || stageWorker !== "succeeded" || stageDispatch !== "completed" || outcome !== "succeeded") {
    return {
      ok: false,
      error: `authoritative host dispatch projection is not completed/succeeded (worker=${JSON.stringify(stageWorker)}, dispatch=${JSON.stringify(stageDispatch)}, outcome=${JSON.stringify(outcome)})`,
      hint: "query a host-completed dispatch after its worker settles; running, failed, stopped, or unknown records cannot pass",
    };
  }
  if (!agent || !model || !effort) {
    return {
      ok: false,
      error: "authoritative host dispatch lookup record is missing launched agent, model, or effort identity",
      hint: "require the read-only host lookup to return the launched effective seat identity so the verifier seat can be checked",
    };
  }
  return {
    ok: true,
    record: {
      dispatchId,
      taskId,
      handle,
      agent,
      model,
      effort,
      dispatchStatus,
      workerState,
      projectionOutcome: outcome,
    },
  };
}

function verifyVerifierReceiptWithHost(lookupCwd, config, receipt) {
  const template = config?.ok ? config.config.dispatch?.verifyReceiptCommand : undefined;
  if (!isNonEmptyString(template)) {
    return {
      ok: false,
      error:
        "config.dispatch.verifyReceiptCommand is not configured; verifierReceipt cannot be verified against authoritative host dispatch records",
      hint:
        "configure a read-only host receipt lookup command accepting <dispatch_id>, <task_id>, and <handle> placeholders; never trust self-filled receipt JSON without it",
    };
  }
  for (const field of ["dispatchId", "taskId", "handle"]) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:@-]*$/.test(receipt[field])) {
      return {
        ok: false,
        error: `verifierReceipt.${field} contains unsupported characters for host lookup: ${receipt[field]}`,
        hint: "copy the exact host-issued dispatch identifier and handle from the dispatch receipt",
      };
    }
  }
  const command = template
    .replaceAll("<dispatch_id>", receipt.dispatchId)
    .replaceAll("<task_id>", receipt.taskId)
    .replaceAll("<handle>", receipt.handle);
  const run = spawnSync(command, { cwd: lookupCwd, shell: true, encoding: "utf8" });
  if (run.status !== 0) {
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
    const tail = output.length > 300 ? output.slice(-300) : output;
    return {
      ok: false,
      error: `authoritative host dispatch lookup rejected ${receipt.dispatchId} (exit ${run.status ?? run.signal})${tail ? `: ${tail}` : ""}`,
      hint: "use the real host dispatch receipt from the verifier worker; forged or unknown dispatch identifiers must not bind a verdict",
    };
  }
  let parsed;
  try {
    parsed = JSON.parse((run.stdout ?? "").trim());
  } catch (error) {
    return {
      ok: false,
      error: `authoritative host dispatch lookup output is not JSON: ${error.message}`,
      hint: "configure a read-only host lookup command that emits one JSON dispatch record",
    };
  }
  const normalized = normalizeVerifiedDispatch(parsed);
  if (!normalized.ok) return normalized;
  const record = normalized.record;
  if (record.dispatchId !== receipt.dispatchId) {
    return {
      ok: false,
      error: `authoritative host dispatch id ${record.dispatchId} does not match verifierReceipt.dispatchId ${receipt.dispatchId}`,
      hint: "bind verifierReceipt to the exact host dispatch record",
    };
  }
  if (record.taskId !== receipt.taskId) {
    return {
      ok: false,
      error: `authoritative host task id ${record.taskId} does not match verifierReceipt.taskId ${receipt.taskId}`,
      hint: "bind verifierReceipt to the exact host task and dispatch record",
    };
  }
  if (record.handle !== receipt.handle) {
    return {
      ok: false,
      error: `authoritative host handle ${record.handle} does not match verifierReceipt.handle ${receipt.handle}`,
      hint: "use the host-issued worker handle from the authoritative dispatch record, not a freehand label",
    };
  }
  const seats = config?.ok && config.config.agents && Array.isArray(config.config.agents.verifier)
    ? config.config.agents.verifier
    : [];
  const seatMatch = seats.some(
    (seat) => seat.host === record.agent && seat.model === record.model && seat.thinking === record.effort,
  );
  if (!seatMatch) {
    return {
      ok: false,
      error: `authoritative verifier seat ${record.agent}/${record.model}/${record.effort} is not a configured verifier seat`,
      hint: "dispatch the independent final Verifier on a configured verifier seat and record that host receipt",
    };
  }
  const optionalChecks = [
    ["host", record.agent],
    ["agent", record.agent],
    ["model", record.model],
    ["effort", record.effort],
  ];
  for (const [field, expected] of optionalChecks) {
    if (receipt[field] !== undefined && receipt[field] !== expected) {
      return {
        ok: false,
        error: `verifierReceipt.${field} (${receipt[field]}) conflicts with authoritative host record (${expected})`,
        hint: "copy the receipt fields from the authoritative host dispatch record without rewriting seat identity",
      };
    }
  }
  return { ok: true, record };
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

function validateProjectCheckEvidence({ dispatch, config, candidateSha, verdictBytes }) {
  const reasons = [];
  const hints = [];
  let successReason = null;
  const guide =
    "run prepare against the exact candidate SHA after independent acceptance; prepare executes config.check in an isolated candidate worktree and records projectCheck in dispatch.json";
  if (!isObject(dispatch)) {
    reasons.push("dispatch.json projectCheck evidence is unavailable because dispatch.json is not a JSON object");
    hints.push(guide);
    return { reasons, hints, successReason };
  }
  const record = dispatch.projectCheck;
  if (!isObject(record)) {
    reasons.push("dispatch.json projectCheck record is missing");
    hints.push(guide);
    return { reasons, hints, successReason };
  }
  if (record.schema !== 1) {
    reasons.push(`dispatch.json projectCheck schema is ${JSON.stringify(record.schema)}, expected 1`);
    hints.push(guide);
    return { reasons, hints, successReason };
  }
  const expectedCandidate = candidateSha ? candidateSha.toLowerCase() : null;
  if (!isNonEmptyString(record.candidateSha) || record.candidateSha.toLowerCase() !== expectedCandidate) {
    reasons.push(
      `dispatch.json projectCheck candidateSha ${JSON.stringify(record.candidateSha)} does not match candidate ${candidateSha || "unavailable"}`,
    );
    hints.push(guide);
    return { reasons, hints, successReason };
  }
  if (!config.ok) {
    reasons.push(`cannot verify project check evidence against invalid .rope/config.json: ${config.error}`);
    hints.push("fix .rope/config.json fields named above, then re-run prepare");
    return { reasons, hints, successReason };
  }
  if (record.configSha256 !== config.fingerprint.sha256) {
    reasons.push(
      `dispatch.json projectCheck configSha256 ${JSON.stringify(record.configSha256)} does not match current config ${config.fingerprint.sha256}`,
    );
    hints.push("config bytes changed after project check evidence was prepared; re-run prepare to execute config.check against the current config");
  }
  if (record.command !== config.config.check) {
    reasons.push(
      `dispatch.json projectCheck command ${JSON.stringify(record.command)} does not match configured config.check ${JSON.stringify(config.config.check)}`,
    );
    hints.push("re-run prepare so project check evidence binds the current config.check command");
  }
  if (verdictBytes !== null && record.verdictSha256 !== sha256(verdictBytes)) {
    reasons.push("dispatch.json projectCheck verdictSha256 does not match current verdict bytes");
    hints.push("re-run prepare against the current canonical verdict report so project check evidence is rebound");
  }
  if (!config.config.check.trim()) {
    if (record.result !== "not-configured") {
      reasons.push(
        `dispatch.json projectCheck result ${JSON.stringify(record.result)} must be not-configured when config.check is empty`,
      );
      hints.push("re-run prepare so the empty config.check skip is recorded without a fabricated check pass");
    } else if (record.exitCode !== null || record.signal !== null) {
      reasons.push("dispatch.json projectCheck not-configured record must have null exitCode and signal");
      hints.push("re-run prepare to regenerate honest projectCheck evidence");
    } else {
      successReason = "project check not configured (config.check is empty), recorded as skipped";
    }
  } else if (record.result !== "passed") {
    reasons.push(`dispatch.json projectCheck result ${JSON.stringify(record.result)} is not passed`);
    hints.push("fix the configured project check and re-run prepare before push or publish");
  } else if (record.exitCode !== 0) {
    reasons.push(`dispatch.json projectCheck exitCode ${JSON.stringify(record.exitCode)} is not 0`);
    hints.push("fix the configured project check and re-run prepare before push or publish");
  } else if (record.signal !== null) {
    reasons.push(`dispatch.json projectCheck signal ${JSON.stringify(record.signal)} is not null`);
    hints.push("project check did not exit cleanly; fix it and re-run prepare");
  } else {
    successReason = `project check passed for ${candidateSha}`;
  }
  return { reasons, hints, successReason };
}

function evaluateAcceptance({
  context,
  config,
  slug,
  issueDir,
  candidateSha,
  mainBranch = null,
  targetBranch = "HEAD",
  add,
  addAggregate,
  formatNotices,
}) {
  const coordinator = context.repo;
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");
  let bindingIdentity = null;
  if (context.external) {
    const bindingCheck = verifyEvidenceBinding(context, config, issueDir, { required: true });
    if (!bindingCheck.ok) {
      addAggregate("BINDING", [bindingCheck.error], [bindingCheck.hint]);
    } else {
      bindingIdentity = bindingCheck.identity;
    }
  }

  const verdictName = candidateSha ? `verdict-${candidateSha}.md` : null;
  const verdictPath = verdictName ? join(issueDir, verdictName) : null;
  const verdictBytes = verdictPath ? readBuffer(verdictPath) : null;
  const verdictText = verdictBytes === null ? null : verdictBytes.toString("utf8");
  const verdictDoc = verdictText === null ? null : parseVerdictDocument(verdictText);
  const manifestBytes = readBuffer(manifestPath);
  const manifestLoaded = loadJson(manifestPath, "manifest.json");
  const dispatchLoaded = loadJson(dispatchPath, "dispatch.json");

  {
    const reasons = [];
    const hints = [];
    const successReasons = [];
    if (!candidateSha) {
      reasons.push("cannot evaluate verdict evidence: candidate SHA unavailable");
      hints.push("resolve the exact candidate commit, then re-run the gate");
    } else if (verdictText === null) {
      reasons.push(`missing ${verdictName}`);
      hints.push(
        "have the independent Verifier write the final report directly to .rope/issues/<slug>/verdict-<candidateSha>.md; never infer acceptance from prose",
      );
    } else {
      for (const notice of verdictDoc.notices) formatNotices.push(notice);
      const outcome = verdictDoc.outcome;
      if (!outcome.ok) {
        reasons.push(`${verdictName}: ${outcome.error}`);
        hints.push("provide one unambiguous formal VERDICT: PASS or VERDICT: FAIL conclusion in the Verifier report");
      } else if (outcome.verdict !== "PASS") {
        reasons.push(`${verdictName} has VERDICT: ${outcome.verdict}`);
        hints.push("fix failed acceptance items, re-verify the candidate, and record a new verdict; a FAIL verdict cannot merge");
      } else {
        successReasons.push(`verdict ${verdictName} has VERDICT: PASS`);
      }
    }
    const projectCheck = validateProjectCheckEvidence({
      dispatch: dispatchLoaded.ok ? dispatchLoaded.value : null,
      config,
      candidateSha,
      verdictBytes,
    });
    reasons.push(...projectCheck.reasons);
    hints.push(...projectCheck.hints);
    if (reasons.length > 0) {
      addAggregate("G1", reasons, hints);
    } else {
      if (projectCheck.successReason) successReasons.push(projectCheck.successReason);
      add("G1", true, successReasons.join("; "));
    }
  }

  {
    const reasons = [];
    const hints = [];
    let actualHash = null;
    if (manifestBytes === null) {
      reasons.push("missing manifest.json");
      hints.push("restore coordinator-side .rope/issues/<slug>/manifest.json");
    }
    if (!dispatchLoaded.ok) {
      reasons.push(dispatchLoaded.error);
      hints.push("restore coordinator-side dispatch.json or regenerate it for this candidate with prepare");
    } else if (!isObject(dispatchLoaded.value)) {
      reasons.push("dispatch.json must be a JSON object");
      hints.push("write dispatch.json as a JSON object binding candidate, manifestSha256, and handles");
    } else {
      const dispatchCandidate = dispatchLoaded.value.candidateSha;
      if (dispatchCandidate !== undefined) {
        if (typeof dispatchCandidate !== "string" || !dispatchCandidate.trim()) {
          reasons.push(`dispatch.json candidateSha must be a full commit SHA string: ${String(dispatchCandidate)}`);
          hints.push("bind dispatch.json candidateSha to the exact candidate commit SHA");
        } else if (!candidateSha) {
          reasons.push("cannot evaluate dispatch.json candidate binding: candidate SHA unavailable");
          hints.push("resolve the exact candidate commit, then re-run the gate");
        } else if (dispatchCandidate.trim().toLowerCase() !== candidateSha) {
          reasons.push(`dispatch.json candidateSha ${String(dispatchCandidate)} does not match candidate ${candidateSha}`);
          hints.push("regenerate dispatch.json for this exact candidate with prepare");
        }
      }
      if (manifestBytes !== null) {
        const expected = dispatchLoaded.value.manifestSha256;
        if (typeof expected !== "string" || !HEX64.test(expected)) {
          reasons.push("dispatch.json manifestSha256 is missing or not 64 hex characters");
          hints.push("bind dispatch.json manifestSha256 to the sha256 of coordinator-side manifest.json");
        } else {
          actualHash = sha256(manifestBytes);
          if (actualHash !== expected.toLowerCase()) {
            reasons.push(`manifest sha256 mismatch: current ${actualHash} != dispatch ${expected.toLowerCase()}`);
            hints.push("restore manifest.json to the manifest bound in dispatch.json; do not rewrite existing evidence");
          }
        }
      }
    }
    if (reasons.length > 0) addAggregate("G2", reasons, hints);
    else add("G2", true, `manifest sha256 matches dispatch (${actualHash})`);
  }

  {
    if (!manifestLoaded.ok) {
      addAggregate("G3", [manifestLoaded.error], ["restore coordinator-side manifest.json"]);
    } else {
      const validated = validateManifest(manifestLoaded.value, slug);
      if (!validated.ok) {
        addAggregate("G3", [validated.error], [
          "fix manifest.json shape: issue, criteria path/blob, acceptance array, and budget object",
        ]);
      } else if (!candidateSha) {
        addAggregate(
          "G3",
          ["cannot evaluate frozen criteria blobs: candidate SHA unavailable"],
          ["resolve the exact candidate commit, then re-run the gate"],
        );
      } else {
        const reasons = [];
        const hints = [];
        for (const criterion of validated.manifest.criteria) {
          const blobResult = git(["rev-parse", `${candidateSha}:${criterion.path}`], coordinator);
          if (blobResult.status !== 0 || !HEX_OBJECT.test(blobResult.stdout)) {
            reasons.push(`criteria path missing in candidate ${candidateSha}: ${criterion.path}`);
            hints.push("restore the frozen criteria file in the candidate or re-verify against an updated manifest");
            continue;
          }
          const actual = blobResult.stdout.toLowerCase();
          if (actual !== criterion.blob) {
            reasons.push(`criteria blob mismatch for ${criterion.path}: expected ${criterion.blob} actual ${actual}`);
            hints.push("restore frozen criteria files to the manifest blobs; do not rewrite manifest or verdict evidence");
          }
        }
        if (reasons.length > 0) addAggregate("G3", reasons, hints);
        else add("G3", true, `${validated.manifest.criteria.length} criteria blobs match`);
      }
    }
  }

  {
    const reasons = [];
    const hints = [];
    let successReason = null;
    if (!config.ok) {
      reasons.push(config.error);
      hints.push("fix .rope/config.json fields named above, then re-run the gate");
    }
    if (!candidateSha) {
      reasons.push("cannot evaluate protected paths: candidate SHA unavailable");
      hints.push("resolve the exact candidate commit, then re-run the gate");
    }
    if (config.ok && candidateSha) {
      const targetRef = targetBranch ?? "HEAD";
      const targetCommit = git(["rev-parse", "--verify", `${targetRef}^{commit}`], coordinator);
      if (targetCommit.status !== 0) {
        reasons.push(`cannot resolve target ref ${targetRef}: ${targetCommit.stderr || targetCommit.error}`);
        hints.push("verify the configured main branch exists, then re-run the gate");
      } else {
        const mergeBase = git(["merge-base", targetCommit.stdout, candidateSha], coordinator);
        if (mergeBase.status !== 0 || !mergeBase.stdout) {
          reasons.push(
            `cannot find merge-base between ${targetRef} and candidate: ${mergeBase.stderr || mergeBase.error}`,
          );
          hints.push("restore shared history between the configured main branch and candidate, then re-verify");
        } else {
          const diff = git(["diff", "--name-only", `${mergeBase.stdout}..${candidateSha}`], coordinator);
          if (diff.status !== 0) {
            reasons.push(`git diff failed: ${diff.stderr || diff.error}`);
            hints.push("inspect repository history/objects and re-run the gate");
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
              reasons.push(`candidate modified protected files: ${hits.join(", ")}`);
              hints.push("revert changes to protected config, manifest, or check-script paths in the candidate");
            } else {
              successReason = `candidate diff does not touch ${protectedPaths.size} protected path(s)`;
            }
          }
        }
      }
    }
    if (reasons.length > 0) addAggregate("G4", reasons, hints);
    else add("G4", true, successReason);
  }

  {
    const reasons = [];
    const hints = [];
    let verdictHandle = null;
    let successReason = null;
    if (!dispatchLoaded.ok) {
      reasons.push(dispatchLoaded.error);
      hints.push("restore coordinator-side dispatch.json or regenerate it with prepare");
    } else if (!isObject(dispatchLoaded.value)) {
      reasons.push("dispatch.json must be a JSON object");
      hints.push("write dispatch.json as a JSON object binding handles, candidateSha, and manifestSha256");
    } else if (!isObject(dispatchLoaded.value.handles)) {
      reasons.push("dispatch.json handles must be an object");
      hints.push("record executor, verifier, and optional orchestrator handles in dispatch.json");
    } else {
      const dispatch = dispatchLoaded.value;
      const handles = dispatch.handles;
      const verifier = typeof handles.verifier === "string" ? handles.verifier.trim() : "";
      const executor = typeof handles.executor === "string" ? handles.executor.trim() : "";
      const orchestrator = typeof handles.orchestrator === "string" ? handles.orchestrator.trim() : "";
      const receiptValidated = validateVerifierReceipt(dispatch.verifierReceipt, "dispatch.json verifierReceipt");
      if (!receiptValidated.ok) {
        reasons.push(receiptValidated.error);
        hints.push("record verifierReceipt from the host verifier dispatch receipt and bind handles.verifier to its handle via prepare");
      } else {
        if (verifier && verifier !== receiptValidated.receipt.handle) {
          reasons.push(
            `dispatch.json handles.verifier (${verifier}) does not match verifierReceipt.handle (${receiptValidated.receipt.handle}) from the host dispatch receipt`,
          );
          hints.push("use the host-issued verifier handle from verifierReceipt.handle; do not hand-write a model or seat label");
        }
        if (!config.ok) {
          reasons.push("cannot verify verifierReceipt against authoritative host dispatch records because .rope/config.json is invalid");
          hints.push("fix .rope/config.json including dispatch.verifyReceiptCommand, then re-run the gate");
        } else {
          const hostVerified = verifyVerifierReceiptWithHost(context.evidenceRoot, config, receiptValidated.receipt);
          if (!hostVerified.ok) {
            reasons.push(hostVerified.error);
            hints.push(hostVerified.hint);
          }
        }
      }
      if (!verifier) {
        reasons.push("dispatch.json handles.verifier is missing");
        hints.push("record the independent Verifier handle in dispatch.json via prepare");
      } else {
        if (executor && verifier === executor) {
          reasons.push(`verifier handle (${verifier}) equals executor handle`);
          hints.push("use an independent Verifier seat/handle distinct from the executor");
        }
        if (orchestrator && verifier === orchestrator) {
          reasons.push(`verifier handle (${verifier}) equals orchestrator handle`);
          hints.push("use an independent Verifier seat/handle distinct from the orchestrator");
        }
      }
      if (!candidateSha) {
        reasons.push("cannot evaluate dispatch candidate binding without candidate SHA");
        hints.push("resolve the exact candidate commit, then re-run the gate");
      } else {
        const dispatchCandidate = dispatch.candidateSha;
        if (typeof dispatchCandidate !== "string" || !dispatchCandidate.trim()) {
          reasons.push("dispatch.json candidateSha is missing or empty");
          hints.push("bind dispatch.json candidateSha to the exact candidate commit SHA via prepare");
        } else if (dispatchCandidate.trim().toLowerCase() !== candidateSha.toLowerCase()) {
          reasons.push(`dispatch.json candidateSha ${dispatchCandidate.trim()} does not match candidate ${candidateSha}`);
          hints.push("regenerate dispatch.json for this exact candidate with prepare");
        }
      }
      const dispatchManifest = dispatch.manifestSha256;
      if (typeof dispatchManifest !== "string" || !HEX64.test(dispatchManifest)) {
        reasons.push("dispatch.json manifestSha256 is missing or not 64 hex characters");
        hints.push("bind dispatch.json manifestSha256 to coordinator-side manifest.json");
      } else if (manifestBytes === null) {
        reasons.push("cannot verify dispatch manifestSha256 without coordinator-side manifest.json");
        hints.push("restore coordinator-side .rope/issues/<slug>/manifest.json");
      } else {
        const actualManifest = sha256(manifestBytes);
        if (actualManifest !== dispatchManifest.toLowerCase()) {
          reasons.push(
            `dispatch manifestSha256 (${dispatchManifest.toLowerCase()}) does not match manifest.json (${actualManifest})`,
          );
          hints.push("restore manifest.json to the manifest bound in dispatch.json; do not rewrite existing evidence");
        }
      }
      if (verdictText === null) {
        reasons.push(verdictPath ? `missing ${verdictName}` : "verdict file unavailable without candidate SHA");
        hints.push("record the independent Verifier report for this exact candidate at the coordinator-side verdict path");
      } else {
        const header = verdictDoc.header;
        verdictHandle = header.entries.get("Verifier-Handle") ?? null;
        const verdictCandidate = header.entries.get("Candidate-SHA") ?? null;
        const verdictManifest = header.entries.get("Manifest-SHA256") ?? null;
        if (header.conflicts.length > 0) {
          reasons.push(`verdict metadata header has conflicting lines for ${header.conflicts.join(", ")}`);
          hints.push("keep one unambiguous metadata value per key in the verdict header");
        }
        const digest = dispatch.verdictSha256;
        const digestPresent = digest !== undefined && digest !== null;
        let digestValid = false;
        if (digestPresent) {
          if (typeof digest !== "string" || !HEX64.test(digest)) {
            reasons.push(`dispatch.json verdictSha256 must be 64 hex characters: ${String(digest)}`);
            hints.push("bind dispatch.json verdictSha256 to the sha256 of the final stored verdict bytes via prepare");
          } else if (verdictBytes !== null) {
            const actualDigest = sha256(verdictBytes);
            if (actualDigest !== digest.toLowerCase()) {
              reasons.push(`verdict sha256 (${actualDigest}) does not match dispatch verdictSha256 (${digest.toLowerCase()})`);
              hints.push("keep the prepared verdict bytes or regenerate dispatch.json and verdict evidence together with prepare");
            } else {
              digestValid = true;
            }
          }
        }
        if (header.hasHeader) {
          if (!verdictHandle) {
            reasons.push("verdict file has no Verifier-Handle: line");
            hints.push("record the Verifier-Handle metadata line binding the independent Verifier report");
          } else {
            if (verifier && verdictHandle !== verifier) {
              reasons.push(`verdict Verifier-Handle (${verdictHandle}) does not match dispatch verifier (${verifier})`);
              hints.push("regenerate matching dispatch and verdict metadata for the same independent Verifier handle");
            }
            if (executor && verdictHandle === executor) {
              reasons.push(`verifier handle (${verdictHandle}) equals executor handle`);
              hints.push("use an independent Verifier seat/handle distinct from the executor");
            }
            if (orchestrator && verdictHandle === orchestrator) {
              reasons.push(`verifier handle (${verdictHandle}) equals orchestrator handle`);
              hints.push("use an independent Verifier seat/handle distinct from the orchestrator");
            }
          }
          if (verdictCandidate === null) {
            reasons.push("verdict file has no Candidate-SHA: line");
            hints.push("record the Candidate-SHA metadata line matching the exact candidate commit");
          } else if (!candidateSha) {
            reasons.push("cannot compare verdict Candidate-SHA without candidate SHA");
            hints.push("resolve the exact candidate commit, then re-run the gate");
          } else if (verdictCandidate.toLowerCase() !== candidateSha.toLowerCase()) {
            reasons.push(`verdict Candidate-SHA (${verdictCandidate}) does not match candidate ${candidateSha}`);
            hints.push("record a verdict for the exact candidate SHA; candidate drift requires re-verification");
          }
          if (verdictManifest === null) {
            reasons.push("verdict file has no Manifest-SHA256: line");
            hints.push("record the Manifest-SHA256 metadata line bound to dispatch.json manifestSha256");
          } else if (!HEX64.test(verdictManifest)) {
            reasons.push(`verdict Manifest-SHA256 is not 64 hex characters: ${verdictManifest}`);
            hints.push("record the full 64 hex sha256 of coordinator-side manifest.json");
          } else if (
            typeof dispatchManifest === "string" &&
            HEX64.test(dispatchManifest) &&
            verdictManifest.toLowerCase() !== dispatchManifest.toLowerCase()
          ) {
            reasons.push(
              `verdict Manifest-SHA256 (${verdictManifest.toLowerCase()}) does not match dispatch manifestSha256 (${dispatchManifest.toLowerCase()})`,
            );
            hints.push("regenerate verdict and dispatch metadata against the same coordinator-side manifest.json");
          }
          if (reasons.length === 0) {
            successReason = `verifier handle ${verdictHandle} is distinct and matches dispatch`;
          }
        } else {
          if (!digestPresent) {
            reasons.push("verdict file is headerless and dispatch.json has no verdictSha256 digest binding its bytes");
            hints.push(
              "have the independent Verifier write the canonical handoff report, then run prepare to bind its bytes via dispatch.json verdictSha256",
            );
          } else if (digestValid && reasons.length === 0) {
            successReason = `headerless verdict bytes match dispatch verdictSha256 for verifier handle ${verifier}`;
          }
        }
      }
    }
    if (reasons.length > 0) addAggregate("H1", reasons, hints);
    else add("H1", true, successReason);
  }

  {
    const invariant = checkManifestInvariant(coordinator, {
      mainBranch,
      candidateSha,
    });
    if (invariant.ok) {
      add("MANIFEST", true, "no protected manifest is committed in HEAD/index, target branch, or candidate tree");
    } else {
      addAggregate("MANIFEST", invariant.reasons, invariant.hints);
    }
  }
  return { bindingIdentity };
}

function validateApproval(opts, expected) {
  if (!opts.approval) return { ok: false, error: "missing required argument --approval <file>" };
  const approvalPath = resolve(opts.approval);
  const loaded = loadJson(approvalPath, "approval file");
  if (!loaded.ok) return loaded;
  const base = validateApprovalValue(loaded.value, expected);
  if (!base.ok) return base;
  if (loaded.value.inheritsFrom !== undefined) {
    const inherited = validateApprovalInheritance({
      approvalPath,
      approval: base.approval,
      expected,
    });
    if (!inherited.ok) return inherited;
    return { ...base, lineage: inherited.lineage };
  }
  return { ...base, lineage: null };
}

function isProtectedDeliveryPath(path, config, slug) {
  if (ISSUE_MANIFEST_RE.test(path)) return true;
  if (path === ".rope/config.json") return true;
  if (path === `.rope/issues/${slug}/manifest.json`) return true;
  if (config && Array.isArray(config.checkScripts) && config.checkScripts.includes(path)) return true;
  return false;
}

function pathAllowedByDocPaths(path, docPaths) {
  return docPaths.some((entry) => {
    if (entry.endsWith("/")) return path.startsWith(entry);
    return path === entry || path.startsWith(`${entry}/`);
  });
}

function validateDocFollowUp({ coordinator, parentSha, childSha, config, slug }) {
  if (!HEX_OBJECT.test(parentSha) || !HEX_OBJECT.test(childSha)) {
    return { ok: false, error: "approval inheritance requires full parent and child commit SHAs" };
  }
  for (const sha of [parentSha, childSha]) {
    const resolved = git(["rev-parse", "--verify", `${sha}^{commit}`], coordinator);
    if (resolved.status !== 0 || !HEX_OBJECT.test(resolved.stdout)) {
      return { ok: false, error: `approval inheritance commit ${sha} cannot be resolved: ${resolved.stderr || resolved.stdout}` };
    }
  }
  if (parentSha === childSha) {
    return { ok: false, error: `approval inheritance cannot bind the same SHA ${childSha}` };
  }
  const ancestor = git(["merge-base", "--is-ancestor", parentSha, childSha], coordinator);
  if (ancestor.status !== 0) {
    return { ok: false, error: `approval inheritance parent ${parentSha} is not an ancestor of child ${childSha}` };
  }
  const count = git(["rev-list", "--count", `${parentSha}..${childSha}`], coordinator);
  if (count.status !== 0 || count.stdout.trim() !== "1") {
    return {
      ok: false,
      error: `approval inheritance requires exactly one follow-up commit between ${parentSha} and ${childSha}; found ${count.stdout || count.stderr || "unknown"}`,
    };
  }
  const parents = git(["rev-list", "--parents", "-n", "1", childSha], coordinator);
  const parentTokens = parents.status === 0 ? parents.stdout.trim().split(/\s+/) : [];
  if (parentTokens.length !== 2 || parentTokens[1].toLowerCase() !== parentSha) {
    return {
      ok: false,
      error: `approval inheritance requires exactly one follow-up commit directly from parent ${parentSha} to ${childSha}`,
    };
  }
  const diff = git(["diff", "--name-only", "--no-renames", parentSha, childSha], coordinator);
  if (diff.status !== 0) {
    return { ok: false, error: `approval inheritance diff failed: ${diff.stderr || diff.error}` };
  }
  const changed = diff.stdout
    ? diff.stdout.split(/\r?\n/).map((line) => normalizeRelPath(line)).filter(Boolean)
    : [];
  if (changed.length === 0) {
    return { ok: false, error: "approval inheritance requires a non-empty diff for the follow-up commit" };
  }
  const protectedHits = changed.filter((path) => isProtectedDeliveryPath(path, config, slug));
  if (protectedHits.length > 0) {
    return { ok: false, error: `approval inheritance diff touches protected path(s): ${protectedHits.join(", ")}` };
  }
  const docPaths = config?.delivery?.docPaths;
  if (!Array.isArray(docPaths) || docPaths.length === 0) {
    return {
      ok: false,
      error: "approval inheritance requires config.delivery.docPaths; configure allowed documentation paths or obtain fresh user consent",
    };
  }
  const disallowed = changed.filter((path) => !pathAllowedByDocPaths(path, docPaths));
  if (disallowed.length > 0) {
    return {
      ok: false,
      error: `approval inheritance disallowed change(s) outside config.delivery.docPaths: ${disallowed.join(", ")}`,
    };
  }
  return { ok: true, changed };
}

function validateApprovalInheritance({ approvalPath, approval, expected }) {
  if (!isNonEmptyString(approval.inheritsFrom) || isWildcardValue(approval.inheritsFrom)) {
    return { ok: false, error: "approval.inheritsFrom must name a prior approval file, not a wildcard" };
  }
  if (!expected.coordinator || !expected.issueDir) {
    return { ok: false, error: "approval inheritance requires coordinator issue evidence context" };
  }
  const parentRel = normalizeRelPath(approval.inheritsFrom);
  if (!parentRel) {
    return { ok: false, error: `approval.inheritsFrom must be an issue-relative approval file: ${approval.inheritsFrom}` };
  }
  const parentPath = resolve(expected.issueDir, parentRel);
  if (parentPath === resolve(approvalPath)) {
    return { ok: false, error: "approval.inheritsFrom must reference a different prior approval file" };
  }
  const parentBytes = readBuffer(parentPath);
  if (parentBytes === null) {
    return { ok: false, error: `approval inheritance parent file is missing: ${parentRel}` };
  }
  let parentValue;
  try {
    parentValue = JSON.parse(parentBytes.toString("utf8"));
  } catch (error) {
    return { ok: false, error: `invalid JSON in parent approval ${parentRel}: ${error.message}` };
  }
  if (!isObject(parentValue)) {
    return { ok: false, error: `parent approval ${parentRel} must be a JSON object` };
  }
  if (parentValue.inheritsFrom !== undefined) {
    return { ok: false, error: `approval inheritance multi-hop chain is not allowed: ${parentRel}` };
  }
  if (!isNonEmptyString(parentValue.sha) || !HEX_OBJECT.test(parentValue.sha.trim())) {
    return { ok: false, error: `parent approval ${parentRel} sha must be a full commit SHA` };
  }
  const parentSha = parentValue.sha.trim().toLowerCase();
  const parentValidated = validateApprovalValue(parentValue, {
    action: expected.action,
    sha: parentSha,
    mainBranch: expected.mainBranch,
  });
  if (!parentValidated.ok) return parentValidated;
  const parent = parentValidated.approval;
  if (parentSha === approval.sha.toLowerCase()) {
    return { ok: false, error: `approval inheritance cannot bind the same SHA ${parentSha}` };
  }
  const consentFields = ["approvedBy", "quote", "approvedAt", "expiresAt"];
  for (const field of consentFields) {
    if (JSON.stringify(parent[field]) !== JSON.stringify(approval[field])) {
      return { ok: false, error: `approval inheritance consent fields differ: ${field}` };
    }
  }
  if (parent.targetBranch !== approval.targetBranch) {
    return { ok: false, error: "approval inheritance target branch differs from parent approval" };
  }
  if (approval.action === "publish") {
    const parentVersion = isNonEmptyString(parent.version) ? parent.version.trim() : null;
    const childVersion = isNonEmptyString(approval.version) ? approval.version.trim() : null;
    const parentTag = isNonEmptyString(parent.tag) ? parent.tag.trim() : null;
    const childTag = isNonEmptyString(approval.tag) ? approval.tag.trim() : null;
    if (!parentVersion || !childVersion || !parentTag || !childTag) {
      return { ok: false, error: "approval inheritance publish target requires version and tag on both approvals" };
    }
    if (parentVersion !== childVersion || parentTag !== childTag) {
      return {
        ok: false,
        error: `approval inheritance target version/tag differ: parent ${parentVersion} (${parentTag}) child ${childVersion} (${childTag})`,
      };
    }
  }
  if (parent.remote !== undefined || approval.remote !== undefined) {
    if (!isNonEmptyString(parent.remote) || !isNonEmptyString(approval.remote)) {
      return { ok: false, error: "approval inheritance remote target requires remote on both approvals" };
    }
    if (parent.remote.trim() !== approval.remote.trim()) {
      return { ok: false, error: "approval inheritance remote target differs from parent approval" };
    }
  }
  const followUp = validateDocFollowUp({
    coordinator: expected.coordinator,
    parentSha,
    childSha: approval.sha.toLowerCase(),
    config: expected.config,
    slug: expected.slug,
  });
  if (!followUp.ok) return followUp;
  return {
    ok: true,
    lineage: {
      action: approval.action,
      inheritsFrom: parentRel,
      parentApprovalSha256: sha256(parentBytes),
      parentSha,
      newSha: approval.sha.toLowerCase(),
      targetBranch: approval.targetBranch,
      ...(approval.version !== undefined ? { version: approval.version } : {}),
      ...(approval.tag !== undefined ? { tag: approval.tag } : {}),
      ...(approval.remote !== undefined ? { remote: approval.remote } : {}),
      changedPaths: followUp.changed,
    },
  };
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
      errors.push(`approval.action must be one of merge, push, publish: ${approval.action}`);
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

const INTENT_FILE_RE = /^intent-(merge|push|publish)-((?:[a-f0-9]{40}|[a-f0-9]{64}))(?:-attempt-([1-9][0-9]*))?\.json$/i;
const RECEIPT_FILE_RE = /^receipt-(merge|push|publish)-((?:[a-f0-9]{40}|[a-f0-9]{64}))\.json$/i;

function isRegularFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function intentIdentity(intentPath) {
  const match = INTENT_FILE_RE.exec(basename(intentPath));
  if (!match) return null;
  return {
    action: match[1].toLowerCase(),
    sha: match[2].toLowerCase(),
    attempt: match[3] ? Number(match[3]) : 1,
  };
}

function listIntentFiles(issueDir) {
  try {
    return readdirSync(issueDir)
      .filter((name) => INTENT_FILE_RE.test(name))
      .sort()
      .map((name) => join(issueDir, name));
  } catch {
    return [];
  }
}

function intentResolutionPath(intentPath) {
  return join(dirname(intentPath), basename(intentPath).replace(/^intent-/, "resolution-"));
}

function loadIntentResolution(intentPath) {
  const path = intentResolutionPath(intentPath);
  if (!existsSync(path)) return { ok: true, exists: false, path, resolution: null };
  const loaded = loadJson(path, "intent resolution");
  if (!loaded.ok) return { ok: false, exists: true, path, error: loaded.error };
  if (!isObject(loaded.value) || !["completed", "released"].includes(loaded.value.resolution)) {
    return { ok: false, exists: true, path, error: `intent resolution ${basename(path)} must record completed or released` };
  }
  return { ok: true, exists: true, path, resolution: loaded.value };
}

function checkActionPreconditions(issueDir, action, sha) {
  const receiptName = `receipt-${action}-${sha}.json`;
  if (isRegularFile(join(issueDir, receiptName))) {
    return {
      ok: false,
      label: "INTENT",
      error: `existing receipt ${receiptName} already records ${action} ${sha}; refusing to repeat the action`,
      hint: `do not retry ${action}; inspect ${receiptName} and the action state instead`,
    };
  }
  const blockers = [];
  let maxAttempt = 0;
  for (const intentPath of listIntentFiles(issueDir)) {
    const identity = intentIdentity(intentPath);
    if (!identity) continue;
    if (identity.action === action && identity.sha === sha) {
      maxAttempt = Math.max(maxAttempt, identity.attempt);
    }
    const resolution = loadIntentResolution(intentPath);
    if (!resolution.ok) {
      blockers.push(`invalid intent resolution for ${basename(intentPath)}: ${resolution.error}`);
    } else if (!resolution.exists) {
      blockers.push(`unresolved intent ${basename(intentPath)}`);
    } else if (identity.action === action && identity.sha === sha && resolution.resolution.resolution === "completed") {
      blockers.push(`action ${action} for ${sha} already completed (${basename(intentPath)})`);
    }
  }
  if (blockers.length > 0) {
    return {
      ok: false,
      label: "INTENT",
      error: uniqueJoin(blockers),
      hint: "do not retry external actions; inspect the intent state, then use record-receipt with real completion evidence or release-intent with proof the action had no effect",
    };
  }
  const name =
    maxAttempt === 0
      ? `intent-${action}-${sha}.json`
      : `intent-${action}-${sha}-attempt-${maxAttempt + 1}.json`;
  return { ok: true, nextPath: join(issueDir, name), nextName: name };
}

function consumeApprovalInheritance(issueDir, lineage) {
  if (!lineage) return { ok: true, overrideRecordName: null };
  const name = `approval-override-${lineage.action}-${lineage.parentSha}.json`;
  const path = join(issueDir, name);
  const record = {
    schema: 1,
    action: lineage.action,
    originalApproval: lineage.inheritsFrom,
    originalApprovalSha256: lineage.parentApprovalSha256,
    originalSha: lineage.parentSha,
    newSha: lineage.newSha,
    targetBranch: lineage.targetBranch,
    ...(lineage.version !== undefined ? { version: lineage.version } : {}),
    ...(lineage.tag !== undefined ? { tag: lineage.tag } : {}),
    ...(lineage.remote !== undefined ? { remote: lineage.remote } : {}),
    usedAt: new Date().toISOString(),
    semanticReview:
      "required: human/audit must confirm this follow-up documentation commit directly corresponds to the action's actual receipt/result",
  };
  try {
    writeFileSync(path, JSON.stringify(record, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") {
      return {
        ok: false,
        label: "APPROVAL",
        error: `approval override already used for ${lineage.action} ${lineage.parentSha} (${name})`,
        hint: "obtain fresh user consent bound to the new SHA; a single approval permits one documentation follow-up inheritance",
      };
    }
    return {
      ok: false,
      label: "APPROVAL",
      error: `cannot record approval override use ${name}: ${error.message}`,
      hint: "fix the coordinator evidence directory, then retry the same approved action",
    };
  }
  return { ok: true, overrideRecordName: name };
}

function beginActionIntent({ issueDir, action, sha, fields, lineage }) {
  if (!issueDir) {
    return {
      ok: false,
      label: "INTENT",
      error: `cannot locate issue evidence directory for ${action}; pass --issue <slug>`,
      hint: "pass the issue slug or place approval inside .rope/issues/<slug>/",
    };
  }
  const pre = checkActionPreconditions(issueDir, action, sha);
  if (!pre.ok) return pre;
  const consumed = consumeApprovalInheritance(issueDir, lineage);
  if (!consumed.ok) return consumed;
  const intent = {
    schema: 1,
    action,
    sha,
    state: "pending",
    createdAt: new Date().toISOString(),
    ...fields,
    ...(consumed.overrideRecordName ? { approvalOverride: consumed.overrideRecordName } : {}),
  };
  const bytes = Buffer.from(JSON.stringify(intent, null, 2) + "\n", "utf8");
  try {
    mkdirSync(issueDir, { recursive: true });
    writeFileSync(pre.nextPath, bytes, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") {
      return {
        ok: false,
        label: "INTENT",
        error: `intent ${pre.nextName} already exists; refusing concurrent or duplicate ${action} for ${sha}`,
        hint: "inspect the existing intent and do not retry the external action",
      };
    }
    return {
      ok: false,
      label: "INTENT",
      error: `cannot persist intent ${pre.nextName} before ${action}: ${error.message}`,
      hint: "fix the coordinator evidence directory permissions; no external action was executed",
    };
  }
  return { ok: true, path: pre.nextPath, name: pre.nextName, bytes, intent };
}

function buildActionReceipt(intent, completedAt) {
  if (intent.action === "merge") {
    return {
      action: "merge",
      sha: intent.sha,
      candidateSha: intent.sha,
      previousSha: intent.previousSha,
      targetBranch: intent.targetBranch,
      completedAt,
    };
  }
  if (intent.action === "push") {
    return {
      action: "push",
      sha: intent.sha,
      remote: intent.remote,
      targetBranch: intent.targetBranch,
      completedAt,
    };
  }
  return {
    action: "publish",
    sha: intent.sha,
    targetBranch: intent.targetBranch,
    version: intent.version,
    tag: intent.tag,
    completedAt,
  };
}

function writeActionReceipt({ issueDir, intentPath, intent, receipt }) {
  const name = `receipt-${intent.action}-${intent.sha}.json`;
  const receiptPath = join(issueDir, name);
  const receiptBytes = Buffer.from(JSON.stringify(receipt, null, 2) + "\n", "utf8");
  try {
    writeFileSync(receiptPath, receiptBytes, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    return {
      ok: false,
      stage: "receipt",
      receiptPath,
      receipt,
      error: error.message,
    };
  }
  const resolutionPath = intentResolutionPath(intentPath);
  const resolution = {
    schema: 1,
    intent: basename(intentPath),
    action: intent.action,
    sha: intent.sha,
    resolution: "completed",
    resolvedBy: "gate",
    resolvedAt: new Date().toISOString(),
    receipt: name,
    receiptSha256: sha256(receiptBytes),
  };
  try {
    writeFileSync(resolutionPath, JSON.stringify(resolution, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    return {
      ok: false,
      stage: "resolution",
      receiptPath,
      receipt,
      error: error.message,
    };
  }
  return { ok: true, receiptPath, resolutionPath };
}

function printReceiptFailure(issueDir, failure) {
  if (failure.stage === "receipt") {
    console.log(
      `FAIL RECEIPT: action ${failure.receipt.action} for ${failure.receipt.sha} already executed, but receipt ${failure.receiptPath} could not be written: ${failure.error}`,
    );
    console.log(
      `HINT RECEIPT: action already happened; do not rerun ${failure.receipt.action}. Fix the filesystem/path, save the RECOVERY RECEIPT JSON, then run record-receipt --coordinator ${dirname(dirname(dirname(issueDir)))} --issue ${basename(issueDir)} --file ${failure.receiptPath} --payload-file <saved-json>`,
    );
    console.log(`RECOVERY RECEIPT: ${JSON.stringify(failure.receipt)}`);
    return;
  }
  console.log(
    `FAIL RECEIPT: action ${failure.receipt.action} for ${failure.receipt.sha} already executed and receipt ${failure.receiptPath} exists, but the audit resolution could not be written: ${failure.error}`,
  );
  console.log(
    "HINT RECEIPT: do not rerun the action; save the RECOVERY RECEIPT JSON and run record-receipt with the same payload to complete the audit resolution",
  );
  console.log(`RECOVERY RECEIPT: ${JSON.stringify(failure.receipt)}`);
}

function normalizeReceiptPayload(value, intent) {
  if (!isObject(value)) return { ok: false, error: "receipt payload must be a JSON object" };
  if (!isNonEmptyString(value.action) || value.action.trim().toLowerCase() !== intent.action) {
    return { ok: false, error: `receipt.action must match ${intent.action}` };
  }
  if (!isNonEmptyString(value.sha)) return { ok: false, error: "receipt.sha must be a non-empty full commit SHA" };
  const sha = value.sha.trim().toLowerCase();
  if (!HEX_OBJECT.test(sha)) return { ok: false, error: "receipt.sha must be a full 40 or 64 hex commit SHA" };
  if (sha !== intent.sha) return { ok: false, error: `receipt.sha ${sha} does not match intent sha ${intent.sha}` };
  if (!isNonEmptyString(value.completedAt)) return { ok: false, error: "receipt.completedAt must be a valid ISO time" };
  const completedAt = value.completedAt.trim();
  const completedMs = parseIsoTime(completedAt);
  if (completedMs === null) return { ok: false, error: "receipt.completedAt must be a valid ISO time" };
  const intentMs = parseIsoTime(intent.createdAt);
  if (intentMs !== null && completedMs < intentMs) {
    return { ok: false, error: "receipt.completedAt precedes the persisted intent creation time" };
  }
  const expectedName = `receipt-${intent.action}-${intent.sha}.json`;
  let receipt;
  if (intent.action === "merge") {
    const previousSha = isNonEmptyString(value.previousSha) ? value.previousSha.trim().toLowerCase() : "";
    if (!HEX_OBJECT.test(previousSha)) return { ok: false, error: "merge receipt.previousSha must be a full commit SHA" };
    if (previousSha !== intent.previousSha) {
      return { ok: false, error: `merge receipt.previousSha ${previousSha} does not match intent old ref ${intent.previousSha}` };
    }
    if (!isNonEmptyString(value.targetBranch) || value.targetBranch.trim() !== intent.targetBranch) {
      return { ok: false, error: `merge receipt.targetBranch must match intent targetBranch ${intent.targetBranch}` };
    }
    if (value.candidateSha !== undefined) {
      const candidate = isNonEmptyString(value.candidateSha) ? value.candidateSha.trim().toLowerCase() : "";
      if (candidate !== intent.sha) return { ok: false, error: "merge receipt.candidateSha must equal receipt.sha" };
    }
    receipt = {
      action: "merge",
      sha: intent.sha,
      candidateSha: intent.sha,
      previousSha: intent.previousSha,
      targetBranch: intent.targetBranch,
      completedAt,
    };
  } else if (intent.action === "push") {
    if (!isNonEmptyString(value.remote) || value.remote.trim() !== intent.remote) {
      return { ok: false, error: `push receipt.remote must match intent remote ${intent.remote}` };
    }
    if (!isNonEmptyString(value.targetBranch) || value.targetBranch.trim() !== intent.targetBranch) {
      return { ok: false, error: `push receipt.targetBranch must match intent targetBranch ${intent.targetBranch}` };
    }
    receipt = {
      action: "push",
      sha: intent.sha,
      remote: intent.remote,
      targetBranch: intent.targetBranch,
      completedAt,
    };
  } else {
    if (!isNonEmptyString(value.targetBranch) || value.targetBranch.trim() !== intent.targetBranch) {
      return { ok: false, error: `publish receipt.targetBranch must match intent targetBranch ${intent.targetBranch}` };
    }
    if (!isNonEmptyString(value.version) || value.version.trim() !== intent.version) {
      return { ok: false, error: `publish receipt.version ${String(value.version)} does not match intent version ${intent.version}` };
    }
    if (!isNonEmptyString(value.tag) || value.tag.trim() !== intent.tag) {
      return { ok: false, error: `publish receipt.tag ${String(value.tag)} does not match intent tag ${intent.tag}` };
    }
    receipt = {
      action: "publish",
      sha: intent.sha,
      targetBranch: intent.targetBranch,
      version: intent.version,
      tag: intent.tag,
      completedAt,
    };
  }
  const manual = {};
  for (const field of ["verifiedBy", "reason", "evidence", "note"]) {
    if (value[field] !== undefined) {
      if (!isNonEmptyString(value[field])) return { ok: false, error: `receipt.${field} must be a non-empty string when present` };
      manual[field] = value[field].trim();
    }
  }
  return { ok: true, receipt, manual, expectedName };
}

function resolveIssueDirFromPath(filePath, opts, label, context = null) {
  const resolved = resolve(filePath);
  const forward = resolved.replace(/\\/g, "/");
  if (context?.external) {
    let slug = opts.issue ?? null;
    if (!slug) {
      const match = /\/\.rope\/issues\/([^/]+)\/[^/]+$/.exec(forward);
      if (match) slug = match[1];
    }
    if (!slug) {
      return { ok: false, error: `${label} path ${resolved} must be under <evidence-root>/.rope/issues/<slug>/` };
    }
    const issueDir = context.issueDir(slug);
    if (dirname(resolved) !== issueDir) {
      return {
        ok: false,
        error: `${label} path ${resolved} must be inside external issue evidence directory ${issueDir}`,
      };
    }
    return { ok: true, issueDir, coordinator: context.repo, slug, filePath: resolved };
  }
  if ((opts.coordinator || opts.repo) && opts.issue) {
    const coordinator = resolveRepo(opts);
    const issueDir = join(coordinator, ".rope", "issues", opts.issue);
    if (dirname(resolved) !== issueDir) {
      return {
        ok: false,
        error: `${label} path ${resolved} must be inside coordinator issue evidence directory ${issueDir}`,
      };
    }
    return { ok: true, issueDir, coordinator, slug: opts.issue, filePath: resolved };
  }
  const match = /^(.*)\/\.rope\/issues\/([^/]+)\/[^/]+$/.exec(forward);
  if (!match) {
    return { ok: false, error: `${label} path ${resolved} must be under .rope/issues/<slug>/` };
  }
  const slug = match[2];
  const coordinator = match[1];
  return { ok: true, issueDir: join(coordinator, ".rope", "issues", slug), coordinator, slug, filePath: resolved };
}

function loadIntentsForAction(issueDir, action, sha) {
  const matches = [];
  for (const intentPath of listIntentFiles(issueDir)) {
    const identity = intentIdentity(intentPath);
    if (!identity || identity.action !== action || identity.sha !== sha) continue;
    const loaded = loadJson(intentPath, "intent file");
    if (!loaded.ok || !isObject(loaded.value)) {
      return { ok: false, error: `invalid intent file ${basename(intentPath)}: ${loaded.ok ? "not an object" : loaded.error}` };
    }
    const resolution = loadIntentResolution(intentPath);
    if (!resolution.ok) return { ok: false, error: resolution.error };
    matches.push({
      path: intentPath,
      name: basename(intentPath),
      intent: loaded.value,
      resolution,
      attempt: identity.attempt,
    });
  }
  matches.sort((a, b) => a.attempt - b.attempt || a.name.localeCompare(b.name));
  return { ok: true, matches };
}

function writeManualResolution({ intentPath, intent, receipt, receiptName, receiptBytes, manual, kind }) {
  const resolutionPath = intentResolutionPath(intentPath);
  if (existsSync(resolutionPath)) {
    return { ok: false, error: `intent resolution ${basename(resolutionPath)} already exists; refusing to overwrite audited resolution` };
  }
  const resolution = {
    schema: 1,
    intent: basename(intentPath),
    action: intent.action,
    sha: intent.sha,
    resolution: "completed",
    resolvedBy: manual.verifiedBy ?? "manual",
    resolvedAt: new Date().toISOString(),
    receipt: receiptName,
    receiptSha256: sha256(receiptBytes),
    registration: kind,
    ...(manual.reason !== undefined ? { reason: manual.reason } : {}),
    ...(manual.evidence !== undefined ? { evidence: manual.evidence } : {}),
    ...(manual.note !== undefined ? { note: manual.note } : {}),
  };
  try {
    writeFileSync(resolutionPath, JSON.stringify(resolution, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    return { ok: false, error: `cannot write intent resolution: ${error.message}` };
  }
  return { ok: true, resolutionPath };
}

function runRecordReceipt(opts) {
  const fileArg = requireOpt(opts, "file");
  const payloadArg = requireOpt(opts, "payloadFile");
  let context = null;
  let bindingIdentity = null;
  try {
    if (resolveExternalFlags(opts)) context = resolveContext(opts);
  } catch (error) {
    console.log(`FAIL RECORD RECEIPT: ${error.message}`);
    console.log("HINT RECORD RECEIPT: pass --repo <target-repo> --config <file> --evidence-root <root> together in external mode");
    return 1;
  }
  const resolved = resolveIssueDirFromPath(fileArg, opts, "receipt", context);
  if (!resolved.ok) {
    console.log(`FAIL RECORD RECEIPT: ${resolved.error}`);
    console.log("HINT RECORD RECEIPT: pass --file <issueDir>/receipt-<action>-<sha>.json or --coordinator/--issue with the exact path");
    return 1;
  }
  if (context?.external) {
    const config = loadConfig(context);
    if (!config.ok) {
      console.log(`FAIL CONFIG: ${config.error}`);
      console.log("HINT RECORD RECEIPT: fix the configured config file and re-run in external mode");
      return 1;
    }
    const binding = verifyEvidenceBinding(context, config, resolved.issueDir, { required: true });
    if (!binding.ok) {
      console.log(`FAIL BINDING: ${binding.error}`);
      console.log(`HINT BINDING: ${binding.hint}`);
      return 1;
    }
    bindingIdentity = binding.identity;
  }
  const receiptName = basename(resolved.filePath);
  const receiptMatch = RECEIPT_FILE_RE.exec(receiptName);
  if (!receiptMatch) {
    console.log(`FAIL RECORD RECEIPT: receipt file name ${receiptName} must match receipt-<action>-<sha>.json`);
    console.log("HINT RECORD RECEIPT: keep the exact receipt path printed by the failed action; do not rename it");
    return 1;
  }
  const action = receiptMatch[1].toLowerCase();
  const sha = receiptMatch[2].toLowerCase();
  const payloadLoaded = loadJson(resolve(payloadArg), "receipt payload file");
  if (!payloadLoaded.ok) {
    console.log(`FAIL RECORD RECEIPT: ${payloadLoaded.error}`);
    console.log("HINT RECORD RECEIPT: save the RECOVERY RECEIPT JSON printed by the action to a readable payload file");
    return 1;
  }
  const intents = loadIntentsForAction(resolved.issueDir, action, sha);
  if (!intents.ok) {
    console.log(`FAIL RECOVERY: ${intents.error}`);
    console.log("HINT RECOVERY: inspect the issue intent evidence; do not overwrite audited records");
    return 1;
  }
  if (bindingIdentity) {
    for (const entry of intents.matches) {
      const check = verifyIntentBinding(entry.intent, bindingIdentity);
      if (!check.ok) {
        console.log(`FAIL BINDING: ${check.error}`);
        console.log("HINT BINDING: keep intent and receipt evidence bound to the same target repository and config bytes; re-accept and re-prepare after changes");
        return 1;
      }
    }
  }
  if (intents.matches.length === 0) {
    console.log(`FAIL RECOVERY: no persisted intent exists for ${action} ${sha}; refusing to backfill an action receipt`);
    console.log("HINT RECOVERY: only an intent persisted before the action may be completed by manual receipt registration");
    return 1;
  }
  const unresolved = intents.matches.filter((entry) => !entry.resolution.exists);
  const completed = intents.matches.filter(
    (entry) => entry.resolution.exists && entry.resolution.resolution.resolution === "completed",
  );
  const released = intents.matches.filter(
    (entry) => entry.resolution.exists && entry.resolution.resolution.resolution === "released",
  );
  const existingPath = join(resolved.issueDir, receiptName);
  if (isRegularFile(existingPath)) {
    const candidate = unresolved.length === 1 ? unresolved[0] : completed[completed.length - 1] ?? unresolved[0] ?? intents.matches[intents.matches.length - 1];
    if (released.length > 0 && completed.length === 0 && unresolved.length === 0) {
      console.log("FAIL RECOVERY: intent was released as not applied; refusing to register a completion receipt");
      console.log("HINT RECOVERY: start a fresh action attempt under the released intent instead of rewriting its resolution");
      return 1;
    }
    const validated = normalizeReceiptPayload(payloadLoaded.value, candidate.intent);
    if (!validated.ok) {
      console.log(`FAIL RECOVERY: ${validated.error}; refusing to overwrite audited receipt ${receiptName}`);
      console.log("HINT RECOVERY: keep the exact RECOVERY RECEIPT payload and target path; do not invent or rewrite receipt facts");
      return 1;
    }
    const existingLoaded = loadJson(existingPath, "existing receipt");
    if (!existingLoaded.ok || !isObject(existingLoaded.value)) {
      console.log(`FAIL RECOVERY: existing receipt ${receiptName} is unreadable or malformed; refusing to overwrite audited action facts`);
      console.log("HINT RECOVERY: inspect the existing receipt and action state; do not retry the external action");
      return 1;
    }
    if (stableSerialize(existingLoaded.value) !== stableSerialize(validated.receipt)) {
      console.log(`FAIL RECOVERY: existing receipt ${receiptName} differs; refusing to overwrite audited action facts`);
      console.log("HINT RECOVERY: inspect the existing receipt and action state; do not retry the external action");
      return 1;
    }
    if (candidate.resolution.exists) {
      if (candidate.resolution.resolution.resolution === "released") {
        console.log("FAIL RECOVERY: intent was released as not applied; refusing to register a completion receipt");
        console.log("HINT RECOVERY: start a fresh action attempt under the released intent instead of rewriting its resolution");
        return 1;
      }
      console.log(`PASS RECORD RECEIPT: ${receiptName} already recorded with identical result (idempotent)`);
      return 0;
    }
    const existingBytes = readBuffer(existingPath);
    const resolution = writeManualResolution({
      intentPath: candidate.path,
      intent: candidate.intent,
      receipt: validated.receipt,
      receiptName,
      receiptBytes: existingBytes,
      manual: validated.manual,
      kind: "manual-receipt-completed-audit",
    });
    if (!resolution.ok) {
      console.log(`FAIL RECOVERY: ${resolution.error}`);
      console.log("HINT RECOVERY: inspect the existing intent resolution; do not clear or overwrite audited records");
      return 1;
    }
    console.log(`PASS RECORD RECEIPT: ${receiptName} already existed; completed intent audit resolution`);
    return 0;
  }
  if (unresolved.length !== 1) {
    const reason = unresolved.length > 1
      ? `multiple unresolved intents exist for ${action} ${sha}`
      : released.length > 0
        ? `intent for ${action} ${sha} was released as not applied; start a fresh action instead of registering its receipt`
        : `action ${action} for ${sha} is already completed; existing receipt ${receiptName} is missing`;
    console.log(`FAIL RECOVERY: ${reason}; refusing to register a conflicting receipt`);
    console.log("HINT RECOVERY: inspect the intent/resolution evidence; keep original intent status and do not fabricate receipts");
    return 1;
  }
  const entry = unresolved[0];
  const validated = normalizeReceiptPayload(payloadLoaded.value, entry.intent);
  if (!validated.ok) {
    console.log(`FAIL RECOVERY: ${validated.error}`);
    console.log("HINT RECOVERY: keep the exact RECOVERY RECEIPT payload and target path; do not invent or rewrite receipt facts");
    return 1;
  }
  if (validated.expectedName !== receiptName) {
    console.log(`FAIL RECOVERY: receipt file name ${receiptName} must match ${validated.expectedName}`);
    console.log("HINT RECOVERY: keep the exact receipt path printed by the failed action");
    return 1;
  }
  const receiptBytes = Buffer.from(JSON.stringify(validated.receipt, null, 2) + "\n", "utf8");
  try {
    writeFileSync(existingPath, receiptBytes, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    console.log(`FAIL RECORD RECEIPT: cannot write recovered receipt ${existingPath}: ${error.message}`);
    console.log("HINT RECORD RECEIPT: fix the filesystem/path and re-run record-receipt with the same payload");
    return 1;
  }
  const resolution = writeManualResolution({
    intentPath: entry.path,
    intent: entry.intent,
    receipt: validated.receipt,
    receiptName,
    receiptBytes,
    manual: validated.manual,
    kind: "manual-receipt",
  });
  if (!resolution.ok) {
    console.log(`FAIL RECORD RECEIPT: receipt written but ${resolution.error}`);
    console.log("HINT RECORD RECEIPT: re-run record-receipt with the same payload to complete the audit resolution");
    return 1;
  }
  console.log(`PASS RECORD RECEIPT: recorded ${receiptName} for intent ${entry.name}`);
  return 0;
}

function runReleaseIntent(opts) {
  const intentArg = requireOpt(opts, "intent");
  const evidenceArg = requireOpt(opts, "evidenceFile");
  let issueDir = null;
  let coordinator = null;
  let intentPath = null;
  let resolvedIssue = null;
  let context = null;
  let bindingIdentity = null;
  let external = false;
  try {
    external = resolveExternalFlags(opts);
    if (external) context = resolveContext(opts);
  } catch (error) {
    console.log(`FAIL RELEASE INTENT: ${error.message}`);
    console.log("HINT RELEASE INTENT: pass --repo <target-repo> --config <file> --evidence-root <root> together in external mode");
    return 1;
  }
  if (external) {
    if (opts.issue) {
      issueDir = context.issueDir(opts.issue);
      intentPath = isAbsolute(intentArg) ? resolve(intentArg) : resolve(issueDir, intentArg);
    } else if (isAbsolute(intentArg)) {
      resolvedIssue = resolveIssueDirFromPath(intentArg, opts, "intent", context);
      if (!resolvedIssue.ok) {
        console.log(`FAIL RELEASE INTENT: ${resolvedIssue.error}`);
        console.log("HINT RELEASE INTENT: pass --repo/--config/--evidence-root and --issue with the issue intent file");
        return 1;
      }
      issueDir = resolvedIssue.issueDir;
      intentPath = resolvedIssue.filePath;
    } else {
      console.log("FAIL RELEASE INTENT: missing required --issue or absolute intent path");
      console.log("HINT RELEASE INTENT: pass --repo <target-repo> --config <file> --evidence-root <root> --issue <slug> --intent <intent-...json>");
      return 1;
    }
    const config = loadConfig(context);
    if (!config.ok) {
      console.log(`FAIL CONFIG: ${config.error}`);
      console.log("HINT RELEASE INTENT: fix the configured config file and re-run in external mode");
      return 1;
    }
    const binding = verifyEvidenceBinding(context, config, issueDir, { required: true });
    if (!binding.ok) {
      console.log(`FAIL BINDING: ${binding.error}`);
      console.log(`HINT BINDING: ${binding.hint}`);
      return 1;
    }
    bindingIdentity = binding.identity;
    coordinator = context.repo;
  } else if ((opts.coordinator || opts.repo) && opts.issue) {
    coordinator = resolveRepo(opts);
    issueDir = join(coordinator, ".rope", "issues", opts.issue);
    intentPath = isAbsolute(intentArg) ? resolve(intentArg) : resolve(issueDir, intentArg);
  } else if (isAbsolute(intentArg)) {
    resolvedIssue = resolveIssueDirFromPath(intentArg, opts, "intent");
    if (!resolvedIssue.ok) {
      console.log(`FAIL RELEASE INTENT: ${resolvedIssue.error}`);
      console.log("HINT RELEASE INTENT: pass --coordinator/--issue with the issue intent file");
      return 1;
    }
    issueDir = resolvedIssue.issueDir;
    coordinator = resolvedIssue.coordinator;
    intentPath = resolvedIssue.filePath;
  } else {
    console.log("FAIL RELEASE INTENT: missing required --coordinator/--issue or absolute intent path");
    console.log("HINT RELEASE INTENT: pass --coordinator <path> --issue <slug> --intent <intent-...json>");
    return 1;
  }
  if (dirname(intentPath) !== issueDir) {
    console.log(`FAIL RELEASE INTENT: intent path ${intentPath} must be inside issue evidence directory ${issueDir}`);
    console.log("HINT RELEASE INTENT: pass the exact persisted intent file from .rope/issues/<slug>/");
    return 1;
  }
  const identity = intentIdentity(intentPath);
  if (!identity) {
    console.log(`FAIL RELEASE INTENT: intent file name ${basename(intentPath)} must match intent-<action>-<sha>.json`);
    console.log("HINT RELEASE INTENT: pass the exact persisted intent file");
    return 1;
  }
  const intentLoaded = loadJson(intentPath, "intent file");
  if (!intentLoaded.ok || !isObject(intentLoaded.value)) {
    console.log(`FAIL RELEASE INTENT: ${intentLoaded.ok ? "intent must be a JSON object" : intentLoaded.error}`);
    console.log("HINT RELEASE INTENT: inspect the persisted intent; do not overwrite or clear it");
    return 1;
  }
  const intent = intentLoaded.value;
  if (intent.action !== identity.action || String(intent.sha).toLowerCase() !== identity.sha) {
    console.log("FAIL RELEASE INTENT: intent file name does not match its recorded action/SHA");
    console.log("HINT RELEASE INTENT: inspect the original intent; do not rename or rewrite audited intent facts");
    return 1;
  }
  if (bindingIdentity) {
    const check = verifyIntentBinding(intent, bindingIdentity);
    if (!check.ok) {
      console.log(`FAIL BINDING: ${check.error}`);
      console.log("HINT BINDING: keep intent evidence bound to the same target repository and config bytes; re-accept and re-prepare after changes");
      return 1;
    }
  }
  const resolutionPath = intentResolutionPath(intentPath);
  const evidenceBytes = readBuffer(resolve(evidenceArg));
  if (evidenceBytes === null) {
    console.log(`FAIL RELEASE INTENT: missing evidence file ${resolve(evidenceArg)}`);
    console.log("HINT RELEASE INTENT: provide a JSON evidence file proving the action had no external effect");
    return 1;
  }
  const evidenceSha = sha256(evidenceBytes);
  if (existsSync(resolutionPath)) {
    const existing = loadJson(resolutionPath, "intent resolution");
    if (!existing.ok || !isObject(existing.value)) {
      console.log(`FAIL RECOVERY: existing resolution is unreadable: ${existing.ok ? "not an object" : existing.error}`);
      console.log("HINT RECOVERY: inspect the audited resolution; do not overwrite it");
      return 1;
    }
    if (existing.value.resolution === "completed") {
      console.log("FAIL RECOVERY: intent is already completed with a receipt; refusing to release an executed action");
      console.log("HINT RECOVERY: keep the completed receipt and resolution; do not clear or rewrite them");
      return 1;
    }
    if (existing.value.resolution === "released" && existing.value.evidenceSha256 === evidenceSha) {
      console.log(`PASS RELEASE INTENT: ${basename(intentPath)} already released with identical evidence (idempotent)`);
      return 0;
    }
    console.log("FAIL RECOVERY: intent already has a different resolution; refusing to overwrite audited decision");
    console.log("HINT RECOVERY: keep the original resolution and inspect action state; do not clear or rewrite history");
    return 1;
  }
  let evidence;
  try {
    evidence = JSON.parse(evidenceBytes.toString("utf8"));
  } catch (error) {
    console.log(`FAIL RELEASE INTENT: invalid JSON evidence: ${error.message}`);
    console.log("HINT RELEASE INTENT: provide structured evidence JSON");
    return 1;
  }
  if (!isObject(evidence)) {
    console.log("FAIL RELEASE INTENT: evidence must be a JSON object");
    console.log("HINT RELEASE INTENT: record verifiedBy, verifiedAt, reason, and concrete evidence that the action had no effect");
    return 1;
  }
  if (!isNonEmptyString(evidence.verifiedBy) || isWildcardValue(evidence.verifiedBy)) {
    console.log("FAIL RELEASE INTENT: evidence.verifiedBy must identify the human verifier, not a wildcard");
    console.log("HINT RELEASE INTENT: record who verified that the action did not take effect");
    return 1;
  }
  if (!isNonEmptyString(evidence.verifiedAt) || parseIsoTime(evidence.verifiedAt.trim()) === null) {
    console.log("FAIL RELEASE INTENT: evidence.verifiedAt must be a valid ISO time");
    console.log("HINT RELEASE INTENT: record when the manual verification happened");
    return 1;
  }
  if (!isNonEmptyString(evidence.reason)) {
    console.log("FAIL RELEASE INTENT: evidence.reason must be non-empty");
    console.log("HINT RELEASE INTENT: record why the action is proven not to have taken effect");
    return 1;
  }
  if (!isNonEmptyString(evidence.evidence) && !(isObject(evidence.evidence) && Object.keys(evidence.evidence).length > 0)) {
    console.log("FAIL RELEASE INTENT: evidence.evidence must contain concrete proof that the action did not take effect");
    console.log("HINT RELEASE INTENT: cite the audited ref/remote/release state that proves no side effect");
    return 1;
  }
  const conflicts = [];
  if (evidence.action !== undefined && String(evidence.action).toLowerCase() !== intent.action) {
    conflicts.push(`evidence.action ${evidence.action} does not match intent ${intent.action}`);
  }
  if (evidence.sha !== undefined && String(evidence.sha).toLowerCase() !== intent.sha) {
    conflicts.push(`evidence.sha ${evidence.sha} does not match intent ${intent.sha}`);
  }
  if (evidence.targetBranch !== undefined && evidence.targetBranch !== intent.targetBranch) {
    conflicts.push(`evidence.targetBranch ${evidence.targetBranch} does not match intent ${intent.targetBranch}`);
  }
  if (intent.action === "merge" && evidence.previousSha !== undefined && String(evidence.previousSha).toLowerCase() !== String(intent.previousSha).toLowerCase()) {
    conflicts.push(`evidence.previousSha ${evidence.previousSha} does not match intent old ref ${intent.previousSha}`);
  }
  if (intent.action === "push" && evidence.remote !== undefined && evidence.remote !== intent.remote) {
    conflicts.push(`evidence.remote ${evidence.remote} does not match intent remote ${intent.remote}`);
  }
  if (intent.action === "publish") {
    if (evidence.version !== undefined && String(evidence.version) !== intent.version) {
      conflicts.push(`evidence.version ${evidence.version} does not match intent version ${intent.version}`);
    }
    if (evidence.tag !== undefined && String(evidence.tag) !== intent.tag) {
      conflicts.push(`evidence.tag ${evidence.tag} does not match intent tag ${intent.tag}`);
    }
  }
  if (conflicts.length > 0) {
    console.log(`FAIL RECOVERY: recovery conflict: ${uniqueJoin(conflicts)}`);
    console.log("HINT RECOVERY: match the original intent action/SHA/target or inspect the real action state");
    return 1;
  }
  if (intent.action === "merge") {
    const ref = intent.targetRef ?? `refs/heads/${intent.targetBranch}`;
    const current = git(["rev-parse", "--verify", `${ref}^{commit}`], coordinator);
    if (current.status !== 0 || !HEX_OBJECT.test(current.stdout)) {
      console.log(`FAIL RECOVERY: cannot read target ref ${ref} to verify no merge effect`);
      console.log("HINT RECOVERY: confirm target branch state manually; do not clear the intent without proof");
      return 1;
    }
    const currentSha = current.stdout.toLowerCase();
    if (currentSha === intent.sha) {
      console.log(`FAIL RECOVERY: recovery conflict: ${ref} already points at intent SHA ${intent.sha}; the merge took effect, so use record-receipt instead of release`);
      console.log("HINT RECOVERY: register the real completed receipt; never release an applied action");
      return 1;
    }
    if (currentSha !== intent.previousSha) {
      console.log(`FAIL RECOVERY: recovery conflict: ${ref} moved to ${currentSha}, not intent old ref ${intent.previousSha}; cannot prove this merge had no effect`);
      console.log("HINT RECOVERY: inspect the ref history manually and register the real result instead of guessing");
      return 1;
    }
  }
  if (intent.action === "push" && intent.remote) {
    const remoteCheck = git(["ls-remote", "--heads", intent.remote, intent.targetBranch], coordinator);
    if (remoteCheck.status === 0 && remoteCheck.stdout) {
      const remoteSha = remoteCheck.stdout.split(/\s+/)[0]?.toLowerCase();
      if (remoteSha === intent.sha) {
        console.log(`FAIL RECOVERY: recovery conflict: remote ${intent.remote} ${intent.targetBranch} already points at intent SHA ${intent.sha}; the push took effect, so use record-receipt instead of release`);
        console.log("HINT RECOVERY: register the real completed receipt; never release an applied action");
        return 1;
      }
    }
  }
  const resolution = {
    schema: 1,
    intent: basename(intentPath),
    action: intent.action,
    sha: intent.sha,
    resolution: "released",
    resolvedBy: evidence.verifiedBy.trim(),
    resolvedAt: new Date().toISOString(),
    verifiedAt: evidence.verifiedAt.trim(),
    reason: evidence.reason.trim(),
    evidence: evidence.evidence,
    evidenceSha256: evidenceSha,
  };
  try {
    writeFileSync(resolutionPath, JSON.stringify(resolution, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    console.log(`FAIL RELEASE INTENT: cannot write resolution ${basename(resolutionPath)}: ${error.message}`);
    console.log("HINT RELEASE INTENT: fix the coordinator evidence directory and re-run with the same evidence");
    return 1;
  }
  console.log(`PASS RELEASE INTENT: ${basename(intentPath)} released as not applied; original intent kept unchanged`);
  return 0;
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

function parseVerdictHeader(text) {
  const lines = text.split(/\r?\n/);
  let index = 0;
  let skippedBlank = false;
  const entries = new Map();
  const conflicts = [];
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      skippedBlank = true;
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
  const notices = [];
  if (skippedBlank && index < lines.length) {
    notices.push("verdict has blank line(s) in or after its metadata header");
  }
  return {
    lines,
    bodyLines: lines.slice(index),
    bodyStartLine: index,
    entries,
    conflicts,
    hasHeader: entries.size > 0,
    notices,
  };
}

function parseVerdictDocument(text) {
  const header = parseVerdictHeader(text);
  const outcome = parseVerdictReport(header.bodyLines);
  return {
    header,
    outcome,
    notices: [...header.notices, ...(outcome.notices ?? [])],
  };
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
  const verifiedReceipt = validateVerifierReceipt(value.verifierReceipt);
  if (!verifiedReceipt.ok) {
    return {
      ok: false,
      error: verifiedReceipt.error,
      hint: "copy verifierReceipt.dispatchId, taskId, and handle from the authoritative host verifier dispatch receipt, then re-run prepare",
    };
  }
  if (handles.verifier !== verifiedReceipt.receipt.handle) {
    return {
      ok: false,
      error: `evidence.handles.verifier (${handles.verifier}) must match evidence.verifierReceipt.handle (${verifiedReceipt.receipt.handle}) from the host verifier dispatch receipt`,
      hint: "use the host-issued verifier handle from verifierReceipt.handle; do not hand-write a model or seat label",
    };
  }
  if (!isObject(value.seats)) return { ok: false, error: "evidence.seats must be an object" };
  if (!isNonEmptyString(value.model)) return { ok: false, error: "evidence.model must be a non-empty string" };
  if (!isNonEmptyString(value.segment)) return { ok: false, error: "evidence.segment must be a non-empty string" };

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
      verifierReceipt: verifiedReceipt.receipt,
      seats: value.seats,
      model: value.model,
      segment: value.segment,
      authorization,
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
    const identity = computeBindingIdentity(context, config);
    const existingBinding = readRepoBinding(issueDir);
    if (!existingBinding.ok) {
      addFailure(
        "BINDING",
        existingBinding.error,
        "repair or archive the issue repository binding, then re-prepare evidence in external mode",
      );
    } else if (
      existingBinding.exists &&
      (existingBinding.binding.repoCommonDir !== identity.repoCommonDir ||
        existingBinding.binding.configSha256 !== identity.configSha256)
    ) {
      addFailure(
        "BINDING",
        `repository/config binding mismatch: evidence is bound to ${existingBinding.binding.repoCommonDir} config ${existingBinding.binding.configSha256}, current target is ${identity.repoCommonDir} config ${identity.configSha256}`,
        "old evidence is rejected after repo move/reclone or config byte change; archive old evidence, re-accept with an independent Verifier, and re-prepare in external mode",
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
          "fix evidence fields: distinct verifier handle matching verifierReceipt.handle, seats object, model, segment, and real authorization scope (never verdictFile)",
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

  if (evidence && config.ok) {
    const hostVerified = verifyVerifierReceiptWithHost(context.evidenceRoot, config, evidence.verifierReceipt);
    if (!hostVerified.ok) {
      addFailure("VERIFIER_RECEIPT", hostVerified.error, hostVerified.hint);
    }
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
  let manifestSha = null;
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
      manifestSha = sha256(manifestBytes);
      if (!candidateSha) {
        addFailure(
          "MANIFEST",
          "cannot verify frozen criteria blobs without a resolved candidate SHA",
          "resolve the exact candidate commit and re-run prepare",
        );
      } else {
        const blobReasons = [];
        const blobHints = [];
        for (const criterion of validatedManifest.criteria) {
          const blobResult = git(["rev-parse", `${candidateSha}:${criterion.path}`], coordinator);
          if (blobResult.status !== 0 || !HEX_OBJECT.test(blobResult.stdout)) {
            blobReasons.push(`criteria path missing in candidate ${candidateSha}: ${criterion.path}`);
            blobHints.push("restore the frozen criteria file in the candidate or re-verify against an updated manifest");
            continue;
          }
          const actual = blobResult.stdout.toLowerCase();
          if (actual !== criterion.blob) {
            blobReasons.push(
              `criteria blob mismatch for ${criterion.path}: expected ${criterion.blob} actual ${actual}`,
            );
            blobHints.push("restore frozen criteria files to the manifest blobs; do not rewrite manifest evidence");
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
      const conflicts = [];
      const expectedMetadata = [
        ["Candidate-SHA", candidateSha ? candidateSha.toLowerCase() : null, (value) => value.toLowerCase()],
        [
          "Manifest-SHA256",
          manifestSha !== null ? manifestSha.toLowerCase() : null,
          (value) => value.toLowerCase(),
        ],
        ["Verifier-Handle", evidence.handles.verifier, (value) => value.trim()],
      ];
      for (const [key, expected, normalize] of expectedMetadata) {
        if (!verdictDoc.header.entries.has(key)) continue;
        const actual = verdictDoc.header.entries.get(key);
        if (expected === null) {
          conflicts.push(`${key} present without a resolved expected value`);
          continue;
        }
        if (normalize(actual) !== normalize(expected)) {
          conflicts.push(`${key} (${actual}) conflicts with expected ${expected}`);
        }
      }
      if (verdictDoc.header.conflicts.length > 0) {
        conflicts.push(`duplicate conflicting header keys: ${verdictDoc.header.conflicts.join(", ")}`);
      }
      if (conflicts.length > 0) {
        addFailure(
          "VERDICT",
          uniqueJoin(conflicts),
          "keep the independent Verifier handoff metadata consistent with this exact candidate, manifest, and verifier handle; prepare never rewrites the verdict file",
        );
      }
      if (!verdictDoc.outcome.ok) {
        addFailure(
          "VERDICT",
          verdictDoc.outcome.error,
          "record one unambiguous formal VERDICT: PASS or VERDICT: FAIL conclusion in the Verifier report",
        );
      } else if (conflicts.length === 0) {
        verdictOk = true;
      }
    }
  }

  const approvalOutputs = [];
  let approvalsValid = true;
  let lineageRebindParentSha = null;
  const existingDispatchPathForLineage = join(issueDir, "dispatch.json");
  const existingDispatchLoadedForLineage = loadJson(existingDispatchPathForLineage, "existing dispatch.json");
  const existingDispatchValueForLineage =
    existingDispatchLoadedForLineage.ok && isObject(existingDispatchLoadedForLineage.value)
      ? existingDispatchLoadedForLineage.value
      : null;
  const existingDispatchCandidate=
    existingDispatchValueForLineage &&
    isNonEmptyString(existingDispatchValueForLineage.candidateSha) &&
    HEX_OBJECT.test(existingDispatchValueForLineage.candidateSha.trim())
      ? existingDispatchValueForLineage.candidateSha.trim().toLowerCase()
      : null;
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
          approvalsValid = false;
          addFailure(
            "APPROVAL",
            validatedApproval.error,
            "record real user authorization bound to this exact action, candidate SHA, and configured main branch",
          );
          continue;
        }
        let approvalOutputPath = join(issueDir, `approval-${action}.json`);
        let approvalOutputValue = approval;
        if (existsSync(approvalOutputPath)) {
          const existingApprovalBytes = readBuffer(approvalOutputPath);
          const desiredNormalBytes = Buffer.from(JSON.stringify(approval, null, 2) + "\n", "utf8");
          if (existingApprovalBytes === null || !existingApprovalBytes.equals(desiredNormalBytes)) {
            const existingLoaded = loadJson(approvalOutputPath, "existing approval");
            let lineageAttempt = null;
            const existingApprovalSha =
              existingLoaded.ok &&
              isObject(existingLoaded.value) &&
              isNonEmptyString(existingLoaded.value.sha) &&
              HEX_OBJECT.test(existingLoaded.value.sha.trim())
                ? existingLoaded.value.sha.trim().toLowerCase()
                : null;
            const hasPriorCandidateBinding = Boolean(
              existingApprovalSha &&
                existingApprovalSha !== candidateSha &&
                (existingDispatchCandidate === existingApprovalSha ||
                  (existingDispatchCandidate === candidateSha &&
                    isRegularFile(join(issueDir, `dispatch-${existingApprovalSha}.json`)))),
            );
            if (hasPriorCandidateBinding) {
              const inheritedApproval = {
                ...validatedApproval.approval,
                inheritsFrom: `approval-${action}.json`,
              };
              lineageAttempt = validateApprovalInheritance({
                approvalPath: join(issueDir, `approval-${action}-${candidateSha}.json`),
                approval: inheritedApproval,
                expected: {
                  action,
                  sha: candidateSha,
                  mainBranch: config.config.delivery.mainBranch,
                  coordinator,
                  issueDir,
                  slug,
                  config: config.config,
                },
              });
              if (lineageAttempt.ok) {
                approvalOutputPath = join(issueDir, `approval-${action}-${candidateSha}.json`);
                approvalOutputValue = inheritedApproval;
                if (existingDispatchCandidate && existingDispatchCandidate === existingApprovalSha) {
                  lineageRebindParentSha = existingDispatchCandidate;
                }
              } else {
                approvalsValid = false;
                addFailure(
                  "APPROVAL",
                  lineageAttempt.error,
                  "keep the prior approval and consent fields unchanged, make the follow-up a single non-empty documentation commit under config.delivery.docPaths with no protected path, or obtain fresh consent bound to the new SHA",
                );
                continue;
              }
            }
          }
        }
        approvalOutputs.push({
          path: approvalOutputPath,
          bytes: Buffer.from(JSON.stringify(approvalOutputValue, null, 2) + "\n", "utf8"),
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
    manifestSha !== null &&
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
    manifestSha !== null &&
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
          manifestSha256: manifestSha,
          handles: evidence.handles,
          verifierReceipt: evidence.verifierReceipt,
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
    let canRebindDispatch = false;
    if (
      lineageRebindParentSha &&
      existingDispatchCandidate &&
      existingDispatchCandidate === lineageRebindParentSha &&
      existingDispatchCandidate !== candidateSha &&
      existingDispatchValueForLineage
    ) {
      const existingDispatchBytes = readBuffer(existingDispatchPathForLineage);
      if (existingDispatchBytes !== null) {
        outputs.push({
          path: join(issueDir, `dispatch-${existingDispatchCandidate}.json`),
          bytes: existingDispatchBytes,
        });
        canRebindDispatch = true;
      }
    }
    outputs.push({
      path: join(issueDir, "dispatch.json"),
      bytes: newDispatchBytes,
      ...(canRebindDispatch ? { allowReplaceExisting: true } : {}),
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

function collectMainCheckoutResults(repo, mainBranch) {
  const results = [];
  const current = git(["symbolic-ref", "--quiet", "--short", "HEAD"], repo);
  const branch = current.status === 0 ? current.stdout : "";
  if (branch !== mainBranch) {
    results.push({
      id: "BRANCH",
      ok: false,
      reason: `current branch ${branch || "detached HEAD"} is not main branch ${mainBranch}`,
      hint: `checkout the configured main branch ${mainBranch} before delivery`,
    });
  } else {
    results.push({ id: "BRANCH", ok: true, reason: `current branch is ${mainBranch}` });
  }
  const status = git(["status", "--porcelain", "--untracked-files=all"], repo);
  if (status.status !== 0) {
    results.push({
      id: "CLEAN",
      ok: false,
      reason: `cannot read worktree status: ${status.stderr || status.error}`,
      hint: "ensure the coordinator main worktree is readable, then re-run",
    });
  } else {
    const lines = status.stdout
      ? status.stdout.split(/\r?\n/).filter(Boolean).filter((line) => !localUntrackedLine(line))
      : [];
    if (lines.length > 0) {
      const sample = lines.slice(0, 5).join(", ");
      results.push({
        id: "CLEAN",
        ok: false,
        reason: `main worktree is dirty (tracked changes or untracked files): ${sample}`,
        hint: "commit, stash, or remove tracked changes and untracked files in the main worktree; only local .rope content and AGENTS.override.md may stay untracked",
      });
    } else {
      results.push({ id: "CLEAN", ok: true, reason: "main worktree is clean" });
    }
  }
  return results;
}

function printSimpleResults(results) {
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
    console.log(`FAIL ${result.id}: ${result.reason}`);
    if (result.hint) console.log(`HINT ${result.id}: ${result.hint}`);
    failures.push(result.id);
  }
  return failures;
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
      "pass the target worktree, target branch, and independently accepted full commit SHA; push/publish keep their approval and evidence gates",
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
  const slug = requireOpt(opts, "issue");
  const config = getConfig(context);
  let failed = false;
  if (!config.ok) {
    console.log(`FAIL config: ${config.error}`);
    console.log("HINT config: fix the .rope/config.json fields named in the error and re-run preflight");
    failed = true;
  } else {
    console.log("PASS config");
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
    const protectedPaths = [".rope/config.json", issueRel, ...config.config.checkScripts];
    console.log(`PASS PROTECTED: precheck ${protectedPaths.join(", ")}`);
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
  const manifestBytes = readBuffer(actualManifestPath);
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
  console.log(`PASS MANIFEST ${slug}: coordinator-side sha256=${sha256(manifestBytes)}`);
  return failed ? 1 : 0;
}

function runPush(opts, getConfig) {
  const context = resolveContext(opts);
  const repo = context.repo;
  const issueContext = resolveIssueContext(opts, context, opts.approval ? resolve(opts.approval) : null);
  const slug = issueContext.slug;
  const issueDir = issueContext.issueDir;
  const config = getConfig(context);
  const results = [];
  const formatNotices = [];
  const add = (id, ok, reason, meta = {}) => results.push({ id, ok, reason, ...meta });
  const addAggregate = (id, reasons, hints, meta = {}) => {
    add(id, false, uniqueJoin(reasons), {
      hint: uniqueJoin(Array.isArray(hints) ? hints : [hints]),
      ...meta,
    });
  };
  let approvalLineage = null;
  let intentPlan = null;
  let bindingIdentity = null;
  if (!config.ok) {
    addAggregate("CONFIG", [config.error], ["fix .rope/config.json fields named in the error, then re-run push"]);
  }
  if (issueContext.error) {
    addAggregate("ISSUE", [issueContext.error], ["pass --issue <slug> and keep approval inside the matching issue evidence directory"]);
  }
  const mainBranch = config.ok ? config.config.delivery.mainBranch : "main";
  results.push(...collectMainCheckoutResults(repo, mainBranch));
  const head = git(["rev-parse", "HEAD"], repo);
  let headSha = null;
  if (head.status !== 0 || !HEX_OBJECT.test(head.stdout)) {
    add("HEAD", false, `cannot read HEAD: ${head.stderr || head.error || head.stdout}`, {
      hint: "ensure the coordinator checkout has a readable commit HEAD",
    });
  } else {
    headSha = head.stdout.toLowerCase();
  }
  if (!headSha) {
    addAggregate(
      "APPROVAL",
      ["cannot validate approval without a readable HEAD SHA"],
      ["ensure coordinator HEAD is readable, then bind approval.sha to HEAD"],
    );
  } else {
    const approval = validateApproval(opts, {
      action: "push",
      sha: headSha,
      mainBranch,
      coordinator: repo,
      issueDir,
      slug,
      config: config.ok ? config.config : null,
    });
    if (!approval.ok) {
      addAggregate(
        "APPROVAL",
        [approval.error],
        ["record explicit user authorization in the approval file for push, bound to HEAD and the configured main branch"],
      );
    } else {
      approvalLineage = approval.lineage ?? null;
      for (const notice of approval.notices ?? []) formatNotices.push(notice);
      add(
        "APPROVAL",
        true,
        approvalLineage
          ? `push approved by ${approval.approval.approvedBy} (single documentation inheritance from ${approvalLineage.parentSha}; human semantic review required)`
          : `push approved by ${approval.approval.approvedBy}`,
      );
    }
  }
  if (slug && issueDir) {
    const acceptance = evaluateAcceptance({
      context,
      config,
      slug,
      issueDir,
      candidateSha: headSha,
      mainBranch,
      targetBranch: mainBranch,
      add,
      addAggregate,
      formatNotices,
    });
    bindingIdentity = acceptance.bindingIdentity;
  } else {
    if (context.external) {
      addAggregate(
        "BINDING",
        ["cannot verify repository/config binding without issue evidence directory"],
        ["pass --issue <slug> or --approval under <evidence-root>/.rope/issues/<slug>/"],
      );
    }
    addAggregate(
      "G1",
      ["cannot evaluate independent acceptance without issue evidence directory"],
      ["pass --issue <slug> or place approval inside <evidence-root>/.rope/issues/<slug>/"],
    );
  }
  const { remote } = config.ok ? config.config.delivery : { remote: "origin" };
  const approvalPath = opts.approval ? resolve(opts.approval) : null;
  const approvalBytes = approvalPath ? readBuffer(approvalPath) : null;
  if (!results.some((result) => !result.ok && !result.skipped)) {
    intentPlan = beginActionIntent({
      issueDir,
      action: "push",
      sha: headSha,
      fields: {
        remote,
        targetBranch: mainBranch,
        previousSha: headSha,
        ...bindingFields(bindingIdentity),
        ...(approvalPath ? { approvalFile: basename(approvalPath) } : {}),
        ...(approvalBytes !== null ? { approvalSha256: sha256(approvalBytes) } : {}),
      },
      lineage: approvalLineage,
    });
    if (!intentPlan.ok) {
      add(intentPlan.label, false, intentPlan.error, intentPlan.hint ? { hint: intentPlan.hint } : {});
    }
  }
  const failures = printSimpleResults(results);
  for (const notice of formatNotices) console.log(`FORMAT (advisory): ${notice}`);
  if (failures.length > 0) return 1;
  const pushed = git(["push", remote, mainBranch], repo);
  if (pushed.status !== 0) {
    console.log(`FAIL PUSH: git push ${remote} ${mainBranch} failed: ${pushed.stderr || pushed.error || pushed.stdout}`);
    console.log(`HINT PUSH: fix remote ${remote}/branch access or state, then re-run push with valid approval`);
    console.log(`HINT RECOVERY: intent ${intentPlan.name} remains unresolved; do not retry push until the actual result is registered with record-receipt or released with proof it had no effect`);
    return 1;
  }
  const receipt = buildActionReceipt(intentPlan.intent, new Date().toISOString());
  const written = writeActionReceipt({
    issueDir,
    intentPath: intentPlan.path,
    intent: intentPlan.intent,
    receipt,
  });
  if (!written.ok) {
    printReceiptFailure(issueDir, written);
    return 1;
  }
  console.log(`PUSHED ${mainBranch} to ${remote}`);
  return 0;
}

function runPublish(opts, getConfig) {
  const context = resolveContext(opts);
  const repo = context.repo;
  const issueContext = resolveIssueContext(opts, context, opts.approval ? resolve(opts.approval) : null);
  const slug = issueContext.slug;
  const issueDir = issueContext.issueDir;
  const config = getConfig(context);
  const results = [];
  const formatNotices = [];
  const add = (id, ok, reason, meta = {}) => results.push({ id, ok, reason, ...meta });
  const addAggregate = (id, reasons, hints, meta = {}) => {
    add(id, false, uniqueJoin(reasons), {
      hint: uniqueJoin(Array.isArray(hints) ? hints : [hints]),
      ...meta,
    });
  };
  let approvalLineage = null;
  let intentPlan = null;
  let bindingIdentity = null;
  if (!config.ok) {
    addAggregate("CONFIG", [config.error], ["fix .rope/config.json fields named in the error, then re-run publish"]);
  }
  if (issueContext.error) {
    addAggregate("ISSUE", [issueContext.error], ["pass --issue <slug> and keep approval inside the matching issue evidence directory"]);
  }
  const mainBranch = config.ok ? config.config.delivery.mainBranch : "main";
  results.push(...collectMainCheckoutResults(repo, mainBranch));
  const head = git(["rev-parse", "HEAD"], repo);
  let headSha = null;
  if (head.status !== 0 || !HEX_OBJECT.test(head.stdout)) {
    add("HEAD", false, `cannot read HEAD: ${head.stderr || head.error || head.stdout}`, {
      hint: "ensure the coordinator checkout has a readable commit HEAD",
    });
  } else {
    headSha = head.stdout.toLowerCase();
  }
  let approvalValue = null;
  if (!headSha) {
    addAggregate(
      "APPROVAL",
      ["cannot validate approval without a readable HEAD SHA"],
      ["ensure coordinator HEAD is readable, then bind approval.sha to HEAD"],
    );
  } else {
    const approval = validateApproval(opts, {
      action: "publish",
      sha: headSha,
      mainBranch,
      coordinator: repo,
      issueDir,
      slug,
      config: config.ok ? config.config : null,
    });
    if (!approval.ok) {
      addAggregate(
        "APPROVAL",
        [approval.error],
        ["record explicit user authorization in the approval file for publish, bound to HEAD, the configured main branch, version, and tag"],
      );
    } else {
      approvalValue = approval.approval;
      approvalLineage = approval.lineage ?? null;
      for (const notice of approval.notices ?? []) formatNotices.push(notice);
      add(
        "APPROVAL",
        true,
        approvalLineage
          ? `publish approved by ${approval.approval.approvedBy} (single documentation inheritance from ${approvalLineage.parentSha}; human semantic review required)`
          : `publish approved by ${approval.approval.approvedBy}`,
      );
    }
  }
  if (slug && issueDir) {
    const acceptance = evaluateAcceptance({
      context,
      config,
      slug,
      issueDir,
      candidateSha: headSha,
      mainBranch,
      targetBranch: mainBranch,
      add,
      addAggregate,
      formatNotices,
    });
    bindingIdentity = acceptance.bindingIdentity;
  } else {
    if (context.external) {
      addAggregate(
        "BINDING",
        ["cannot verify repository/config binding without issue evidence directory"],
        ["pass --issue <slug> or --approval under <evidence-root>/.rope/issues/<slug>/"],
      );
    }
    addAggregate(
      "G1",
      ["cannot evaluate independent acceptance without issue evidence directory"],
      ["pass --issue <slug> or place approval inside <evidence-root>/.rope/issues/<slug>/"],
    );
  }
  if (config.ok) {
    const { versionCommand, publishCommand } = config.config.delivery;
    if (!isNonEmptyString(versionCommand)) {
      addAggregate("VERSION", ["config.delivery.versionCommand is required for publish"], [
        "configure delivery.versionCommand in .rope/config.json before publishing",
      ]);
    }
    if (!isNonEmptyString(publishCommand)) {
      addAggregate("PUBLISH", ["config.delivery.publishCommand is required for publish"], [
        "configure delivery.publishCommand in .rope/config.json before publishing",
      ]);
    }
  }
  let approvedVersion = null;
  let approvedTag = null;
  if (approvalValue) {
    approvedVersion = isNonEmptyString(approvalValue.version) ? approvalValue.version.trim() : null;
    if (!approvedVersion) {
      addAggregate("VERSION", ["approval.version must be a non-empty string"], [
        "record the approved version in publish approval evidence",
      ]);
    }
    approvedTag = isNonEmptyString(approvalValue.tag) ? approvalValue.tag.trim() : null;
    if (!approvedTag) {
      addAggregate("TAG", ["approval.tag must be a non-empty string"], [
        "record the approved tag in publish approval evidence",
      ]);
    }
  }
  const staticFailures = results.filter((result) => !result.ok && !result.skipped);
  if (staticFailures.length > 0) {
    printSimpleResults(results);
    for (const notice of formatNotices) console.log(`FORMAT (advisory): ${notice}`);
    return 1;
  }

  const { versionCommand, publishCommand, tagPrefix } = config.config.delivery;
  const versionRun = spawnSync(versionCommand, { cwd: repo, shell: true, encoding: "utf8" });
  if (versionRun.status !== 0) {
    const output = `${versionRun.stdout ?? ""}${versionRun.stderr ?? ""}`.trim();
    const tail = output.length > 800 ? output.slice(-800) : output;
    const status = versionRun.status === null ? `signal ${versionRun.signal}` : `exit ${versionRun.status}`;
    addAggregate("VERSION", [`versionCommand failed (${status})${tail ? `: ${tail}` : ""}`], [
      "fix delivery.versionCommand so it exits 0 and prints the approved version",
    ]);
  } else {
    const version = (versionRun.stdout ?? "").trim();
    if (version !== approvedVersion) {
      addAggregate(
        "VERSION",
        [`approval.version ${approvedVersion} does not match versionCommand output ${version}`],
        ["make approval.version match versionCommand output and re-verify the published version/tag"],
      );
    } else {
      add("VERSION", true, version);
    }
  }

  const expectedTag = `${tagPrefix}${approvedVersion}`;
  if (approvedTag !== expectedTag) {
    addAggregate(
      "TAG",
      [`approval.tag ${approvedTag} does not match expected ${expectedTag}`],
      [`set approval.tag to ${expectedTag} and create that tag at HEAD`],
    );
  } else {
    const tagCommit = git(["rev-parse", "--verify", `refs/tags/${approvedTag}^{commit}`], repo);
    if (tagCommit.status !== 0 || !HEX_OBJECT.test(tagCommit.stdout)) {
      addAggregate("TAG", [`tag ${approvedTag} does not exist`], [
        `create tag ${approvedTag} at HEAD ${headSha} before publishing`,
      ]);
    } else if (tagCommit.stdout.toLowerCase() !== headSha.toLowerCase()) {
      addAggregate("TAG", [`tag ${approvedTag} points to ${tagCommit.stdout} not HEAD ${headSha}`], [
        `move tag ${approvedTag} to HEAD ${headSha} before publishing`,
      ]);
    } else {
      add("TAG", true, `${approvedTag} points to HEAD`);
    }
  }

  const checkCommand = config.ok ? config.config.check : "";
  if (!isNonEmptyString(checkCommand) || !checkCommand.trim()) {
    add("CHECK", false, "未配置项目检查 (config.check is empty; no project check configured)", { skipped: true });
  } else {
    const checkRun = spawnSync(checkCommand, { cwd: repo, shell: true, encoding: "utf8" });
    if (checkRun.status !== 0) {
      const output = `${checkRun.stdout ?? ""}${checkRun.stderr ?? ""}`.trim();
      const tail = output.length > 800 ? output.slice(-800) : output;
      const status = checkRun.status === null ? `signal ${checkRun.signal}` : `exit ${checkRun.status}`;
      addAggregate("CHECK", [`check command failed (${status})${tail ? `: ${tail}` : ""}`], [
        "fix the configured project check failure, then re-run publish with valid approval",
      ]);
    } else {
      add("CHECK", true, "check command exited 0");
    }
  }

  if (!results.some((result) => !result.ok && !result.skipped)) {
    const approvalPath = opts.approval ? resolve(opts.approval) : null;
    const approvalBytes = approvalPath ? readBuffer(approvalPath) : null;
    intentPlan = beginActionIntent({
      issueDir,
      action: "publish",
      sha: headSha,
      fields: {
        targetBranch: mainBranch,
        previousSha: headSha,
        version: approvedVersion,
        tag: approvedTag,
        ...bindingFields(bindingIdentity),
        ...(approvalPath ? { approvalFile: basename(approvalPath) } : {}),
        ...(approvalBytes !== null ? { approvalSha256: sha256(approvalBytes) } : {}),
      },
      lineage: approvalLineage,
    });
    if (!intentPlan.ok) {
      add(intentPlan.label, false, intentPlan.error, intentPlan.hint ? { hint: intentPlan.hint } : {});
    }
  }
  const failures = printSimpleResults(results);
  for (const notice of formatNotices) console.log(`FORMAT (advisory): ${notice}`);
  if (failures.length > 0) return 1;

  const publishRun = spawnSync(publishCommand, { cwd: repo, shell: true, encoding: "utf8" });
  if (publishRun.status !== 0) {
    const output = `${publishRun.stdout ?? ""}${publishRun.stderr ?? ""}`.trim();
    const tail = output.length > 800 ? output.slice(-800) : output;
    const status = publishRun.status === null ? `signal ${publishRun.signal}` : `exit ${publishRun.status}`;
    console.log(`FAIL PUBLISH: publishCommand failed (${status})${tail ? `: ${tail}` : ""}`);
    console.log("HINT PUBLISH: fix delivery.publishCommand and re-run publish with valid approval");
    console.log(`HINT RECOVERY: intent ${intentPlan.name} remains unresolved; do not retry publish until the actual result is registered with record-receipt or released with proof it had no effect`);
    return 1;
  }
  const receipt = buildActionReceipt(intentPlan.intent, new Date().toISOString());
  const written = writeActionReceipt({
    issueDir,
    intentPath: intentPlan.path,
    intent: intentPlan.intent,
    receipt,
  });
  if (!written.ok) {
    printReceiptFailure(issueDir, written);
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
  const getConfig = createConfigLoader();
  try {
    if (opts.command === "dry-run") return runDryRun(opts, getConfig);
    if (opts.command === "preflight") return runPreflight(opts, getConfig);
    if (opts.command === "prepare") return runPrepare(opts, getConfig);
    if (opts.command === "merge") return await runMerge(opts);
    if (opts.command === "push") return runPush(opts, getConfig);
    if (opts.command === "publish") return runPublish(opts, getConfig);
    if (opts.command === "record-receipt") return runRecordReceipt(opts);
    if (opts.command === "release-intent") return runReleaseIntent(opts);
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
