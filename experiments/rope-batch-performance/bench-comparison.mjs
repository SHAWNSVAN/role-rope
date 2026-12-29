#!/usr/bin/env node
import {
  spawnSync,
  execFileSync,
} from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  performance,
} from "node:perf_hooks";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROPE_REPO = resolve(HERE, "..", "..");
const DEFAULT_SUPER_REPO = process.env.ROPE_SUPER_REPO ?? "";
const PINNED_ROPE = "6a6fbddf782d9ed247f1e165d8630a7f8aab9602";
const PINNED_SUPER = "5ca06476f00c5d10c3062bcceb2a8906117fdf66";
const FIXED_DATE = "2026-12-29T12:20:34Z";
const BASE_TMPROOT = tmpdir();

function parseArgs(argv) {
  const opts = {
    ropeRepo: DEFAULT_ROPE_REPO,
    superRepo: DEFAULT_SUPER_REPO,
    superCodeCommit: PINNED_SUPER,
    roleDataRepo: null,
    fixturesDir: join(HERE, "fixtures"),
    evidenceMap: join(HERE, "fixtures", "evidence-map.json"),
    subset: "full",
    trace: join(HERE, "trace.json"),
    out: null,
    rounds: 1,
    mode: "cold",
    label: "run",
    roundOffset: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--rope-repo") opts.ropeRepo = resolve(argv[++i]);
    else if (token === "--super-repo") opts.superRepo = resolve(argv[++i]);
    else if (token === "--super-code-commit") opts.superCodeCommit = argv[++i];
    else if (token === "--role-data-repo") opts.roleDataRepo = resolve(argv[++i]);
    else if (token === "--fixtures-dir") opts.fixturesDir = resolve(argv[++i]);
    else if (token === "--evidence-map") opts.evidenceMap = resolve(argv[++i]);
    else if (token === "--subset") opts.subset = argv[++i];
    else if (token === "--trace") opts.trace = resolve(argv[++i]);
    else if (token === "--out") opts.out = resolve(argv[++i]);
    else if (token === "--rounds") opts.rounds = Number(argv[++i]);
    else if (token === "--mode") opts.mode = argv[++i];
    else if (token === "--label") opts.label = argv[++i];
    else if (token === "--round-offset") opts.roundOffset = Number(argv[++i]);
    else throw new Error(`unknown option: ${token}`);
  }
  if (!opts.superRepo) throw new Error("--super-repo or ROPE_SUPER_REPO is required");
  if (!opts.roleDataRepo) {
    const nested = join(opts.superRepo, "role-rope");
    opts.roleDataRepo = existsSync(join(nested, ".rope", "issues")) ? nested : opts.superRepo;
  }
  if (!["full", "production", "verified"].includes(opts.subset)) {
    throw new Error(`unknown subset: ${opts.subset}`);
  }
  return opts;
}

