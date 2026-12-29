#!/usr/bin/env node
/**
 * G5 cache/slow-point probe on an isolated large repository fixture.
 * No real merge/push/publish: every run uses a temporary clone and a
 * `merge --check-only` gate check.
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROPE_REPO = resolve(HERE, "..", "..");
const DEFAULT_SUPER_REPO = process.env.ROPE_SUPER_REPO ?? "";
const PINNED_SUPER = "5ca06476f00c5d10c3062bcceb2a8906117fdf66";

function parse(argv) {
  const opts = {
    ropeRepo: DEFAULT_ROPE_REPO,
    superRepo: DEFAULT_SUPER_REPO,
    out: join(HERE, "results", "g5-probe.json"),
    rounds: 3,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === "--rope-repo") opts.ropeRepo = resolve(val), i += 1;
    else if (key === "--super-repo") opts.superRepo = resolve(val), i += 1;
    else if (key === "--out") opts.out = resolve(val), i += 1;
    else if (key === "--rounds") opts.rounds = Number(val), i += 1;
    else throw new Error(`unknown option ${key}`);
  }
  return opts;
}

function run(cmd, args, { cwd, env, timeout = 180000, shell = false } = {}) {
  const start = performance.now();
  const r = spawnSync(cmd, args, {
    cwd,
    env,
    timeout,
    shell,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    ms: Number((performance.now() - start).toFixed(3)),
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    output: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    error: r.error ? String(r.error.message) : null,
  };
}

function git(cwd, args, env) {
  const r = run("git", args, { cwd, env, timeout: 60000 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.output.slice(0, 400)}`);
  return r.stdout.trim();
}

function baseEnv(root, extra = {}) {
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  return {
    ...process.env,
    HOME: home,
    TMPDIR: tmp,
    PYTHONDONTWRITEBYTECODE: "1",
    NO_COLOR: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    ...extra,
  };
}

function makeLargeFixture(opts, root, label, { checkCommand, externalCheck = false } = {}) {
  const env = baseEnv(root);
  const coord = join(root, "coord");
  const candidate = join(root, "candidate");
  mkdirSync(coord, { recursive: true });
  const archivePath = join(root, "snapshot.tar");
  const raw = spawnSync("git", ["-C", opts.superRepo, "archive", "--format=tar", PINNED_SUPER], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (raw.status !== 0) throw new Error(`archive failed: ${String(raw.stderr ?? "").slice(0, 300)}`);
  writeFileSync(archivePath, raw.stdout);
  const untar = run("tar", ["-xf", archivePath, "-C", coord], { env, timeout: 60000 });
  if (untar.status !== 0) throw new Error(`untar failed: ${untar.output.slice(0, 300)}`);
  rmSync(archivePath, { force: true });
  const issuesDir = join(coord, ".rope", "issues");
  if (existsSync(issuesDir)) {
    for (const entry of readdirSync(issuesDir, { withFileTypes: true })) {
      const full = join(issuesDir, entry.name);
      if (!entry.isDirectory()) continue;
      for (const file of readdirSync(full)) {
        if (file === "manifest.json" || file === "dispatch.json" || file.startsWith("verdict-") || file === "check-cache.json") {
          rmSync(join(full, file), { force: true });
        }
      }
    }
  }
  const check = checkCommand ?? 'python3 scripts/check_docs.py --home . && python3 -m unittest discover -s tests';
  const config = {
    check,
    checkScripts: ["scripts/check_docs.py"],
    seats: { executor: 1, verifier: 1 },
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "test-host", model: "provider/executor", thinking: "medium" },
      executorText: { host: "text-host", model: "provider/text", thinking: "medium" },
      orchestrator: { host: "test-host", model: "provider/orchestrator", thinking: "medium" },
      verifier: [{ host: "verify-a", model: "provider/verifier", thinking: "medium" }],
    },
    dispatch: {
      command: "test-dispatch --worktree",
      agent: "test-agent",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --handle <id>",
      resumeCommand: "test-resume --stopped",
      verifyReceiptCommand: "node .rope/host-verify.mjs <dispatch_id> <task_id> <handle>",
    },
    delivery: {
      mainBranch: "main",
      remote: "origin",
      docPaths: ["docs/"],
      versionCommand: "node scripts/version.mjs",
      publishCommand: "node scripts/publish.mjs",
      tagPrefix: "v",
    },
  };
  writeFileSync(join(coord, ".rope", "config.json"), JSON.stringify(config, null, 2));
  writeFileSync(join(coord, "scripts", "version.mjs"), "console.log('1.2.3');\n");
  writeFileSync(join(coord, "scripts", "publish.mjs"), "process.exit(0);\n");
  if (externalCheck) {
    writeFileSync(
      join(coord, "scripts", "bench-external.mjs"),
      'import { readFileSync } from "node:fs";\nprocess.exit(readFileSync(process.env.BENCH_EXTERNAL_INPUT, "utf8").trim() === "ok" ? 0 : 1);\n'
    );
  }
  writeFileSync(join(coord, "src", "impl.js"), "export const value = 1;\n");
  writeFileSync(
    join(coord, ".rope", "host-record.json"),
    JSON.stringify(
      {
        ok: true,
        result: {
          dispatch: {
            id: "ctx-ver-1",
            taskId: "task-ver-1",
            assigneeHandle: "ver-1",
            status: "completed",
            failureCount: 0,
            lastFailure: null,
            terminationReason: null,
          },
          worker: {
            dispatchId: "ctx-ver-1",
            state: "succeeded",
            stage: "settled",
            agentTerminalHandle: "ver-1",
            startOptions: {
              launch: {
                requested: { agent: "verify-a", model: "provider/verifier", effort: "medium" },
                effective: { agent: "verify-a", model: "provider/verifier", effort: "medium" },
              },
            },
          },
          projection: { stage: { worker: "succeeded", dispatch: "completed" }, outcome: "succeeded" },
        },
      },
      null,
      2
    )
  );
  writeFileSync(
    join(coord, ".rope", "host-verify.mjs"),
    'import { readFileSync } from "node:fs";\nprocess.stdout.write(readFileSync(new URL("./host-record.json", import.meta.url), "utf8"));\n'
  );
  git(coord, ["init", "-q", "-b", "main"], env);
  git(coord, ["add", "."], env);
  run(
    "git",
    ["-c", "user.name=rope-bench", "-c", "user.email=rope-bench@local", "commit", "-q", "-m", "base"],
    { cwd: coord, env: { ...env, GIT_AUTHOR_DATE: "2026-12-29T12:20:34Z", GIT_COMMITTER_DATE: "2026-12-29T12:20:34Z" } }
  );
  const issueDir = join(coord, ".rope", "issues", "s2-approval-recovery");
  mkdirSync(issueDir, { recursive: true });
  const blob = git(coord, ["hash-object", "docs/HANDOFF.md"], env);
  writeFileSync(
    join(issueDir, "manifest.json"),
    JSON.stringify(
      {
        issue: "s2-approval-recovery",
        criteria: [{ path: "docs/HANDOFF.md", blob }],
        acceptance: ["delivery gate passes"],
        budget: { maxRounds: 2 },
      },
      null,
      2
    )
  );
  const manifestSha = String(
    spawnSync("shasum", ["-a", "256", join(issueDir, "manifest.json")], { encoding: "utf8" }).stdout.split(" ")[0]
  );
  git(coord, ["worktree", "add", "-q", "-b", "feature", candidate, "main"], env);
  writeFileSync(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  git(candidate, ["add", "src/impl.js"], env);
  run(
    "git",
    ["-c", "user.name=rope-bench", "-c", "user.email=rope-bench@local", "commit", "-q", "-m", "candidate"],
    { cwd: candidate, env: { ...env, GIT_AUTHOR_DATE: "2026-12-29T12:20:34Z", GIT_COMMITTER_DATE: "2026-12-29T12:20:34Z" } }
  );
  const candidateSha = git(candidate, ["rev-parse", "HEAD"], env);
  writeFileSync(
    join(issueDir, `verdict-${candidateSha}.md`),
    ["Candidate-SHA: " + candidateSha, "Manifest-SHA256: " + manifestSha, "Verifier-Handle: ver-1", "VERDICT: PASS", ""].join("\n")
  );
  const verdictBytes = readFileSync(join(issueDir, `verdict-${candidateSha}.md`));
  const verdictSha = String(
    spawnSync("shasum", ["-a", "256", join(issueDir, `verdict-${candidateSha}.md`)], { encoding: "utf8" }).stdout.split(" ")[0]
  );
  writeFileSync(
    join(issueDir, "dispatch.json"),
    JSON.stringify(
      {
        issue: "s2-approval-recovery",
        candidateSha,
        manifestSha256: manifestSha,
        handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
        verifierReceipt: {
          dispatchId: "ctx-ver-1",
          taskId: "task-ver-1",
          handle: "ver-1",
          host: "verify-a",
          agent: "verify-a",
          model: "provider/verifier",
          effort: "medium",
        },
        model: "test-model",
        seats: { executor: 1, verifier: 1 },
        segment: "final verification",
        verdictSha256: verdictSha,
      },
      null,
      2
    )
  );
  return {
    root,
    env,
    coord,
    candidate,
    issueDir,
    candidateSha,
    label,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function runCheckOnly(tool, fixture, { detached = false, extraEnv = {} } = {}) {
  const args = [
    tool,
    "merge",
    "--check-only",
    "--coordinator", fixture.coord,
    "--issue", "s2-approval-recovery",
  ];
  if (detached) args.push("--candidate-sha", fixture.candidateSha);
  else args.push("--candidate", fixture.candidate);
  const r = run(process.execPath, args, {
    cwd: fixture.coord,
    env: { ...fixture.env, ...extraEnv },
    timeout: 120000,
  });
  const g5 = r.output
    .split(/\r?\n/)
    .filter((line) => /(?:PASS|FAIL) G5/.test(line))
    .join("\n");
  const hit = /cache\b.*reused/i.test(g5) || /project check PASS reused/.test(g5);
  return {
    ms: r.ms,
    status: r.status,
    g5,
    cacheHit: hit,
    cachePresent: existsSync(join(fixture.issueDir, "check-cache.json")),
    outputHead: r.output.split(/\r?\n/).slice(0, 3).join(" | "),
  };
}

function measureCommand(cmd, args, opts, count = 3) {
  const values = [];
  for (let i = 0; i < count; i += 1) values.push(run(cmd, args, opts).ms);
  return values;
}

function addIgnoredBrief(fixture, content = "# brief\nversion 1\n") {
  writeFileSync(join(fixture.candidate, "AGENTS.override.md"), content);
  const exclude = join(fixture.coord, ".git", "info", "exclude");
  if (existsSync(exclude) && !readFileSync(exclude, "utf8").includes("AGENTS.override.md")) {
    appendFileSync(exclude, "\nAGENTS.override.md\n");
  }
}

function clearIgnore(fixture) {
  const exclude = join(fixture.coord, ".git", "info", "exclude");
  if (existsSync(exclude)) {
    writeFileSync(
      exclude,
      readFileSync(exclude, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "AGENTS.override.md")
        .join("\n")
    );
  }
}

function main() {
  const opts = parse(process.argv.slice(2));
  if (!opts.superRepo) throw new Error("--super-repo or ROPE_SUPER_REPO is required");
  const tool = join(opts.ropeRepo, "skills", "rope-go", "scripts", "delivery-gate.mjs");
  const report = {
    schema: 1,
    tool,
    ropeCommit: git(opts.ropeRepo, ["rev-parse", "HEAD"], process.env),
    superCommit: git(opts.superRepo, ["rev-parse", "HEAD"], process.env),
    pinnedSuper: PINNED_SUPER,
    system: { platform: process.platform, arch: process.arch, node: process.version, loadAvg: loadavg() },
    trials: {},
    decomposition: {},
    safety: {},
  };

  // Trial A: normal prepare-brief worktree: ignored AGENTS.override.md => cache never provable.
  {
    const root = mkdtempSync(join(tmpdir(), "rope-g5-ignored-"));
    const fixture = makeLargeFixture(opts, root, "ignored-brief");
    addIgnoredBrief(fixture);
    const runs = [];
    for (let i = 0; i < opts.rounds; i += 1) runs.push(runCheckOnly(tool, fixture));
    // Component timings in the same worktree.
    const env = fixture.env;
    const gitStatus = measureCommand("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: fixture.candidate, env }, 3);
    const gitIgnored = measureCommand("git", ["ls-files", "--others", "--ignored", "--exclude-standard"], { cwd: fixture.candidate, env }, 3);
    const check = measureCommand("/bin/sh", ["-c", "python3 scripts/check_docs.py --home . && python3 -m unittest discover -s tests"], { cwd: fixture.candidate, env }, 3);
    const nodeStartup = measureCommand(process.execPath, ["-e", ""], { cwd: fixture.candidate, env }, 3);
    report.trials.ignoredBrief = {
      fixtureFileCount: Number(git(fixture.coord, ["ls-files"], env).split(/\r?\n/).filter(Boolean).length),
      runs,
      componentsMs: {
        gitStatus,
        gitIgnored,
        projectCheck: check,
        nodeStartup,
      },
      ignoreListedByGit: git(fixture.candidate, ["ls-files", "--others", "--ignored", "--exclude-standard"], env),
    };
    fixture.cleanup();
  }

  // Trial B: clean candidate worktree (no ignored file) => cache saves and hits.
  {
    const root = mkdtempSync(join(tmpdir(), "rope-g5-clean-"));
    const fixture = makeLargeFixture(opts, root, "clean-candidate");
    const runs = [];
    for (let i = 0; i < opts.rounds; i += 1) runs.push(runCheckOnly(tool, fixture));
    report.trials.cleanCandidate = { runs };
    fixture.cleanup();
  }

  // Trial C: detached temporary worktree => cache saves and hits.
  {
    const root = mkdtempSync(join(tmpdir(), "rope-g5-detached-"));
    const fixture = makeLargeFixture(opts, root, "detached-worktree");
    const runs = [];
    for (let i = 0; i < opts.rounds; i += 1) runs.push(runCheckOnly(tool, fixture, { detached: true }));
    const env = fixture.env;
    const worktreeAdd = [];
    for (let i = 0; i < 3; i += 1) {
      const base = join(root, `wt-${i}`);
      rmSync(base, { recursive: true, force: true });
      const added = run("git", ["worktree", "add", "--detach", base, fixture.candidateSha], { cwd: fixture.coord, env });
      const cleanup = run("git", ["worktree", "remove", "--force", base], { cwd: fixture.coord, env });
      worktreeAdd.push({ addMs: added.ms, removeMs: cleanup.ms });
    }
    report.trials.detachedWorktree = { runs, worktreeAdd };
    fixture.cleanup();
  }

  // Safety matrix: cache reuse/invalidation under brief and ignored-input changes.
  {
    const root = mkdtempSync(join(tmpdir(), "rope-g5-safety-"));
    const fixture = makeLargeFixture(opts, root, "safety");
    const steps = [];
    const push = (name, result, extra = {}) => steps.push({ name, ...result, ...extra });
    // Clean baseline where brief is untracked but NOT ignored so worktree remains provable.
    writeFileSync(join(fixture.candidate, "AGENTS.override.md"), "# brief\nversion 1\n");
    push("baseline-cold", runCheckOnly(tool, fixture));
    push("baseline-warm-hit", runCheckOnly(tool, fixture));
    writeFileSync(join(fixture.candidate, "AGENTS.override.md"), "# brief\nversion 2 changed content\n");
    push("brief-content-changed", runCheckOnly(tool, fixture));
    const contentAfterChange = readFileSync(join(fixture.candidate, "AGENTS.override.md"), "utf8");
    rmSync(join(fixture.candidate, "AGENTS.override.md"));
    const targetFile = join(fixture.root, "brief-target.md");
    writeFileSync(targetFile, contentAfterChange);
    symlinkSync(targetFile, join(fixture.candidate, "AGENTS.override.md"));
    push("brief-file-to-symlink-same-content", runCheckOnly(tool, fixture), {
      briefTypeAfter: lstatSync(join(fixture.candidate, "AGENTS.override.md")).isSymbolicLink() ? "symlink" : "other",
    });
    writeFileSync(targetFile, "# brief\nversion 3 target changed\n");
    push("brief-symlink-target-content-changed", runCheckOnly(tool, fixture));
    rmSync(join(fixture.candidate, "AGENTS.override.md"));
    push("brief-removed", runCheckOnly(tool, fixture));
    mkdirSync(join(fixture.candidate, "AGENTS.override.md"));
    push("brief-replaced-by-directory", runCheckOnly(tool, fixture));
    rmSync(join(fixture.candidate, "AGENTS.override.md"), { recursive: true, force: true });
    writeFileSync(join(fixture.candidate, "other-ignored.tmp"), "ignored input\n");
    appendFileSync(join(fixture.coord, ".git", "info", "exclude"), "\nother-ignored.tmp\n");
    push("other-ignored-file-added", runCheckOnly(tool, fixture));
    push("other-ignored-file-second-run", runCheckOnly(tool, fixture));
    rmSync(join(fixture.candidate, "other-ignored.tmp"));
    push("other-ignored-file-removed", runCheckOnly(tool, fixture));
    // Brief ignored after exclude addition (normal prepare-brief state).
    writeFileSync(join(fixture.candidate, "AGENTS.override.md"), "# brief\nversion 4\n");
    appendFileSync(join(fixture.coord, ".git", "info", "exclude"), "\nAGENTS.override.md\n");
    push("brief-ignored-normal-state", runCheckOnly(tool, fixture));
    push("brief-ignored-normal-state-second", runCheckOnly(tool, fixture));
    report.safety.briefMutation = steps;
    fixture.cleanup();
  }

  // External check input and environment safety probe.
  {
    const root = mkdtempSync(join(tmpdir(), "rope-g5-external-"));
    const external = join(root, "external-input.txt");
    writeFileSync(external, "ok\n");
    const fixture = makeLargeFixture(opts, root, "external", {
      checkCommand: "node scripts/bench-external.mjs",
      externalCheck: true,
    });
    const env = { ...fixture.env, BENCH_EXTERNAL_INPUT: external };
    const runs = [];
    const pushRun = (name) => {
      const r = run(
        process.execPath,
        [tool, "merge", "--check-only", "--coordinator", fixture.coord, "--candidate", fixture.candidate, "--issue", "s2-approval-recovery"],
        { cwd: fixture.coord, env: { ...fixture.env, ...env }, timeout: 120000 }
      );
      const g5 = r.output.split(/\r?\n/).filter((line) => /(?:PASS|FAIL) G5/.test(line)).join("\n");
      runs.push({ name, ms: r.ms, status: r.status, g5, cacheHit: /reused/.test(g5), outputTail: r.output.slice(-1000) });
    };
    pushRun("external-input-ok-cold");
    pushRun("external-input-ok-warm");
    writeFileSync(external, "bad\n");
    pushRun("external-input-changed-to-bad-cache-check");
    // Environment change is included in the fingerprint and must miss.
    pushRun("network/env-var-change");
    env.BENCH_DUMMY = "changed"; // not used by check, still part of environment fingerprint
    pushRun("env-var-changed");
    report.safety.externalInputAndEnv = {
      steps: runs,
      note: "Config check reads an external file; fingerprint only hashes repository/env/toolchain state.",
    };
    fixture.cleanup();
  }

  report.decomposition = {
    note: "Component timings are standalone subprocess measurements on the same fixture; total gate includes Node startup and all gate checks.",
  };
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({
    trials: Object.fromEntries(
      Object.entries(report.trials).map(([k, v]) => [k, (v.runs ?? []).map((r) => ({ ms: r.ms, hit: r.cacheHit, status: r.status, g5: r.g5 }))])
    ),
    safety: report.safety,
  }, null, 2));
}

main();
