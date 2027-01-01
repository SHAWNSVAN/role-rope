import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GATE = fileURLToPath(new URL("../skills/rope-go/scripts/delivery-gate.mjs", import.meta.url));
const SLUG = "e1-demo";
const VERIFIER_HANDLE = "structworker_a4b22fb6-023a-4faf-bef0-b4b770d1dd49";
const VERIFIER_SEAT = { host: "codebuddy", model: "hy4.1-flash-paid", thinking: "high" };

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "E1 Test",
      GIT_AUTHOR_EMAIL: "e1@example.test",
      GIT_COMMITTER_NAME: "E1 Test",
      GIT_COMMITTER_EMAIL: "e1@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function gitBlobSha(text) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
}

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function runGate(args) {
  const result = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8" });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function baseConfig(check = 'node -e "process.exit(0)"') {
  return {
    check,
    checkScripts: ["scripts/check.mjs"],
    seats: { executor: 1, verifier: 1 },
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
      executorText: { host: "text-host", model: "provider/text-executor-model", thinking: "medium" },
      orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
      verifier: [VERIFIER_SEAT],
    },
    dispatch: {
      command: "test-dispatch --worktree",
      agent: "test-agent",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --handle <id>",
      resumeCommand: "test-resume --stopped",
    },
    delivery: { mainBranch: "main" },
  };
}