function run(cmd, args, { cwd, env, timeout = 180000, input, shell = false } = {}) {
  const start = performance.now();
  const result = spawnSync(cmd, args, {
    cwd,
    env,
    timeout,
    input,
    shell,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const ms = performance.now() - start;
  const status = result.status;
  const signal = result.signal;
  const error = result.error ? String(result.error.message) : null;
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return {
    ms,
    status,
    signal,
    error,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output,
  };
}

function git(cwd, args, env = process.env) {
  const r = run("git", args, { cwd, env, timeout: 60000 });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.output.slice(0, 500)}`);
  }
  return r.stdout.trim();
}

function baseEnv(sandbox, extra = {}) {
  const home = join(sandbox, "home");
  const tmp = join(sandbox, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const env = {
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
  return env;
}

function copyRepo(source, dest, commit, env) {
  mkdirSync(dest, { recursive: true });
  const clone = run("git", ["clone", "--no-hardlinks", "--quiet", source, dest], {
    env,
    timeout: 120000,
  });
  if (clone.status !== 0) throw new Error(`clone ${source} failed: ${clone.output}`);
  git(dest, ["checkout", "--quiet", "-B", "main", commit], env);
  return dest;
}

function overlayCommit(target, archiveRepo, paths, sandbox, label, env, commit = "HEAD") {
  const archiveFile = join(sandbox, `${label}.tar`);
  const archive = run(
    "git",
    ["-C", archiveRepo, "archive", "--format=tar", "-o", archiveFile, commit, "--", ...paths],
    { env, timeout: 60000 }
  );
  if (archive.status !== 0) throw new Error(`archive ${archiveRepo}: ${archive.output}`);
  const extract = run("tar", ["-xf", archiveFile, "-C", target], { env, timeout: 60000 });
  if (extract.status !== 0) throw new Error(`extract ${label}: ${extract.output}`);
  rmSync(archiveFile, { force: true });
  // Commit only code overlay changes so status is attributable to fixtures, not harness copying.
  const status = git(target, ["status", "--porcelain"], env);
  if (status) {
    git(target, ["add", "-A"], env);
    const commit = run(
      "git",
      [
        "-c", "user.name=rope-bench",
        "-c", "user.email=rope-bench@local",
        "commit", "--quiet", "-m", `bench overlay ${label}`,
      ],
      {
        cwd: target,
        env: {
          ...env,
          GIT_AUTHOR_DATE: FIXED_DATE,
          GIT_COMMITTER_DATE: FIXED_DATE,
        },
        timeout: 60000,
      }
    );
    if (commit.status !== 0) throw new Error(`commit ${label}: ${commit.output}`);
  }
  return git(target, ["rev-parse", "HEAD"], env);
}

function writeFixtureHome(sandbox) {
  const home = join(sandbox, "home");
  const agent = join(home, ".pi", "agent");
  const agents = join(home, ".agents");
  mkdirSync(agent, { recursive: true });
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agent, "AGENTS.md"), "# Fixture HOME agent\n\nKeep fixture docs small.\n");
  writeFileSync(join(agents, "AGENTS.md"), "# Fixture HOME agents\n\nKeep fixture docs small.\n");
}

function prepareSandbox(opts, roundIndex, sandbox) {
  const env = baseEnv(sandbox);
  process.env.TMPDIR = env.TMPDIR;
  writeFixtureHome(sandbox);
  const superDir = join(sandbox, "super");
  const roleDir = join(sandbox, "role");
  mkdirSync(sandbox, { recursive: true });
  copyRepo(opts.superRepo, superDir, PINNED_SUPER, env);
  copyRepo(opts.ropeRepo, roleDir, PINNED_ROPE, env);
  const superHead = overlayCommit(superDir, opts.superRepo, ["src", "scripts"], sandbox, "super", env, opts.superCodeCommit);
  const roleHead = overlayCommit(roleDir, opts.ropeRepo, ["bin", "skills", "experiments"], sandbox, "role", env);

  // Fixed role-data snapshot and frozen evidence files; never read mutable live issue data during a run.
  const roleDataIssues = join(opts.fixturesDir, "role-data", "issues");
  if (!existsSync(roleDataIssues)) throw new Error(`missing frozen role-data issues: ${roleDataIssues}`);
  cpSync(roleDataIssues, join(roleDir, ".rope", "issues"), { recursive: true, force: true });
  const evidenceManifest = JSON.parse(readFileSync(opts.evidenceMap, "utf8"));
  const evidenceDir = join(sandbox, "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  const copied = new Map();
  const evidenceBySeq = {};
  for (const [seq, entry] of Object.entries(evidenceManifest.evidenceBySeq ?? {})) {
    const source = join(opts.fixturesDir, entry.path);
    if (!existsSync(source)) throw new Error(`missing frozen evidence fixture: ${source}`);
    if (!copied.has(entry.path)) {
      const target = join(evidenceDir, basename(entry.path));
      cpSync(source, target);
      copied.set(entry.path, target);
    }
    evidenceBySeq[seq] = { sandboxPath: copied.get(entry.path), sha256: entry.sha256, bytes: entry.bytes };
  }

  const worktree = join(sandbox, "worktree");
  git(superDir, ["worktree", "add", "--detach", worktree, "HEAD"], env);
  const installSource = join(sandbox, "install-source");
  cpSync(superDir, installSource, {
    recursive: true,
    filter: (src) => !src.includes(`${join("super", ".git")}`) && !src.includes(`${join("super", ".rope", "issues")}`),
  });
  const roleFixture = join(sandbox, "role-fixture");
  cpSync(roleDir, roleFixture, {
    recursive: true,
    filter: (src) => !src.includes(`${join("role", ".git")}`),
  });
  const skillsTarget = join(sandbox, "skills-target");
  mkdirSync(skillsTarget, { recursive: true });
  mkdirSync(join(sandbox, "notgit"), { recursive: true });
  writeFileSync(join(sandbox, "notgit", "AGENTS.md"), "# not a git worktree\n");
  const fallbackIssue = join(superDir, ".rope", "issues", "_bench-replay-issue", "task.md");
  mkdirSync(dirname(fallbackIssue), { recursive: true });
  writeFileSync(
    fallbackIssue,
    "# Bench replay issue\n\n" +
      "Implement the requested behavior with checked inputs, clear state transitions and observable evidence.\n".repeat(12)
  );
  return {
    sandbox,
    env,
    superDir,
    roleDir,
    superHead,
    roleHead,
    worktree,
    installSource,
    roleFixture,
    skillsTarget,
    fallbackIssue,
    evidenceManifest,
    evidenceBySeq,
    lib: null,
    libUrl: null,
    roleIssues: existsSync(join(roleDir, ".rope", "issues"))
      ? readdirSync(join(roleDir, ".rope", "issues"))
      : [],
    superIssues: existsSync(join(superDir, ".rope", "issues"))
      ? readdirSync(join(superDir, ".rope", "issues"))
      : [],
  };
}

function joinsafe(root, ...parts) {
  return join(root, ...parts);
}

function rmSafe(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // best effort in temp space
  }
}

async function loadLib(ctx) {
  if (ctx.lib) return ctx.lib;
  const libPath = join(ctx.roleDir, "experiments", "s2-approval-recovery", "lib.mjs");
  ctx.libUrl = pathToFileURL(libPath).href;
  ctx.lib = await import(ctx.libUrl);
  return ctx.lib;
}

async function makeGateFixture(ctx, lib, variant) {
  const fixture = await lib.makeFixture({ addRemote: true });
  const { writeVerdictAndDispatch, writeApproval } = lib;
  if (variant === "ready") {
    await writeVerdictAndDispatch(fixture, fixture.candidateSha);
  } else if (variant === "merge_ok") {
    await writeVerdictAndDispatch(fixture, fixture.candidateSha);
    await writeApproval(fixture, "approval-merge.json", {
      action: "merge",
      sha: fixture.candidateSha,
    });
  } else if (variant === "prepare_ok") {
    writeFileSync(
      join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`),
      "VERDICT: PASS\nAll acceptance checks passed.\n"
    );
    writeFileSync(
      join(fixture.root, "evidence.json"),
      JSON.stringify(
        {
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
          seats: { executor: 1, verifier: 1 },
          model: "test-model",
          segment: "slice-1",
        },
        null,
        2
      )
    );
  } else if (variant === "push_ok") {
    await writeVerdictAndDispatch(fixture, fixture.candidateSha);
    const mergeApproval = await writeApproval(fixture, "approval-merge.json", {
      action: "merge",
      sha: fixture.candidateSha,
    });
    const gateSleep = runGate(ctx, lib, [
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", "s2-approval-recovery",
      "--approval", mergeApproval,
    ]);
    if (gateSleep.status !== 0) throw new Error(`push fixture merge setup failed: ${gateSleep.output.slice(0, 300)}`);
    await writeApproval(fixture, "approval-push.json", {
      action: "push",
      sha: fixture.candidateSha,
    });
  }
  return fixture;
}

