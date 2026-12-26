#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const USAGE = `agent-monitor

Usage:
  node .rope/scripts/agent-monitor.mjs --spec <file>

Watches one registered batch of executor tasks and notifies the registered
chat session through the Orca CLI. Ordinary results that land within one
window are coalesced into a single notification; a session that was seen
working and then has no places is reported separately as missing; late
reports are still delivered. Notifications only trigger report collection;
they are not acceptance or authorization.

Spec fields:
  notify     required  target chat session id (orca_session_id:...)
  items      required  non-empty list of task items
  windowMs   optional  coalesce window from the first ready report (1000)
  pollMs     optional  report and session poll interval (500)
  deadlineMs optional  maximum run time before one pending notice (600000)
  state      optional  dedupe state file (default: <spec>.state.json)

Item fields:
  id         required  task id, unique per attempt
  attempt    optional  positive attempt number (1)
  report     required  report file path, absolute or relative to the spec
  session    optional  Orca session id for missing detection

Exit codes: 0 all items have a delivered result notice, 3 deadline with
pending items, 1 usage, config, or state error.
`;

const SPEC_KEYS = new Set(["notify", "items", "windowMs", "pollMs", "deadlineMs", "state"]);
const ITEM_KEYS = new Set(["id", "attempt", "report", "session"]);
const DEFAULTS = { windowMs: 1000, pollMs: 500, deadlineMs: 600000 };
const MONITOR_PREFIX = "[AGENT-MONITOR]";

function nonEmptyString(value) {
	return typeof value === "string" && value.trim().length > 0;
}

function positiveInt(value) {
	return Number.isInteger(value) && value > 0;
}

function rejectUnknownKeys(object, allowed, label) {
	for (const key of Object.keys(object)) {
		if (!allowed.has(key)) throw new Error(`${label} has unknown field: ${key}`);
	}
}

export function normalizeSpec(raw, specPath) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("spec must be a JSON object");
	}
	rejectUnknownKeys(raw, SPEC_KEYS, "spec");
	if (!nonEmptyString(raw.notify)) throw new Error("spec.notify must be a non-empty string");
	if (!Array.isArray(raw.items) || raw.items.length === 0) {
		throw new Error("spec.items must be a non-empty array");
	}
	const specDir = path.dirname(specPath);
	for (const field of Object.keys(DEFAULTS)) {
		if (raw[field] !== undefined && !positiveInt(raw[field])) {
			throw new Error(`spec.${field} must be a positive integer`);
		}
	}
	if (raw.state !== undefined && !nonEmptyString(raw.state)) {
		throw new Error("spec.state must be a non-empty string");
	}

	const seen = new Set();
	const items = raw.items.map((item, index) => {
		const label = `spec.items[${index}]`;
		if (!item || typeof item !== "object" || Array.isArray(item)) {
			throw new Error(`${label} must be an object`);
		}
		rejectUnknownKeys(item, ITEM_KEYS, label);
		if (!nonEmptyString(item.id)) throw new Error(`${label}.id must be a non-empty string`);
		const attempt = item.attempt === undefined ? 1 : item.attempt;
		if (!positiveInt(attempt)) throw new Error(`${label}.attempt must be a positive integer`);
		if (!nonEmptyString(item.report)) throw new Error(`${label}.report must be a non-empty string`);
		if (item.session !== undefined && !nonEmptyString(item.session)) {
			throw new Error(`${label}.session must be a non-empty string`);
		}
		const key = `${item.id}@${attempt}`;
		if (seen.has(key)) throw new Error(`duplicate item id and attempt: ${key}`);
		seen.add(key);
		return {
			key,
			id: item.id,
			attempt,
			report: path.resolve(specDir, item.report),
			session: item.session ?? null,
		};
	});

	const statePath = raw.state
		? path.resolve(specDir, raw.state)
		: `${specPath}.state.json`;
	return {
		notify: raw.notify,
		items,
		windowMs: raw.windowMs ?? DEFAULTS.windowMs,
		pollMs: raw.pollMs ?? DEFAULTS.pollMs,
		deadlineMs: raw.deadlineMs ?? DEFAULTS.deadlineMs,
		statePath,
	};
}

export function readSpec(specPath) {
	let raw;
	try {
		raw = JSON.parse(fs.readFileSync(specPath, "utf8"));
	} catch (error) {
		throw new Error(`cannot read spec ${specPath}: ${error.message}`);
	}
	return normalizeSpec(raw, specPath);
}

function readState(statePath) {
	if (!fs.existsSync(statePath)) return { items: {} };
	let raw;
	try {
		raw = JSON.parse(fs.readFileSync(statePath, "utf8"));
	} catch (error) {
		throw new Error(`cannot read state ${statePath}: ${error.message}`);
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error(`state ${statePath} must be a JSON object`);
	}
	if (!raw.items || typeof raw.items !== "object" || Array.isArray(raw.items)) {
		throw new Error(`state ${statePath} is missing items`);
	}
	return raw;
}

function writeState(statePath, state) {
	fs.mkdirSync(path.dirname(statePath), { recursive: true });
	const temporary = `${statePath}.${process.pid}.tmp`;
	fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
	fs.renameSync(temporary, statePath);
}

function orcaJson(args) {
	const bin = process.env.ORCA_BIN || "orca";
	const result = spawnSync(bin, args, { encoding: "utf8" });
	if (result.error) return { ok: false, error: result.error.message };
	let data;
	try {
		data = JSON.parse(result.stdout);
	} catch {
		return {
			ok: false,
			error: `unparseable ${bin} output (exit ${result.status}): ${result.stdout.slice(0, 120)}`,
		};
	}
	const failure =
		result.status !== 0 || data?.ok === false
			? data?.error?.message || data?.error || `exit ${result.status}`
			: null;
	return { ok: !failure, data, error: failure };
}

function showSession(session) {
	const result = orcaJson(["agent", "show", session, "--json"]);
	if (!result.ok) return { ok: false, error: result.error };
	const places = result.data.result?.places;
	if (!Array.isArray(places)) return { ok: false, error: "agent show has no places array" };
	return { ok: true, places };
}

function sendNotification(notify, text) {
	const result = orcaJson(["agent", "send", notify, text, "--json"]);
	if (!result.ok) return { ok: false, error: result.error };
	const status = result.data.result?.status;
	if (status !== "accepted") return { ok: false, error: `agent send status: ${status}` };
	const requestId =
		result.data.result?.receipt?.requestId ??
		result.data.result?.mutation?.requestId ??
		result.data.result?.requestId ??
		null;
	return { ok: true, requestId };
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function deadlineEntry(item, record) {
	const status = record.missingNotified
		? "missing-notified"
		: record.seenActive
			? "seen-active"
			: "unseen";
	const session = item.session ? ` session=${item.session}` : "";
	return `${item.key} report=${item.report}${session} ${status}`;
}

export async function runMonitor(specPath) {
	const spec = readSpec(specPath);
	const state = readState(spec.statePath);
	const entries = spec.items.map((item) => {
		if (!state.items[item.key] || typeof state.items[item.key] !== "object") {
			state.items[item.key] = {};
		}
		return { ...item, record: state.items[item.key] };
	});
	const persist = () => writeState(spec.statePath, state);
	const deadlineAt = Date.now() + spec.deadlineMs;
	const pendingReady = new Map();

	while (true) {
		const now = Date.now();

		for (const entry of entries) {
			if (entry.record.resultNotified) continue;
			if (!pendingReady.has(entry.key) && fs.existsSync(entry.report)) {
				pendingReady.set(entry.key, now);
			}
		}

		const missingNow = [];
		for (const entry of entries) {
			if (!entry.session || entry.record.resultNotified) continue;
			if (entry.record.missingNotified) continue;
			const shown = showSession(entry.session);
			if (!shown.ok) {
				console.error(`agent-monitor: show ${entry.key}: ${shown.error}`);
				continue;
			}
			if (shown.places.some((place) => place?.state === "working")) {
				if (!entry.record.seenActive) {
					entry.record.seenActive = true;
					persist();
				}
				continue;
			}
			if (entry.record.seenActive && shown.places.length === 0) {
				missingNow.push(entry);
			}
		}

		if (missingNow.length > 0) {
			const text = `${MONITOR_PREFIX} missing: ${missingNow
				.map((entry) => `${entry.key} session=${entry.session} places empty`)
				.join(" | ")}`;
			const sent = sendNotification(spec.notify, text);
			if (sent.ok) {
				for (const entry of missingNow) {
					entry.record.missingNotified = true;
					entry.record.missingRequestId = sent.requestId;
				}
				persist();
				console.log(
					`sent missing ${missingNow.map((entry) => entry.key).join(",")} request=${sent.requestId ?? "-"}`,
				);
			} else {
				console.error(`agent-monitor: send missing failed: ${sent.error}`);
			}
		}

		if (pendingReady.size > 0) {
			const firstReady = Math.min(...pendingReady.values());
			if (now >= firstReady + spec.windowMs) {
				const readyEntries = [...pendingReady.keys()].map((key) =>
					entries.find((entry) => entry.key === key),
				);
				const text = `${MONITOR_PREFIX} ready: ${readyEntries
					.map((entry) => `${entry.key} ${entry.report}`)
					.join(" | ")}`;
				const sent = sendNotification(spec.notify, text);
				if (sent.ok) {
					for (const entry of readyEntries) {
						entry.record.resultNotified = true;
						entry.record.resultRequestId = sent.requestId;
					}
					pendingReady.clear();
					persist();
					console.log(
						`sent ready ${readyEntries.map((entry) => entry.key).join(",")} request=${sent.requestId ?? "-"}`,
					);
				} else {
					console.error(`agent-monitor: send ready failed: ${sent.error}`);
				}
			}
		}

		const unresolved = entries.filter((entry) => !entry.record.resultNotified);
		if (unresolved.length === 0) {
			console.log(`done: ${entries.length}/${entries.length} results notified`);
			return 0;
		}
		if (Date.now() >= deadlineAt) {
			const pending = unresolved.filter((entry) => !entry.record.deadlineNotified);
			if (pending.length > 0) {
				const text = `${MONITOR_PREFIX} deadline: pending: ${pending
					.map((entry) => deadlineEntry(entry, entry.record))
					.join(" | ")}`;
				const sent = sendNotification(spec.notify, text);
				if (sent.ok) {
					for (const entry of pending) entry.record.deadlineNotified = true;
					persist();
					console.log(
						`sent deadline ${pending.map((entry) => entry.key).join(",")} request=${sent.requestId ?? "-"}`,
					);
				} else {
					console.error(`agent-monitor: send deadline failed: ${sent.error}`);
				}
			}
			console.log(`deadline: ${unresolved.map((entry) => entry.key).join(",")} still pending`);
			return 3;
		}

		await sleep(Math.min(spec.pollMs, Math.max(0, deadlineAt - Date.now())));
	}
}

function parseSpecArg(argv) {
	const index = argv.indexOf("--spec");
	if (index === -1) throw new Error("missing --spec <file>");
	const value = argv[index + 1];
	if (!value) throw new Error("--spec requires a file path");
	if (argv.length > 2) throw new Error(`unexpected arguments: ${argv.slice(2).join(" ")}`);
	return path.resolve(value);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const argv = process.argv.slice(2);
	if (argv.includes("--help") || argv.includes("-h")) {
		console.log(USAGE);
		process.exit(0);
	}
	let specPath;
	try {
		specPath = parseSpecArg(argv);
	} catch (error) {
		console.error(`agent-monitor: ${error.message}`);
		process.exit(1);
	}
	runMonitor(specPath).then(
		(code) => process.exit(code),
		(error) => {
			console.error(`agent-monitor: ${error.message}`);
			process.exit(1);
		},
	);
}
