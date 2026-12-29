import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { availableParallelism, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { canonicalizeRepoRoot } from "./normalize.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const ENTRIES = {
  e2: "experiments/s2-approval-recovery/e2-approval.mjs",
  e3: "experiments/s2-approval-recovery/e3-recovery.mjs",
  e4: "experiments/s3-child-delivery/e4-child.mjs",
};

function parseArgs(argv) {
  const options = { label: "run", out: null, rounds: 3, entries: Object.keys(ENTRIES) };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--label") options.label = argv[++i];
    else if (arg === "--out") options.out = argv[++i];
    else if (arg === "--rounds") options.rounds = Number(argv[++i]);
    else if (arg === "--entries") options.entries = argv[++i].split(",");
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.out) throw new Error("--out is required");
  if (!Number.isInteger(options.rounds) || options.rounds < 1) throw new Error("--rounds must be a positive integer");
  for (const name of options.entries) if (!ENTRIES[name]) throw new Error(`unknown entry: ${name}`);
  return options;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function runEntry(script) {
  const startLoad = loadavg().map((value) => Number(value.toFixed(2)));
  const start = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [script], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const wallMs = Number(process.hrtime.bigint() - start) / 1e6;
  const endLoad = loadavg().map((value) => Number(value.toFixed(2)));
  return {
    wallMs: Number(wallMs.toFixed(1)),
    status: result.status,
    signal: result.signal,
    stdout: canonicalizeRepoRoot(result.stdout ?? ""),
    stderr: canonicalizeRepoRoot(result.stderr ?? ""),
    startLoad,
    endLoad,
  };
}

const options = parseArgs(process.argv.slice(2));
const report = {
  label: options.label,
  createdAt: new Date().toISOString(),
  commit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim(),
  environment: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    availableParallelism: availableParallelism(),
    cpuModel: spawnSync("sysctl", ["-n", "machdep.cpu.brand_string"], { encoding: "utf8" }).stdout.trim(),
    concurrencyEnv: process.env.ROPE_EXPERIMENT_CONCURRENCY ?? null,
  },
  entries: Object.fromEntries(
    options.entries.map((name) => [
      name,
      {
        script: ENTRIES[name],
        sourceSha256: sha256File(join(ROOT, ENTRIES[name])),
        libSha256:
          name === "e4"
            ? sha256File(join(ROOT, "experiments/s3-child-delivery/lib.mjs"))
            : sha256File(join(ROOT, "experiments/s2-approval-recovery/lib.mjs")),
      },
    ]),
  ),
  rounds: [],
};

for (let round = 1; round <= options.rounds; round++) {
  const results = {};
  for (const name of options.entries) {
    process.stderr.write(`[${options.label}] round ${round} ${name} ...\n`);
    results[name] = runEntry(ENTRIES[name]);
  }
  report.rounds.push({ round, entries: results });
}

writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
const failed = options.entries.filter((name) =>
  report.rounds.some((round) => round.entries[name].status !== 0 || round.entries[name].signal !== null),
);
if (failed.length > 0) {
  process.stderr.write(`failed entries: ${failed.join(", ")}\n`);
  process.exit(1);
}
const summary = options.entries
  .map((name) => {
    const times = report.rounds.map((round) => round.entries[name].wallMs).sort((a, b) => a - b);
    return `${name} median=${times[Math.floor(times.length / 2)].toFixed(1)}ms`;
  })
  .join(" ");
process.stderr.write(`[${options.label}] ${summary}\n`);
