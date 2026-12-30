#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateConfig } from "./delivery-gate.mjs";

const SCHEMA_VERSION = 1;
const ISO_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const ROLES = ["executor", "executorText", "orchestrator", "verifier"];
const RECEIPT_CATEGORIES = [
  "timed",
  "usage",
  "mechanism",
  "shared-mechanism",
  "unattributable",
];
const MANUAL_CATEGORIES = ["timed", "usage", "mechanism"];

function usage() {
  console.log(`dispatch-seat

Usage:
  node .rope/scripts/dispatch-seat.mjs preview --repo <root> --role <role> [--for-role <executor|executorText>] [--executor-receipt <file>] [--now <iso>] [--json]
  node .rope/scripts/dispatch-seat.mjs dispatch --repo <root> --role <role> --worktree <selector> --spec-file <path> [--for-role <executor|executorText>] [--executor-receipt <file>] [--title <text>] [--now <iso>] [--json]
  node .rope/scripts/dispatch-seat.mjs record --repo <root> --receipt <file> [--now <iso>] [--json]
  node .rope/scripts/dispatch-seat.mjs record --repo <root> --seat <host>/<model> (or --host <host> --model <model>) --category <timed|usage|mechanism> --reason <text> --diagnostics <text> --source-id <id> [--recover-at <iso-with-timezone>] [--now <iso>] [--json]
  node .rope/scripts/dispatch-seat.mjs history --repo <root> [--seat <host>/<model>] [--now <iso>] [--json]
  node .rope/scripts/dispatch-seat.mjs unfreeze --repo <root> (--seat <host>/<model> | --event <failure-event-id>) --source-id <id> --reason <text> [--diagnostics <text>] [--now <iso>] [--json]

--repo defaults to the current directory. Seat labels split on the first "/" so
multi-segment models such as provider/model are preserved. Failure events and
locks live under the project's git common-dir, shared by all worktrees of the
project and isolated from other projects.`);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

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

function requireIsoTime(value, label) {
  const timestamp = parseIsoTime(value);
  if (timestamp === null) {
    throw new Error(`${label} must be an ISO-8601 timestamp with a timezone`);
  }
  return timestamp;
}

function resolveNow(opts) {
  if (opts.now === undefined) {
    const iso = new Date().toISOString();
    return { iso, ms: Date.parse(iso) };
  }
  return { iso: opts.now, ms: requireIsoTime(opts.now, "--now") };
}

export function parseSeatLabel(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return null;
  const host = trimmed.slice(0, slash).trim();
  const model = trimmed.slice(slash + 1).trim();
  if (!host || !model) return null;
  return { host, model };
}

function seatIdentity(seat) {
  return { host: seat.host, model: seat.model };
}

function seatKey(seat) {
  return `${seat.host}\u0000${seat.model}`;
}

function formatSeat(seat) {
  if (!seat) return "none";
  const base = `${seat.host}/${seat.model}`;
  return seat.thinking ? `${base} (thinking: ${seat.thinking})` : base;
}

function cloneSeat(seat) {
  const cloned = { host: seat.host, model: seat.model, thinking: seat.thinking };
  if (seat.transport !== undefined) cloned.transport = seat.transport;
  return cloned;
}

function sameIdentity(left, right) {
  return left.host === right.host && left.model === right.model;
}

function sameSeat(left, right) {
  return (
    left.host === right.host &&
    left.model === right.model &&
    left.thinking === right.thinking
  );
}

function normalizeSelection(value) {
  if (!isObject(value)) return null;
  const host =
    typeof value.agent === "string"
      ? value.agent
      : typeof value.host === "string"
        ? value.host
        : null;
  const model = typeof value.model === "string" ? value.model : null;
  const thinking =
    typeof value.effort === "string"
      ? value.effort
      : typeof value.thinking === "string"
        ? value.thinking
        : null;
  if (!isNonEmptyString(host) || !isNonEmptyString(model) || !isNonEmptyString(thinking)) {
    return null;
  }
  return { host, model, thinking };
}

function findLaunchSeat(source) {
  const candidates = [];
  if (!isObject(source)) return null;
  if (isObject(source.startOptions) && isObject(source.startOptions.launch)) {
    candidates.push({ launch: source.startOptions.launch, runtime: source.startOptions.runtime });
  }
  if (isObject(source.worker) && isObject(source.worker.startOptions)) {
    const startOptions = source.worker.startOptions;
    if (isObject(startOptions.launch)) {
      candidates.push({ launch: startOptions.launch, runtime: startOptions.runtime });
    }
  }
  if (isObject(source.launch)) {
    candidates.push({
      launch: source.launch,
      runtime: isObject(source.runtime) ? source.runtime : undefined,
    });
  }
  for (const candidate of candidates) {
    const requested = normalizeSelection(candidate.launch.requested);
    const effective = normalizeSelection(candidate.launch.effective);
    if (!requested || !effective) {
      return {
        ok: false,
        reason: "receipt-launch-missing",
        detail: "host receipt does not contain complete launch.requested and launch.effective seats",
        runtime: candidate.runtime,
      };
    }
    if (!sameSeat(requested, effective)) {
      return {
        ok: false,
        reason: "receipt-seat-mismatch",
        detail: `requested ${formatSeat(requested)} differs from effective ${formatSeat(effective)}`,
        requested,
        effective,
        runtime: candidate.runtime,
      };
    }
    const runtime = candidate.runtime;
    if (isObject(runtime)) {
      if (
        runtime.model !== undefined &&
        runtime.model !== effective.model
      ) {
        return {
          ok: false,
          reason: "receipt-seat-mismatch",
          detail: `runtime model ${runtime.model} differs from effective model ${effective.model}`,
          requested,
          effective,
          runtime,
        };
      }
      if (
        runtime.effort !== undefined &&
        runtime.effort !== effective.thinking
      ) {
        return {
          ok: false,
          reason: "receipt-seat-mismatch",
          detail: `runtime effort ${runtime.effort} differs from effective effort ${effective.thinking}`,
          requested,
          effective,
          runtime,
        };
      }
    }
    return { ok: true, requested, effective, runtime };
  }
  return null;
}

function normalizeBatchReceipt(root) {
  if (!isObject(root)) return null;
  if (!isObject(root.seat)) return null;
  const seat = normalizeSelection(root.seat);
  if (!seat) return null;
  if (!isNonEmptyString(root.source) || !isNonEmptyString(root.sourceId)) return null;
  return {
    ok: true,
    seat,
    source: root.source,
    sourceId: root.sourceId,
    sourceType: root.sourceType ?? "host-receipt",
    kind: "normalized",
  };
}

function unwrapReceiptJson(json) {
  if (!isObject(json)) return null;
  if (json.ok === false) return null;
  if (isObject(json.result)) return { root: json, result: json.result };
  return { root: json, result: json };
}

function collectRecoveryIdentifiers(...values) {
  const fields = [
    "dispatchId",
    "dispatch_id",
    "taskId",
    "task_id",
    "handle",
    "terminal",
    "requestId",
    "request_id",
    "runId",
    "run_id",
    "workerId",
    "worker_id",
    "recovery",
    "recoveryId",
    "recovery_id",
    "recoveryIds",
    "recoveryCommands",
    "nextCommands",
    "next",
  ];
  const recovery = {};
  const mergeFrom = (source, depth = 0) => {
    if (!isObject(source) || depth > 3) return;
    for (const field of fields) {
      if (source[field] !== undefined && source[field] !== null) {
        recovery[field] = source[field];
      }
    }
    for (const nested of [source.recovery, source.failure?.recovery, source.worker, source.dispatch]) {
      if (isObject(nested)) mergeFrom(nested, depth + 1);
    }
  };
  for (const value of values) {
    if (isObject(value)) {
      if (value.ok === true && isObject(value.result)) mergeFrom(value.result);
      mergeFrom(value);
    }
  }
  return recovery;
}

export function extractSeatReceipt(json, options = {}) {
  const unwrapped = unwrapReceiptJson(json);
  if (!unwrapped) {
    return { ok: false, reason: "receipt-invalid", detail: "receipt is not a valid JSON object" };
  }
  const { result, root } = unwrapped;
  const normalized = normalizeBatchReceipt(result) ?? normalizeBatchReceipt(root);
  if (normalized) {
    return {
      ...normalized,
      verifiable: true,
      status: "started-or-completed",
    };
  }
  const launch =
    findLaunchSeat(result) ??
    findLaunchSeat(root) ??
    findLaunchSeat(isObject(result.worker) ? result.worker : null) ??
    findLaunchSeat(isObject(result.dispatch) ? result.dispatch : null);
  const sourceId =
    result.dispatch?.id ??
    result.dispatchId ??
    result.worker?.dispatchId ??
    root.dispatch?.id ??
    root.dispatchId ??
    root.worker?.dispatchId ??
    root.sourceId;
  if (!launch || !launch.ok) {
    const reason = launch?.reason ?? "receipt-launch-missing";
    return {
      ok: false,
      reason,
      detail: launch?.detail ?? "receipt does not contain launch.requested and launch.effective",
      recovery: collectRecoveryIdentifiers(root, result),
      sourceId: isNonEmptyString(sourceId) ? sourceId : null,
    };
  }
  const dispatchStatus = result.dispatch?.status ?? root.dispatch?.status;
  const workerState = result.worker?.state ?? root.worker?.state ?? result.state;
  const projectionOutcome = result.projection?.outcome ?? root.projection?.outcome;
  const effects = result.worker?.effects ?? root.worker?.effects ?? result.effects ?? root.effects;
  let verifiable = false;
  if (
    ["completed", "dispatched", "in_progress", "running", "ready"].includes(dispatchStatus)
  ) {
    verifiable = true;
  }
  if (["starting", "ready", "succeeded", "completed"].includes(workerState)) {
    verifiable = true;
  }
  if (projectionOutcome === "succeeded") verifiable = true;
  if (
    !verifiable &&
    Array.isArray(effects) &&
    effects.some(
      (effect) =>
        isObject(effect) &&
        effect.kind === "dispatch_input" &&
        effect.state === "accepted"
    )
  ) {
    verifiable = true;
  }
  if (options.requireVerifiable && !verifiable) {
    return {
      ok: false,
      reason: "receipt-not-started",
      detail: `receipt does not show a started or completed worker (dispatch.status=${dispatchStatus ?? "none"}, worker.state=${workerState ?? "none"})`,
      recovery: collectRecoveryIdentifiers(root, result),
      sourceId: isNonEmptyString(sourceId) ? sourceId : null,
    };
  }
  if (!isNonEmptyString(sourceId)) {
    return {
      ok: false,
      reason: "receipt-source-missing",
      detail: "receipt lacks a dispatch/source identifier",
      recovery: collectRecoveryIdentifiers(root, result),
    };
  }
  return {
    ok: true,
    seat: launch.effective,
    requested: launch.requested,
    effective: launch.effective,
    runtime: launch.runtime,
    source: "host-receipt",
    sourceId,
    dispatchStatus: dispatchStatus ?? null,
    workerState: workerState ?? null,
    projectionOutcome: projectionOutcome ?? null,
    verifiable,
    kind: "host-receipt",
    recovery: collectRecoveryIdentifiers(root, result),
  };
}

function readJsonFile(filePath, label) {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: `cannot read ${label} ${filePath}: ${error.message}` };
  }
}

function validateHeterogeneityRecord(value, label) {
  if (!isObject(value)) {
    return { ok: false, error: `config.${label} must be an object with host and model` };
  }
  if (!isNonEmptyString(value.host)) {
    return { ok: false, error: `config.${label}.host must be a non-empty string` };
  }
  if (!isNonEmptyString(value.model)) {
    return { ok: false, error: `config.${label}.model must be a non-empty string` };
  }
  return { ok: true, seat: { host: value.host, model: value.model } };
}

function buildFamilyIndex(heterogeneity) {
  const map = new Map();
  const families = isObject(heterogeneity) && isObject(heterogeneity.families)
    ? heterogeneity.families
    : {};
  for (const [family, seats] of Object.entries(families)) {
    if (!Array.isArray(seats)) continue;
    for (const seat of seats) {
      if (!isObject(seat)) continue;
      map.set(seatKey(seat), family);
    }
  }
  return map;
}

function pairIndex(heterogeneity) {
  const set = new Set();
  const pairs = isObject(heterogeneity) && Array.isArray(heterogeneity.pairs)
    ? heterogeneity.pairs
    : [];
  for (const pair of pairs) {
    if (!isObject(pair) || !isObject(pair.a) || !isObject(pair.b)) continue;
    set.add(pairKey(pair.a, pair.b));
  }
  return set;
}

function pairKey(left, right) {
  return [seatKey(left), seatKey(right)].sort().join("\u0001");
}

