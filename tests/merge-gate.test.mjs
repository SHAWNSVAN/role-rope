import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const GATE = new URL("../skills/rope-go/scripts/merge-gate.mjs", import.meta.url).pathname;
const SLUG = "gate-demo";
const AGENT_CONFIG = {
  agents: {
    executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
    orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
    verifier: [{ host: "verify-a", model: "provider/verifier-a", thinking: "medium" }],
  },
  dispatch: {
    command: "test-dispatch --worktree",
    agent: "test-agent",
    promptPrefix: "Read AGENTS.override.md first.",
    closeCommand: "test-close --handle <id>",
    resumeCommand: "test-resume --stopped",
  },
};

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Gate Test",
      GIT_AUTHOR_EMAIL: "gate@example.test",
      GIT_COMMITTER_NAME: "Gate Test",
      GIT_COMMITTER_EMAIL: "gate@example.test",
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

function runGate(args) {
  const result = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8" });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function makeFixture({ check = 'node -e "process.exit(0)"', handles = null, dispatchExtra = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "merge-gate-"));
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const checkCommand = typeof check === "function" ? check(root) : check;
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  const manifestPath = join(issueDir, "manifest.json");
  const dispatchPath = join(issueDir, "dispatch.json");

  mkdirSync(coordinator, { recursive: true });
  git(coordinator, ["init", "-b", "main"]);
  const config = {
    check: checkCommand,
    checkScripts: ["scripts/check.mjs"],
    seats: { executor: 1, verifier: 1 },
    worktreeSetup: "host-managed",
    ...AGENT_CONFIG,
  };
  if (dispatchExtra) config.dispatch = { ...config.dispatch, ...dispatchExtra };
  write(join(coordinator, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  const criteriaBlob = gitBlobSha(criteriaText);
  const manifest = {
    issue: SLUG,
    criteria: [
      { path: "docs/criteria.md", blob: criteriaBlob },
    ],
    acceptance: ["merge gate passes"],
    budget: { maxRounds: 2 },
  };
  write(manifestPath, JSON.stringify(manifest, null, 2));

  git(coordinator, ["add", "."]);
  git(coordinator, ["commit", "-m", "base"]);
  git(coordinator, ["worktree", "add", "-b", "feature", candidate, "main"]);

  write(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  git(candidate, ["add", "src/impl.js"]);
  git(candidate, ["commit", "-m", "candidate change"]);
  const candidateSha = git(candidate, ["rev-parse", "HEAD"]).toLowerCase();
  const manifestSha = sha256(readFileSync(manifestPath));

  write(dispatchPath, JSON.stringify({
    issue: SLUG,
    candidateSha,
    manifestSha256: manifestSha,
    handles: handles ?? { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
    model: "test-model",
    seats: { executor: 1, verifier: 1 },
    segment: "slice-1",
  }, null, 2));
  write(join(issueDir, `verdict-${candidateSha}.md`), [
    `Candidate-SHA: ${candidateSha}`,
    `Manifest-SHA256: ${manifestSha}`,
    "Verifier-Handle: ver-1",
    "VERDICT: PASS",
    "",
    "raw verifier output",
  ].join("\n"));

  return {
    root,
    coordinator,
    candidate,
    issueDir,
    manifestPath,
    dispatchPath,
    candidateSha,
    manifestSha,
    criteriaBlob,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function checkArgs(fixture, extra = []) {
  return [
    "check",
    "--coordinator", fixture.coordinator,
    "--candidate", fixture.candidate,
    "--issue", SLUG,
    ...extra,
  ];
}

test("dry-run validates config and optional manifests without git or check", () => {
  const fixture = makeFixture({ check: 'node -e "process.exit(1)"' });
  try {
    const ok = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(ok.status, 0, ok.output);
    const okIssue = runGate(["dry-run", "--repo", fixture.coordinator, "--issue", SLUG]);
    assert.equal(okIssue.status, 0, okIssue.output);

    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify({ checkScripts: [] }));
    const badConfig = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(badConfig.status, 1);
    assert.match(badConfig.output, /config/i);

    const badJson = makeFixture();
    try {
      write(join(badJson.coordinator, ".rope", "config.json"), "{not json");
      const result = runGate(["dry-run", "--repo", badJson.coordinator]);
      assert.equal(result.status, 1);
      assert.match(result.output, /invalid JSON/i);
      write(join(badJson.coordinator, ".rope", "config.json"), JSON.stringify({ check: "true", ...AGENT_CONFIG }));

      const manifest = JSON.parse(readFileSync(badJson.manifestPath, "utf8"));
      manifest.criteria[0].blob = "abc";
      write(badJson.manifestPath, JSON.stringify(manifest));
      const resultManifest = runGate(["dry-run", "--repo", badJson.coordinator, "--issue", SLUG]);
      assert.equal(resultManifest.status, 1);
      assert.match(resultManifest.output, /manifest/i);
      assert.match(resultManifest.output, /blob/i);
    } finally {
      badJson.cleanup();
    }
  } finally {
    fixture.cleanup();
  }
});

test("dry-run accepts legacy config without agents or dispatch", () => {
  const fixture = makeFixture();
  try {
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify({
      check: "true",
      checkScripts: [],
      seats: { executor: 1, verifier: 1 },
      worktreeSetup: "host-managed",
    }));
    const result = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /PASS config/);
  } finally {
    fixture.cleanup();
  }
});

test("dry-run accepts legacy dispatch.overrideFile and ignores it", () => {
  const fixture = makeFixture({ dispatchExtra: { overrideFile: "LOCAL_BRIEF.md" } });
  try {
    const result = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /PASS config/);
  } finally {
    fixture.cleanup();
  }
});

test("dry-run rejects malformed agents fields with named reasons", () => {
  const fixture = makeFixture();
  try {
    const config = JSON.parse(readFileSync(join(fixture.coordinator, ".rope", "config.json"), "utf8"));
    config.agents = {
      ...config.agents,
      executor: { host: "test-host", model: "  ", thinking: "medium" },
    };
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify(config));
    const badSeat = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(badSeat.status, 1, badSeat.output);
    assert.match(badSeat.output, /config\.agents\.executor\.model must be a non-empty string/);

    config.agents = { ...AGENT_CONFIG.agents, verifier: [] };
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify(config));
    const badVerifier = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(badVerifier.status, 1, badVerifier.output);
    assert.match(badVerifier.output, /config\.agents\.verifier must be a non-empty ordered array/);
  } finally {
    fixture.cleanup();
  }
});

