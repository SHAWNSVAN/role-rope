import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GATE = join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs");
const REAL_GIT = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();

function git(cwd, args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Merge Test",
      GIT_AUTHOR_EMAIL: "merge@example.test",
      GIT_COMMITTER_NAME: "Merge Test",
      GIT_COMMITTER_EMAIL: "merge@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  if (!allowFail && result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr || result.stdout}`);
  }
  return result;
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function runGate(args, { cwd = ROOT, env = null } = {}) {
  const result = spawnSync(process.execPath, [GATE, ...args], {
    cwd,
    encoding: "utf8",
    ...(env ? { env } : {}),
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function makeFixture({ checkMarker = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "local merge space "));
  const repo = join(root, "target repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  write(join(repo, ".gitignore"), "ignored.tmp\nignored-dir/\nignored-collision.txt\n");
  write(join(repo, "src", "base.txt"), "base\n");
  write(join(repo, "dir with spaces", "keep file.txt"), "keep\n");
  if (checkMarker) {
    write(
      join(repo, ".rope", "config.json"),
      JSON.stringify({
        check: `node -e "require('fs').writeFileSync(${JSON.stringify(checkMarker)}, 'ran')"`,
        checkScripts: [],
        seats: { executor: 1, verifier: 1 },
      }),
    );
  }
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "base"]);
  const baseSha = git(repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();

  git(repo, ["checkout", "-b", "feature"]);
  write(join(repo, "src", "new file.txt"), "candidate\n");
  git(repo, ["add", "src/new file.txt"]);
  git(repo, ["commit", "-m", "candidate change"]);
  const candidateSha = git(repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
  git(repo, ["checkout", "main"]);

  return {
    root,
    repo,
    baseSha,
    candidateSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function mergeArgs(repo, candidateSha, branch = "main") {
  return [
    "merge",
    "--repo",
    repo,
    "--target-branch",
    branch,
    "--candidate-sha",
    candidateSha,
  ];
}

function assertCleanFailure(result, pattern) {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, pattern);
  assert.doesNotMatch(result.output, /MERGED/);
}

function makeGitWrapper(root, logPath, extraScript = "") {
  const bin = join(root, "git-wrapper-bin");
  mkdirSync(bin, { recursive: true });
  const wrapper = join(bin, "git");
  writeFileSync(
    wrapper,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> "$GIT_LOG"`,
      extraScript,
      `exec ${JSON.stringify(REAL_GIT)} "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(wrapper, 0o755);
  return (baseEnv = process.env) => ({
    ...baseEnv,
    PATH: `${bin}:${baseEnv.PATH ?? ""}`,
    GIT_LOG: logPath,
  });
}

test("merge fast-forwards an exact commit with one command and creates no local gate ledger", () => {
  const marker = join(tmpdir(), `merge-check-ran-${process.pid}-${Date.now()}`);
  const fixture = makeFixture({ checkMarker: marker });
  try {
    const logPath = join(fixture.root, "git.log");
    const wrappedEnv = makeGitWrapper(fixture.root, logPath);
    const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha), {
      cwd: fixture.root,
      env: wrappedEnv(),
    });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /MERGED main [0-9a-f]{40} -> [0-9a-f]{40}/);
    assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);
    assert.equal(git(fixture.repo, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim(), "main");
    assert.equal(readFileSync(join(fixture.repo, "src", "new file.txt"), "utf8"), "candidate\n");
    assert.equal(readFileSync(join(fixture.repo, "src", "base.txt"), "utf8"), "base\n");
    assert.equal(existsSync(marker), false, "configured check must not run during local merge");
    assert.equal(existsSync(join(fixture.repo, ".rope", "issues")), false);
    assert.equal(existsSync(join(fixture.repo, ".rope", "check-cache.json")), false);

    const calls = readFileSync(logPath, "utf8").trim().split("\n");
    assert.equal(calls.length, 5, calls.join("\n"));
    assert.match(calls[0], /^status --porcelain=v2 --branch --untracked-files=all --ignored=no -z$/);
    assert.match(calls[1], /^rev-parse --verify --end-of-options [0-9a-f]+\^\{commit\}$/);
    assert.match(calls[2], /^merge-base --is-ancestor [0-9a-f]+ [0-9a-f]+$/);
    assert.match(calls[3], /^merge --ff-only --no-overwrite-ignore [0-9a-f]+$/);
    assert.match(calls[4], /^status --porcelain=v2 --branch --untracked-files=all --ignored=no -z$/);
    for (const call of calls) {
      assert.doesNotMatch(call, /check|worktree|reset|clean|stash/);
    }
  } finally {
    rmSync(marker, { force: true });
    fixture.cleanup();
  }
});

test("merge already at the accepted SHA is idempotent and success output requires exact final HEAD", () => {
  const fixture = makeFixture();
  try {
    const first = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
    assert.equal(first.status, 0, first.output);
    const second = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
    assert.equal(second.status, 0, second.output);
    assert.match(second.output, new RegExp(`MERGED main ${fixture.candidateSha} -> ${fixture.candidateSha}`));
    assert.equal(git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("merge rejects staged, unstaged, and untracked paths with readable names and no mutation", () => {
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.repo, "dir with spaces", "staged file.txt"), "staged\n");
      git(fixture.repo, ["add", "dir with spaces/staged file.txt"]);
      const treeBefore = git(fixture.repo, ["write-tree"]).stdout.trim();
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
      assertCleanFailure(result, /FAIL WORKTREE/);
      assert.match(result.output, /staged/);
      assert.match(result.output, /dir with spaces\/staged file\.txt/);
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
      assert.equal(git(fixture.repo, ["write-tree"]).stdout.trim(), treeBefore);
      assert.equal(readFileSync(join(fixture.repo, "dir with spaces", "staged file.txt"), "utf8"), "staged\n");
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.repo, "dir with spaces", "changed file.txt"), "changed\n");
      git(fixture.repo, ["add", "dir with spaces/changed file.txt"]);
      git(fixture.repo, ["commit", "-m", "tracked file with spaces"]);
      const headBefore = git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim();
      write(join(fixture.repo, "dir with spaces", "changed file.txt"), "user edit\n");
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
      assertCleanFailure(result, /FAIL WORKTREE/);
      assert.match(result.output, /unstaged/);
      assert.match(result.output, /dir with spaces\/changed file\.txt/);
      assert.equal(git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim(), headBefore);
      assert.equal(readFileSync(join(fixture.repo, "dir with spaces", "changed file.txt"), "utf8"), "user edit\n");
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      const untrackedPath = join(fixture.repo, "dir with spaces", "untracked file.txt");
      write(untrackedPath, "keep me\n");
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
      assertCleanFailure(result, /FAIL WORKTREE/);
      assert.match(result.output, /untracked/);
      assert.match(result.output, /dir with spaces\/untracked file\.txt/);
      assert.equal(git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase(), fixture.baseSha);
      assert.equal(readFileSync(untrackedPath, "utf8"), "keep me\n");
    } finally {
      fixture.cleanup();
    }
  }
});