function makeFixture({ check = 'node -e "process.exit(0)"', trackManifest = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "delivery-e1-"));
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");
  mkdirSync(coordinator, { recursive: true });
  git(coordinator, ["init", "-b", "main"]);
  const config = baseConfig(check);
  write(join(coordinator, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, ".gitignore"), ".rope/issues/\n");
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  const criteriaBlob = gitBlobSha(criteriaText);
  const manifest = {
    issue: SLUG,
    criteria: [{ path: "docs/criteria.md", blob: criteriaBlob }],
    acceptance: ["merge gate passes"],
    budget: { maxRounds: 2 },
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  if (trackManifest) write(manifestPath, manifestText);
  git(coordinator, ["add", "."]);
  if (trackManifest) git(coordinator, ["add", "-f", `.rope/issues/${SLUG}/manifest.json`]);
  git(coordinator, ["commit", "-m", "base"]);
  if (!trackManifest) write(manifestPath, manifestText);
  git(coordinator, ["worktree", "add", "-b", "feature", candidate, "main"]);
  write(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  git(candidate, ["add", "src/impl.js"]);
  git(candidate, ["commit", "-m", "candidate change"]);
  const candidateSha = git(candidate, ["rev-parse", "HEAD"]).toLowerCase();
  const fixture = {
    root,
    coordinator,
    candidate,
    issueDir,
    manifestPath,
    dispatchPath,
    candidateSha,
    beforeSha: git(coordinator, ["rev-parse", "main"]).toLowerCase(),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  fixture.trackedDispatch = () => {
    write(
      dispatchPath,
      JSON.stringify(
        {
          issue: SLUG,
          candidateSha: fixture.candidateSha,
          handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
          model: "test-model",
          seats: { executor: 1, verifier: 1 },
          segment: "slice-1",
        },
        null,
        2,
      ),
    );
    const verdictText = ["VERDICT: PASS", "", "raw verifier output"].join("\n");
    write(join(issueDir, `verdict-${fixture.candidateSha}.md`), verdictText);
    const dispatch = JSON.parse(readFileSync(dispatchPath, "utf8"));
    dispatch.projectCheck = manualProjectCheckRecord(fixture.coordinator, fixture.candidateSha, verdictText);
    write(dispatchPath, JSON.stringify(dispatch, null, 2));
  };
  fixture.verdictPath = join(issueDir, `verdict-${candidateSha}.md`);
  fixture.trackedDispatch();
  return fixture;
}

function manualProjectCheckRecord(coordinator, sha, verdictText) {
  const configBytes = readFileSync(join(coordinator, ".rope", "config.json"));
  const command = JSON.parse(configBytes.toString("utf8")).check ?? "";
  const configured = typeof command === "string" && command.trim().length > 0;
  return {
    schema: 1,
    candidateSha: sha,
    configSha256: sha256(configBytes),
    command,
    verdictSha256: sha256(verdictText),
    result: configured ? "passed" : "not-configured",
    exitCode: configured ? 0 : null,
    signal: null,
  };
}

function evidenceFile(fixture, overrides = {}) {
  const file = join(fixture.root, "evidence.json");
  const evidence = {
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
    seats: { executor: 1, verifier: 1 },
    model: "test-model",
    segment: "slice-1",
    ...overrides,
  };
  write(file, JSON.stringify(evidence, null, 2));
  return file;
}

function mergeArgs(fixture) {
  return ["merge", "--repo", fixture.coordinator, "--target-branch", "main", "--candidate-sha", fixture.candidateSha];
}

function prepareArgs(fixture, evidencePath) {
  return [
    "prepare",
    "--coordinator", fixture.coordinator,
    "--issue", SLUG,
    "--candidate-sha", fixture.candidateSha,
    "--evidence", evidencePath,
  ];
}

test("E1 historical evidence: same verdict bytes can be bound without host receipt", () => {
  const fixture = makeFixture();
  try {
    unlinkSync(fixture.dispatchPath);
    unlinkSync(fixture.verdictPath);
    const raw = "VERDICT: PASS\nAll acceptance checks passed.\n";
    write(fixture.verdictPath, raw);
    const prepared = runGate(prepareArgs(fixture, evidenceFile(fixture)));
    assert.equal(prepared.status, 0, prepared.output);
    assert.equal(readFileSync(fixture.verdictPath, "utf8"), raw);
  } finally {
    fixture.cleanup();
  }
});

test("E1 preflight checks manifest and rejects tracked target manifests; historical branches do not block migration", () => {
  const fixture = makeFixture({ trackManifest: true });
  try {
    const preflight = runGate(["preflight", "--coordinator", fixture.coordinator, "--issue", SLUG]);
    assert.equal(preflight.status, 1, preflight.output);
    assert.match(preflight.output, /FAIL MANIFEST .*manifest\.json/);

    // Target main removes the tracked manifest; local evidence copy stays untracked and old branch keeps it.
    const oldHistory = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    git(fixture.coordinator, ["branch", "old-history", "main"]);
    git(fixture.coordinator, ["rm", "--cached", `.rope/issues/${SLUG}/manifest.json`]);
    git(fixture.coordinator, ["commit", "-m", "remove tracked manifest from target"]);
    write(fixture.manifestPath, readFileSync(fixture.manifestPath, "utf8"));
    // Recreate candidate on the cleaned target without the tracked manifest in its tree.
    git(fixture.coordinator, ["worktree", "remove", "--force", fixture.candidate]);
    git(fixture.coordinator, ["branch", "-D", "feature"]);
    git(fixture.coordinator, ["worktree", "add", "-b", "feature", fixture.candidate, "main"]);
    write(join(fixture.candidate, "src", "impl.js"), "export const value = 2;\n");
    git(fixture.candidate, ["add", "src/impl.js"]);
    git(fixture.candidate, ["commit", "-m", "candidate change"]);
    fixture.candidateSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
    fixture.verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);

    const cleaned = runGate(["preflight", "--coordinator", fixture.coordinator, "--issue", SLUG]);
    assert.equal(cleaned.status, 0, cleaned.output);
    assert.match(cleaned.output, /PASS MANIFEST/);
    assert.match(cleaned.output, /PASS PROTECTED: .*\.rope\/config\.json, scripts\/check\.mjs, \.rope\/issues\/e1-demo\/manifest\.json/);

    unlinkSync(fixture.dispatchPath);
    write(fixture.verdictPath, "VERDICT: PASS\nAll acceptance checks passed.\n");
    const prepared = runGate(prepareArgs(fixture, evidenceFile(fixture)));
    assert.equal(prepared.status, 0, prepared.output);
    assert.equal(git(fixture.coordinator, ["rev-parse", "old-history"]).toLowerCase(), oldHistory);
    assert.equal(
      git(fixture.coordinator, ["ls-tree", "-r", "--name-only", "old-history", "--", `.rope/issues/${SLUG}/manifest.json`]),
      `.rope/issues/${SLUG}/manifest.json`,
    );
  } finally {
    fixture.cleanup();
  }
});

test("E1 any other issue manifest in HEAD/index or candidate blocks preflight and prepare", () => {
  const otherPath = ".rope/issues/other-issue/manifest.json";
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.coordinator, otherPath), "{}\n");
      git(fixture.coordinator, ["add", "-f", otherPath]);
      git(fixture.coordinator, ["commit", "-m", "track other manifest"]);
      // Re-point candidate to new main so only HEAD/index/target trigger.
      git(fixture.coordinator, ["worktree", "remove", "--force", fixture.candidate]);
      git(fixture.coordinator, ["branch", "-D", "feature"]);
      git(fixture.coordinator, ["worktree", "add", "-b", "feature", fixture.candidate, "main"]);
      write(join(fixture.candidate, "src", "impl.js"), "export const value = 2;\n");
      git(fixture.candidate, ["add", "src/impl.js"]);
      git(fixture.candidate, ["commit", "-m", "candidate change"]);
      fixture.candidateSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
      fixture.verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      fixture.trackedDispatch();

      const preflight = runGate(["preflight", "--coordinator", fixture.coordinator, "--issue", SLUG]);
      assert.equal(preflight.status, 1, preflight.output);
      assert.match(preflight.output, /FAIL MANIFEST/);
      assert.match(preflight.output, /other-issue\/manifest\.json/);

    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.candidate, otherPath), "{}\n");
      git(fixture.candidate, ["add", "-f", otherPath]);
      git(fixture.candidate, ["commit", "-m", "candidate carries other manifest"]);
      fixture.candidateSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
      fixture.verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      fixture.trackedDispatch();
      unlinkSync(fixture.dispatchPath);
      unlinkSync(fixture.verdictPath);
      write(fixture.verdictPath, "VERDICT: PASS\nAll acceptance checks passed.\n");

      const prepare = runGate(prepareArgs(fixture, evidenceFile(fixture)));
      assert.equal(prepare.status, 1, prepare.output);
      assert.match(prepare.output, /FAIL MANIFEST: .*candidate .*other-issue\/manifest\.json/);
      assert.equal(existsSync(fixture.dispatchPath), false);

    } finally {
      fixture.cleanup();
    }
  }
});