test("dry-run accepts dispatch resumeCommand none", () => {
  const fixture = makeFixture();
  try {
    const config = JSON.parse(readFileSync(join(fixture.coordinator, ".rope", "config.json"), "utf8"));
    config.dispatch = { ...config.dispatch, resumeCommand: "none" };
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify(config));
    const result = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /PASS config/);
  } finally {
    fixture.cleanup();
  }
});

test("dry-run rejects malformed dispatch fields with named reasons", () => {
  const fixture = makeFixture();
  try {
    const config = JSON.parse(readFileSync(join(fixture.coordinator, ".rope", "config.json"), "utf8"));
    config.dispatch = { ...config.dispatch, closeCommand: "" };
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify(config));
    const result = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /config\.dispatch\.closeCommand must be a non-empty string/);
  } finally {
    fixture.cleanup();
  }
});

test("check passes all gates and merge fast-forwards candidate into target branch", () => {
  const fixture = makeFixture();
  try {
    const before = git(fixture.coordinator, ["rev-parse", "main"]);
    const checked = runGate(checkArgs(fixture));
    assert.equal(checked.status, 0, checked.output);
    for (const id of ["G1", "G2", "G3", "G4", "G5", "H1", "F1"]) {
      assert.match(checked.output, new RegExp(`PASS ${id}`));
    }
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]), before);

    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--target-branch", "main",
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
    assert.match(readFileSync(join(fixture.coordinator, "src", "impl.js"), "utf8"), /value = 2/);
  } finally {
    fixture.cleanup();
  }
});