export function seatHeterogeneityRelation(executorSeat, candidateSeat, heterogeneity) {
  const executor = seatIdentity(executorSeat);
  const candidate = seatIdentity(candidateSeat);
  if (sameIdentity(executor, candidate)) {
    return {
      kind: "same-family",
      source: "same-identity",
      detail: "executor and verifier have the same seat identity",
    };
  }
  const familyIndex = buildFamilyIndex(heterogeneity);
  const executorFamily = familyIndex.get(seatKey(executor));
  const candidateFamily = familyIndex.get(seatKey(candidate));
  if (executorFamily !== undefined && candidateFamily !== undefined) {
    if (executorFamily === candidateFamily) {
      return {
        kind: "same-family",
        source: "families",
        family: executorFamily,
        detail: `both seats belong to configured family ${executorFamily}`,
      };
    }
    return {
      kind: "heterogeneous",
      source: "families",
      executorFamily,
      candidateFamily,
      detail: `different configured families: ${executorFamily} vs ${candidateFamily}`,
    };
  }
  const pairs = pairIndex(heterogeneity);
  if (pairs.has(pairKey(executor, candidate))) {
    return {
      kind: "heterogeneous",
      source: "pairs",
      configuredPair: true,
      detail: "configured heterogeneous pair (not a verified underlying model family)",
    };
  }
  return {
    kind: "unknown",
    source: "unknown",
    detail:
      executorFamily === undefined && candidateFamily === undefined
        ? "neither seat has a configured family or explicit heterogeneous pair"
        : `no configured family relationship or explicit pair between ${formatSeat(executor)} and ${formatSeat(candidate)}`,
  };
}

function resolveGitCommonDir(repo) {
  const result = spawnSync("git", ["-C", repo, "rev-parse", "--git-common-dir"], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(`cannot resolve git common-dir for ${repo}: ${output || "git failed"}`);
  }
  const raw = (result.stdout ?? "").trim();
  if (!raw) throw new Error(`cannot resolve git common-dir for ${repo}: empty output`);
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(repo, raw);
  return fs.realpathSync(absolute);
}

function statePathsFor(repo) {
  const commonDir = resolveGitCommonDir(repo);
  const dir = path.join(commonDir, "rope");
  return {
    commonDir,
    dir,
    statePath: path.join(dir, "dispatch-seat-state.json"),
    lockPath: path.join(dir, "dispatch-seat-state.lock"),
  };
}

function validateStateObject(value, statePath) {
  if (!isObject(value)) {
    return `corrupt dispatch seat state ${statePath}: state must be a JSON object`;
  }
  if (value.schema !== undefined && value.schema !== 1) {
    return `corrupt dispatch seat state ${statePath}: unsupported schema ${String(value.schema)}`;
  }
  if (!Array.isArray(value.events)) {
    return `corrupt dispatch seat state ${statePath}: events must be an array`;
  }
  for (let index = 0; index < value.events.length; index += 1) {
    const event = value.events[index];
    if (!isObject(event) || !isNonEmptyString(event.id) || !isNonEmptyString(event.type)) {
      return `corrupt dispatch seat state ${statePath}: events[${index}] is invalid`;
    }
  }
  return null;
}

function readState(statePath) {
  if (!statePath) return { ok: true, state: { schema: SCHEMA_VERSION, events: [] }, exists: false };
  if (!fs.existsSync(statePath)) {
    return { ok: true, state: { schema: SCHEMA_VERSION, events: [] }, exists: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch (error) {
    return { ok: false, error: `corrupt dispatch seat state ${statePath}: invalid JSON: ${error.message}` };
  }
  const failure = validateStateObject(parsed, statePath);
  if (failure) return { ok: false, error: failure };
  return {
    ok: true,
    state: { schema: SCHEMA_VERSION, events: parsed.events },
    exists: true,
  };
}

function readStateForReadOnly(repo) {
  let paths;
  try {
    paths = statePathsFor(repo);
  } catch {
    return { ok: true, state: { schema: SCHEMA_VERSION, events: [] }, statePath: null };
  }
  const loaded = readState(paths.statePath);
  if (!loaded.ok) return { ok: false, error: loaded.error, statePath: paths.statePath };
  return { ok: true, state: loaded.state, statePath: paths.statePath };
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireLock(lockPath, timeoutMs = 10000, staleMs = 30000) {
  const started = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      } finally {
        fs.closeSync(fd);
      }
      return () => {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // lock already gone
        }
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(`timed out waiting for dispatch seat state lock ${lockPath}`);
      }
      sleepMs(10);
    }
  }
}

function atomicWriteState(statePath, state) {
  const tempPath = `${statePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    fs.renameSync(tempPath, statePath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function mutateState(repo, mutator) {
  const paths = statePathsFor(repo);
  fs.mkdirSync(paths.dir, { recursive: true });
  const release = acquireLock(paths.lockPath);
  try {
    const loaded = readState(paths.statePath);
    if (!loaded.ok) return { ok: false, error: loaded.error };
    const result = mutator(loaded.state);
    if (!result.ok) return result;
    atomicWriteState(paths.statePath, loaded.state);
    return { ...result, statePath: paths.statePath };
  } catch (error) {
    return { ok: false, error: `${error.message}; state file ${paths.statePath} was not modified` };
  } finally {
    release();
  }
}

function eventSeat(event) {
  if (isObject(event.seat)) return event.seat;
  if (typeof event.seat === "string") return parseSeatLabel(event.seat);
  return null;
}

function deriveState(events, nowMs) {
  const byId = new Map();
  for (const event of events) byId.set(event.id, event);
  const activeBySeat = new Map();
  const unfrozenByFailure = new Map();
  for (const event of events) {
    if (event.type === "failure") {
      const seat = eventSeat(event);
      if (seat) activeBySeat.set(seatKey(seat), event);
    } else if (event.type === "unfreeze") {
      const target = byId.get(event.unfreezesEventId);
      if (target && target.type === "failure") {
        const seat = eventSeat(target);
        if (seat && activeBySeat.get(seatKey(seat))?.id === target.id) {
          activeBySeat.delete(seatKey(seat));
          unfrozenByFailure.set(target.id, event.id);
        }
      }
    }
  }
  const seatCurrent = new Map();
  const seatKeys = new Set();
  for (const event of events) {
    const seat = eventSeat(event);
    if (seat) seatKeys.add(seatKey(seat));
  }
  for (const key of seatKeys) {
    const active = activeBySeat.get(key) ?? null;
    const seatEvents = events.filter((event) => {
      const seat = eventSeat(event);
      return seat && seatKey(seat) === key;
    });
    const lastFailure = [...seatEvents].reverse().find((event) => event.type === "failure") ?? null;
    if (!active) {
      const unfrozenFailure =
        lastFailure && unfrozenByFailure.has(lastFailure.id)
          ? lastFailure
          : seatEvents.find((event) => event.type === "failure" && unfrozenByFailure.has(event.id)) ?? null;
      const unfrozenBy = unfrozenFailure ? unfrozenByFailure.get(unfrozenFailure.id) : null;
      const seat = seatEvents[0] ? seatIdentity(eventSeat(seatEvents[0])) : null;
      seatCurrent.set(key, {
        seat,
        state: unfrozenBy ? "unfrozen" : "none",
        effective: false,
        reason: unfrozenBy ? "unfrozen" : "none",
        failureEventId: unfrozenFailure?.id ?? null,
        unfrozenBy: unfrozenBy ?? null,
      });
      continue;
    }
    const seat = seatIdentity(eventSeat(active));
    if (active.category === "timed") {
      const recoverAtMs = parseIsoTime(active.recoverAt);
      if (recoverAtMs !== null && nowMs >= recoverAtMs) {
        seatCurrent.set(key, {
          seat,
          state: "expired",
          effective: false,
          reason: "timed-recovered",
          category: active.category,
          failureEventId: active.id,
          recordedAt: active.recordedAt,
          recoverAt: active.recoverAt,
          sourceType: active.sourceType,
          sourceId: active.sourceId,
          reasonText: active.reason,
          diagnostics: active.diagnostics,
        });
        continue;
      }
      seatCurrent.set(key, {
        seat,
        state: "active",
        effective: true,
        reason: "timed-unavailable",
        category: active.category,
        failureEventId: active.id,
        recordedAt: active.recordedAt,
        recoverAt: active.recoverAt,
        sourceType: active.sourceType,
        sourceId: active.sourceId,
        reasonText: active.reason,
        diagnostics: active.diagnostics,
      });
      continue;
    }
    if (active.category === "usage") {
      seatCurrent.set(key, {
        seat,
        state: "active",
        effective: true,
        reason: "usage-frozen",
        category: active.category,
        failureEventId: active.id,
        recordedAt: active.recordedAt,
        sourceType: active.sourceType,
        sourceId: active.sourceId,
        reasonText: active.reason,
        diagnostics: active.diagnostics,
      });
      continue;
    }
    seatCurrent.set(key, {
      seat,
      state: "active",
      effective: true,
      reason: "mechanism-frozen",
      category: active.category,
      failureEventId: active.id,
      recordedAt: active.recordedAt,
      sourceType: active.sourceType,
      sourceId: active.sourceId,
      reasonText: active.reason,
      diagnostics: active.diagnostics,
    });
  }
  const eventStatuses = [];
  const activeIds = new Set([...activeBySeat.values()].map((event) => event.id));
  for (const event of events) {
    if (event.type === "unfreeze") {
      eventStatuses.push({
        ...event,
        status: unfrozenByFailure.get(event.unfreezesEventId) === event.id ? "applied" : "unapplied",
        effective: false,
        targetFailureEventId: event.unfreezesEventId,
      });
      continue;
    }
    if (unfrozenByFailure.has(event.id)) {
      eventStatuses.push({
        ...event,
        status: "unfrozen",
        effective: false,
        unfrozenBy: unfrozenByFailure.get(event.id),
      });
      continue;
    }
    if (!activeIds.has(event.id)) {
      eventStatuses.push({ ...event, status: "superseded", effective: false });
      continue;
    }
    const seat = eventSeat(event);
    const current = seat ? seatCurrent.get(seatKey(seat)) : null;
    if (current?.state === "expired") {
      eventStatuses.push({ ...event, status: "expired", effective: false, reason: "timed-recovered" });
    } else {
      eventStatuses.push({ ...event, status: "active", effective: true });
    }
  }
  return {
    activeBySeat,
    seatCurrent,
    eventStatuses,
  };
}

function stateForSeat(derived, seat) {
  return derived.seatCurrent.get(seatKey(seat)) ?? null;
}

function evaluateFixedRole(config, role, derived, nowMs) {
  const seat = cloneSeat(config.agents[role]);
  const current = stateForSeat(derived, seat);
  if (!current || !current.effective) {
    return {
      status: "selected",
      reason: current?.reason === "timed-recovered" ? "timed-recovered" : "available",
      selected: seat,
      candidates: [
        {
          seat,
          decision: "selected",
          reason: current?.reason === "timed-recovered" ? "timed-recovered" : "available",
          details: current?.state === "expired"
            ? { recovered: true, recoverAt: current.recoverAt, stateNote: "timed failure expired; seat participates again" }
            : current?.state === "unfrozen"
              ? { recovered: true, unfrozenBy: current.unfrozenBy, failureEventId: current.failureEventId }
              : { available: true },
        },
      ],
    };
  }
  return {
    status: "blocked",
    reason: current.reason,
    selected: null,
    candidates: [
      {
        seat,
        decision: "blocked",
        reason: current.reason,
        details: {
          category: current.category,
          failureEventId: current.failureEventId,
          recordedAt: current.recordedAt,
          recoverAt: current.recoverAt,
          diagnostics: current.diagnostics,
          sourceType: current.sourceType,
          sourceId: current.sourceId,
          note:
            current.category === "timed"
              ? "timed unavailable until recoverAt"
              : current.category === "usage"
                ? "usage-frozen; explicit unfreeze required"
                : "mechanism-frozen; keep diagnostics and unfreeze after repair",
        },
      },
    ],
  };
}

function evaluateVerifierFrom(config, executorSeat, derived, heterogeneity, startIndex = 0) {
  const seats = config.agents.verifier;
  const candidates = [];
  for (let index = startIndex; index < seats.length; index += 1) {
    const seat = cloneSeat(seats[index]);
    const current = stateForSeat(derived, seat);
    let recovered = null;
    if (current?.effective) {
      if (current.category === "timed") {
        candidates.push({
          index,
          seat,
          decision: "skipped",
          reason: "timed-unavailable",
          details: {
            failureEventId: current.failureEventId,
            recordedAt: current.recordedAt,
            recoverAt: current.recoverAt,
            diagnostics: current.diagnostics,
          },
        });
        continue;
      }
      if (current.category === "usage") {
        candidates.push({
          index,
          seat,
          decision: "skipped",
          reason: "usage-frozen",
          details: {
            failureEventId: current.failureEventId,
            diagnostics: current.diagnostics,
            note: "explicit unfreeze required",
          },
        });
        continue;
      }
      if (current.category === "mechanism") {
        candidates.push({
          index,
          seat,
          decision: "skipped",
          reason: "mechanism-frozen",
          details: {
            failureEventId: current.failureEventId,
            diagnostics: current.diagnostics,
            note: "verify repair then unfreeze explicitly",
          },
        });
        continue;
      }
    }
    if (current?.state === "expired") {
      recovered = {
        failureEventId: current.failureEventId,
        recoverAt: current.recoverAt,
      };
    }
    const relation = seatHeterogeneityRelation(executorSeat, seat, heterogeneity);
    if (relation.kind === "same-family") {
      candidates.push({
        index,
        seat,
        decision: "skipped",
        reason: "same-family",
        details: { ...relation, recoveredFromTimed: recovered ?? undefined },
      });
      continue;
    }
    if (relation.kind === "unknown") {
      candidates.push({
        index,
        seat,
        decision: "blocked",
        reason: "unknown-family",
        details: { ...relation },
      });
      return {
        status: "blocked",
        reason: "unknown-family",
        selected: null,
        selectedIndex: null,
        candidates,
      };
    }
    const reason = recovered ? "timed-recovered" : "available";
    candidates.push({
      index,
      seat,
      decision: "selected",
      reason,
      details: {
        ...relation,
        recoveredFromTimed: recovered ?? undefined,
      },
    });
    return {
      status: "selected",
      reason,
      selected: seat,
      selectedIndex: index,
      candidates,
    };
  }
  return {
    status: "exhausted",
    reason: "exhausted",
    selected: null,
    selectedIndex: null,
    candidates,
  };
}

function verifyExecutorReceipt(config, forRole, receiptPath, now) {
  if (!forRole || !["executor", "executorText"].includes(forRole)) {
    return {
      ok: false,
      reason: "unknown-executor",
      detail: "--role verifier requires --for-role executor|executorText",
    };
  }
  if (!receiptPath) {
    return {
      ok: false,
      reason: "unknown-executor",
      detail: "--role verifier requires --executor-receipt <file>",
    };
  }
  const loaded = readJsonFile(receiptPath, "executor receipt");
  if (!loaded.ok) {
    return { ok: false, reason: "unknown-executor", detail: loaded.error };
  }
  const received = extractSeatReceipt(loaded.value, { requireVerifiable: true });
  if (!received.ok) {
    return {
      ok: false,
      reason: "unknown-executor",
      detail: `executor receipt not verifiable: ${received.detail ?? received.reason}`,
      detailCode: received.reason,
      recovery: received.recovery ?? {},
      sourceId: received.sourceId ?? null,
    };
  }
  const configured = cloneSeat(config.agents[forRole]);
  if (!sameSeat(received.seat, configured)) {
    return {
      ok: false,
      reason: "unknown-executor",
      detail: `receipt seat ${formatSeat(received.seat)} does not match configured ${forRole} seat ${formatSeat(configured)}`,
      detailCode: "executor-seat-mismatch",
      recovery: received.recovery ?? {},
      sourceId: received.sourceId,
    };
  }
  return {
    ok: true,
    forRole,
    seat: received.seat,
    requested: received.requested,
    effective: received.effective,
    runtime: received.runtime,
    source: received.source,
    sourceId: received.sourceId,
    verifiable: received.verifiable,
    kind: received.kind,
    receiptStatus: {
      dispatchStatus: received.dispatchStatus ?? null,
      workerState: received.workerState ?? null,
    },
  };
}

function loadConfigForTool(repo, options = {}) {
  const configPath = path.join(repo, ".rope", "config.json");
  let raw;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (error) {
    return { ok: false, error: `cannot read ${configPath}: ${error.message}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `invalid JSON in ${configPath}: ${error.message}` };
  }
  let validation = validateConfig(parsed, { roleKitOnly: true });
  if (!validation.ok && parsed && parsed.dispatch === undefined) {
    const dummyDispatch = {
      command: "__not-configured__",
      agent: "__not-configured__",
      promptPrefix: "__not-configured__",
      closeCommand: "__not-configured__",
      resumeCommand: "none",
    };
    const partial = validateConfig({ ...parsed, dispatch: dummyDispatch }, { roleKitOnly: true });
    if (partial.ok) validation = { ok: true, config: parsed };
  }
  if (!validation.ok) {
    return { ok: false, error: `invalid .rope/config.json: ${validation.error}` };
  }
  if (
    options.requireDispatch &&
    (!isObject(parsed.dispatch) || !isNonEmptyString(parsed.dispatch.command))
  ) {
    return { ok: false, error: "config.dispatch.command is required for dispatch" };
  }
  return { ok: true, config: validation.config };
}