test("merge keeps ignored files, refuses to overwrite an ignored collision, and preserves existing ignored content", () => {
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.repo, "ignored.tmp"), "cache\n");
      mkdirSync(join(fixture.repo, "ignored-dir"), { recursive: true });
      write(join(fixture.repo, "ignored-dir", "local.txt"), "local\n");
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
      assert.equal(result.status, 0, result.output);
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);
      assert.equal(readFileSync(join(fixture.repo, "ignored.tmp"), "utf8"), "cache\n");
      assert.equal(readFileSync(join(fixture.repo, "ignored-dir", "local.txt"), "utf8"), "local\n");
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      git(fixture.repo, ["checkout", "-b", "collision"]);
      write(join(fixture.repo, "ignored-collision.txt"), "tracked\n");
      git(fixture.repo, ["add", "-f", "ignored-collision.txt"]);
      git(fixture.repo, ["commit", "-m", "add ignored collision"]);
      const collisionSha = git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
      git(fixture.repo, ["checkout", "main"]);
      write(join(fixture.repo, "ignored-collision.txt"), "user ignored\n");
      const result = runGate(mergeArgs(fixture.repo, collisionSha));
      assertCleanFailure(result, /FAIL MERGE/);
      assert.match(result.output, /ignored-collision\.txt/);
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
      assert.equal(readFileSync(join(fixture.repo, "ignored-collision.txt"), "utf8"), "user ignored\n");
    } finally {
      fixture.cleanup();
    }
  }
});

test("merge rejects wrong branch, detached HEAD, wrong target branch, and non-main explicit branch works", () => {
  {
    const fixture = makeFixture();
    try {
      git(fixture.repo, ["checkout", "feature"]);
      const headBefore = git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim();
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha, "main"));
      assertCleanFailure(result, /FAIL BRANCH/);
      assert.match(result.output, /feature/);
      assert.equal(git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim(), headBefore);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      git(fixture.repo, ["checkout", "--detach", "main"]);
      const headBefore = git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim();
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
      assertCleanFailure(result, /FAIL BRANCH/);
      assert.equal(git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim(), headBefore);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      git(fixture.repo, ["branch", "release/next"]);
      git(fixture.repo, ["checkout", "release/next"]);
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha, "release/next"));
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /MERGED release\/next/);
      assert.equal(git(fixture.repo, ["rev-parse", "release/next"]).stdout.trim().toLowerCase(), fixture.candidateSha);
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
    } finally {
      fixture.cleanup();
    }
  }
});

