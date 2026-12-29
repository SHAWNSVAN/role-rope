import { readFileSync } from "node:fs";
import { normalizeReport } from "./normalize.mjs";

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--baseline") options.baseline = argv[++i];
    else if (arg === "--candidate") options.candidate = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.baseline || !options.candidate) throw new Error("--baseline and --candidate are required");
  return options;
}

const options = parseArgs(process.argv.slice(2));
const baseline = JSON.parse(readFileSync(options.baseline, "utf8"));
const candidate = JSON.parse(readFileSync(options.candidate, "utf8"));
const names = Object.keys(baseline.entries);
let failed = false;

for (const name of names) {
  if (!candidate.entries[name]) {
    console.log(`BAD ${name}: missing in candidate`);
    failed = true;
    continue;
  }
  const baselineTimes = [];
  const candidateTimes = [];
  for (let round = 0; round < Math.min(baseline.rounds.length, candidate.rounds.length); round++) {
    const before = baseline.rounds[round].entries[name];
    const after = candidate.rounds[round].entries[name];
    baselineTimes.push(before.wallMs);
    candidateTimes.push(after.wallMs);
    const beforeReport = normalizeReport(before.stdout);
    const afterReport = normalizeReport(after.stdout);
    const same = before.status === 0 && after.status === 0 && before.signal === null && after.signal === null &&
      beforeReport === afterReport && normalizeReport(before.stderr) === normalizeReport(after.stderr);
    if (!same) {
      failed = true;
      console.log(`BAD ${name} round ${round + 1}: status ${before.status}/${after.status} report_equal=${beforeReport === afterReport}`);
      const a = beforeReport.split("\n");
      const b = afterReport.split("\n");
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] !== b[i]) {
          console.log(`  line ${i + 1} before: ${a[i]}`);
          console.log(`  line ${i + 1} after:  ${b[i]}`);
          break;
        }
      }
    } else {
      console.log(`OK ${name} round ${round + 1}: report_equal=true status=0`);
    }
  }
  const baselineMedian = median(baselineTimes);
  const candidateMedian = median(candidateTimes);
  const ratio = candidateMedian / baselineMedian;
  console.log(
    `METRIC ${name}: baseline_median=${baselineMedian.toFixed(1)}ms candidate_median=${candidateMedian.toFixed(1)}ms ratio=${(ratio * 100).toFixed(1)}%`,
  );
  if (ratio >= 0.6) console.log(`NOTE ${name}: candidate ratio is not below 60%`);
}

const totalBaseline = names.reduce((sum, name) => sum + median(baseline.rounds.map((round) => round.entries[name].wallMs)), 0);
const totalCandidate = names.reduce((sum, name) => sum + median(candidate.rounds.map((round) => round.entries[name].wallMs)), 0);
console.log(
  `METRIC total: baseline_median_sum=${totalBaseline.toFixed(1)}ms candidate_median_sum=${totalCandidate.toFixed(1)}ms ratio=${((totalCandidate / totalBaseline) * 100).toFixed(1)}%`,
);

if (failed) process.exit(1);