function buildPreviewResult({ repo, role, forRole, receiptPath, config, now }) {
  const loadedState = readStateForReadOnly(repo);
  if (!loadedState.ok) return loadedState;
  const derived = deriveState(loadedState.state.events, now.ms);
  if (role !== "verifier") {
    const selection = evaluateFixedRole(config, role, derived, now.ms);
    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      command: "preview",
      repo,
      role,
      now: now.iso,
      status: selection.status,
      reason: selection.reason,
      selected: selection.selected,
      selectedSeat: selection.selected,
      candidates: selection.candidates,
      statePath: loadedState.statePath,
    };
  }
  const executor = verifyExecutorReceipt(config, forRole, receiptPath, now);
  if (!executor.ok) {
    const candidates = config.agents.verifier.map((seat, index) => ({
      index,
      seat: cloneSeat(seat),
      decision: "blocked",
      reason: "unknown-executor",
      details: { detail: executor.detail, detailCode: executor.detailCode ?? "executor-receipt-invalid" },
    }));
    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      command: "preview",
      repo,
      role,
      forRole,
      now: now.iso,
      status: "blocked",
      reason: "unknown-executor",
      selected: null,
      selectedSeat: null,
      executor: null,
      candidates,
      details: {
        detail: executor.detail,
        detailCode: executor.detailCode ?? "executor-receipt-invalid",
        recovery: executor.recovery ?? {},
        sourceId: executor.sourceId ?? null,
      },
      statePath: loadedState.statePath,
    };
  }
  const selection = evaluateVerifierFrom(
    config,
    executor.seat,
    derived,
    config.heterogeneity,
    0
  );
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    command: "preview",
    repo,
    role,
    forRole,
    now: now.iso,
    status: selection.status,
    reason: selection.reason,
    selected: selection.selected,
    selectedSeat: selection.selected,
    executor: {
      seat: executor.seat,
      requested: executor.requested,
      effective: executor.effective,
      source: executor.source,
      sourceId: executor.sourceId,
      receiptStatus: executor.receiptStatus,
    },
    candidates: selection.candidates,
    statePath: loadedState.statePath,
  };
}