test("E1 merge only runs from exact clean target branch and leaves detached/dirty ref and index untouched", () => {
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      git(fixture.coordinator, ["checkout", "--detach", "main"]);
      const refBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const indexBefore = git(fixture.coordinator, ["write-tree"]);
      const merged = runGate(mergeArgs(fixture));
      assert.equal(merged.status, 1, merged.output);
      assert.match(merged.output, /FAIL BRANCH: .*detached/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), refBefore);
      assert.equal(git(fixture.coordinator, ["write-tree"]), indexBefore);
      assert.equal(git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase(), refBefore);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 99;\n");
      const refBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const indexBefore = git(fixture.coordinator, ["write-tree"]);
      const merged = runGate(mergeArgs(fixture));
      assert.equal(merged.status, 1, merged.output);
      assert.match(merged.output, /FAIL WORKTREE: .*unstaged/);
      assert.match(merged.output, /src\/impl\.js/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), refBefore);
      assert.equal(git(fixture.coordinator, ["write-tree"]), indexBefore);
      assert.equal(readFileSync(join(fixture.coordinator, "src", "impl.js"), "utf8"), "export const value = 99;\n");
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      const merged = runGate(mergeArgs(fixture));
      assert.equal(merged.status, 0, merged.output);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
      assert.match(merged.output, /MERGED main/);
    } finally {
      fixture.cleanup();
    }
  }
  {
    const fixture = makeFixture();
    try {
      fixture.trackedDispatch();
      git(fixture.coordinator, ["checkout", "-b", "other"]);
      const refBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const merged = runGate(mergeArgs(fixture));
      assert.equal(merged.status, 1, merged.output);
      assert.match(merged.output, /FAIL BRANCH: .*other/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), refBefore);
    } finally {
      fixture.cleanup();
    }
  }
});