test("merge rejects mutable refs, abbreviated SHAs, tags, non-commit objects, and missing SHAs", () => {
  const fixture = makeFixture();
  try {
    git(fixture.repo, ["tag", "-a", "v1.0.0", "-m", "annotated tag", fixture.candidateSha]);
    const tagObjectSha = git(fixture.repo, ["rev-parse", "v1.0.0"]).stdout.trim().toLowerCase();
    const treeSha = git(fixture.repo, ["rev-parse", `${fixture.candidateSha}^{tree}`]).stdout.trim().toLowerCase();
    const blobSha = git(fixture.repo, ["rev-parse", `${fixture.candidateSha}:src/new file.txt`]).stdout.trim().toLowerCase();
    const cases = [
      ["branch name", "feature", /FAIL CANDIDATE/],
      ["tag name", "v1.0.0", /FAIL CANDIDATE/],
      ["abbreviated SHA", fixture.candidateSha.slice(0, 12), /FAIL CANDIDATE/],
      ["annotated tag object", tagObjectSha, /FAIL CANDIDATE/],
      ["tree object", treeSha, /FAIL CANDIDATE/],
      ["blob object", blobSha, /FAIL CANDIDATE/],
      ["missing commit", "a".repeat(40), /FAIL CANDIDATE/],
    ];
    for (const [name, value, pattern] of cases) {
      const result = runGate(mergeArgs(fixture.repo, value));
      assert.equal(result.status, 1, `${name}: ${result.output}`);
      assert.match(result.output, pattern, name);
      assert.doesNotMatch(result.output, /MERGED/, name);
      assert.equal(git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase(), fixture.baseSha, name);
    }
  } finally {
    fixture.cleanup();
  }
});

test("merge rejects divergent or already-ahead target without changing refs", () => {
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.repo, "src", "main-only.txt"), "main\n");
      git(fixture.repo, ["add", "src/main-only.txt"]);
      git(fixture.repo, ["commit", "-m", "main ahead of candidate"]);
      const mainSha = git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase();
      const result = runGate(mergeArgs(fixture.repo, fixture.baseSha));
      assertCleanFailure(result, /FAIL FAST-FORWARD/);
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), mainSha);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      git(fixture.repo, ["checkout", "main"]);
      write(join(fixture.repo, "src", "main-only.txt"), "main\n");
      git(fixture.repo, ["add", "src/main-only.txt"]);
      git(fixture.repo, ["commit", "-m", "main diverged"]);
      const mainSha = git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase();
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha));
      assertCleanFailure(result, /FAIL FAST-FORWARD/);
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), mainSha);
    } finally {
      fixture.cleanup();
    }
  }
});

test("merge always targets the explicit worktree and never follows the caller cwd", () => {
  const fixture = makeFixture();
  const decoy = makeFixture();
  try {
    const decoyHead = git(decoy.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
    const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha), { cwd: decoy.repo });
    assert.equal(result.status, 0, result.output);
    assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);
    assert.equal(git(decoy.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase(), decoyHead);
    assert.equal(existsSync(join(decoy.repo, "src", "new file.txt")), false);

    const missingRepo = runGate(
      ["merge", "--target-branch", "main", "--candidate-sha", fixture.candidateSha],
      { cwd: decoy.repo },
    );
    assertCleanFailure(missingRepo, /FAIL ARGS/);
    assert.match(missingRepo.output, /--repo|--coordinator/);
    assert.equal(git(decoy.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase(), decoyHead);
  } finally {
    fixture.cleanup();
    decoy.cleanup();
  }
});