function checkCapabilityEvidence(seat, repo) {
  const run = (args) => {
    const result = spawnSync("orca", args, {
      cwd: repo,
      encoding: "utf8",
      env: process.env,
    });
    if (result.error) {
      return {
        ok: false,
        reason: "capability-evidence-missing",
        detail: `orca ${args.join(" ")} failed: ${result.error.message}`,
      };
    }
    if (result.status !== 0) {
      const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
      return {
        ok: false,
        reason: "capability-evidence-missing",
        detail: `orca ${args.join(" ")} exited ${result.status}${output ? `: ${output}` : ""}`,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(result.stdout);
    } catch (error) {
      return {
        ok: false,
        reason: "capability-evidence-missing",
        detail: `orca ${args.join(" ")} returned invalid JSON: ${error.message}`,
      };
    }
    return { ok: true, value: parsed };
  };

  const installedRun = run(["agent", "installed", "--json"]);
  if (!installedRun.ok) return installedRun;
  const installedJson = installedRun.value;
  const installedAgents =
    installedJson?.result?.agents ?? (Array.isArray(installedJson?.agents) ? installedJson.agents : null);
  if (!Array.isArray(installedAgents)) {
    return {
      ok: false,
      reason: "capability-evidence-missing",
      detail: "orca agent installed --json did not return an agents array",
    };
  }
  const hostInstalled = installedAgents.some((agent) =>
    typeof agent === "string" ? agent === seat.host : isObject(agent) && agent.id === seat.host
  );
  if (!hostInstalled) {
    return {
      ok: false,
      reason: "host-not-installed",
      detail: `host ${seat.host} is not listed by orca agent installed --json`,
    };
  }

  const modelsRun = run(["agent", "models", "--agent", seat.host, "--json"]);
  if (!modelsRun.ok) return modelsRun;
  const modelsJson = modelsRun.value;
  const models =
    modelsJson?.result?.models ?? (Array.isArray(modelsJson?.models) ? modelsJson.models : null);
  if (!Array.isArray(models)) {
    return {
      ok: false,
      reason: "capability-evidence-missing",
      detail: `orca agent models --agent ${seat.host} --json did not return a models array`,
    };
  }
  if (
    typeof modelsJson?.result?.agent === "string" &&
    modelsJson.result.agent !== seat.host
  ) {
    return {
      ok: false,
      reason: "capability-evidence-missing",
      detail: `orca agent models returned agent ${modelsJson.result.agent} instead of ${seat.host}`,
    };
  }
  const modelEntry = models.find((entry) =>
    typeof entry === "string"
      ? entry === seat.model
      : isObject(entry) && (entry.id === seat.model || entry.model === seat.model)
  );
  if (!modelEntry) {
    const listed = models
      .map((entry) => (typeof entry === "string" ? entry : isObject(entry) ? entry.id ?? entry.model : null))
      .filter(isNonEmptyString);
    return {
      ok: false,
      reason: "model-not-found",
      detail: `model ${seat.model} is not listed for host ${seat.host}${listed.length ? ` (listed: ${listed.join(", ")})` : ""}`,
    };
  }
  const effortValues = new Set();
  if (isObject(modelEntry)) {
    for (const field of ["efforts", "chatEfforts"]) {
      const list = modelEntry[field];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (typeof item === "string" && item.trim()) effortValues.add(item);
        else if (isObject(item)) {
          const value = item.value ?? item.id ?? item.name;
          if (typeof value === "string" && value.trim()) effortValues.add(value);
        }
      }
    }
  }
  if (effortValues.has(seat.thinking)) {
    return {
      ok: true,
      evidence: {
        hostInstalled: true,
        model: seat.model,
        thinking: seat.thinking,
        supportedEfforts: [...effortValues],
        source: "orca agent installed/models",
      },
    };
  }
  if (isObject(modelEntry) && modelEntry.effortsKnown === false) {
    return {
      ok: false,
      reason: "capability-evidence-insufficient",
      detail: `model ${seat.model} marks effortsKnown:false and does not explicitly support thinking ${seat.thinking}`,
      supportedEfforts: [...effortValues],
    };
  }
  if (effortValues.size === 0) {
    return {
      ok: false,
      reason: "capability-evidence-insufficient",
      detail: `model ${seat.model} has no efforts/chatEfforts capability list for thinking ${seat.thinking}`,
    };
  }
  return {
    ok: false,
    reason: "thinking-unsupported",
    detail: `thinking ${seat.thinking} is not in supported efforts [${[...effortValues].join(", ")}] for ${seat.host}/${seat.model}`,
    supportedEfforts: [...effortValues],
  };
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function dispatchCommandLine(command, args) {
  return `${command.trim()} ${args.map(shellQuote).join(" ")}`;
}

function extractDispatchOutcome(json, result) {
  const root = isObject(json) ? json : {};
  const value = isObject(result) ? result : root;
  const rawState =
    value.state ??
    value.outcome ??
    value.worker?.state ??
    value.dispatch?.status ??
    value.dispatch?.outcome;
  const state = typeof rawState === "string" ? rawState.trim().toLowerCase() : null;
  const failedStage =
    value.failedStage ??
    value.failure?.stage ??
    value.worker?.failedStage ??
    (state === "failed" ? value.stage : undefined);
  return { state, failedStage };
}

function explicitSeatUnavailable(value) {
  if (!isObject(value)) return false;
  if (value.seatUnavailable === true || value.failure?.seatUnavailable === true) return true;
  const fields = [
    value.failedStage,
    value.failureStage,
    value.failureCategory,
    value.failureCode,
    value.failureKind,
    value.category,
    value.reasonCode,
    value.code,
    value.stage,
    value.failure?.stage,
    value.failure?.category,
    value.failure?.code,
    value.failure?.kind,
    value.failure?.reasonCode,
    value.worker?.failedStage,
    value.worker?.failure?.category,
    value.worker?.failure?.code,
  ];
  for (const field of fields) {
    if (typeof field !== "string" || !field.trim()) continue;
    const normalized = field.trim().toLowerCase().replace(/_/g, "-");
    const subject = /(seat|model|agent|capability|thinking|provider)/.test(normalized);
    const unavailable =
      /(unavailable|not-found|missing|not-installed|unsupported|unusable|not-available|exhausted)/.test(
        normalized
      );
    if (subject && unavailable) return true;
    if (
      [
        "seat-unavailable",
        "model-unavailable",
        "agent-unavailable",
        "capability-unavailable",
        "model-not-found",
        "agent-not-found",
        "thinking-unsupported",
      ].includes(normalized)
    ) {
      return true;
    }
  }
  return false;
}

function hasLiveResource(value) {
  if (!isObject(value)) return false;
  const residual = value.residualResources ?? value.worker?.residualResources;
  if (Array.isArray(residual) && residual.length > 0) return true;
  const terminalCandidates = [
    value.terminal,
    value.terminalHandle,
    value.worker?.agentTerminalHandle,
    value.terminalResource?.terminalHandle,
    value.terminalResource?.id,
  ];
  if (terminalCandidates.some((entry) => isNonEmptyString(entry))) return true;
  const effects = value.effects ?? value.worker?.effects;
  if (Array.isArray(effects)) {
    for (const effect of effects) {
      if (!isObject(effect)) continue;
      if (effect.kind === "process" && !["released", "closed", "failed", "exited"].includes(effect.state ?? effect.status)) {
        return true;
      }
      if (effect.kind === "terminal") {
        const dead = ["released", "closed", "failed", "not_created", "not_started", "exited"];
        const status = effect.state ?? effect.status ?? effect.releaseState ?? effect.action;
        if (!dead.includes(status)) return true;
      }
      if (effect.kind === "dispatch_input" && effect.state === "accepted") return true;
    }
  }
  return false;
}

function dispatchReceiptSeatMatches(received, selected) {
  if (!received.ok) {
    return { ok: false, reason: received.reason, detail: received.detail };
  }
  if (!sameSeat(received.seat, selected)) {
    return {
      ok: false,
      reason: "seat-mismatch",
      detail: `receipt effective seat ${formatSeat(received.seat)} differs from selected seat ${formatSeat(selected)}`,
      received,
    };
  }
  return { ok: true, received };
}

function expandTransportTemplate(template, values) {
  return template.replace(/\{(host|model|thinking|spec|specFile|worktree|repo)\}/g, (match, key) =>
    Object.hasOwn(values, key) ? String(values[key]) : match
  );
}

function resolveWorktreeDir(repo, selector) {
  if (!isNonEmptyString(selector)) {
    return { ok: false, detail: "--worktree selector is empty" };
  }
  let raw;
  if (selector === "current" || selector === "active") {
    const probe = spawnSync("git", ["-C", repo, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      env: process.env,
    });
    raw = probe.status === 0 && isNonEmptyString(probe.stdout) ? probe.stdout.trim() : repo;
  } else if (selector.startsWith("path:")) {
    raw = selector.slice("path:".length);
    if (!isNonEmptyString(raw)) {
      return { ok: false, detail: `cannot resolve --worktree ${selector} to a directory` };
    }
    raw = path.isAbsolute(raw) ? raw : path.resolve(repo, raw);
  } else if (path.isAbsolute(selector)) {
    raw = selector;
  } else {
    return {
      ok: false,
      detail: `unsupported --worktree selector ${selector}: use path:<dir>, an absolute directory, or current/active`,
    };
  }
  const resolved = path.resolve(raw);
  let isDir = false;
  try {
    isDir = fs.statSync(resolved).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    return { ok: false, detail: `--worktree ${selector} does not resolve to an existing directory: ${resolved}` };
  }
  return { ok: true, dir: resolved };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tokenPresentWithBoundary(output, token) {
  if (!isNonEmptyString(token)) return false;
  const pattern = new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegex(token)}(?![A-Za-z0-9_.-])`);
  return pattern.test(output);
}

function runTransportCapability({ transportName, transport, repo, templateValues, timeoutMs }) {
  const args = transport.capability.args.map((arg) =>
    expandTransportTemplate(arg, templateValues)
  );
  const contains = transport.capability.contains.map((token) =>
    expandTransportTemplate(token, templateValues)
  );
  const evidenceBase = {
    source: "transport capability probe",
    transport: transportName,
    command: transport.capability.command,
    args,
    contains,
  };
  if (contains.some((token) => !isNonEmptyString(token) || !token.trim())) {
    return {
      ok: false,
      evidence: { ...evidenceBase, matchedTokens: [] },
      detail: "transport capability contains tokens must expand to non-empty strings",
    };
  }
  const run = spawnSync(transport.capability.command, args, {
    cwd: repo,
    encoding: "utf8",
    env: process.env,
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
  });
  const stdout = run.stdout ?? "";
  const stderr = run.stderr ?? "";
  const combined = `${stdout}\n${stderr}`;
  const timedOut = run.error?.code === "ETIMEDOUT";
  const evidence = {
    ...evidenceBase,
    exitStatus: Number.isInteger(run.status) ? run.status : null,
    signal: run.signal ?? null,
    timedOut,
    matchedTokens: [],
  };
  if (run.error && !timedOut) {
    return {
      ok: false,
      evidence: { ...evidence, processError: run.error.message, stderrTail: stderr.slice(-1000) },
      detail: `transport capability command ${transport.capability.command} failed to run: ${run.error.message}`,
    };
  }
  if (timedOut) {
    return {
      ok: false,
      evidence: { ...evidence, stderrTail: stderr.slice(-1000) },
      detail: `transport capability command ${transport.capability.command} timed out after ${timeoutMs}ms`,
    };
  }
  if (run.signal) {
    return {
      ok: false,
      evidence: { ...evidence, stderrTail: stderr.slice(-1000) },
      detail: `transport capability command ${transport.capability.command} terminated by signal ${run.signal}`,
    };
  }
  if (run.status !== 0) {
    return {
      ok: false,
      evidence: { ...evidence, stderrTail: stderr.slice(-1000), stdoutTail: stdout.slice(-1000) },
      detail: `transport capability command ${transport.capability.command} exited ${run.status}`,
    };
  }
  const missing = contains.filter((token) => !tokenPresentWithBoundary(combined, token));
  if (missing.length > 0) {
    return {
      ok: false,
      evidence: {
        ...evidence,
        missingTokens: missing,
        stderrTail: stderr.slice(-1000),
        stdoutTail: stdout.slice(-1000),
      },
      detail: `transport capability output lacks boundary-matched tokens: ${missing.join(", ")}`,
    };
  }
  return {
    ok: true,
    evidence: { ...evidence, matchedTokens: contains },
  };
}

function resolveDotPath(record, dotPath) {
  if (!isObject(record) || !isNonEmptyString(dotPath)) return { found: false };
  let current = record;
  for (const segment of dotPath.split(".")) {
    if (
      current === null ||
      typeof current !== "object" ||
      Array.isArray(current) ||
      !Object.hasOwn(current, segment)
    ) {
      return { found: false };
    }
    current = current[segment];
  }
  return { found: true, value: current };
}

function recordMatchesSelector(record, selector) {
  if (!isObject(record) || !isObject(selector)) return false;
  for (const [dotPath, expected] of Object.entries(selector)) {
    const resolved = resolveDotPath(record, dotPath);
    if (!resolved.found || !Object.is(resolved.value, expected)) return false;
  }
  return true;
}

function normalizeObservedEvidenceValue(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function resolveEffectiveSeatField(record, fieldSpec) {
  if (!isObject(record)) return { present: false };
  if (typeof fieldSpec === "string") {
    const resolved = resolveDotPath(record, fieldSpec);
    if (!resolved.found) return { present: false };
    const normalized = normalizeObservedEvidenceValue(resolved.value);
    if (normalized === null) return { present: false };
    return { present: true, value: normalized };
  }
  const parts = [];
  for (const dotPath of fieldSpec.join) {
    const resolved = resolveDotPath(record, dotPath);
    if (!resolved.found) return { present: false };
    const normalized = normalizeObservedEvidenceValue(resolved.value);
    if (normalized === null) return { present: false };
    parts.push(normalized);
  }
  return { present: true, value: parts.join(fieldSpec.separator).trim() };
}

function evaluateEffectiveSeatEvidence(effectiveSeatSpec, records, selected) {
  const fields = ["model", "host", "thinking"];
  const evidence = {};
  const observed = {};
  const missing = [];
  const contradictory = [];
  for (const field of fields) {
    const fieldSpec = effectiveSeatSpec[field];
    if (fieldSpec === undefined) continue;
    const values = [];
    const distinct = new Set();
    for (const record of records) {
      const resolved = resolveEffectiveSeatField(record, fieldSpec);
      if (!resolved.present) continue;
      values.push(resolved.value);
      distinct.add(resolved.value);
    }
    if (values.length === 0) {
      missing.push(field);
      evidence[field] = { path: fieldSpec, observed: null };
      continue;
    }
    if (distinct.size > 1) {
      contradictory.push(field);
      evidence[field] = { path: fieldSpec, observed: [...distinct] };
      continue;
    }
    const value = values[0];
    evidence[field] = { path: fieldSpec, observed: value };
    observed[field] = value;
  }
  if (missing.length > 0 || contradictory.length > 0) {
    return {
      ok: false,
      reason: "seat-unverified",
      detail: `effectiveSeat evidence is ${missing.length ? `missing for ${missing.join(", ")}` : ""}${missing.length && contradictory.length ? " and " : ""}${contradictory.length ? `contradictory for ${contradictory.join(", ")}` : ""}`,
      evidence,
    };
  }
  const mismatches = [];
  for (const field of fields) {
    if (effectiveSeatSpec[field] === undefined) continue;
    const expected = selected[field];
    if (observed[field] !== String(expected)) {
      mismatches.push(`${field}: observed ${JSON.stringify(observed[field])} != selected ${JSON.stringify(expected)}`);
    }
  }
  if (mismatches.length > 0) {
    return {
      ok: false,
      reason: "seat-mismatch",
      detail: `effectiveSeat evidence differs from selected seat (${mismatches.join("; ")})`,
      evidence,
    };
  }
  const effective = {};
  for (const field of fields) {
    if (effectiveSeatSpec[field] !== undefined) effective[field] = observed[field];
  }
  return { ok: true, effective, evidence };
}

function bestEffortSessionId(transport, records, resultRecord, stdout, stderr) {
  if (isObject(resultRecord) && transport.receipt.sessionIdPath !== undefined) {
    const resolved = resolveDotPath(resultRecord, transport.receipt.sessionIdPath);
    if (resolved.found && isNonEmptyString(resolved.value)) return resolved.value;
  }
  if (Array.isArray(records)) {
    for (const record of records) {
      if (!isObject(record)) continue;
      for (const key of ["sessionId", "session_id", "sessionID"]) {
        if (isNonEmptyString(record[key])) return record[key];
      }
    }
  }
  for (const text of [stdout ?? "", stderr ?? ""]) {
    const match = /"(?:sessionId|session_id)"\s*:\s*"([^"]+)"/.exec(text);
    if (match) return match[1];
  }
  return undefined;
}

function oneShotRecovery({
  transportName,
  transport,
  args,
  run,
  stdout,
  stderr,
  sessionId,
  timedOut,
  exitStatus,
  pid,
  processError,
}) {
  const recovery = {
    transport: transportName,
    command: transport.command,
    args,
    stderrTail: (stderr ?? "").slice(-1000),
  };
  if (pid !== undefined) recovery.pid = pid;
  if (run?.signal) recovery.signal = run.signal;
  if (exitStatus !== null && exitStatus !== undefined) recovery.exitStatus = exitStatus;
  if (timedOut) recovery.timedOut = true;
  if (processError) recovery.processError = processError;
  if (isNonEmptyString(sessionId)) recovery.sessionId = sessionId;
  return recovery;
}

function launchOneShotSeat({
  repo,
  transportName,
  transport,
  selected,
  worktree,
  specFile,
  title,
}) {
  const worktreeResolution = resolveWorktreeDir(repo, worktree);
  if (!worktreeResolution.ok) {
    return {
      ok: false,
      stage: "validation",
      status: "blocked",
      reason: "invalid-worktree",
      detail: worktreeResolution.detail,
      transport: transportName,
      oneShot: true,
    };
  }
  const worktreeDir = worktreeResolution.dir;
  const repoRoot = path.resolve(repo);
  let specContent;
  try {
    specContent = fs.readFileSync(specFile, "utf8");
  } catch (error) {
    return {
      ok: false,
      stage: "validation",
      status: "blocked",
      reason: "missing-spec-file",
      detail: `cannot read spec file ${specFile}: ${error.message}`,
      transport: transportName,
      oneShot: true,
    };
  }
  const templateValues = {
    host: selected.host,
    model: selected.model,
    thinking: selected.thinking,
    spec: specContent,
    specFile,
    worktree: worktreeDir,
    repo: repoRoot,
  };
  const timeoutMs = transport.timeoutMs ?? 120000;
  const capability = runTransportCapability({
    transportName,
    transport,
    repo: repoRoot,
    templateValues,
    timeoutMs,
  });
  if (!capability.ok) {
    return {
      ok: false,
      stage: "capability",
      status: "blocked",
      reason: "capability-evidence-missing",
      detail: capability.detail,
      transport: transportName,
      oneShot: true,
      cwd: worktreeDir,
      capability: capability.evidence,
    };
  }
  const args = transport.args.map((arg) => expandTransportTemplate(arg, templateValues));
  const run = spawnSync(transport.command, args, {
    cwd: worktreeDir,
    encoding: "utf8",
    env: process.env,
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
  });
  const stdout = run.stdout ?? "";
  const stderr = run.stderr ?? "";
  const timedOut = run.error?.code === "ETIMEDOUT";
  const processError = run.error && !timedOut ? run.error.message : null;
  const signal = run.signal ?? null;
  const exitStatus = Number.isInteger(run.status) ? run.status : null;
  const pid = Number.isInteger(run.pid) ? run.pid : undefined;
  const normalExit = !run.error && !timedOut && !signal && Number.isInteger(run.status);

  let json = null;
  let records = null;
  let parseDetail = null;
  if (!stdout.trim()) {
    parseDetail = "transport produced empty stdout (no structured JSON receipt)";
  } else {
    try {
      json = JSON.parse(stdout.trim());
    } catch (error) {
      parseDetail = `transport stdout is not valid JSON: ${error.message}`;
    }
    if (json !== null) {
      if (Array.isArray(json)) records = json;
      else if (isObject(json)) records = [json];
      else parseDetail = "transport JSON top level must be an array or an object";
    }
  }

  const makeStopped = (reason, detail, extra = {}) => {
    const sessionId = extra.sessionId ?? bestEffortSessionId(transport, records, extra.resultRecord, stdout, stderr);
    const recovery = oneShotRecovery({
      transportName,
      transport,
      args,
      run,
      stdout,
      stderr,
      sessionId,
      timedOut,
      exitStatus,
      pid,
      processError,
    });
    const { resultRecord, ...rest } = extra;
    return {
      ok: false,
      stage: rest.stage ?? "launch",
      status: "stopped",
      reason,
      detail,
      oneShot: true,
      transport: transportName,
      seat: cloneSeat(selected),
      args,
      cwd: worktreeDir,
      capability: capability.evidence,
      exitStatus,
      ...(pid !== undefined ? { pid } : {}),
      ...(signal ? { signal } : {}),
      ...(timedOut ? { timedOut: true } : {}),
      ...(processError ? { processError } : {}),
      stderrTail: stderr.slice(-1000),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(rest.evidence !== undefined ? { evidence: rest.evidence } : {}),
      ...(rest.receipt !== undefined ? { receipt: rest.receipt } : {}),
      recovery,
    };
  };

  if (parseDetail || records === null) {
    return makeStopped("outcome-unknown", parseDetail ?? "transport produced no structured JSON receipt");
  }
  const resultMatches = records.filter((record) =>
    recordMatchesSelector(record, transport.receipt.resultSelector)
  );
  if (resultMatches.length !== 1) {
    return makeStopped(
      "outcome-unknown",
      `resultSelector matched ${resultMatches.length} records (expected exactly 1)`
    );
  }
  const resultRecord = resultMatches[0];
  const successMatch = recordMatchesSelector(resultRecord, transport.receipt.successSelector);
  const failureMatch =
    transport.receipt.failureSelector !== undefined
      ? recordMatchesSelector(resultRecord, transport.receipt.failureSelector)
      : false;
  const unavailableMatch =
    transport.receipt.seatUnavailableSelector !== undefined
      ? recordMatchesSelector(resultRecord, transport.receipt.seatUnavailableSelector)
      : false;

  if (successMatch && failureMatch) {
    return makeStopped(
      "outcome-unknown",
      "result record matches both successSelector and failureSelector",
      { status: undefined, resultRecord }
    );
  }
  if (successMatch) {
    if (!normalExit || run.status !== 0) {
      return makeStopped(
        "outcome-unknown",
        `successSelector matched but process did not exit normally with status 0 (status=${exitStatus}, signal=${signal}, timedOut=${timedOut})`,
        { resultRecord }
      );
    }
    const seatEvidence = evaluateEffectiveSeatEvidence(
      transport.receipt.effectiveSeat,
      records,
      selected
    );
    if (!seatEvidence.ok) {
      return makeStopped(seatEvidence.reason, seatEvidence.detail, {
        stage: "receipt",
        resultRecord,
        evidence: seatEvidence.evidence,
      });
    }
    let sessionId;
    if (transport.receipt.sessionIdPath !== undefined) {
      const resolved = resolveDotPath(resultRecord, transport.receipt.sessionIdPath);
      if (!resolved.found || !isNonEmptyString(resolved.value)) {
        return makeStopped(
          "outcome-unknown",
          `sessionIdPath ${transport.receipt.sessionIdPath} did not resolve to a non-empty string`,
          { stage: "receipt", resultRecord, evidence: seatEvidence.evidence }
        );
      }
      sessionId = resolved.value;
    } else {
      sessionId = bestEffortSessionId(transport, records, resultRecord, stdout, stderr);
    }
    let resultText;
    if (transport.receipt.resultPath !== undefined) {
      const resolved = resolveDotPath(resultRecord, transport.receipt.resultPath);
      if (!resolved.found || typeof resolved.value !== "string") {
        return makeStopped(
          "outcome-unknown",
          `resultPath ${transport.receipt.resultPath} did not resolve to a result string`,
          { stage: "receipt", resultRecord, evidence: seatEvidence.evidence, sessionId }
        );
      }
      resultText = resolved.value;
    }
    const receipt = {
      kind: "one-shot-cli",
      transport: transportName,
      requested: cloneSeat(selected),
      effective: seatEvidence.effective,
      evidence: seatEvidence.evidence,
      ...(isNonEmptyString(sessionId) ? { sessionId } : {}),
      ...(resultText !== undefined ? { result: resultText } : {}),
      capability: capability.evidence,
      process: {
        command: transport.command,
        args,
        cwd: worktreeDir,
        pid: pid ?? null,
        exitStatus,
        signal,
        timedOut,
      },
    };
    return {
      ok: true,
      stage: "launch",
      status: "completed",
      reason: "completed",
      oneShot: true,
      transport: transportName,
      seat: cloneSeat(selected),
      args,
      cwd: worktreeDir,
      capability: capability.evidence,
      effective: seatEvidence.effective,
      evidence: seatEvidence.evidence,
      ...(isNonEmptyString(sessionId) ? { sessionId } : {}),
      ...(resultText !== undefined ? { result: resultText } : {}),
      receipt,
      exitStatus,
      ...(pid !== undefined ? { pid } : {}),
    };
  }
  if (failureMatch) {
    const liveResource =
      records.some((record) => hasLiveResource(record)) || hasLiveResource(json);
    const fallbackEligible =
      transport.receipt.seatUnavailableSelector !== undefined &&
      unavailableMatch &&
      normalExit &&
      !liveResource;
    const failureSessionId = bestEffortSessionId(
      transport,
      records,
      resultRecord,
      stdout,
      stderr
    );
    if (fallbackEligible) {
      const recovery = oneShotRecovery({
        transportName,
        transport,
        args,
        run,
        stdout,
        stderr,
        sessionId: failureSessionId,
        timedOut,
        exitStatus,
        pid,
        processError,
      });
      return {
        ok: false,
        stage: "launch",
        status: "failed-seat-unavailable",
        reason: "seat-unavailable",
        oneShot: true,
        transport: transportName,
        seat: cloneSeat(selected),
        seatUnavailable: true,
        liveResource: false,
        detail: `structured failure matched failureSelector and seatUnavailableSelector with normal process exit (status=${exitStatus})`,
        args,
        cwd: worktreeDir,
        capability: capability.evidence,
        exitStatus,
        ...(pid !== undefined ? { pid } : {}),
        ...(isNonEmptyString(failureSessionId) ? { sessionId: failureSessionId } : {}),
        receipt: {
          kind: "one-shot-cli",
          transport: transportName,
          requested: cloneSeat(selected),
          ...(isNonEmptyString(failureSessionId) ? { sessionId: failureSessionId } : {}),
          failureRecord: resultRecord,
        },
        recovery,
      };
    }
    const because =
      transport.receipt.seatUnavailableSelector === undefined
        ? "seatUnavailableSelector is not configured"
        : !unavailableMatch
          ? "result record does not match seatUnavailableSelector"
          : !normalExit
            ? "process did not exit normally without timeout, signal, or spawn error"
            : liveResource
              ? "receipt indicates a live or residual resource"
              : "unknown reason";
    return makeStopped(
      "dispatch-failed",
      `result record matched failureSelector but is not an eligible seat-unavailable failure (${because})`,
      { resultRecord, sessionId: failureSessionId }
    );
  }
  return makeStopped(
    "outcome-unknown",
    `unique result record matched neither successSelector nor failureSelector (status=${exitStatus}, signal=${signal}, timedOut=${timedOut})`,
    { stage: "receipt", resultRecord }
  );
}

function launchSelectedSeat({ repo, config, role, selected, worktree, specFile, title }) {
  const transportName = selected.transport;
  if (typeof transportName === "string") {
    const transport = isObject(config.transports) ? config.transports[transportName] : undefined;
    if (!isObject(transport)) {
      return {
        ok: false,
        stage: "selection",
        status: "blocked",
        reason: "invalid-config",
        detail: `seat transport ${transportName} is not defined in config.transports`,
        transport: transportName,
        oneShot: true,
      };
    }
    if (transport.kind === "one-shot-cli") {
      if (role !== "verifier") {
        return {
          ok: false,
          stage: "selection",
          status: "blocked",
          reason: "transport-unsupported-for-role",
          detail: `role ${role} seat ${formatSeat(selected)} uses one-shot-cli transport ${transportName}; only role verifier may use one-shot-cli transports`,
          transport: transportName,
          oneShot: true,
        };
      }
      return launchOneShotSeat({
        repo,
        transportName,
        transport,
        selected,
        worktree,
        specFile,
        title,
      });
    }
    return {
      ok: false,
      stage: "selection",
      status: "blocked",
      reason: "unsupported-transport",
      detail: `transport ${transportName} has unsupported kind ${transport.kind}`,
      transport: transportName,
      oneShot: true,
    };
  }
  return launchSeat({ repo, config, selected, worktree, specFile, title });
}

function attemptFromLaunch(seat, launch) {
  return {
    seat,
    status: launch.status,
    reason: launch.reason,
    detail: launch.detail,
    args: launch.args,
    capability: launch.capability,
    receipt: launch.receipt,
    recovery: launch.recovery,
    ...(launch.transport !== undefined ? { transport: launch.transport } : {}),
    ...(launch.cwd !== undefined ? { cwd: launch.cwd } : {}),
    ...(launch.exitStatus !== undefined ? { exitStatus: launch.exitStatus } : {}),
    ...(launch.sessionId !== undefined ? { sessionId: launch.sessionId } : {}),
    ...(launch.evidence !== undefined ? { evidence: launch.evidence } : {}),
    ...(launch.effective !== undefined ? { effective: launch.effective } : {}),
    ...(launch.result !== undefined ? { result: launch.result } : {}),
    ...(launch.pid !== undefined ? { pid: launch.pid } : {}),
    ...(launch.signal ? { signal: launch.signal } : {}),
    ...(launch.stderrTail !== undefined ? { stderrTail: launch.stderrTail } : {}),
  };
}

function oneShotResultFields(launch) {
  if (!launch.oneShot) return {};
  return {
    transport: launch.transport,
    ...(launch.cwd !== undefined ? { cwd: launch.cwd } : {}),
    ...(launch.args !== undefined ? { args: launch.args } : {}),
    ...(launch.capability !== undefined ? { capability: launch.capability } : {}),
    ...(launch.evidence !== undefined ? { evidence: launch.evidence } : {}),
    ...(launch.effective !== undefined ? { effective: launch.effective } : {}),
    ...(launch.sessionId !== undefined ? { sessionId: launch.sessionId } : {}),
    ...(launch.result !== undefined ? { result: launch.result } : {}),
    ...(launch.receipt !== undefined ? { receipt: launch.receipt } : {}),
    ...(launch.exitStatus !== undefined ? { exitStatus: launch.exitStatus } : {}),
    ...(launch.pid !== undefined ? { pid: launch.pid } : {}),
    ...(launch.signal ? { signal: launch.signal } : {}),
    ...(launch.stderrTail !== undefined ? { stderrTail: launch.stderrTail } : {}),
  };
}

function launchSeat({ repo, config, selected, worktree, specFile, title }) {
  const capability = checkCapabilityEvidence(selected, repo);
  if (!capability.ok) {
    return {
      ok: false,
      stage: "capability",
      status: "blocked",
      reason: capability.reason,
      detail: capability.detail,
      supportedEfforts: capability.supportedEfforts,
    };
  }
  const args = [
    "--agent",
    selected.host,
    "--model",
    selected.model,
    "--effort",
    selected.thinking,
    "--worktree",
    worktree,
    "--spec-file",
    specFile,
    "--json",
    "--full",
  ];
  if (title !== undefined) args.push("--task-title", title);
  const commandLine = dispatchCommandLine(config.dispatch.command, args);
  const run = spawnSync(commandLine, {
    cwd: repo,
    encoding: "utf8",
    env: process.env,
    shell: true,
    maxBuffer: 20 * 1024 * 1024,
  });
  const stdout = run.stdout ?? "";
  const stderr = run.stderr ?? "";
  let json = null;
  if (stdout.trim()) {
    try {
      json = JSON.parse(stdout.trim());
    } catch {
      json = null;
    }
  }
  const recovery = collectRecoveryIdentifiers(json);
  if (run.error || run.signal || json === null) {
    return {
      ok: false,
      stage: "launch",
      status: "stopped",
      reason: "outcome-unknown",
      detail: run.error
        ? `dispatch command failed to run: ${run.error.message}`
        : run.signal
          ? `dispatch command terminated by signal ${run.signal}`
          : "dispatch command returned no parseable JSON receipt",
      recovery,
      exitStatus: run.status,
      stderrTail: stderr.slice(-500),
      args,
      capability: capability.evidence,
    };
  }
  const result = isObject(json.result) ? json.result : json;
  const outcome = extractDispatchOutcome(json, result);
  const state = outcome.state;
  const dispatchId =
    result.dispatchId ??
    result.dispatch?.id ??
    result.worker?.dispatchId ??
    json.result?.dispatchId;
  const taskId = result.taskId ?? result.dispatch?.taskId ?? result.worker?.taskId;
  const mergedRecovery = { ...collectRecoveryIdentifiers(result), ...recovery };
  if (dispatchId !== undefined) mergedRecovery.dispatchId = dispatchId;
  if (taskId !== undefined) mergedRecovery.taskId = taskId;

  if (
    state &&
    ["outcome_unknown", "outcome-unknown", "unknown", "unconfirmed", "timeout", "timed_out", "timed-out"].includes(
      state
    )
  ) {
    return {
      ok: false,
      stage: "launch",
      status: "stopped",
      reason: "outcome-unknown",
      detail: `host receipt reports outcome_unknown (state=${state})`,
      recovery: mergedRecovery,
      receipt: result,
      args,
      capability: capability.evidence,
    };
  }

  const failed =
    state === "failed" ||
    state === "failure" ||
    state === "error" ||
    result.outcome === "failed";
  if (failed) {
    const seatUnavailable = explicitSeatUnavailable(result);
    const liveResource = hasLiveResource(result);
    return {
      ok: false,
      stage: "launch",
      status: seatUnavailable && !liveResource ? "failed-seat-unavailable" : "stopped",
      reason:
        seatUnavailable && !liveResource
          ? "seat-unavailable"
          : liveResource
            ? "failed-with-residual-resource"
            : "dispatch-failed",
      detail: `host receipt reports explicit failure${outcome.failedStage ? ` at stage ${outcome.failedStage}` : ""}`,
      seatUnavailable,
      liveResource,
      recovery: mergedRecovery,
      receipt: result,
      args,
      capability: capability.evidence,
    };
  }

  const successStates = ["ready", "starting", "started", "succeeded", "completed"];
  if (!state || !successStates.includes(state)) {
    return {
      ok: false,
      stage: "launch",
      status: "stopped",
      reason: "outcome-unknown",
      detail: `host receipt state ${state ?? "missing"} is not a verifiable started outcome`,
      recovery: mergedRecovery,
      receipt: result,
      args,
      capability: capability.evidence,
    };
  }
  const received = extractSeatReceipt(json, { requireVerifiable: false });
  const seatCheck = dispatchReceiptSeatMatches(received, selected);
  if (!seatCheck.ok) {
    const mismatchReason =
      seatCheck.reason === "seat-mismatch" || seatCheck.reason === "receipt-seat-mismatch";
    return {
      ok: false,
      stage: "receipt",
      status: "stopped",
      reason: mismatchReason ? "seat-mismatch" : "seat-unverified",
      detail: seatCheck.detail,
      recovery: mergedRecovery,
      receipt: result,
      args,
      capability: capability.evidence,
    };
  }
  if (received.requested && !sameSeat(received.requested, selected)) {
    return {
      ok: false,
      stage: "receipt",
      status: "stopped",
      reason: "seat-mismatch",
      detail: `receipt requested seat ${formatSeat(received.requested)} differs from selected seat ${formatSeat(selected)}`,
      recovery: mergedRecovery,
      receipt: result,
      args,
      capability: capability.evidence,
    };
  }
  return {
    ok: true,
    stage: "launch",
    status: "started",
    reason: "started",
    seat: selected,
    receipt: {
      seat: received.seat,
      requested: received.requested,
      effective: received.effective,
      runtime: received.runtime,
      source: received.source,
      sourceId: received.sourceId,
      state,
      dispatchStatus: received.dispatchStatus,
      workerState: received.workerState,
    },
    recovery: mergedRecovery,
    hostResult: result,
    args,
    capability: capability.evidence,
  };
}

function dispatchResultBase({ repo, role, forRole, now, config }) {
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    command: "dispatch",
    repo,
    role,
    ...(forRole ? { forRole } : {}),
    now: now.iso,
  };
}

function runDispatch(opts) {
  if (!isNonEmptyString(opts.role) || !ROLES.includes(opts.role)) {
    return { ok: false, status: "blocked", reason: "invalid-role", error: "--role must be executor, executorText, orchestrator, or verifier" };
  }
  if (!isNonEmptyString(opts.worktree)) {
    return { ok: false, status: "blocked", reason: "missing-worktree", error: "--worktree <selector> is required for dispatch" };
  }
  if (!isNonEmptyString(opts.specFile)) {
    return { ok: false, status: "blocked", reason: "missing-spec-file", error: "--spec-file <path> is required for dispatch" };
  }
  const now = resolveNow(opts);
  const configLoaded = loadConfigForTool(opts.repo, { requireDispatch: true });
  if (!configLoaded.ok) {
    return { ok: false, status: "blocked", reason: "invalid-config", error: configLoaded.error };
  }
  const config = configLoaded.config;
  if (
    opts.role === "verifier" &&
    (!isNonEmptyString(opts.forRole) || !["executor", "executorText"].includes(opts.forRole))
  ) {
    return {
      ok: false,
      status: "blocked",
      reason: "unknown-executor",
      error: "--role verifier requires --for-role executor|executorText",
      repo: opts.repo,
      role: opts.role,
      now: now.iso,
    };
  }
  if (!isNonEmptyString(opts.specFile) || !fs.existsSync(opts.specFile)) {
    return { ok: false, status: "blocked", reason: "missing-spec-file", error: `spec file not found: ${opts.specFile}` };
  }
  if (!fs.statSync(opts.specFile).isFile()) {
    return { ok: false, status: "blocked", reason: "missing-spec-file", error: `spec file is not a file: ${opts.specFile}` };
  }
  const specFile = path.resolve(opts.specFile);
  if (opts.role !== "verifier") {
    const fixedSeat = cloneSeat(config.agents[opts.role]);
    const transportName = fixedSeat.transport;
    if (typeof transportName === "string") {
      const transport = isObject(config.transports) ? config.transports[transportName] : undefined;
      if (isObject(transport) && transport.kind === "one-shot-cli") {
        const base = dispatchResultBase({ repo: opts.repo, role: opts.role, now, config });
        return {
          ...base,
          ok: false,
          status: "blocked",
          reason: "transport-unsupported-for-role",
          detail: `role ${opts.role} seat ${formatSeat(fixedSeat)} uses one-shot-cli transport ${transportName}; only role verifier may use one-shot-cli transports`,
          transport: transportName,
          selected: null,
          seat: fixedSeat,
          candidates: [
            {
              index: 0,
              seat: fixedSeat,
              decision: "blocked",
              reason: "transport-unsupported-for-role",
              details: { transport: transportName, kind: "one-shot-cli" },
            },
          ],
          attempts: [],
          stopDispatch: true,
        };
      }
    }
  }
  const stateLoaded = readStateForReadOnly(opts.repo);
  if (!stateLoaded.ok) {
    return { ok: false, status: "blocked", reason: "corrupt-state", error: stateLoaded.error };
  }
  const derived = deriveState(stateLoaded.state.events, now.ms);

  if (opts.role !== "verifier") {
    const base = dispatchResultBase({ repo: opts.repo, role: opts.role, now, config });
    const selection = evaluateFixedRole(config, opts.role, derived, now.ms);
    if (selection.status !== "selected") {
      return {
        ...base,
        ok: false,
        status: "blocked",
        reason: selection.reason,
        selected: null,
        candidates: selection.candidates,
        attempts: [],
        stopDispatch: true,
      };
    }
    const launch = launchSelectedSeat({
      repo: opts.repo,
      config,
      role: opts.role,
      selected: selection.selected,
      worktree: opts.worktree,
      specFile,
      title: opts.title,
    });
    return {
      ...base,
      ok: launch.ok,
      status: launch.status,
      reason: launch.reason,
      detail: launch.detail,
      selected: selection.selected,
      seat: selection.selected,
      candidates: selection.candidates,
      attempts: [attemptFromLaunch(selection.selected, launch)],
      ...oneShotResultFields(launch),
      recovery: launch.recovery ?? {},
      stopDispatch: !launch.ok,
    };
  }

  const executor = verifyExecutorReceipt(config, opts.forRole, opts.executorReceipt, now);
  if (!executor.ok) {
    const candidates = config.agents.verifier.map((seat, index) => ({
      index,
      seat: cloneSeat(seat),
      decision: "blocked",
      reason: "unknown-executor",
      details: { detail: executor.detail, detailCode: executor.detailCode ?? "executor-receipt-invalid" },
    }));
    return {
      ok: false,
      schemaVersion: SCHEMA_VERSION,
      command: "dispatch",
      repo: opts.repo,
      role: opts.role,
      forRole: opts.forRole,
      now: now.iso,
      status: "blocked",
      reason: "unknown-executor",
      selected: null,
      executor: null,
      candidates,
      attempts: [],
      details: {
        detail: executor.detail,
        detailCode: executor.detailCode ?? "executor-receipt-invalid",
        recovery: executor.recovery ?? {},
        sourceId: executor.sourceId ?? null,
      },
      stopDispatch: true,
    };
  }

  let startIndex = 0;
  let lastSelection = null;
  let allCandidates = [];
  const attempts = [];
  const base = dispatchResultBase({
    repo: opts.repo,
    role: opts.role,
    forRole: opts.forRole,
    now,
    config,
  });
  while (startIndex < config.agents.verifier.length) {
    const selection = evaluateVerifierFrom(
      config,
      executor.seat,
      derived,
      config.heterogeneity,
      startIndex
    );
    allCandidates = [...allCandidates, ...selection.candidates];
    lastSelection = selection;
    if (selection.status !== "selected") {
      return {
        ...base,
        ok: false,
        status: selection.status,
        reason: selection.reason,
        selected: null,
        executor: {
          seat: executor.seat,
          source: executor.source,
          sourceId: executor.sourceId,
        },
        candidates: allCandidates,
        attempts,
        stopDispatch: true,
      };
    }
    const selected = selection.selected;
    const launch = launchSelectedSeat({
      repo: opts.repo,
      config,
      role: opts.role,
      selected,
      worktree: opts.worktree,
      specFile,
      title: opts.title,
    });
    const attempt = attemptFromLaunch(selected, launch);
    attempts.push(attempt);
    if (launch.ok) {
      return {
        ...base,
        ok: true,
        status: launch.status,
        reason: launch.reason,
        selected,
        seat: selected,
        executor: {
          seat: executor.seat,
          source: executor.source,
          sourceId: executor.sourceId,
        },
        candidates: allCandidates,
        attempts,
        ...oneShotResultFields(launch),
        recovery: launch.recovery ?? {},
      };
    }
    if (
      launch.status === "failed-seat-unavailable" &&
      launch.seatUnavailable &&
      !launch.liveResource
    ) {
      startIndex = selection.selectedIndex + 1;
      continue;
    }
    return {
      ...base,
      ok: false,
      status: launch.status === "blocked" ? "blocked" : "stopped",
      reason: launch.reason,
      detail: launch.detail,
      selected,
      seat: selected,
      executor: {
        seat: executor.seat,
        source: executor.source,
        sourceId: executor.sourceId,
      },
      candidates: allCandidates,
      attempts,
      ...oneShotResultFields(launch),
      recovery: launch.recovery ?? {},
      stopDispatch: true,
    };
  }
  return {
    ...base,
    ok: false,
    status: "exhausted",
    reason: "exhausted",
    detail: "all ordered verifier candidates were skipped or failed explicit seat-unavailable starts without resources",
    selected: null,
    executor: {
      seat: executor.seat,
      source: executor.source,
      sourceId: executor.sourceId,
    },
    candidates: allCandidates,
    attempts,
    stopDispatch: true,
  };
}

function readReceiptContainer(json) {
  if (!isObject(json)) return null;
  let root = { ...json };
  if (isObject(json.result)) root = { ...json.result, ...root };
  if (isObject(json.receipt)) root = { ...root, ...json.receipt };
  if (isObject(root.failure)) root = { ...root.failure, ...root };
  if (isObject(root.classification)) root = { ...root.classification, ...root };
  return root;
}

function receiptSeat(raw) {
  if (isObject(raw.seat)) return raw.seat;
  if (typeof raw.seat === "string") {
    const parsed = parseSeatLabel(raw.seat);
    if (parsed) return parsed;
  }
  if (isNonEmptyString(raw.host) && isNonEmptyString(raw.model)) {
    return { host: raw.host, model: raw.model };
  }
  return null;
}

function recordReceiptFailure(opts, nowMs) {
  const loaded = readJsonFile(opts.receipt, "receipt");
  if (!loaded.ok) {
    return { ok: false, status: "blocked", reason: "invalid-receipt", error: loaded.error };
  }
  const root = readReceiptContainer(loaded.value);
  if (!root) {
    return { ok: false, status: "blocked", reason: "invalid-receipt", error: "receipt must be a JSON object" };
  }
  const category =
    root.category ??
    (typeof root.classification === "string" ? root.classification : undefined);
  if (!isNonEmptyString(category) || !RECEIPT_CATEGORIES.includes(category)) {
    return {
      ok: false,
      status: "blocked",
      reason: "missing-explicit-category",
      error:
        "receipt must explicitly include category: timed, usage, mechanism, shared-mechanism, or unattributable; timeout/429/launch-failure text is never inferred",
    };
  }
  const sourceId = root.sourceId ?? root.source_id ?? root.receiptId ?? root["source-id"];
  const reason = root.reason;
  const diagnostics = root.diagnostics;
  if (!isNonEmptyString(sourceId)) {
    return {
      ok: false,
      status: "blocked",
      reason: "missing-source-id",
      error: "receipt must explicitly include a non-empty sourceId",
    };
  }
  if (!isNonEmptyString(reason)) {
    return {
      ok: false,
      status: "blocked",
      reason: "missing-reason",
      error: "receipt must explicitly include a non-empty reason",
    };
  }
  if (!isNonEmptyString(diagnostics)) {
    return {
      ok: false,
      status: "blocked",
      reason: "missing-diagnostics",
      error: "receipt must explicitly include non-empty diagnostics",
    };
  }
  if (category === "shared-mechanism" || category === "unattributable") {
    const recovery = collectRecoveryIdentifiers(loaded.value, root);
    return {
      ok: true,
      status: "stopped",
      reason: category,
      category,
      stopDispatch: true,
      stateChanged: false,
      detail:
        category === "shared-mechanism"
          ? "shared mechanism failure does not change any seat state; stop fallback and follow native recovery"
          : "unattributable failure does not change any seat state; stop fallback and follow native recovery",
      recovery,
      sourceId,
    };
  }
  const rawSeat = receiptSeat(root);
  if (!rawSeat) {
    return {
      ok: false,
      status: "blocked",
      reason: "missing-seat",
      error: `receipt category ${category} requires an explicit attributable seat {host, model} or host/model string`,
    };
  }
  const seatValidation = {
    host: rawSeat.host,
    model: rawSeat.model,
  };
  if (!isNonEmptyString(seatValidation.host) || !isNonEmptyString(seatValidation.model)) {
    return {
      ok: false,
      status: "blocked",
      reason: "missing-seat",
      error: "receipt seat must have non-empty host and model",
    };
  }
  let recoverAt;
  if (category === "timed") {
    recoverAt = root.recoverAt ?? root.recover_at ?? root.recoveryAt ?? root.recovery_at;
    if (!isNonEmptyString(recoverAt)) {
      return {
        ok: false,
        status: "blocked",
        reason: "missing-recover-at",
        error: "timed receipt requires an explicit recoverAt with timezone",
      };
    }
    const recoverAtMs = parseIsoTime(recoverAt);
    if (recoverAtMs === null) {
      return {
        ok: false,
        status: "blocked",
        reason: "invalid-recover-at",
        error: "timed receipt recoverAt must be an ISO-8601 timestamp with a timezone",
      };
    }
    if (recoverAtMs <= nowMs) {
      return {
        ok: false,
        status: "blocked",
        reason: "recover-at-not-future",
        error: "timed receipt recoverAt must be later than the recorded time",
      };
    }
  }
  const event = {
    id: `evt_${crypto.randomUUID()}`,
    type: "failure",
    seat: seatIdentity(seatValidation),
    category,
    recordedAt: opts.now ?? new Date(nowMs).toISOString(),
    sourceType: "host-receipt",
    sourceId,
    reason,
    diagnostics,
    ...(category === "timed" ? { recoverAt } : {}),
  };
  const mutated = mutateState(opts.repo, (state) => {
    state.events.push(event);
    return { ok: true };
  });
  if (!mutated.ok) {
    return { ok: false, status: "blocked", reason: "state-write-failed", error: mutated.error };
  }
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    command: "record",
    status: "recorded",
    sourceType: "host-receipt",
    category,
    event,
    statePath: mutated.statePath,
    recovery: collectRecoveryIdentifiers(loaded.value, root),
  };
}

function parseManualSeat(opts) {
  if (opts.seat !== undefined && (opts.host !== undefined || opts.model !== undefined)) {
    return { ok: false, error: "provide either --seat or --host/--model, not both" };
  }
  if (opts.seat !== undefined) {
    const parsed = parseSeatLabel(opts.seat);
    if (!parsed) return { ok: false, error: "--seat must be <host>/<model> (split on the first '/')" };
    return { ok: true, seat: parsed };
  }
  if (opts.host === undefined && opts.model === undefined) {
    return { ok: false, error: "missing seat: provide --seat <host>/<model> or --host <host> --model <model>" };
  }
  if (!isNonEmptyString(opts.host) || !isNonEmptyString(opts.model)) {
    return { ok: false, error: "--host and --model must both be non-empty strings" };
  }
  return { ok: true, seat: { host: opts.host.trim(), model: opts.model.trim() } };
}

function recordManualFailure(opts, nowMs) {
  const seatParsed = parseManualSeat(opts);
  if (!seatParsed.ok) {
    return { ok: false, status: "blocked", reason: "invalid-seat", error: seatParsed.error };
  }
  const category = opts.category;
  if (!isNonEmptyString(category) || !MANUAL_CATEGORIES.includes(category)) {
    return {
      ok: false,
      status: "blocked",
      reason: "invalid-category",
      error: "manual record requires --category timed|usage|mechanism; category is never inferred from text",
    };
  }
  if (!isNonEmptyString(opts.reason)) {
    return { ok: false, status: "blocked", reason: "missing-reason", error: "--reason <text> is required" };
  }
  if (!isNonEmptyString(opts.diagnostics)) {
    return { ok: false, status: "blocked", reason: "missing-diagnostics", error: "--diagnostics <text> is required" };
  }
  if (!isNonEmptyString(opts.sourceId)) {
    return { ok: false, status: "blocked", reason: "missing-source-id", error: "--source-id <id> is required" };
  }
  let recoverAt;
  if (category === "timed") {
    if (!isNonEmptyString(opts.recoverAt)) {
      return {
        ok: false,
        status: "blocked",
        reason: "missing-recover-at",
        error: "timed record requires --recover-at <iso-with-timezone>",
      };
    }
    const recoverAtMs = parseIsoTime(opts.recoverAt);
    if (recoverAtMs === null) {
      return {
        ok: false,
        status: "blocked",
        reason: "invalid-recover-at",
        error: "--recover-at must be an ISO-8601 timestamp with a timezone",
      };
    }
    if (recoverAtMs <= nowMs) {
      return {
        ok: false,
        status: "blocked",
        reason: "recover-at-not-future",
        error: "--recover-at must be later than the recording time",
      };
    }
    recoverAt = opts.recoverAt;
  } else if (opts.recoverAt !== undefined) {
    return {
      ok: false,
      status: "blocked",
      reason: "unexpected-recover-at",
      error: "--recover-at is only valid with --category timed",
    };
  }
  const event = {
    id: `evt_${crypto.randomUUID()}`,
    type: "failure",
    seat: seatParsed.seat,
    category,
    recordedAt: opts.now ?? new Date(nowMs).toISOString(),
    sourceType: "manual",
    sourceId: opts.sourceId,
    reason: opts.reason,
    diagnostics: opts.diagnostics,
    ...(category === "timed" ? { recoverAt } : {}),
  };
  const mutated = mutateState(opts.repo, (state) => {
    state.events.push(event);
    return { ok: true };
  });
  if (!mutated.ok) {
    return { ok: false, status: "blocked", reason: "state-write-failed", error: mutated.error };
  }
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    command: "record",
    status: "recorded",
    sourceType: "manual",
    category,
    event,
    statePath: mutated.statePath,
  };
}

function runRecord(opts) {
  const now = resolveNow(opts);
  const nowMs = now.ms;
  if (opts.receipt !== undefined && (opts.seat !== undefined || opts.host !== undefined || opts.model !== undefined || opts.category !== undefined)) {
    return {
      ok: false,
      status: "blocked",
      reason: "invalid-arguments",
      error: "use either --receipt <file> or the manual seat/category fields, not both",
    };
  }
  if (opts.receipt !== undefined) {
    return recordReceiptFailure({ ...opts, now: now.iso }, nowMs);
  }
  return recordManualFailure({ ...opts, now: now.iso }, nowMs);
}

function runHistory(opts) {
  const now = resolveNow(opts);
  let seatFilter = null;
  if (opts.seat !== undefined || opts.host !== undefined || opts.model !== undefined) {
    const parsed = parseManualSeat(opts);
    if (!parsed.ok) {
      return { ok: false, status: "blocked", reason: "invalid-seat", error: parsed.error };
    }
    seatFilter = parsed.seat;
  }
  const loaded = readStateForReadOnly(opts.repo);
  if (!loaded.ok) {
    return { ok: false, status: "blocked", reason: "corrupt-state", error: loaded.error };
  }
  const derived = deriveState(loaded.state.events, now.ms);
  let eventStatuses = derived.eventStatuses
    .map((event, index) => ({ event, index, at: parseIsoTime(event.recordedAt) ?? 0 }))
    .sort((left, right) => left.at - right.at || left.index - right.index)
    .map((entry) => entry.event);
  if (seatFilter) {
    const key = seatKey(seatFilter);
    eventStatuses = eventStatuses.filter((event) => {
      const seat = eventSeat(event);
      return seat && seatKey(seat) === key;
    });
  }
  let current = [...derived.seatCurrent.values()];
  if (seatFilter) {
    const key = seatKey(seatFilter);
    const found = derived.seatCurrent.get(key);
    current = found
      ? [found]
      : [
          {
            seat: seatIdentity(seatFilter),
            state: "none",
            effective: false,
            reason: "none",
          },
        ];
  }
  const active = current.filter((entry) => entry.effective);
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    command: "history",
    repo: opts.repo,
    now: now.iso,
    statePath: loaded.statePath,
    events: eventStatuses,
    current,
    active,
  };
}

function runUnfreeze(opts) {
  if (!isNonEmptyString(opts.sourceId)) {
    return { ok: false, status: "blocked", reason: "missing-source-id", error: "--source-id <id> is required" };
  }
  if (!isNonEmptyString(opts.reason)) {
    return { ok: false, status: "blocked", reason: "missing-reason", error: "--reason <text> is required" };
  }
  const hasSeatArgs =
    opts.seat !== undefined || opts.host !== undefined || opts.model !== undefined;
  if (hasSeatArgs && opts.event !== undefined) {
    return {
      ok: false,
      status: "blocked",
      reason: "invalid-arguments",
      error: "provide either --seat <host>/<model> or --event <failure-event-id>, not both",
    };
  }
  if (!hasSeatArgs && opts.event === undefined) {
    return {
      ok: false,
      status: "blocked",
      reason: "invalid-arguments",
      error: "unfreeze requires --seat <host>/<model> or --event <failure-event-id>",
    };
  }
  let seatFilter = null;
  if (hasSeatArgs) {
    const parsed = parseManualSeat(opts);
    if (!parsed.ok) {
      return { ok: false, status: "blocked", reason: "invalid-seat", error: parsed.error };
    }
    seatFilter = parsed.seat;
  }
  const now = resolveNow(opts);
  const mutated = mutateState(opts.repo, (state) => {
    const derived = deriveState(state.events, now.ms);
    let target = null;
    if (seatFilter) {
      const current = derived.seatCurrent.get(seatKey(seatFilter));
      if (!current || !current.effective || !current.failureEventId) {
        return {
          ok: false,
          error: `no active failure record for seat ${formatSeat(seatFilter)}; nothing written`,
        };
      }
      target = state.events.find((event) => event.id === current.failureEventId) ?? null;
    } else {
      const event = state.events.find((candidate) => candidate.id === opts.event);
      if (!isObject(event) || event.type !== "failure") {
        return { ok: false, error: `failure event ${opts.event} does not exist; nothing written` };
      }
      const seat = eventSeat(event);
      const current = seat ? derived.seatCurrent.get(seatKey(seat)) : null;
      if (!current || !current.effective || current.failureEventId !== event.id) {
        return {
          ok: false,
          error: `event ${opts.event} is not the current effective failure record; nothing written`,
        };
      }
      target = event;
    }
    if (!target) {
      return { ok: false, error: "no active failure record; nothing written" };
    }
    const unfreezeEvent = {
      id: `evt_${crypto.randomUUID()}`,
      type: "unfreeze",
      seat: seatIdentity(eventSeat(target)),
      recordedAt: now.iso,
      sourceType: "manual",
      sourceId: opts.sourceId,
      reason: opts.reason,
      diagnostics: opts.diagnostics ?? "",
      unfreezesEventId: target.id,
    };
    state.events.push(unfreezeEvent);
    return { ok: true, event: unfreezeEvent, failureEventId: target.id };
  });
  if (!mutated.ok) {
    return { ok: false, status: "blocked", reason: "unfreeze-failed", error: mutated.error ?? mutated };
  }
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    command: "unfreeze",
    status: "unfrozen",
    event: mutated.event,
    failureEventId: mutated.failureEventId,
    statePath: mutated.statePath,
  };
}

const COMMAND_OPTIONS = {
  preview: {
    values: ["repo", "role", "for-role", "executor-receipt", "now"],
    booleans: ["json", "help"],
  },
  dispatch: {
    values: [
      "repo",
      "role",
      "for-role",
      "executor-receipt",
      "worktree",
      "spec-file",
      "title",
      "now",
    ],
    booleans: ["json", "help"],
  },
  record: {
    values: [
      "repo",
      "receipt",
      "seat",
      "host",
      "model",
      "category",
      "reason",
      "diagnostics",
      "source-id",
      "recover-at",
      "now",
    ],
    booleans: ["json", "help"],
  },
  history: {
    values: ["repo", "seat", "host", "model", "now"],
    booleans: ["json", "help"],
  },
  unfreeze: {
    values: ["repo", "seat", "host", "model", "event", "source-id", "reason", "diagnostics", "now"],
    booleans: ["json", "help"],
  },
};

const DISPATCH_NATIVE_HINTS = {
  terminal: "use `orca orchestration worker-start --terminal <handle>` directly for existing-window reuse",
  "existing-window": "use `orca orchestration worker-start --terminal <handle>` directly for existing-window reuse",
  window: "use `orca orchestration worker-start --terminal <handle>` directly for existing-window reuse",
  reply: "use `orca orchestration reply --id <message_id>` directly for replies",
  "reply-to": "use `orca orchestration reply --id <message_id>` directly for replies",
  "message-id": "use `orca orchestration reply --id <message_id>` directly for replies",
  for: "use `orca orchestration worker-start --for <message_id>` or `orca orchestration reply --id <message_id>` directly",
  "retry-of": "use `orca orchestration worker-start --retry-of <dispatch_id>` directly for retries",
  "retry-request": "use `orca orchestration worker-start --retry-request <id>` or `orca orchestration reply --retry-request <id>` directly for request replay",
  item: "use `orca orchestration worker-start --item <n>` directly for item-linked workers",
};

function camelCase(name) {
  return name.replace(/-([a-z0-9])/g, (_, char) => char.toUpperCase());
}

function parseCommandOptions(command, argv) {
  const spec = COMMAND_OPTIONS[command];
  if (!spec) throw new Error(`unknown command: ${command}`);
  const opts = {};
  const valueFlags = new Set(spec.values);
  const booleanFlags = new Set(spec.booleans);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      if (command === "dispatch") {
        throw new Error(
          "unexpected dispatch argument " + token + ": dispatch-seat only accepts known new-dispatch options; use the native `orca orchestration` entry directly for other operations"
        );
      }
      throw new Error(`unexpected argument: ${token}`);
    }
    const body = token.slice(2);
    const equals = body.indexOf("=");
    const name = equals === -1 ? body : body.slice(0, equals);
    const inline = equals === -1 ? undefined : body.slice(equals + 1);
    if (command === "dispatch" && Object.hasOwn(DISPATCH_NATIVE_HINTS, name)) {
      throw new Error(
        `--${name} is not accepted by dispatch-seat: ${DISPATCH_NATIVE_HINTS[name]} (dispatch-seat only creates new dispatches and never starts a worker for native reuse, reply, or replay)`
      );
    }
    if (!valueFlags.has(name) && !booleanFlags.has(name)) {
      if (command === "dispatch") {
        throw new Error(
          "unknown dispatch option --" + name + ": dispatch-seat only creates new dispatches from known new-dispatch arguments; use the native `orca orchestration` entry directly for other operations"
        );
      }
      throw new Error(`unknown option ${token}`);
    }
    if (booleanFlags.has(name)) {
      if (inline !== undefined) throw new Error(`${token} does not take a value`);
      opts[camelCase(name)] = true;
      continue;
    }
    let value;
    if (inline !== undefined) {
      value = inline;
    } else {
      if (index + 1 >= argv.length) throw new Error(`missing value for ${token}`);
      value = argv[++index];
    }
    opts[camelCase(name)] = value;
  }
  return opts;
}

function renderPreviewText(result) {
  const lines = [];
  lines.push(`preview role=${result.role}${result.forRole ? ` for-role=${result.forRole}` : ""}`);
  lines.push(`status: ${result.status} (${result.reason})`);
  lines.push(`selected: ${result.selected ? formatSeat(result.selected) : "none"}`);
  if (result.executor) {
    lines.push(
      `executor: ${formatSeat(result.executor.seat)} (${result.executor.source}${result.executor.sourceId ? `:${result.executor.sourceId}` : ""})`
    );
  }
  for (const candidate of result.candidates ?? []) {
    const detail = isObject(candidate.details)
      ? candidate.details.detail ?? candidate.details.note ?? ""
      : candidate.details ?? "";
    lines.push(
      `candidate ${formatSeat(candidate.seat)}: ${candidate.decision} (${candidate.reason})${detail ? ` - ${detail}` : ""}`
    );
  }
  return lines.join("\n");
}

function renderDispatchText(result) {
  const lines = [];
  lines.push(`dispatch role=${result.role}${result.forRole ? ` for-role=${result.forRole}` : ""}`);
  lines.push(`status: ${result.status} (${result.reason})`);
  if (result.detail) lines.push(`detail: ${result.detail}`);
  if (result.selected) lines.push(`selected: ${formatSeat(result.selected)}`);
  for (const attempt of result.attempts ?? []) {
    lines.push(
      `attempt ${formatSeat(attempt.seat)}: ${attempt.status} (${attempt.reason})${attempt.detail ? ` - ${attempt.detail}` : ""}`
    );
  }
  if (result.recovery && Object.keys(result.recovery).length > 0) {
    lines.push(`native recovery identifiers: ${JSON.stringify(result.recovery)}`);
  }
  return lines.join("\n");
}

function renderHistoryText(result) {
  const lines = [];
  lines.push(`history repo=${result.repo} now=${result.now}`);
  if (result.statePath) lines.push(`state: ${result.statePath}`);
  if (result.events.length === 0) lines.push("events: none");
  for (const event of result.events) {
    const seat = event.seat ? formatSeat(event.seat) : "unscoped";
    lines.push(
      `event ${event.id}: ${event.type} ${event.category ?? ""} seat=${seat} status=${event.status}${event.recoverAt ? ` recoverAt=${event.recoverAt}` : ""}${event.unfreezesEventId ? ` unfreezes=${event.unfreezesEventId}` : ""}`
    );
  }
  for (const entry of result.current) {
    lines.push(`seat ${formatSeat(entry.seat)}: state=${entry.state} effective=${entry.effective}${entry.recoverAt ? ` recoverAt=${entry.recoverAt}` : ""}`);
  }
  return lines.join("\n");
}

function main() {
  const argv = process.argv.slice(2);
  const jsonRequested = argv.includes("--json");
  const command = argv[0];
  if (!command || command === "--help" || command === "-h" || command === "help") {
    usage();
    return 0;
  }
  if (!Object.hasOwn(COMMAND_OPTIONS, command)) {
    const message = `unknown command: ${command}`;
    if (jsonRequested) console.log(JSON.stringify({ ok: false, status: "blocked", reason: "unknown-command", error: message }, null, 2));
    else console.error(`dispatch-seat: ${message}`);
    return 1;
  }
  let opts;
  try {
    opts = parseCommandOptions(command, argv.slice(1));
  } catch (error) {
    if (jsonRequested) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            status: "blocked",
            reason: command === "dispatch" ? "unsupported-native-argument" : "invalid-arguments",
            error: error.message,
            stopDispatch: command === "dispatch",
          },
          null,
          2
        )
      );
    } else {
      console.error(`dispatch-seat: ${error.message}`);
    }
    return 1;
  }
  if (opts.help) {
    usage();
    return 0;
  }
  if (command === "dispatch") {
    // Dispatch rejects native reuse/reply/replay options before loading config or transport.
  }
  opts.repo = opts.repo ? path.resolve(opts.repo) : process.cwd();
  let result;
  try {
    if (command === "preview") {
      if (!isNonEmptyString(opts.role) || !ROLES.includes(opts.role)) {
        result = {
          ok: false,
          status: "blocked",
          reason: "invalid-role",
          error: "--role must be executor, executorText, orchestrator, or verifier",
        };
      } else {
        const now = resolveNow(opts);
        const configLoaded = loadConfigForTool(opts.repo);
        if (!configLoaded.ok) {
          result = { ok: false, status: "blocked", reason: "invalid-config", error: configLoaded.error };
        } else {
          result = buildPreviewResult({
            repo: opts.repo,
            role: opts.role,
            forRole: opts.forRole,
            receiptPath: opts.executorReceipt,
            config: configLoaded.config,
            now,
          });
        }
      }
    } else if (command === "dispatch") {
      result = runDispatch(opts);
    } else if (command === "record") {
      result = runRecord(opts);
    } else if (command === "history") {
      result = runHistory(opts);
    } else if (command === "unfreeze") {
      result = runUnfreeze(opts);
    }
  } catch (error) {
    result = { ok: false, status: "blocked", reason: "error", error: error.message };
  }
  if (jsonRequested) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    if (command === "preview") console.log(renderPreviewText(result));
    else if (command === "dispatch") console.log(renderDispatchText(result));
    else if (command === "history") console.log(renderHistoryText(result));
    else if (command === "record") {
      if (result.status === "stopped") {
        console.log(`stopped: ${result.reason}`);
        console.log(`state changed: no`);
        if (result.recovery && Object.keys(result.recovery).length) {
          console.log(`native recovery identifiers: ${JSON.stringify(result.recovery)}`);
        }
      } else {
        console.log(`recorded ${result.event.id} on ${formatSeat(result.event.seat)} (${result.category})`);
      }
    } else if (command === "unfreeze") {
      console.log(`unfrozen failure ${result.failureEventId} by event ${result.event.id}`);
    }
  } else {
    const message = result.detail ?? result.error ?? `${result.status} (${result.reason})`;
    console.error(`dispatch-seat: ${message}`);
    if (command === "preview" && result.candidates?.length) {
      console.error(renderPreviewText(result));
    }
    if (command === "dispatch" && result.attempts?.length) {
      console.error(renderDispatchText(result));
    }
    if (command === "dispatch" && result.recovery && Object.keys(result.recovery).length) {
      console.error(`native recovery identifiers: ${JSON.stringify(result.recovery)}`);
    }
  }
  if (result.ok === true) {
    if (result.status === "blocked" || result.status === "exhausted" || result.status === "stopped" || result.status === "failed") {
      return 1;
    }
    return 0;
  }
  return 1;
}

function isMainModule() {
  const arg = process.argv[1];
  if (!arg) return false;
  const own = fileURLToPath(import.meta.url);
  try {
    return path.resolve(arg) === path.resolve(own) || fs.realpathSync(arg) === fs.realpathSync(own);
  } catch {
    return path.resolve(arg) === path.resolve(own);
  }
}

if (isMainModule()) {
  process.exitCode = main();
}