function runGate(ctx, lib, args, cwd = ctx.roleDir, envExtra = {}) {
  return run(process.execPath, [join(ctx.roleDir, "skills", "rope-go", "scripts", "delivery-gate.mjs"), ...args], {
    cwd,
    env: { ...ctx.env, ...envExtra },
    timeout: 120000,
  });
}

function chooseIssue(slug, available, fallback) {
  if (slug && available.includes(slug)) return { slug, real: true };
  if (available.includes(fallback)) return { slug: fallback, real: false };
  return { slug: available[0] ?? fallback, real: false };
}

async function runStep(ctx, step) {
  const { entry, case: c } = step;
  const setupStart = performance.now();
  let cleanup = null;
  let outcome = null;
  let substituted = false;
  const env = ctx.env;
  const node = process.execPath;
  const finish = (result, extra = {}) => ({
    result,
    setupMs: extra.setupMs ?? 0,
    cleanupMs: extra.cleanupMs ?? 0,
    substituted: extra.substituted ?? substituted,
  });

  if (entry === "check_docs") {
    const script = join(ctx.superDir, "scripts", "check_docs.py");
    let args = [];
    if (c.kind === "help") args = ["--help"];
    else if (c.kind === "home_dot") args = ["--home", "."];
    else if (c.kind === "home_path") args = ["--home", join(ctx.sandbox, "home")];
    const r = run("python3", [script, ...args], { cwd: ctx.superDir, env });
    return finish(r, { setupMs: performance.now() - setupStart });
  }

  if (entry === "prepare-brief-super" || entry === "prepare-brief-rope") {
    const script =
      entry === "prepare-brief-super"
        ? join(ctx.superDir, "src", "prepare-worktree-brief.mjs")
        : join(ctx.roleDir, "skills", "rope-init", "scripts", "prepare-worktree-brief.mjs");
    const cwd = entry === "prepare-brief-super" ? ctx.superDir : ctx.roleDir;
    if (c.kind === "usage") {
      const r = run(node, [script, "--help"], { cwd, env, timeout: 30000 });
      return finish(r, { setupMs: performance.now() - setupStart });
    }
    let issueArg = c.issue;
    const forceFailure = c.failKind === "missing_issue" || c.failKind === "args_or_shell";
    const frozen = entry === "prepare-brief-super" ? ctx.evidenceBySeq[String(step.seq)] : null;
    if (forceFailure) {
      issueArg = ".rope/issues/_bench-replay-missing/task.md";
    } else if (frozen) {
      issueArg = frozen.sandboxPath;
    } else if (issueArg && existsSync(join(ctx.superDir, issueArg))) {
      // real relative issue package from pinned snapshot
    } else if (issueArg && existsSync(join(ctx.roleDir, issueArg))) {
      issueArg = join(ctx.roleDir, issueArg);
    } else if (entry === "prepare-brief-super" && c.failKind !== "not_git") {
      issueArg = ".rope/issues/_bench-replay-issue/task.md";
      substituted = true;
    } else if (entry === "prepare-brief-super") {
      issueArg = ".rope/issues/_bench-replay-missing/task.md";
    } else {
      issueArg = fallbackIssueForRole(ctx);
    }
    let worktree = ctx.worktree;
    if (c.failKind === "not_git") {
      worktree = join(ctx.sandbox, "notgit");
    } else if (c.failKind === "tracked_override") {
      worktree = ensureTrackedOverrideWorktree(ctx, performance.now());
    }
    if (c.kind === "merge_evidence") {
      const slug = "bench-merge-evidence";
      mkdirSync(join(ctx.superDir, ".rope", "issues", slug), { recursive: true });
      writeFileSync(join(ctx.superDir, ".rope", "issues", slug, "task.md"), issueTextFor(ctx));
      const args = [
        worktree,
        "verifier",
        `.rope/issues/${slug}/task.md`,
        "replay-base",
        "--merge-evidence",
        ctx.superDir,
        slug,
        "0123456789abcdef0123456789abcdef01234567",
      ];
      const r = run(node, [script, ...args], { cwd, env, timeout: 30000 });
      return finish(r, { setupMs: performance.now() - setupStart, substituted: true });
    }
    if (c.kind === "external") {
      const args = [
        worktree,
        c.role ?? "verifier",
        ".rope/issues/_bench-replay-issue/task.md",
        "--tool", join(ctx.roleDir, "skills", "rope-go", "scripts", "delivery-gate.mjs"),
        "--repo", ctx.superDir,
        "--config", join(ctx.superDir, ".rope", "config.json"),
        "--evidence-root", ctx.superDir,
        "--issue", "_bench-replay-issue",
        "--candidate-sha", "0123456789abcdef0123456789abcdef01234567",
      ];
      const r = run(node, [script, ...args], { cwd, env, timeout: 30000 });
      return finish(r, { setupMs: performance.now() - setupStart, substituted: true });
    }
    const args = [worktree, c.role ?? "executor", issueArg];
    if (c.base) args.push(c.base);
    const r = run(node, [script, ...args], { cwd, env, timeout: 30000 });
    return finish(r, { setupMs: performance.now() - setupStart });
  }

  if (entry === "delivery-gate") {
    const script = join(ctx.roleDir, "skills", "rope-go", "scripts", "delivery-gate.mjs");
    const scenario = c.scenario ?? "args_fail";
    if (scenario === "args_fail") {
      const args = c.kind === "invalid" ? ["--help"] : [c.kind, "--help"];
      const r = run(node, [script, ...args], { cwd: ctx.roleDir, env, timeout: 30000 });
      return finish(r, { setupMs: performance.now() - setupStart });
    }
    if (scenario.startsWith("dry_")) {
      if (scenario === "dry_ok") {
        const lib = await loadLib(ctx);
        const f = await makeGateFixture(ctx, lib, "base");
        cleanup = f.cleanup;
        const setupMs = performance.now() - setupStart;
        const r = runGate(ctx, lib, ["dry-run", "--repo", f.coordinator]);
        const cleanStart = performance.now();
        try { cleanup(); } catch {} cleanup = null;
        return finish(r, { setupMs, cleanupMs: performance.now() - cleanStart });
      }
      const r = run(node, [script, "dry-run", "--repo", ctx.roleDir], {
        cwd: ctx.roleDir,
        env,
        timeout: 30000,
      });
      return finish(r, { setupMs: performance.now() - setupStart });
    }
    const lib = await loadLib(ctx);
    let variant = "base";
    let args;
    if (scenario === "merge_ok") {
      variant = "merge_ok";
      // args filled after fixture creation
    } else if (scenario === "prepare_ok") variant = "prepare_ok";
    else if (scenario === "push_ok") variant = "push_ok";
    else if (scenario === "merge_ok_check") variant = "ready";
    let f = await makeGateFixture(ctx, lib, variant);
    cleanup = f.cleanup;
    const setupMs = performance.now() - setupStart;
    if (c.kind === "merge" && c.checkOnly) {
      args = [
        "merge", "--check-only",
        "--coordinator", f.coordinator,
        "--candidate", f.candidate,
        "--issue", "s2-approval-recovery",
      ];
    } else if (scenario === "merge_ok") {
      args = [
        "merge",
        "--coordinator", f.coordinator,
        "--candidate", f.candidate,
        "--issue", "s2-approval-recovery",
        "--approval", join(f.issueDir, "approval-merge.json"),
      ];
    } else if (scenario === "prepare_ok") {
      args = [
        "prepare",
        "--coordinator", f.coordinator,
        "--issue", "s2-approval-recovery",
        "--candidate-sha", f.candidateSha,
        "--evidence", join(f.root, "evidence.json"),
      ];
    } else if (scenario === "push_ok") {
      args = [
        "push",
        "--coordinator", f.coordinator,
        "--issue", "s2-approval-recovery",
        "--approval", join(f.issueDir, "approval-push.json"),
      ];
    } else if (c.kind === "prepare") {
      args = [
        "prepare",
        "--coordinator", f.coordinator,
        "--issue", "s2-approval-recovery",
      ];
    } else if (c.kind === "push") {
      args = [
        "push",
        "--coordinator", f.coordinator,
        "--issue", "s2-approval-recovery",
      ];
    } else if (c.kind === "closeout") {
      args = ["closeout", "--repo", f.coordinator, "--issue", "s2-approval-recovery"];
    } else {
      args = [
        "merge",
        "--coordinator", f.coordinator,
        "--candidate", f.candidate,
        "--issue", "s2-approval-recovery",
      ];
    }
    const r = runGate(ctx, lib, args);
    const cleanStart = performance.now();
    try { cleanup(); } catch {} cleanup = null;
    return finish(r, { setupMs, cleanupMs: performance.now() - cleanStart });
  }

  if (entry === "e2-approval" || entry === "e3-recovery" || entry === "e4-child") {
    const map = {
      "e2-approval": "experiments/s2-approval-recovery/e2-approval.mjs",
      "e3-recovery": "experiments/s2-approval-recovery/e3-recovery.mjs",
      "e4-child": "experiments/s3-child-delivery/e4-child.mjs",
    };
    const r = run(node, [join(ctx.roleDir, map[entry])], {
      cwd: ctx.roleDir,
      env,
      timeout: 180000,
    });
    return finish(r, { setupMs: performance.now() - setupStart });
  }

  if (entry === "detect-harness") {
    const script = join(ctx.roleDir, "skills", "rope-init", "scripts", "detect-harness.mjs");
    const target = c.scale === "role" ? ctx.roleDir : ctx.superDir;
    const args = ["--repo", target];
    if ((c.flags ?? []).includes("--json")) args.push("--json");
    // Keep the real host environment for the read-only Orca CLI queries.
    const r = run(node, [script, ...args], {
      cwd: target,
      env: { ...process.env, TMPDIR: ctx.env.TMPDIR, NO_COLOR: "1" },
      timeout: 60000,
    });
    return finish(r, { setupMs: performance.now() - setupStart });
  }

  if (entry === "inventory" || entry === "dispatch-diagnostics") {
    const scriptName = entry === "inventory" ? "inventory.mjs" : "dispatch-diagnostics.mjs";
    const script = join(ctx.roleDir, "skills", "rope-go", "scripts", scriptName);
    if (c.kind === "help") {
      const r = run(node, [script, "--help"], { cwd: ctx.roleDir, env, timeout: 30000 });
      return finish(r, { setupMs: performance.now() - setupStart });
    }
    if (c.kind === "noargs") {
      const r = run(node, [script], { cwd: ctx.roleDir, env, timeout: 30000 });
      return finish(r, { setupMs: performance.now() - setupStart });
    }
    const target = c.scale === "super" ? ctx.superDir : ctx.roleDir;
    const available = c.scale === "super" ? ctx.superIssues : ctx.roleIssues;
    const fallback = available.find((item) => item.startsWith("issue-")) ?? available[0] ?? "issue-missing";
    const choice = chooseIssue(c.issueSlug ?? c.issue, available, fallback);
    const args = ["--repo", target];
    if (c.issueSlug || c.issue) {
      args.push("--issue", choice.slug);
      if (!choice.real) substituted = true;
      if ((c.flags ?? []).includes("--candidate-sha")) {
        args.push("--candidate-sha", git(target, ["rev-parse", "HEAD"], env));
      }
    }
    if ((c.flags ?? []).includes("--json") || !(c.flags ?? []).includes("--json")) args.push("--json");
    const r = run(node, [script, ...args], { cwd: target, env, timeout: 120000 });
    return finish(r, { setupMs: performance.now() - setupStart });
  }

  if (entry === "install-roles") {
    const script = join(ctx.roleDir, "skills", "rope-init", "scripts", "install-roles.mjs");
    if (c.kind === "help") {
      const r = run(node, [script, "--help"], { cwd: ctx.roleDir, env, timeout: 30000 });
      return finish(r, { setupMs: performance.now() - setupStart });
    }
    const target = join(ctx.sandbox, `install-target-${step.seq}`);
    cpSync(ctx.installSource, target, { recursive: true });
    git(target, ["init", "--quiet", "-b", "main"], env);
    git(target, ["add", "-A"], env);
    const ig = run("git", ["-c", "user.name=rope-bench", "-c", "user.email=rope-bench@local", "commit", "--quiet", "-m", "fixture"], {
      cwd: target,
      env: { ...env, GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE },
      timeout: 60000,
    });
    if (ig.status !== 0) throw new Error(`install fixture commit failed: ${ig.output.slice(0, 200)}`);
    const setupMs = performance.now() - setupStart;
    const r = run(node, [script, "--target", target], { cwd: ctx.sandbox, env, timeout: 60000 });
    const cleanStart = performance.now();
    rmSafe(target);
    return finish(r, { setupMs, cleanupMs: performance.now() - cleanStart });
  }

  if (entry === "bin/rope.js") {
    const script = join(ctx.roleDir, "bin", "rope.js");
    const args = c.kind === "help" ? ["--help"] : ["add", "--target", ctx.skillsTarget];
    const r = run(node, [script, ...args], { cwd: ctx.roleDir, env, timeout: 60000 });
    return finish(r, { setupMs: performance.now() - setupStart });
  }

  if (entry === "rope_inventory_batch") {
    const input = join(ctx.sandbox, "batch-input.json");
    const candidateSha = git(ctx.roleDir, ["rev-parse", "HEAD"], env);
    const items = [
      { id: "root-repo", repo: ctx.superDir },
      { id: "role-repo", repo: ctx.roleDir },
      { id: "role-issue", repo: ctx.roleDir, issue: ctx.roleIssues.find((item) => item.startsWith("issue-")) ?? ctx.roleIssues[0] ?? "issue-missing", candidateSha: git(ctx.roleDir, ["rev-parse", "HEAD"], env) },
      { id: "bad-item", repo: join(ctx.sandbox, "nonexistent-batch-bad-repo") },
    ];
    writeFileSync(input, JSON.stringify(items, null, 2));
    const script = join(ctx.superDir, "scripts", "rope_inventory_batch.py");
    const inventory = join(ctx.roleDir, "skills", "rope-go", "scripts", "inventory.mjs");
    const r = run("python3", [script, "--inventory", inventory, "--input", input], {
      cwd: ctx.superDir,
      env,
      timeout: 120000,
    });
    return finish(r, { setupMs: performance.now() - setupStart });
  }

  throw new Error(`unsupported entry ${entry}`);
}

