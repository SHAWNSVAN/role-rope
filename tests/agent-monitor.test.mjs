import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const SCRIPT = join(ROOT, "skills", "rope-go", "scripts", "agent-monitor.mjs");
const { normalizeSpec, readSpec } = await import(SCRIPT);

const FAKE_ORCA = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.FAKE_ORCA_DIR;
const args = process.argv.slice(2);
if (args[0] === "agent" && args[1] === "show" && args[2] && args[3] === "--json") {
  const session = args[2];
  const file = path.join(dir, "show-" + encodeURIComponent(session) + ".json");
  const sequence = JSON.parse(fs.readFileSync(file, "utf8"));
  const counterFile = file + ".count";
  const index = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, "utf8")) : 0;
  fs.writeFileSync(counterFile, String(index + 1));
  process.stdout.write(JSON.stringify(sequence[Math.min(index, sequence.length - 1)]));
  process.exit(0);
}
if (args[0] === "agent" && args[1] === "send" && args[2] && args[3] && args[4] === "--json") {
  const attemptsFile = path.join(dir, "attempts.log");
  const attempts = fs.existsSync(attemptsFile)
    ? fs.readFileSync(attemptsFile, "utf8").split("\\n").filter(Boolean).length
    : 0;
  fs.appendFileSync(attemptsFile, JSON.stringify({ notify: args[2], text: args[3] }) + "\\n");
  if (fs.existsSync(path.join(dir, "fail-send"))) {
    process.stdout.write(JSON.stringify({ ok: false, error: { message: "send blocked" } }));
    process.exit(1);
  }
  const logFile = path.join(dir, "sends.log");
  const count = fs.existsSync(logFile)
    ? fs.readFileSync(logFile, "utf8").split("\\n").filter(Boolean).length
    : 0;
  const requestId = "req-" + (count + 1);
  fs.appendFileSync(logFile, JSON.stringify({ notify: args[2], text: args[3], requestId }) + "\\n");
  process.stdout.write(
    JSON.stringify({ ok: true, result: { status: "accepted", receipt: { requestId } } }),
  );
  process.exit(0);
}
process.stdout.write(JSON.stringify({ ok: false, error: { message: "unexpected args: " + args.join(" ") } }));
process.exit(2);
`;

const WORKING = { ok: true, result: { places: [{ state: "working" }] } };
const EMPTY = { ok: true, result: { places: [] } };

function makeFixture({ items, windowMs = 40, pollMs = 10, deadlineMs = 1500, shows = {} }) {
	const dir = mkdtempSync(join(tmpdir(), "agent-monitor-"));
	const orcaDir = join(dir, "orca");
	mkdirSync(join(dir, "reports"), { recursive: true });
	mkdirSync(orcaDir, { recursive: true });
	const orcaBin = join(orcaDir, "orca");
	writeFileSync(orcaBin, FAKE_ORCA);
	chmodSync(orcaBin, 0o755);
	for (const [session, sequence] of Object.entries(shows)) {
		writeFileSync(join(orcaDir, `show-${encodeURIComponent(session)}.json`), JSON.stringify(sequence));
	}
	const specItems = items.map((item) => ({
		attempt: 1,
		...item,
		report: item.report ?? join(dir, "reports", `${item.id}.ready`),
	}));
	const specPath = join(dir, "batch.json");
	writeFileSync(
		specPath,
		JSON.stringify({ notify: "orca_session_id:coord", windowMs, pollMs, deadlineMs, items: specItems }),
	);
	const env = { ...process.env, ORCA_BIN: orcaBin, FAKE_ORCA_DIR: orcaDir };
	return {
		dir,
		orcaDir,
		specPath,
		statePath: `${specPath}.state.json`,
		env,
		reportPath: (id) => join(dir, "reports", `${id}.ready`),
		writeReport: (id, body = "ready\n") => writeFileSync(join(dir, "reports", `${id}.ready`), body),
		sends: () => {
			const file = join(orcaDir, "sends.log");
			if (!existsSync(file)) return [];
			return readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line));
		},
		attempts: () => {
			const file = join(orcaDir, "attempts.log");
			if (!existsSync(file)) return [];
			return readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line));
		},
		state: () => JSON.parse(readFileSync(`${specPath}.state.json`, "utf8")),
	};
}

function runCli(fixture) {
	const child = spawn(process.execPath, [SCRIPT, "--spec", fixture.specPath], {
		env: fixture.env,
		encoding: "utf8",
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => (stdout += chunk));
	child.stderr.on("data", (chunk) => (stderr += chunk));
	const done = new Promise((resolve) => {
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
	return { child, done, output: () => ({ stdout, stderr }) };
}

function waitFor(check, timeoutMs = 2000) {
	const deadline = Date.now() + timeoutMs;
	return new Promise((resolve, reject) => {
		const tick = () => {
			if (check()) return resolve();
			if (Date.now() > deadline) return reject(new Error("waitFor timed out"));
			setTimeout(tick, 10);
		};
		tick();
	});
}

test("normalizeSpec rejects malformed specs by name", () => {
	const specPath = "/tmp/demo/batch.json";
	const base = {
		notify: "orca_session_id:coord",
		items: [{ id: "a", report: "a.ready" }],
	};
	assert.equal(normalizeSpec(base, specPath).items[0].report, "/tmp/demo/a.ready");
	assert.equal(normalizeSpec(base, specPath).windowMs, 1000);
	assert.throws(() => normalizeSpec({ ...base, notify: "" }, specPath), /notify/);
	assert.throws(() => normalizeSpec({ ...base, items: [] }, specPath), /items/);
	assert.throws(() => normalizeSpec({ ...base, windowMs: 0 }, specPath), /windowMs/);
	assert.throws(() => normalizeSpec({ ...base, extra: true }, specPath), /unknown field: extra/);
	assert.throws(
		() => normalizeSpec({ ...base, items: [{ id: "a", report: "a" }, { id: "a", attempt: 1, report: "b" }] }, specPath),
		/duplicate item id and attempt: a@1/,
	);
	assert.throws(
		() => normalizeSpec({ ...base, items: [{ id: "a", report: "a", other: 1 }] }, specPath),
		/unknown field: other/,
	);
});

test("readSpec reports unreadable spec file", () => {
	assert.throws(() => readSpec("/nonexistent/agent-monitor/spec.json"), /cannot read spec/);
});

test("CLI rejects missing or unknown arguments", () => {
	const missing = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
	assert.equal(missing.status, 1);
	assert.match(missing.stderr, /missing --spec/);
	const extra = spawnSync(process.execPath, [SCRIPT, "--spec", "a.json", "b"], { encoding: "utf8" });
	assert.equal(extra.status, 1);
	assert.match(extra.stderr, /unexpected arguments/);
	const help = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
	assert.equal(help.status, 0);
	assert.match(help.stdout, /agent-monitor/);
});

test("coalesces ready reports inside one window into one notification", async () => {
	const fixture = makeFixture({
		items: [{ id: "left" }, { id: "right" }],
	});
	fixture.writeReport("left");
	fixture.writeReport("right");
	const result = await runCli(fixture).done;
	assert.equal(result.code, 0, result.stderr);
	const sends = fixture.sends();
	assert.equal(sends.length, 1);
	assert.equal(sends[0].notify, "orca_session_id:coord");
	assert.match(sends[0].text, /^\[AGENT-MONITOR\] ready: /);
	assert.ok(sends[0].text.includes(`left@1 ${fixture.reportPath("left")}`));
	assert.ok(sends[0].text.includes(`right@1 ${fixture.reportPath("right")}`));
	const state = fixture.state();
	assert.equal(state.items["left@1"].resultNotified, true);
	assert.equal(state.items["left@1"].resultRequestId, "req-1");
	assert.equal(state.items["right@1"].resultNotified, true);
});

test("late report is delivered in a later batch", async () => {
	const fixture = makeFixture({
		items: [{ id: "a" }, { id: "b" }],
		windowMs: 30,
		deadlineMs: 3000,
	});
	fixture.writeReport("a");
	const run = runCli(fixture);
	await waitFor(() => fixture.sends().length === 1);
	fixture.writeReport("b");
	const result = await run.done;
	assert.equal(result.code, 0, result.stderr);
	const sends = fixture.sends();
	assert.equal(sends.length, 2);
	assert.ok(sends[0].text.includes("a@1"));
	assert.ok(!sends[0].text.includes("b@1"));
	assert.ok(sends[1].text.includes("b@1"));
});

test("missing is separate from results and does not block a late report", async () => {
	const fixture = makeFixture({
		items: [{ id: "lost", session: "orca_session_id:exec-a" }],
		windowMs: 50,
		deadlineMs: 1000,
		shows: { "orca_session_id:exec-a": [WORKING, EMPTY, EMPTY, EMPTY] },
	});
	const run = runCli(fixture);
	await waitFor(() => fixture.sends().length === 1);
	const first = fixture.sends()[0];
	assert.match(first.text, /^\[AGENT-MONITOR\] missing: lost@1 session=orca_session_id:exec-a places empty$/);
	fixture.writeReport("lost");
	const result = await run.done;
	assert.equal(result.code, 0, result.stderr);
	const sends = fixture.sends();
	assert.equal(sends.length, 2);
	assert.match(sends[1].text, /^\[AGENT-MONITOR\] ready: lost@1 /);
	const state = fixture.state();
	assert.equal(state.items["lost@1"].missingNotified, true);
	assert.equal(state.items["lost@1"].resultNotified, true);
});

test("a session never seen working is not reported as missing", async () => {
	const fixture = makeFixture({
		items: [{ id: "lost", session: "orca_session_id:exec-b" }],
		windowMs: 30,
		pollMs: 10,
		deadlineMs: 120,
		shows: { "orca_session_id:exec-b": [EMPTY] },
	});
	const result = await runCli(fixture).done;
	assert.equal(result.code, 3, result.stderr);
	const sends = fixture.sends();
	assert.equal(sends.length, 1);
	assert.match(sends[0].text, /^\[AGENT-MONITOR\] deadline: pending: lost@1 /);
	assert.ok(!sends[0].text.includes("missing:"));
	assert.ok(sends[0].text.includes("unseen"));
});

test("state dedupes results, missing alerts, and deadline notices across restarts", async () => {
	const fixture = makeFixture({
		items: [
			{ id: "a", session: "orca_session_id:exec-a" },
			{ id: "b", session: "orca_session_id:exec-b" },
		],
		windowMs: 30,
		pollMs: 10,
		deadlineMs: 120,
		shows: {
			"orca_session_id:exec-a": [EMPTY],
			"orca_session_id:exec-b": [WORKING, EMPTY, EMPTY],
		},
	});
	writeFileSync(
		fixture.statePath,
		JSON.stringify({
			items: {
				"a@1": { resultNotified: true, resultRequestId: "req-old" },
				"b@1": { seenActive: true, missingNotified: true, missingRequestId: "req-old" },
			},
		}),
	);
	fixture.writeReport("a");
	const result = await runCli(fixture).done;
	assert.equal(result.code, 3, result.stderr);
	const sends = fixture.sends();
	assert.equal(sends.length, 1);
	assert.match(sends[0].text, /deadline: pending: b@1 /);
	assert.ok(sends[0].text.includes("missing-notified"));
	assert.ok(!sends[0].text.includes("a@1"));
});

test("a failed send is retried on the next poll without losing the batch", async () => {
	const fixture = makeFixture({
		items: [{ id: "a" }],
		windowMs: 20,
		pollMs: 10,
		deadlineMs: 1000,
	});
	fixture.writeReport("a");
	writeFileSync(join(fixture.orcaDir, "fail-send"), "");
	const run = runCli(fixture);
	await waitFor(() => fixture.attempts().length >= 1);
	const { unlinkSync } = await import("node:fs");
	unlinkSync(join(fixture.orcaDir, "fail-send"));
	const result = await run.done;
	assert.equal(result.code, 0, result.stderr);
	const sends = fixture.sends();
	assert.equal(sends.length, 1);
	assert.ok(sends[0].text.includes("a@1"));
	assert.ok(fixture.attempts().length >= 2);
});
