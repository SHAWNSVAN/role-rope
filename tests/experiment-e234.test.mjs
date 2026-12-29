import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeReport, REPO_ROOT } from "../experiments/e234-parallel-speedup/normalize.mjs";
import { boundedConcurrency, createRunner, runBounded } from "../experiments/lib/concurrency.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join(ROOT, "experiments/e234-parallel-speedup/results/baseline.json");
const ENTRIES = {
  e2: "experiments/s2-approval-recovery/e2-approval.mjs",
  e3: "experiments/s2-approval-recovery/e3-recovery.mjs",
  e4: "experiments/s3-child-delivery/e4-child.mjs",
};

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

test("bounded concurrency respects its limit and preserves input order", async () => {
  let active = 0;
  let maxActive = 0;
  const results = await runBounded([0, 1, 2, 3, 4, 5], async (value) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await delay((6 - value) * 2);
    active -= 1;
    return value * 2;
  }, { concurrency: 3 });
  assert.equal(maxActive, 3);
  assert.deepEqual(results, [0, 2, 4, 6, 8, 10]);
});

test("bounded concurrency stops launching after failure and propagates it", async () => {
  let started = 0;
  let active = 0;
  const error = await runBounded([0, 1, 2, 3, 4], async (value) => {
    started += 1;
    active += 1;
    await delay(value === 1 ? 1 : 20);
    active -= 1;
    if (value === 1) throw new Error("worker boom");
    return value;
  }, { concurrency: 2 }).catch((reason) => reason);
  assert.match(error.message, /worker boom/);
  assert.equal(started, 2);
  assert.equal(active, 0);
});

test("bounded concurrency aborts active work on signal", async () => {
  const runner = createRunner();
  const running = runBounded([0, 1, 2], async (value) => {
    const result = await runner.spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"]);
    return { value, status: result.status };
  }, { concurrency: 2, signal: runner.signal });
  await delay(50);
  runner.abort("SIGTERM");
  const error = await running.catch((reason) => reason);
  assert.equal(error.name, "AbortError");
  assert.equal(runner.activeCount(), 0);
});

test("spawn reports child nonzero exit and aborts active child on signal", async () => {
  const exited = createRunner().spawn(process.execPath, ["-e", "process.stderr.write('child fail'); process.exit(7)"]);
  const exitResult = await exited;
  assert.equal(exitResult.status, 7);
  assert.equal(exitResult.stderr, "child fail");

  const runner = createRunner();
  const started = Date.now();
  const running = runner.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  await delay(30);
  assert.equal(runner.activeCount(), 1);
  runner.abort("SIGTERM");
  const abortError = await running.catch((reason) => reason);
  assert.equal(abortError.name, "AbortError");
  assert.equal(runner.activeCount(), 0);
  assert.ok(Date.now() - started < 2000);
});

test("boundedConcurrency rejects invalid override and bounds default by available parallelism", () => {
  assert.throws(() => boundedConcurrency("0"), /positive integer/);
  assert.throws(() => boundedConcurrency("abc"), /positive integer/);
  const value = boundedConcurrency("");
  assert.ok(Number.isInteger(value) && value >= 1 && value <= 4);
});

test("report normalization is checkout-portable while preserving gate path and digest", () => {
  const baselineGate = "[E4] GATE <REPO>/skills/rope-go/scripts/delivery-gate.mjs sha256=0dc975f23597";
  const currentGate = `[E4] GATE ${pathToFileURL(REPO_ROOT).pathname}/skills/rope-go/scripts/delivery-gate.mjs sha256=0dc975f23597`;
  assert.equal(normalizeReport(currentGate), baselineGate);
  assert.equal(normalizeReport(`[E4] GATE ${REPO_ROOT}/skills/rope-go/scripts/delivery-gate.mjs sha256=0dc975f23597`), baselineGate);
  assert.notEqual(normalizeReport(currentGate.replace("delivery-gate.mjs", "wrong-gate.mjs")), baselineGate);
  assert.notEqual(normalizeReport(currentGate.replace("0dc975f23597", "deadbeef1234")), baselineGate);
  assert.notEqual(
    normalizeReport("[E4] GATE /tmp/outside/skills/rope-go/scripts/delivery-gate.mjs sha256=0dc975f23597"),
    baselineGate,
  );
  assert.equal(
    normalizeReport("[E4] PASS brief A: canonical=/tmp/path with space/rope-s3-e4-AbC123/mgmtA/.rope/issues/s3-e4-child/verdict-0123456789abcdef0123456789abcdef01234567.md"),
    "[E4] PASS brief A: canonical=<ROOT>/mgmtA/.rope/issues/s3-e4-child/verdict-<HASH>.md",
  );
});

test("E2, E3, and E4 reports match the isolated baseline contract", () => {
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  assert.match(baseline.rounds[0].entries.e4.stdout, /\[E4\] GATE <REPO>\/skills\/rope-go\/scripts\/delivery-gate\.mjs sha256=[0-9a-f]{12}/);
  for (const [name, script] of Object.entries(ENTRIES)) {
    const result = spawnSync(process.execPath, [script], { cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    assert.equal(result.status, 0, `${name} failed:\n${result.stderr}\n${result.stdout}`);
    assert.equal(normalizeReport(result.stdout), normalizeReport(baseline.rounds[0].entries[name].stdout), `${name} report changed`);
    assert.equal(normalizeReport(result.stderr), normalizeReport(baseline.rounds[0].entries[name].stderr), `${name} stderr changed`);
  }
});

for (const [name, prefix] of [["E2", "s2-experiment-"], ["E3", "s2-experiment-"], ["E4", "rope-s3-e4-"]]) {
  test(`${name} interruption exits nonzero promptly and cleans up isolated fixtures`, async () => {
    const scratch = mkdtempSync(join(tmpdir(), `rope-${name.toLowerCase()}-interrupt-`));
    try {
      const child = spawn(process.execPath, [ENTRIES[name.toLowerCase()]], {
        cwd: ROOT,
        env: { ...process.env, TMPDIR: scratch, ROPE_EXPERIMENT_CONCURRENCY: "2" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      let fixturesSeen = false;
      for (let attempt = 0; attempt < 100 && !fixturesSeen; attempt++) {
        fixturesSeen = readdirSync(scratch).some((entry) => entry.startsWith(prefix));
        if (!fixturesSeen) await delay(20);
      }
      assert.ok(fixturesSeen, `no ${name} fixture started before interrupt; stdout=${stdout} stderr=${stderr}`);
      child.kill("SIGTERM");
      const { code, signal } = await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolveExit({ code: null, signal: "TIMEOUT" });
        }, 5000);
        child.on("close", (exitCode, exitSignal) => {
          clearTimeout(timer);
          resolveExit({ code: exitCode, signal: exitSignal });
        });
      });
      assert.equal(signal, null, `${name} did not exit promptly:\n${stderr}`);
      assert.equal(code, 143, `expected interrupt exit code 143, got ${code}:\n${stderr}`);
      const leftovers = readdirSync(scratch).filter((entry) => entry.startsWith(prefix));
      assert.deepEqual(leftovers, []);
      assert.equal(normalizeReport(stderr), "");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}