function issueTextFor(ctx) {
  return "# Bench replay issue\n\nReplay task content for isolated fixture.\n";
}

function fallbackIssueForRole(ctx) {
  const file = join(ctx.roleDir, ".rope", "issues", "_bench-replay-issue", "task.md");
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file)) writeFileSync(file, issueTextFor(ctx));
  return ".rope/issues/_bench-replay-issue/task.md";
}

function ensureTrackedOverrideWorktree(ctx, started) {
  if (ctx.trackedWorktree) return ctx.trackedWorktree;
  const wt = join(ctx.sandbox, "tracked-worktree");
  git(ctx.superDir, ["worktree", "add", "-b", "bench-tracked", wt, "HEAD"], ctx.env);
  writeFileSync(join(wt, "AGENTS.override.md"), "# tracked override\n");
  git(wt, ["add", "AGENTS.override.md"], ctx.env);
  const c = run(
    "git",
    ["-c", "user.name=rope-bench", "-c", "user.email=rope-bench@local", "commit", "--quiet", "-m", "tracked override"],
    { cwd: wt, env: { ...ctx.env, GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE }, timeout: 60000 }
  );
  if (c.status !== 0) throw new Error(`tracked worktree setup failed: ${c.output}`);
  ctx.trackedWorktree = wt;
  return wt;
}