test("forged verdict and G2/G3/G4 failures block merge without moving branch", () => {
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`), "VERDICT: PASS (transcribed)\n");
      const before = git(fixture.coordinator, ["rev-parse", "main"]);
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--target-branch", "main",
      ]);
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G1/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]), before);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      write(join(fixture.candidate, "docs", "criteria.md"), "# changed criteria\n");
      git(fixture.candidate, ["add", "docs/criteria.md"]);
      git(fixture.candidate, ["commit", "-m", "change criteria without manifest"]);
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G3/);
      assert.match(result.output, /criteria blob mismatch/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      write(fixture.manifestPath, readFileSync(fixture.manifestPath, "utf8") + "\n");
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G2/);
      assert.match(result.output, /manifest sha256 mismatch/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      write(join(fixture.candidate, ".rope", "config.json"), JSON.stringify({ check: "true" }));
      git(fixture.candidate, ["add", ".rope/config.json"]);
      git(fixture.candidate, ["commit", "-m", "touch config"]);
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G4/);
      assert.match(result.output, /\.rope\/config\.json/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      write(join(fixture.candidate, "scripts", "check.mjs"), "process.exit(1);\n");
      git(fixture.candidate, ["add", "scripts/check.mjs"]);
      git(fixture.candidate, ["commit", "-m", "touch check script"]);
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G4/);
      assert.match(result.output, /scripts\/check\.mjs/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("missing config, manifest, dispatch, and verdict fail with named checks", () => {
  {
    const fixture = makeFixture();
    try {
      unlinkSync(join(fixture.coordinator, ".rope", "config.json"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G4/);
      assert.match(result.output, /FAIL G5/);
      assert.match(result.output, /config\.json/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      unlinkSync(fixture.manifestPath);
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G2/);
      assert.match(result.output, /FAIL G3/);
      assert.match(result.output, /missing manifest\.json/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      unlinkSync(fixture.dispatchPath);
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G2/);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /missing dispatch\.json/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      unlinkSync(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G1/);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /missing verdict-/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("bad JSON, bad hash, check failure, and handle conflicts are named", () => {
  {
    const fixture = makeFixture();
    try {
      write(fixture.dispatchPath, "{broken");
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G2/);
      assert.match(result.output, /invalid JSON/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
      dispatch.manifestSha256 = "not-a-sha";
      write(fixture.dispatchPath, JSON.stringify(dispatch));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G2/);
      assert.match(result.output, /manifestSha256/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ check: 'node -e "console.error(\'boom\'); process.exit(3)"' });
    try {
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G5/);
      assert.match(result.output, /exit 3/);
      assert.match(result.output, /boom/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ handles: { executor: "ver-1", orchestrator: null, verifier: "ver-1" } });
    try {
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /equals executor handle/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      write(verdictPath, readFileSync(verdictPath, "utf8").replace("Verifier-Handle: ver-1", "Verifier-Handle: ver-2"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /does not match dispatch verifier/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      write(verdictPath, readFileSync(verdictPath, "utf8").replace(/^Manifest-SHA256:.*$/m, ""));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /Manifest-SHA256/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("dirty, staged, HEAD-mismatched, and main-worktree candidates are rejected without running check", () => {
  const markerCheck = `node -e "require('fs').writeFileSync('check-ran', '1')"`;
  {
    const fixture = makeFixture({ check: markerCheck });
    try {
      write(join(fixture.candidate, "src", "impl.js"), "export const value = 3;\n");
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL CANDIDATE/);
      assert.match(result.output, /dirty/i);
      assert.doesNotMatch(result.output, /PASS G5/);
      assert.equal(existsSync(join(fixture.candidate, "check-ran")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ check: markerCheck });
    try {
      write(join(fixture.candidate, "src", "impl.js"), "export const value = 3;\n");
      git(fixture.candidate, ["add", "src/impl.js"]);
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL CANDIDATE/);
      assert.match(result.output, /dirty/i);
      assert.doesNotMatch(result.output, /PASS G5/);
      assert.equal(existsSync(join(fixture.candidate, "check-ran")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ check: markerCheck });
    try {
      const mainSha = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const result = runGate(checkArgs(fixture, ["--candidate-sha", mainSha]));
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL CANDIDATE/);
      assert.match(result.output, /does not match --candidate-sha/);
      assert.doesNotMatch(result.output, /PASS G5/);
      assert.equal(existsSync(join(fixture.candidate, "check-ran")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ check: markerCheck });
    try {
      const result = runGate([
        "check",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.coordinator,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL CANDIDATE/);
      assert.match(result.output, /main worktree/i);
      assert.doesNotMatch(result.output, /PASS G5/);
      assert.equal(existsSync(join(fixture.coordinator, "check-ran")), false);
    } finally {
      fixture.cleanup();
    }
  }
});

test("fixed untracked AGENTS.override.md does not make candidate dirty without git exclude", () => {
  const fixture = makeFixture();
  try {
    write(join(fixture.candidate, "AGENTS.override.md"), "local brief\n");
    const result = runGate(checkArgs(fixture));
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /PASS G5/);
    write(join(fixture.candidate, "LOCAL_BRIEF.md"), "other untracked file\n");
    const dirty = runGate(checkArgs(fixture));
    assert.equal(dirty.status, 1, dirty.output);
    assert.match(dirty.output, /FAIL CANDIDATE/);
    assert.match(dirty.output, /dirty/);
    assert.match(dirty.output, /LOCAL_BRIEF\.md/);
    assert.doesNotMatch(dirty.output, /PASS G5/);
  } finally {
    fixture.cleanup();
  }
});

test("legacy dispatch.overrideFile is ignored and only fixed AGENTS.override.md is ignored", () => {
  const fixture = makeFixture({ dispatchExtra: { overrideFile: "LOCAL_BRIEF.md" } });
  try {
    write(join(fixture.candidate, "LOCAL_BRIEF.md"), "legacy local brief\n");
    const legacy = runGate(checkArgs(fixture));
    assert.equal(legacy.status, 1, legacy.output);
    assert.match(legacy.output, /FAIL CANDIDATE/);
    assert.match(legacy.output, /LOCAL_BRIEF\.md/);
    assert.doesNotMatch(legacy.output, /PASS G5/);
    unlinkSync(join(fixture.candidate, "LOCAL_BRIEF.md"));
    write(join(fixture.candidate, "AGENTS.override.md"), "fixed local brief\n");
    const fixed = runGate(checkArgs(fixture));
    assert.equal(fixed.status, 0, fixed.output);
    assert.match(fixed.output, /PASS G5/);
  } finally {
    fixture.cleanup();
  }
});

test("merge-gate script stays repository-agnostic and host-agnostic", () => {
  const source = readFileSync(GATE, "utf8");
  for (const needle of ["pi-extensions", "role-rope", "/Users/", "magpie", "overrideFile"]) {
    assert.ok(!source.includes(needle), `merge-gate.mjs must not contain ${needle}`);
  }
  assert.doesNotMatch(source, /\borca\b/i);
  assert.doesNotMatch(source, /\bpi\b/);
});

test("copied project gate checks an ordinary fixture project", () => {
  const fixture = makeFixture();
  try {
    const installed = join(fixture.coordinator, ".rope", "scripts", "merge-gate.mjs");
    write(installed, readFileSync(GATE, "utf8"));
    const result = spawnSync(process.execPath, [installed, ...checkArgs(fixture)], {
      encoding: "utf8",
    });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    assert.equal(result.status, 0, output);
    assert.match(output, /PASS G5/);
  } finally {
    fixture.cleanup();
  }
});

test("deleted candidate worktree can be checked by --candidate-sha and temp worktree is cleaned up", () => {
  {
    const fixture = makeFixture({
      check: `node -e "const fs=require('fs');if(!fs.readFileSync('src/impl.js','utf8').includes('value = 2'))process.exit(1)"`,
    });
    try {
      git(fixture.coordinator, ["worktree", "remove", "--force", fixture.candidate]);
      const result = runGate([
        "check",
        "--coordinator", fixture.coordinator,
        "--candidate-sha", fixture.candidateSha,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PASS G5/);
      const worktrees = git(fixture.coordinator, ["worktree", "list", "--porcelain"]);
      assert.equal(worktrees.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length, 1);
      assert.doesNotMatch(worktrees, /merge-gate-wt-/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ check: 'node -e "process.exit(1)"' });
    try {
      git(fixture.coordinator, ["worktree", "remove", "--force", fixture.candidate]);
      const result = runGate([
        "check",
        "--coordinator", fixture.coordinator,
        "--candidate-sha", fixture.candidateSha,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G5/);
      const worktrees = git(fixture.coordinator, ["worktree", "list", "--porcelain"]);
      assert.equal(worktrees.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length, 1);
      assert.doesNotMatch(worktrees, /merge-gate-wt-/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("F1 blocks merge when main advanced or coordinator checkout has tracked changes", () => {
  {
    const fixture = makeFixture();
    try {
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 777;\n");
      git(fixture.coordinator, ["add", "src/impl.js"]);
      git(fixture.coordinator, ["commit", "-m", "main advanced"]);
      const advancedSha = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--target-branch", "main",
      ]);
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL F1/);
      assert.match(result.output, /rebase/i);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), advancedSha);
      assert.match(readFileSync(join(fixture.coordinator, "src", "impl.js"), "utf8"), /value = 777/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const mainSha = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 888;\n");
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--target-branch", "main",
      ]);
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL F1/);
      assert.match(result.output, /staged\/unstaged/i);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainSha);
      assert.match(readFileSync(join(fixture.coordinator, "src", "impl.js"), "utf8"), /value = 888/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const mainSha = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 999;\n");
      git(fixture.coordinator, ["add", "src/impl.js"]);
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--target-branch", "main",
      ]);
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL F1/);
      assert.match(result.output, /staged\/unstaged/i);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainSha);
      assert.match(readFileSync(join(fixture.coordinator, "src", "impl.js"), "utf8"), /value = 999/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("main changing criteria after freeze does not false-positive G3", () => {
  const fixture = makeFixture();
  try {
    write(join(fixture.coordinator, "docs", "criteria.md"), "# changed on main\n");
    git(fixture.coordinator, ["add", "docs/criteria.md"]);
    git(fixture.coordinator, ["commit", "-m", "main updates criteria"]);
    const result = runGate(checkArgs(fixture));
    assert.equal(result.status, 1);
    assert.match(result.output, /PASS G3/);
    assert.doesNotMatch(result.output, /FAIL G3/);
    assert.match(result.output, /FAIL F1/);
  } finally {
    fixture.cleanup();
  }
});

test("check runs on every invocation and merge re-runs it", () => {
  const fixture = makeFixture({
    check: (root) =>
      `node -e "require('fs').appendFileSync(process.argv[1], 'run\\n')" ${JSON.stringify(join(root, "runs.log"))}`,
  });
  try {
    const runsPath = join(fixture.root, "runs.log");
    const first = runGate(checkArgs(fixture));
    assert.equal(first.status, 0, first.output);
    assert.equal(readFileSync(runsPath, "utf8").trim().split("\n").length, 1);

    const second = runGate(checkArgs(fixture));
    assert.equal(second.status, 0, second.output);
    assert.equal(readFileSync(runsPath, "utf8").trim().split("\n").length, 2);

    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--target-branch", "main",
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.equal(readFileSync(runsPath, "utf8").trim().split("\n").length, 3);
  } finally {
    fixture.cleanup();
  }
});

test("waiver is recorded on coordinator side and counts waived check as pass", () => {
  const fixture = makeFixture({ check: 'node -e "process.exit(1)"' });
  try {
    const base = runGate(checkArgs(fixture));
    assert.equal(base.status, 1);
    assert.match(base.output, /FAIL G5/);

    const waived = runGate(checkArgs(fixture, ["--waive", "G5", "--reason", "manual check done"]));
    assert.equal(waived.status, 0, waived.output);
    assert.match(waived.output, /PASS G5 \(waived: manual check done\)/);

    const waiverPath = join(fixture.issueDir, "waivers.json");
    const records = JSON.parse(readFileSync(waiverPath, "utf8"));
    assert.equal(Array.isArray(records), true);
    assert.equal(records.length, 1);
    assert.equal(records[0].checkId, "G5");
    assert.equal(records[0].reason, "manual check done");
    assert.equal(records[0].candidateSha, fixture.candidateSha);
    assert.ok(!Number.isNaN(Date.parse(records[0].waivedAt)));

    const reused = runGate(checkArgs(fixture));
    assert.equal(reused.status, 0, reused.output);

    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--target-branch", "main",
      "--waive", "G5", "--reason", "manual check done",
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});