test("merge rejects removed legacy merge flags and missing required arguments with exit 1", () => {
  const fixture = makeFixture();
  try {
    const cases = [
      [["merge", "--check-only", "--coordinator", fixture.repo, "--candidate", fixture.repo], /FAIL ARGS/, /preflight|dry-run|prepare|--candidate-sha/],
      [["merge", "--repo", fixture.repo, "--candidate", fixture.repo, "--target-branch", "main"], /FAIL ARGS/, /--candidate-sha/],
      [["merge", "--repo", fixture.repo, "--target-branch", "main", "--candidate-sha", fixture.candidateSha, "--issue", "demo"], /FAIL ARGS/, /unsupported flags: --issue/],
      [["merge", "--repo", fixture.repo, "--target-branch", "main", "--candidate-sha", fixture.candidateSha, "--approval", join(fixture.root, "approval.json")], /FAIL ARGS/, /unsupported flags: --approval/],
      [["merge", "--repo", fixture.repo, "--target-branch", "main", "--candidate-sha", fixture.candidateSha, "--config", "x.json", "--evidence-root", fixture.root], /FAIL ARGS/, /unsupported flags: --config, --evidence-root/],
      [["merge", "--repo", fixture.repo, "--candidate-sha", fixture.candidateSha], /FAIL ARGS/, /--target-branch/],
      [["merge", "--repo", fixture.repo, "--target-branch", "main"], /FAIL ARGS/, /--candidate-sha/],
      [["merge", "--repo", fixture.repo, "--target-branch", "main", "--candidate-sha", fixture.candidateSha, "--waive", "G5", "--reason", "legacy"], /FAIL ARGS/, /removed/],
    ];
    for (const [args, pattern, detail] of cases) {
      const result = runGate(args);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, pattern, args.join(" "));
      assert.match(result.output, detail, args.join(" "));
      assert.doesNotMatch(result.output, /MERGED/);
      assert.equal(git(fixture.repo, ["rev-parse", "HEAD"]).stdout.trim().toLowerCase(), fixture.baseSha);
    }
  } finally {
    fixture.cleanup();
  }
});

test("merge reports git merge failures and preserves user files and refs", () => {
  const fixture = makeFixture();
  try {
    const logPath = join(fixture.root, "git.log");
    const wrappedEnv = makeGitWrapper(
      fixture.root,
      logPath,
      [
        'case " $* " in',
        '  *" merge --ff-only --no-overwrite-ignore "*)',
        '    echo "simulated merge failure" >&2',
        "    exit 128",
        "    ;;",
        "esac",
      ].join("\n"),
    );
    const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha), {
      env: wrappedEnv(),
    });
    assertCleanFailure(result, /FAIL MERGE/);
    assert.match(result.output, /simulated merge failure/);
    assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
    assert.equal(existsSync(join(fixture.repo, "src", "new file.txt")), false);
    assert.equal(readFileSync(logPath, "utf8").trim().split("\n").length, 4);
  } finally {
    fixture.cleanup();
  }
});

test("merge detects a final HEAD race and a post-merge dirty race instead of reporting success", () => {
  {
    const fixture = makeFixture();
    try {
      const logPath = join(fixture.root, "git.log");
      const wrappedEnv = makeGitWrapper(
        fixture.root,
        logPath,
        [
          'case " $* " in',
          '  *" merge --ff-only --no-overwrite-ignore "*)',
          `    ${JSON.stringify(REAL_GIT)} "$@"; rc=$?; ${JSON.stringify(REAL_GIT)} update-ref refs/heads/main ${fixture.baseSha}; exit $rc`,
          "    ;;",
          "esac",
        ].join("\n"),
      );
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha), {
        env: wrappedEnv(),
      });
      assertCleanFailure(result, /FAIL HEAD/);
      assert.match(result.output, new RegExp(fixture.baseSha));
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
      assert.equal(readFileSync(logPath, "utf8").trim().split("\n").length, 5);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      const logPath = join(fixture.root, "git.log");
      const wrappedEnv = makeGitWrapper(
        fixture.root,
        logPath,
        [
          'case " $* " in',
          '  *" merge --ff-only --no-overwrite-ignore "*)',
          `    ${JSON.stringify(REAL_GIT)} "$@"; rc=$?; printf 'race\\n' > "race file.txt"; exit $rc`,
          "    ;;",
          "esac",
        ].join("\n"),
      );
      const result = runGate(mergeArgs(fixture.repo, fixture.candidateSha), {
        env: wrappedEnv(),
      });
      assertCleanFailure(result, /FAIL WORKTREE/);
      assert.match(result.output, /race file\.txt/);
      assert.equal(readFileSync(join(fixture.repo, "race file.txt"), "utf8"), "race\n");
      assert.equal(git(fixture.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);
    } finally {
      fixture.cleanup();
    }
  }
});

test("merge rejects a non-git target without touching caller files and rejects empty repositories", () => {
  const root = mkdtempSync(join(tmpdir(), "merge-non-git-"));
  try {
    write(join(root, "caller file.txt"), "keep\n");
    const result = runGate(
      ["merge", "--repo", root, "--target-branch", "main", "--candidate-sha", "a".repeat(40)],
      { cwd: root },
    );
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL WORKTREE/);
    assert.match(result.output, /not a git repository|cannot read target worktree/);
    assert.equal(readFileSync(join(root, "caller file.txt"), "utf8"), "keep\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