function classifyOutcome(step, result) {
  const status = result.status;
  if (step.outcome === "unknown" || step.outcome === "uncertain") return "unknown";
  if (status === 0) return "pass";
  return "fail";
}

async function runRound(opts, trace, roundNumber) {
  const sandbox = mkdtempSync(join(BASE_TMPROOT, "rope-bench-"));
  const loadStart = loadavg();
  const runStart = performance.now();
  let ctx;
  try {
    ctx = prepareSandbox(opts, roundNumber, sandbox);
    const sandboxSetupMs = performance.now() - runStart;
    const stepResults = [];
    let commandMsSum = 0;
    let setupMsSum = 0;
    let cleanupMsSum = 0;
    for (const step of trace.steps) {
      if (step.seq % 25 === 0 || step.seq === 1) {
        console.error(`  step ${step.seq}/${trace.steps.length} ${step.entry} elapsed=${Math.round(performance.now() - runStart)}ms`);
      }
      const stepStart = performance.now();
      const { result, substituted } = await runStep(ctx, step);
      const totalStepMs = performance.now() - stepStart;
      commandMsSum += result.ms;
      setupMsSum += 0;
      cleanupMsSum += 0;
      const replayOutcome = result.status === 0 ? "pass" : (result.status === null ? "unknown" : "fail");
      const matched =
        step.outcome === "pass" || step.outcome === "fail"
          ? step.outcome === replayOutcome
          : null;
      stepResults.push({
        seq: step.seq,
        entry: step.entry,
        origin: step.origin,
        histOutcome: step.outcome,
        replayOutcome,
        outcomeMatched: matched,
        substituted: Boolean(substituted),
        status: result.status,
        signal: result.signal,
        error: result.error,
        commandMs: Number(result.ms.toFixed(3)),
        overheadMs: Number(Math.max(0, totalStepMs - result.ms).toFixed(3)),
        stepMs: Number(totalStepMs.toFixed(3)),
        outputHead: result.output.slice(0, 1200),
      });
    }
    const batchWallMs = performance.now() - runStart;
    const loadEnd = loadavg();
    const byEntry = {};
    for (const step of stepResults) {
      const bucket = byEntry[step.entry] ?? {
        count: 0,
        commandMsSum: 0,
        overheadMsSum: 0,
        stepMsSum: 0,
        matched: 0,
        comparable: 0,
        substituted: 0,
        pass: 0,
        fail: 0,
        unknown: 0,
      };
      bucket.count += 1;
      bucket.commandMsSum += step.commandMs;
      bucket.overheadMsSum += step.overheadMs;
      bucket.stepMsSum += step.stepMs;
      if (step.outcomeMatched !== null) {
        bucket.comparable += 1;
        if (step.outcomeMatched) bucket.matched += 1;
      }
      bucket[step.replayOutcome] += 1;
      if (step.substituted) bucket.substituted += 1;
      byEntry[step.entry] = bucket;
    }
    const summary = {
      round: roundNumber,
      mode: opts.mode,
      label: opts.label,
      sandbox,
      startedAt: new Date().toISOString(),
      system: { loadAvgStart: loadStart, loadAvgEnd: loadEnd },
      environment: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        python: run("python3", ["--version"], { env: process.env }).stdout.trim(),
        git: run("git", ["--version"], { env: process.env }).stdout.trim(),
        orca: existsSync("/Applications/Orca.app/Contents/Resources/bin/orca")
          ? basename("/Applications/Orca.app/Contents/Resources/bin/orca")
          : null,
        hostRopeCommit: opts.ropeHead,
        hostSuperCommit: opts.superHead,
        superCodeCommit: opts.superCodeCommit,
        pinnedRopeCommit: PINNED_ROPE,
        pinnedSuperCommit: PINNED_SUPER,
        sandboxRopeCommit: ctx.roleHead,
        sandboxSuperCommit: ctx.superHead,
        subset: opts.subset,
        traceSha256: createHash("sha256").update(readFileSync(opts.trace)).digest("hex"),
        evidenceMapSha256: createHash("sha256").update(readFileSync(opts.evidenceMap)).digest("hex"),
        frozenEvidenceSteps: Object.keys(ctx.evidenceBySeq).length,
        frozenRoleDataFiles: Object.keys(ctx.evidenceManifest.roleData?.files ?? {}).length,
        envPerturbations: ["HOME=sandbox/home except detect-harness", "TMPDIR=sandbox/tmp", "GIT_CONFIG_GLOBAL=/dev/null", "PYTHONDONTWRITEBYTECODE=1", "NO_COLOR=1"],
      },
      counts: {
        steps: stepResults.length,
        pass: stepResults.filter((s) => s.replayOutcome === "pass").length,
        fail: stepResults.filter((s) => s.replayOutcome === "fail").length,
        unknown: stepResults.filter((s) => s.replayOutcome === "unknown").length,
        comparable: stepResults.filter((s) => s.outcomeMatched !== null).length,
        matched: stepResults.filter((s) => s.outcomeMatched === true).length,
        substituted: stepResults.filter((s) => s.substituted).length,
      },
      timingsMs: {
        batchWallMs: Number(batchWallMs.toFixed(3)),
        sandboxSetupMs: Number(sandboxSetupMs.toFixed(3)),
        commandMsSum: Number(commandMsSum.toFixed(3)),
        perStepOverheadMsSum: Number(stepResults.reduce((sum, s) => sum + s.overheadMs, 0).toFixed(3)),
      },
      byEntry,
      steps: stepResults,
    };
    return summary;
  } finally {
    rmSafe(sandbox);
  }
}

function selectSteps(opts, trace) {
  const manifest = JSON.parse(readFileSync(opts.evidenceMap, "utf8"));
  const frozen = manifest.evidenceBySeq ?? {};
  if (opts.subset === "full") return trace;
  if (opts.subset === "production") {
    return { ...trace, steps: trace.steps.filter((step) => step.origin === "production") };
  }
  const roleDataFiles = Object.keys(manifest.roleData?.files ?? {});
  const roleIssueSlugs = new Set(roleDataFiles.filter((p) => p.includes("/")).map((p) => p.split("/")[0]));
  const superTree = git(opts.superRepo, ["ls-tree", "--name-only", `${PINNED_SUPER}:.rope/issues`]);
  const superIssueSlugs = new Set(superTree.split(/\r?\n/).filter(Boolean));
  const steps = trace.steps.filter((step) => {
    const c = step.case ?? {};
    if (["e2-approval", "e3-recovery", "e4-child", "check_docs", "bin/rope.js", "install-roles", "rope_inventory_batch"].includes(step.entry)) return true;
    if (step.entry === "prepare-brief-super") {
      if (c.kind === "merge_evidence" || c.kind === "external") return false;
      if (frozen[String(step.seq)]) return true;
      if (c.kind === "usage") return true;
      return ["missing_issue", "args_or_shell", "not_git", "tracked_override"].includes(c.failKind);
    }
    if (step.entry === "prepare-brief-rope") return c.kind === "usage";
    if (step.entry === "inventory" || step.entry === "dispatch-diagnostics") {
      if (c.scale === "fixture") return false;
      const slug = c.issueSlug ?? c.issue;
      if (!slug) return true;
      return c.scale === "super" ? superIssueSlugs.has(slug) : roleIssueSlugs.has(slug);
    }
    return false;
  });
  return { ...trace, steps };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rawTrace = JSON.parse(readFileSync(opts.trace, "utf8"));
  const trace = selectSteps(opts, rawTrace);
  opts.ropeHead = git(opts.ropeRepo, ["rev-parse", "HEAD"]);
  opts.superHead = git(opts.superRepo, ["rev-parse", "HEAD"]);
  if (opts.superCodeCommit !== PINNED_SUPER || opts.ropeHead === PINNED_ROPE) {
    // expected for candidate comparisons: super code stays pinned, role code may be a candidate commit.
  }
  if (opts.ropeHead !== PINNED_ROPE && !opts.label.includes("baseline") && !opts.label.includes("candidate")) {
    console.error(`note: role code commit ${opts.ropeHead} (pinned fixture ${PINNED_ROPE})`);
  }
  console.error(`subset=${opts.subset} steps=${trace.steps.length} superCode=${opts.superCodeCommit} ropeCode=${opts.ropeHead}`);
  const results = [];
  for (let i = 0; i < opts.rounds; i += 1) {
    const roundNumber = opts.roundOffset + i + 1;
    const res = await runRound(opts, trace, roundNumber);
    results.push(res);
    console.error(
      `round ${roundNumber} ${opts.mode}: wall=${res.timingsMs.batchWallMs}ms command=${res.timingsMs.commandMsSum}ms counts=${JSON.stringify(res.counts)}`
    );
    if (opts.out) {
      writeFileSync(opts.out, `${JSON.stringify({ schema: 1, label: opts.label, mode: opts.mode, subset: opts.subset, results }, null, 2)}\n`);
    }
  }
  const payload = { schema: 1, label: opts.label, mode: opts.mode, subset: opts.subset, results };
  if (opts.out) writeFileSync(opts.out, `${JSON.stringify(payload, null, 2)}\n`);
  else process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error.stack ?? String(error));
  process.exit(1);
});
