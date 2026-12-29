import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GATE = fileURLToPath(new URL("../skills/rope-go/scripts/delivery-gate.mjs", import.meta.url));
const SLUG = "gate-demo";
const AGENT_CONFIG = {
  agents: {
    executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
    executorText: { host: "text-host", model: "provider/text-executor-model", thinking: "medium" },
    orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
    verifier: [{ host: "verify-a", model: "provider/verifier-a", thinking: "medium" }],
  },
  dispatch: {
    command: "test-dispatch --worktree",
    agent: "test-agent",
    promptPrefix: "Read AGENTS.override.md first.",
    closeCommand: "test-close --handle <id>",
    resumeCommand: "test-resume --stopped",
    verifyReceiptCommand: "node .rope/host-verify.mjs <dispatch_id> <task_id> <handle>",
  },
};

function defaultHostRecord(overrides = {}) {
  return {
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
        ...(overrides.dispatch ?? {}),
      },
      worker: {
        dispatchId: "ctx-ver-1",
        state: "succeeded",
        stage: "settled",
        agentTerminalHandle: "ver-1",
        startOptions: {
          launch: {
            requested: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
            effective: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
          },
        },
        ...(overrides.worker ?? {}),
      },
      projection: {
        stage: { worker: "succeeded", dispatch: "completed" },
        outcome: "succeeded",
        ...(overrides.projection ?? {}),
      },
    },
  };
}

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

function runGate(args, extraEnv = null) {
  const result = spawnSync(process.execPath, [GATE, ...args], {
    encoding: "utf8",
    ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
  });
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

function makeFixture({ check = 'node -e "process.exit(0)"', handles = null, dispatchExtra = null, delivery = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "delivery-gate-"));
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
  if (delivery) config.delivery = delivery;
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
  git(coordinator, ["add", "."]);
  git(coordinator, ["commit", "-m", "base"]);
  write(manifestPath, JSON.stringify(manifest, null, 2));
  write(join(coordinator, ".rope", "host-record.json"), JSON.stringify(defaultHostRecord(), null, 2));
  write(
    join(coordinator, ".rope", "host-verify.mjs"),
    [
      'import { readFileSync } from "node:fs";',
      'const record = JSON.parse(readFileSync(new URL("./host-record.json", import.meta.url), "utf8"));',
      "process.stdout.write(JSON.stringify(record));",
      "",
    ].join("\n"),
  );
  git(coordinator, ["worktree", "add", "-b", "feature", candidate, "main"]);

  write(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  git(candidate, ["add", "src/impl.js"]);
  git(candidate, ["commit", "-m", "candidate change"]);
  const candidateSha = git(candidate, ["rev-parse", "HEAD"]).toLowerCase();
  const manifestSha = sha256(readFileSync(manifestPath));
  const defaultHandles = handles ?? { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" };

  write(dispatchPath, JSON.stringify({
    issue: SLUG,
    candidateSha,
    manifestSha256: manifestSha,
    handles: defaultHandles,
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: defaultHandles.verifier,
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
    },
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
    "merge",
    "--check-only",
    "--coordinator", fixture.coordinator,
    "--candidate", fixture.candidate,
    "--issue", SLUG,
    ...extra,
  ];
}

function writeApproval(fixture, overrides = {}) {
  const { fileName = "approval.json", ...fields } = overrides;
  const approvalPath = join(fixture.issueDir, fileName);
  write(
    approvalPath,
    JSON.stringify(
      {
        action: "merge",
        sha: fixture.candidateSha,
        approvedBy: "user:gate-test",
        quote: "I approve this delivery action.",
        approvedAt: new Date().toISOString(),
        targetBranch: "main",
        ...fields,
      },
      null,
      2
    )
  );
  return approvalPath;
}

function addRemote(fixture, name = "origin") {
  const remote = join(fixture.root, `${name}.git`);
  mkdirSync(remote, { recursive: true });
  git(remote, ["init", "--bare"]);
  git(fixture.coordinator, ["remote", "add", name, remote]);
  return remote;
}

function acceptSha(fixture, sha) {
  const verdict = [
    `Candidate-SHA: ${sha}`,
    `Manifest-SHA256: ${fixture.manifestSha}`,
    "Verifier-Handle: ver-1",
    "VERDICT: PASS",
    "",
    "fresh independent verifier pass",
  ].join("\n");
  write(join(fixture.issueDir, `verdict-${sha}.md`), verdict);
  const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
  dispatch.candidateSha = sha;
  dispatch.manifestSha256 = fixture.manifestSha;
  dispatch.verdictSha256 = sha256(verdict);
  write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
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
      "--approval", writeApproval(fixture),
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
        "--approval", writeApproval(fixture),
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
        "merge",
        "--check-only",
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

test("delivery-gate script stays repository-agnostic and host-agnostic", () => {
  const source = readFileSync(GATE, "utf8");
  for (const needle of ["pi-extensions", "role-rope", "/Users/", "magpie", "overrideFile"]) {
    assert.ok(!source.includes(needle), `delivery-gate.mjs must not contain ${needle}`);
  }
  assert.doesNotMatch(source, /\borca\b/i);
  assert.doesNotMatch(source, /\bpi\b/);
});

test("copied project gate checks an ordinary fixture project", () => {
  const fixture = makeFixture();
  try {
    const installed = join(fixture.coordinator, ".rope", "scripts", "delivery-gate.mjs");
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
        "merge",
        "--check-only",
        "--coordinator", fixture.coordinator,
        "--candidate-sha", fixture.candidateSha,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PASS G5/);
      const worktrees = git(fixture.coordinator, ["worktree", "list", "--porcelain"]);
      assert.equal(worktrees.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length, 1);
      assert.doesNotMatch(worktrees, /delivery-gate-wt-/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ check: 'node -e "process.exit(1)"' });
    try {
      git(fixture.coordinator, ["worktree", "remove", "--force", fixture.candidate]);
      const result = runGate([
        "merge",
        "--check-only",
        "--coordinator", fixture.coordinator,
        "--candidate-sha", fixture.candidateSha,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 1);
      assert.match(result.output, /FAIL G5/);
      const worktrees = git(fixture.coordinator, ["worktree", "list", "--porcelain"]);
      assert.equal(worktrees.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length, 1);
      assert.doesNotMatch(worktrees, /delivery-gate-wt-/);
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
        "--approval", writeApproval(fixture),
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
        "--approval", writeApproval(fixture),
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
        "--approval", writeApproval(fixture),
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

function makeRunLogFixture(extra = {}) {
  const fixture = makeFixture({
    check: (root) =>
      `node -e 'require("fs").appendFileSync(process.argv[1], "run\\n")' ${JSON.stringify(join(root, "runs.log"))}`,
    ...extra,
  });
  const runsPath = join(fixture.root, "runs.log");
  const runCount = () =>
    existsSync(runsPath) ? readFileSync(runsPath, "utf8").trim().split("\n").filter(Boolean).length : 0;
  return { ...fixture, runsPath, runCount };
}

test("project check PASS is reused across precheck and merge for same eligible input", () => {
  {
    const fixture = makeRunLogFixture();
    try {
      const first = runGate(checkArgs(fixture));
      assert.equal(first.status, 0, first.output);
      assert.match(first.output, /PASS G5: check command exited 0/);
      assert.equal(fixture.runCount(), 1);

      const second = runGate(checkArgs(fixture));
      assert.equal(second.status, 0, second.output);
      assert.match(second.output, /PASS G5: project check PASS reused/);
      assert.equal(fixture.runCount(), 1);

      const merged = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--target-branch", "main",
        "--approval", writeApproval(fixture),
      ]);
      assert.equal(merged.status, 0, merged.output);
      assert.match(merged.output, /PASS G5: project check PASS reused/);
      assert.equal(fixture.runCount(), 1);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      const checkOnly = runGate([
        "merge",
        "--check-only",
        "--coordinator", fixture.coordinator,
        "--candidate-sha", fixture.candidateSha,
        "--issue", SLUG,
      ]);
      assert.equal(checkOnly.status, 0, checkOnly.output);
      assert.equal(fixture.runCount(), 1);

      const merged = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate-sha", fixture.candidateSha,
        "--issue", SLUG,
        "--approval", writeApproval(fixture),
      ]);
      assert.equal(merged.status, 0, merged.output);
      assert.match(merged.output, /PASS G5: project check PASS reused/);
      assert.equal(fixture.runCount(), 1);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
    } finally {
      fixture.cleanup();
    }
  }
});

test("project check cache invalidates on every changed or unprovable input", () => {
  {
    const fixture = makeRunLogFixture();
    try {
      const first = runGate(checkArgs(fixture));
      assert.equal(first.status, 0, first.output);
      assert.equal(fixture.runCount(), 1);
      const configPath = join(fixture.coordinator, ".rope", "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      config.check += " # command-v2";
      write(configPath, JSON.stringify(config, null, 2));
      const changed = runGate(checkArgs(fixture));
      assert.equal(changed.status, 1, changed.output);
      assert.match(changed.output, /PASS G5: check command exited 0 \(cache miss: resolved check command changed\)/);
      assert.equal(fixture.runCount(), 2);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(fixture.runCount(), 1);
      const configPath = join(fixture.coordinator, ".rope", "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      config.seats = { executor: 2, verifier: 1 };
      write(configPath, JSON.stringify(config, null, 2));
      const changed = runGate(checkArgs(fixture));
      assert.equal(changed.status, 1, changed.output);
      assert.match(changed.output, /PASS G5: check command exited 0 \(cache miss: config changed\)/);
      assert.equal(fixture.runCount(), 2);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(fixture.runCount(), 1);
      write(join(fixture.coordinator, "scripts", "check.mjs"), "process.exit(0);\n// changed\n");
      const changed = runGate(checkArgs(fixture));
      assert.equal(changed.status, 1, changed.output);
      assert.match(changed.output, /PASS G5: check command exited 0 \(cache miss: check scripts changed\)/);
      assert.equal(fixture.runCount(), 2);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(fixture.runCount(), 1);
      write(join(fixture.candidate, "src", "impl.js"), "export const value = 5;\n");
      git(fixture.candidate, ["add", "src/impl.js"]);
      git(fixture.candidate, ["commit", "-m", "new candidate"]);
      const changed = runGate(checkArgs(fixture));
      assert.equal(changed.status, 1, changed.output);
      assert.match(changed.output, /PASS G5: check command exited 0 \(cache miss: candidate SHA changed\)/);
      assert.equal(fixture.runCount(), 2);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(fixture.runCount(), 1);
      const alt = join(fixture.root, "candidate-alt");
      git(fixture.coordinator, ["worktree", "add", "--detach", alt, fixture.candidateSha]);
      const moved = runGate([
        "merge",
        "--check-only",
        "--coordinator", fixture.coordinator,
        "--candidate", alt,
        "--issue", SLUG,
      ]);
      assert.equal(moved.status, 0, moved.output);
      assert.match(moved.output, /PASS G5: check command exited 0 \(cache miss: execution directory changed\)/);
      assert.equal(fixture.runCount(), 2);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(fixture.runCount(), 1);
      write(join(fixture.candidate, "AGENTS.override.md"), "override v1\n");
      const changed = runGate(checkArgs(fixture));
      assert.equal(changed.status, 0, changed.output);
      assert.match(changed.output, /PASS G5: check command exited 0 \(cache miss: worktree state changed\)/);
      assert.equal(fixture.runCount(), 2);

      const repeated = runGate(checkArgs(fixture));
      assert.equal(repeated.status, 0, repeated.output);
      assert.match(repeated.output, /PASS G5: project check PASS reused/);
      assert.equal(fixture.runCount(), 2);

      write(join(fixture.coordinator, ".git", "info", "exclude"), "/ignored.log\n");
      write(join(fixture.candidate, "ignored.log"), "untracked ignored input\n");
      const unprovable = runGate(checkArgs(fixture));
      assert.equal(unprovable.status, 0, unprovable.output);
      assert.match(unprovable.output, /PASS G5: check command exited 0 \(cache miss: ignored files present/);
      assert.equal(fixture.runCount(), 3);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(fixture.runCount(), 1);
      const changed = runGate(checkArgs(fixture), { GATE_CACHE_ENV_MARKER: "changed" });
      assert.equal(changed.status, 0, changed.output);
      assert.match(changed.output, /PASS G5: check command exited 0 \(cache miss: environment variables changed\)/);
      assert.equal(fixture.runCount(), 2);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({
      check: (root) => {
        const toolPath = join(root, "check-tool.sh");
        write(
          toolPath,
          `#!/bin/sh\nprintf 'run\\n' >> ${JSON.stringify(join(root, "runs.log"))}\n`,
        );
        chmodSync(toolPath, 0o755);
        return JSON.stringify(toolPath);
      },
    });
    try {
      const runsPath = join(fixture.root, "runs.log");
      const runCount = () =>
        existsSync(runsPath) ? readFileSync(runsPath, "utf8").trim().split("\n").filter(Boolean).length : 0;
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(runCount(), 1);
      const toolPath = join(fixture.root, "check-tool.sh");
      write(
        toolPath,
        `#!/bin/sh\nprintf 'run\\n' >> ${JSON.stringify(runsPath)}\nprintf 'changed\\n' >> ${JSON.stringify(join(fixture.root, "tool.log"))}\n`,
      );
      const changed = runGate(checkArgs(fixture));
      assert.equal(changed.status, 0, changed.output);
      assert.match(changed.output, /PASS G5: check command exited 0 \(cache miss: toolchain changed\)/);
      assert.equal(runCount(), 2);
    } finally {
      fixture.cleanup();
    }
  }
});

test("failed or unprovable project checks are never cached as PASS", () => {
  {
    const failing = makeFixture({
      check: (root) =>
        `node -e 'require("fs").appendFileSync(process.argv[1], "run\\n");process.exit(1)' ${JSON.stringify(join(root, "runs.log"))}`,
    });
    try {
      const runsPath = join(failing.root, "runs.log");
      for (let index = 0; index < 2; index += 1) {
        const result = runGate(checkArgs(failing));
        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /FAIL G5/);
        assert.match(result.output, /cache miss: no cached project check PASS/);
      }
      assert.equal(readFileSync(runsPath, "utf8").trim().split("\n").length, 2);
      assert.equal(existsSync(join(failing.issueDir, "check-cache.json")), false);
    } finally {
      failing.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      assert.equal(runGate(checkArgs(fixture)).status, 0);
      assert.equal(fixture.runCount(), 1);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), true);
      const configPath = join(fixture.coordinator, ".rope", "config.json");
      const originalConfig = readFileSync(configPath);
      const config = JSON.parse(originalConfig.toString("utf8"));
      config.check = `node -e 'require("fs").appendFileSync(process.argv[1], "run\\n");process.exit(1)' ${JSON.stringify(fixture.runsPath)}`;
      write(configPath, JSON.stringify(config, null, 2));
      const failed = runGate(checkArgs(fixture));
      assert.equal(failed.status, 1, failed.output);
      assert.match(failed.output, /FAIL G5/);
      assert.equal(fixture.runCount(), 2);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), false);

      writeFileSync(configPath, originalConfig);
      const restored = runGate(checkArgs(fixture));
      assert.equal(restored.status, 0, restored.output);
      assert.match(restored.output, /PASS G5: check command exited 0 \(cache miss: no cached project check PASS\)/);
      assert.equal(fixture.runCount(), 3);
    } finally {
      fixture.cleanup();
    }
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
      "--approval", writeApproval(fixture),
      "--waive", "G5", "--reason", "manual check done",
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("dry-run validates optional delivery config fields", () => {
  const fixture = makeFixture();
  try {
    const config = JSON.parse(readFileSync(join(fixture.coordinator, ".rope", "config.json"), "utf8"));
    config.delivery = {
      mainBranch: "main",
      remote: "origin",
      versionCommand: "echo 1.2.3",
      publishCommand: "echo published",
      tagPrefix: "v",
    };
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify(config));
    const ok = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(ok.status, 0, ok.output);

    config.delivery = "bad";
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify(config));
    const badObject = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(badObject.status, 1, badObject.output);
    assert.match(badObject.output, /config\.delivery must be an object/);

    config.delivery = { mainBranch: "  " };
    write(join(fixture.coordinator, ".rope", "config.json"), JSON.stringify(config));
    const badField = runGate(["dry-run", "--repo", fixture.coordinator]);
    assert.equal(badField.status, 1, badField.output);
    assert.match(badField.output, /config\.delivery\.mainBranch must be a non-empty string/);
  } finally {
    fixture.cleanup();
  }
});

test("merge requires valid approval bound to candidate SHA and main branch", () => {
  const fixture = makeFixture();
  try {
    const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const mergeArgs = (extra = []) => [
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      ...extra,
    ];

    const missing = runGate(mergeArgs());
    assert.equal(missing.status, 1, missing.output);
    assert.match(missing.output, /FAIL APPROVAL/);
    assert.match(missing.output, /--approval/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);

    const badSha = runGate(mergeArgs(["--approval", writeApproval(fixture, { sha: "a".repeat(40) })]));
    assert.equal(badSha.status, 1, badSha.output);
    assert.match(badSha.output, /FAIL APPROVAL/);
    assert.match(badSha.output, /does not match expected/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);

    const badAction = runGate(mergeArgs(["--approval", writeApproval(fixture, { action: "push" })]));
    assert.equal(badAction.status, 1, badAction.output);
    assert.match(badAction.output, /FAIL APPROVAL/);
    assert.match(badAction.output, /does not match merge/);

    const badBranch = runGate(mergeArgs([
      "--approval",
      writeApproval(fixture, { targetBranch: "feature", fileName: "approval-branch.json" }),
    ]));
    assert.equal(badBranch.status, 1, badBranch.output);
    assert.match(badBranch.output, /FAIL APPROVAL/);
    assert.match(badBranch.output, /targetBranch/);

    const expired = runGate(mergeArgs([
      "--approval",
      writeApproval(fixture, {
        expiresAt: "2000-01-01T00:00:00Z",
        fileName: "approval-expired.json",
      }),
    ]));
    assert.equal(expired.status, 1, expired.output);
    assert.match(expired.output, /FAIL APPROVAL/);
    assert.match(expired.output, /expired/);

    const badDate = runGate(mergeArgs([
      "--approval",
      writeApproval(fixture, { approvedAt: "not-a-date", fileName: "approval-date.json" }),
    ]));
    assert.equal(badDate.status, 1, badDate.output);
    assert.match(badDate.output, /FAIL APPROVAL/);
    assert.match(badDate.output, /approvedAt/);

    for (const [index, invalid] of [
      "2026-13-45T00:00:00Z",
      "2026-02-30T12:00:00Z",
      "2026-01-01T25:00:00Z",
      "2026-01-01T00:00:00+25:00",
    ].entries()) {
      const overflow = runGate(mergeArgs([
        "--approval",
        writeApproval(fixture, {
          approvedAt: invalid,
          fileName: `approval-overflow-${index}.json`,
        }),
      ]));
      assert.equal(overflow.status, 1, overflow.output);
      assert.match(overflow.output, /FAIL APPROVAL/);
      assert.match(overflow.output, /approvedAt/);
    }

    const badExpiry = runGate(mergeArgs([
      "--approval",
      writeApproval(fixture, {
        expiresAt: "2026-02-30T00:00:00Z",
        fileName: "approval-expiry-date.json",
      }),
    ]));
    assert.equal(badExpiry.status, 1, badExpiry.output);
    assert.match(badExpiry.output, /FAIL APPROVAL/);
    assert.match(badExpiry.output, /expiresAt/);

    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
    const merged = runGate(mergeArgs(["--approval", writeApproval(fixture)]));
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, /PASS APPROVAL/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("merge rejects non-main target and supports configured main branch", () => {
  const fixture = makeFixture();
  try {
    const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const rejected = runGate([
      "merge",
      "--check-only",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--target-branch", "feature",
    ]);
    assert.equal(rejected.status, 1, rejected.output);
    assert.match(rejected.output, /FAIL BRANCH/);
    assert.match(rejected.output, /not the configured main branch/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
  } finally {
    fixture.cleanup();
  }

  const custom = makeFixture({ delivery: { mainBranch: "trunk" } });
  try {
    git(custom.coordinator, ["branch", "trunk", "main"]);
    git(custom.coordinator, ["checkout", "trunk"]);
    const result = runGate([
      "merge",
      "--coordinator", custom.coordinator,
      "--candidate", custom.candidate,
      "--issue", SLUG,
      "--approval", writeApproval(custom, { targetBranch: undefined }),
    ]);
    assert.equal(result.status, 0, result.output);
    assert.equal(git(custom.coordinator, ["rev-parse", "trunk"]).toLowerCase(), custom.candidateSha);
  } finally {
    custom.cleanup();
  }
});

test("push requires main branch, clean tree, bound approval, and configured remote", () => {
  {
    const fixture = makeFixture();
    try {
      const remote = addRemote(fixture);
      const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
      acceptSha(fixture, head);
      const approval = writeApproval(fixture, { action: "push", sha: head });
      const result = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PUSHED main to origin/);
      assert.equal(git(remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), head);

      const wrongBranch = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "push", sha: head, targetBranch: "feature", fileName: "approval-branch.json" }),
      ]);
      assert.equal(wrongBranch.status, 1, wrongBranch.output);
      assert.match(wrongBranch.output, /FAIL APPROVAL/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const remote = addRemote(fixture);
      const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
      write(join(fixture.coordinator, "junk.txt"), "untracked\n");
      const dirty = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "push", sha: head }),
      ]);
      assert.equal(dirty.status, 1, dirty.output);
      assert.match(dirty.output, /FAIL CLEAN/);
      assert.match(dirty.output, /junk\.txt/);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const remote = addRemote(fixture);
      const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 10;\n");
      const dirty = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "push", sha: head }),
      ]);
      assert.equal(dirty.status, 1, dirty.output);
      assert.match(dirty.output, /FAIL CLEAN/);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const remote = addRemote(fixture);
      const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
      const mismatch = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "push", sha: "b".repeat(40) }),
      ]);
      assert.equal(mismatch.status, 1, mismatch.output);
      assert.match(mismatch.output, /FAIL APPROVAL/);
      assert.match(mismatch.output, /does not match expected/);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);

      git(fixture.coordinator, ["checkout", "-b", "side-push"]);
      const nonMain = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "push", sha: head }),
      ]);
      assert.equal(nonMain.status, 1, nonMain.output);
      assert.match(nonMain.output, /FAIL BRANCH/);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ delivery: { remote: "upstream" } });
    try {
      const upstream = addRemote(fixture, "upstream");
      const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
      acceptSha(fixture, head);
      const result = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "push", sha: head }),
      ]);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PUSHED main to upstream/);
      assert.equal(git(upstream, ["rev-parse", "refs/heads/main"]).toLowerCase(), head);
    } finally {
      fixture.cleanup();
    }
  }
});

function makePublishFixture({ delivery = {}, check = null, tag = "v1.2.3" } = {}) {
  const baseDelivery = {
    versionCommand: "node -e \"console.log('1.2.3')\"",
    publishCommand: "node -e \"require('fs').writeFileSync('published.txt', 'ok')\"",
    ...delivery,
  };
  const fixture = makeFixture({
    check: check ?? 'node -e "process.exit(0)"',
    delivery: baseDelivery,
  });
  const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
  if (tag !== null) git(fixture.coordinator, ["tag", tag, head]);
  acceptSha(fixture, head);
  return { ...fixture, head };
}

function publishApproval(fixture, overrides = {}) {
  return writeApproval(fixture, {
    action: "publish",
    sha: fixture.head,
    version: "1.2.3",
    tag: "v1.2.3",
    ...overrides,
  });
}

test("publish requires main branch, approval, version/tag binding, check, and publishCommand", () => {
  {
    const fixture = makePublishFixture();
    try {
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PUBLISHED 1\.2\.3 \(v1\.2\.3\)/);
      assert.equal(readFileSync(join(fixture.coordinator, "published.txt"), "utf8"), "ok");
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture({ delivery: { tagPrefix: "release-" }, tag: "release-1.2.3" });
    try {
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture, { tag: "release-1.2.3" }),
      ]);
      assert.equal(result.status, 0, result.output);
      assert.equal(readFileSync(join(fixture.coordinator, "published.txt"), "utf8"), "ok");
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture({ delivery: { publishCommand: undefined } });
    try {
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL PUBLISH/);
      assert.match(result.output, /publishCommand/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture({ delivery: { versionCommand: undefined } });
    try {
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL VERSION/);
      assert.match(result.output, /versionCommand/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture();
    try {
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture, { version: "9.9.9", tag: "v9.9.9" }),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL VERSION/);
      assert.match(result.output, /does not match versionCommand/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture();
    try {
      const wrongTag = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture, { tag: "v9.9.9" }),
      ]);
      assert.equal(wrongTag.status, 1, wrongTag.output);
      assert.match(wrongTag.output, /FAIL TAG/);
      assert.match(wrongTag.output, /does not match expected/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);

      git(fixture.coordinator, ["tag", "-d", "v1.2.3"]);
      git(fixture.coordinator, ["tag", "v1.2.3", fixture.candidateSha]);
      const wrongCommit = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(wrongCommit.status, 1, wrongCommit.output);
      assert.match(wrongCommit.output, /FAIL TAG/);
      assert.match(wrongCommit.output, /points to/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture({ check: 'node -e "process.exit(1)"' });
    try {
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL CHECK/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture();
    try {
      git(fixture.coordinator, ["checkout", "-b", "side-publish"]);
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL BRANCH/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture();
    try {
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 11;\n");
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL CLEAN/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture();
    try {
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture, { action: "push" }),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.match(result.output, /does not match publish/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }
});

function makePrepareFixture({ rawVerdict = "VERDICT: PASS\nAll acceptance checks passed.\n" } = {}) {
  const fixture = makeFixture();
  unlinkSync(fixture.dispatchPath);
  const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
  unlinkSync(verdictPath);
  writeFileSync(verdictPath, rawVerdict);
  const verdictSourcePath = join(fixture.root, "verifier-report.md");
  writeFileSync(verdictSourcePath, rawVerdict);
  const evidencePath = join(fixture.root, "evidence.json");
  return { ...fixture, verdictPath, verdictSourcePath, evidencePath };
}

function prepareAuthorization(overrides = {}) {
  return {
    actions: ["merge"],
    approvedBy: "user:gate-test",
    quote: "I approve this delivery action.",
    approvedAt: new Date().toISOString(),
    ...overrides,
  };
}

function writePrepareEvidence(fixture, overrides = {}) {
  const { authorization, ...rest } = overrides;
  const evidence = {
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: "ver-1",
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
    },
    seats: { executor: 1, verifier: 1 },
    model: "test-model",
    segment: "slice-1",
    ...rest,
  };
  if (authorization !== undefined) evidence.authorization = authorization;
  write(fixture.evidencePath, JSON.stringify(evidence, null, 2));
  return fixture.evidencePath;
}

function prepareArgs(fixture, extra = []) {
  return [
    "prepare",
    "--coordinator", fixture.coordinator,
    "--issue", SLUG,
    "--candidate-sha", fixture.candidateSha,
    "--evidence", fixture.evidencePath,
    ...extra,
  ];
}

test("prepare binds existing verifier handoff in dispatch and writes scoped approvals without delivering", () => {
  const fixture = makePrepareFixture();
  try {
    const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const authorization = prepareAuthorization({
      actions: ["merge", "push"],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    writePrepareEvidence(fixture, { authorization });

    const prepared = runGate(prepareArgs(fixture));
    assert.equal(prepared.status, 0, prepared.output);
    assert.match(prepared.output, /PASS PREPARE/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);

    const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
    assert.equal(dispatch.issue, SLUG);
    assert.equal(dispatch.candidateSha, fixture.candidateSha);
    assert.equal(dispatch.manifestSha256, fixture.manifestSha);
    assert.deepEqual(dispatch.handles, {
      executor: "exec-1",
      verifier: "ver-1",
      orchestrator: "orch-1",
    });
    assert.deepEqual(dispatch.seats, { executor: 1, verifier: 1 });

    const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
    const verdictText = readFileSync(verdictPath, "utf8");
    assert.equal(verdictText, "VERDICT: PASS\nAll acceptance checks passed.\n");
    assert.equal(dispatch.verdictSha256, sha256(readFileSync(verdictPath)));

    for (const action of ["merge", "push"]) {
      const approval = JSON.parse(readFileSync(join(fixture.issueDir, `approval-${action}.json`), "utf8"));
      assert.equal(approval.action, action);
      assert.equal(approval.sha, fixture.candidateSha);
      assert.equal(approval.approvedBy, authorization.approvedBy);
      assert.equal(approval.quote, authorization.quote);
      assert.equal(approval.approvedAt, authorization.approvedAt);
      assert.equal(approval.expiresAt, authorization.expiresAt);
      assert.equal(approval.targetBranch, "main");
    }
    assert.equal(existsSync(join(fixture.issueDir, "approval-publish.json")), false);
    assert.equal(existsSync(join(fixture.issueDir, "approval.json")), false);

    const checked = runGate([
      "merge",
      "--check-only",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
    ]);
    assert.equal(checked.status, 0, checked.output);
    for (const id of ["G1", "G2", "G3", "G4", "G5", "H1", "F1"]) {
      assert.match(checked.output, new RegExp(`PASS ${id}`));
    }
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);

    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", join(fixture.issueDir, "approval-merge.json"),
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, /PASS APPROVAL/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "--verify", "main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("prepare preserves existing canonical verdict bytes and line endings exactly", () => {
  const raw = Buffer.from("VERDICT: PASS\r\n原因：两项验收通过\r\n- bullet\r\nno trailing newline", "utf8");
  const fixture = makePrepareFixture({ rawVerdict: raw });
  try {
    writePrepareEvidence(fixture);
    const prepared = runGate(prepareArgs(fixture));
    assert.equal(prepared.status, 0, prepared.output);
    const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
    assert.ok(readFileSync(verdictPath).equals(raw));
    const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
    assert.equal(dispatch.verdictSha256, sha256(raw));
  } finally {
    fixture.cleanup();
  }
});

test("prepare accepts formal verdict with shorthand reason and fails closed on wrong SHA, unknown action, and expired authorization", () => {
  {
    const fixture = makePrepareFixture({ rawVerdict: "VERDICT: PASS -- shorthand reason\n" });
    try {
      writePrepareEvidence(fixture, { authorization: prepareAuthorization() });
      const result = runGate(prepareArgs(fixture));
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PASS PREPARE/);
      assert.doesNotMatch(result.output, /FAIL VERDICT/);
      assert.equal(existsSync(fixture.dispatchPath), true);
      assert.equal(existsSync(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`)), true);
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), true);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePrepareFixture();
    try {
      const verdictBefore = readFileSync(fixture.verdictPath);
      writePrepareEvidence(fixture, { authorization: prepareAuthorization() });
      const badFormat = runGate([
        "prepare",
        "--coordinator", fixture.coordinator,
        "--issue", SLUG,
        "--candidate-sha", "not-a-sha",
        "--evidence", fixture.evidencePath,
      ]);
      assert.equal(badFormat.status, 1, badFormat.output);
      assert.match(badFormat.output, /FAIL CANDIDATE/);
      const missing = runGate([
        "prepare",
        "--coordinator", fixture.coordinator,
        "--issue", SLUG,
        "--candidate-sha", "a".repeat(40),
        "--evidence", fixture.evidencePath,
      ]);
      assert.equal(missing.status, 1, missing.output);
      assert.match(missing.output, /FAIL CANDIDATE/);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.ok(readFileSync(fixture.verdictPath).equals(verdictBefore));
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePrepareFixture();
    try {
      const verdictBefore = readFileSync(fixture.verdictPath);
      writePrepareEvidence(fixture, {
        authorization: prepareAuthorization({ actions: ["merge", "force"] }),
      });
      const unknown = runGate(prepareArgs(fixture));
      assert.equal(unknown.status, 1, unknown.output);
      assert.match(unknown.output, /FAIL EVIDENCE/);
      assert.match(unknown.output, /unknown authorization action/);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.ok(readFileSync(fixture.verdictPath).equals(verdictBefore));
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePrepareFixture();
    try {
      const verdictBefore = readFileSync(fixture.verdictPath);
      writePrepareEvidence(fixture, {
        authorization: prepareAuthorization({ expiresAt: "2000-01-01T00:00:00Z" }),
      });
      const expired = runGate(prepareArgs(fixture));
      assert.equal(expired.status, 1, expired.output);
      assert.match(expired.output, /FAIL APPROVAL/);
      assert.match(expired.output, /expired/);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.ok(readFileSync(fixture.verdictPath).equals(verdictBefore));
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
    } finally {
      fixture.cleanup();
    }
  }
});

test("prepare rejects frozen manifest blob mismatch without rewriting manifest", () => {
  const fixture = makePrepareFixture();
  try {
    const manifestBefore = readFileSync(fixture.manifestPath);
    write(join(fixture.candidate, "docs", "criteria.md"), "# changed criteria\n");
    git(fixture.candidate, ["add", "docs/criteria.md"]);
    git(fixture.candidate, ["commit", "-m", "change candidate criteria"]);
    const movedSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
    writePrepareEvidence(fixture, { authorization: prepareAuthorization() });
    const result = runGate([
      "prepare",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--candidate-sha", movedSha,
      "--evidence", fixture.evidencePath,
    ]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL MANIFEST/);
    assert.match(result.output, /criteria blob mismatch/);
    assert.ok(readFileSync(fixture.manifestPath).equals(manifestBefore));
    assert.equal(existsSync(fixture.dispatchPath), false);
    assert.equal(existsSync(join(fixture.issueDir, `verdict-${movedSha}.md`)), false);
  } finally {
    fixture.cleanup();
  }
});

test("prepare records FAIL verdict evidence without turning it into PASS", () => {
  const fixture = makePrepareFixture({ rawVerdict: "VERDICT: FAIL\nAcceptance failed: criteria mismatch.\n" });
  try {
    const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    writePrepareEvidence(fixture);
    const prepared = runGate(prepareArgs(fixture));
    assert.equal(prepared.status, 0, prepared.output);
    const verdictPath = fixture.verdictPath;
    const verdictText = readFileSync(verdictPath, "utf8");
    assert.equal(verdictText, "VERDICT: FAIL\nAcceptance failed: criteria mismatch.\n");
    assert.doesNotMatch(verdictText, /VERDICT: PASS/);
    const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
    assert.equal(dispatch.verdictSha256, sha256(readFileSync(verdictPath)));
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);

    const checked = runGate([
      "merge",
      "--check-only",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
    ]);
    assert.equal(checked.status, 1, checked.output);
    assert.match(checked.output, /FAIL G1/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
  } finally {
    fixture.cleanup();
  }
});

test("prepare writes no approvals without authorization and requires publish version/tag", () => {
  {
    const fixture = makePrepareFixture();
    try {
      writePrepareEvidence(fixture);
      const prepared = runGate(prepareArgs(fixture));
      assert.equal(prepared.status, 0, prepared.output);
      const files = readdirSync(fixture.issueDir).sort();
      assert.deepEqual(files, ["dispatch.json", "manifest.json", `verdict-${fixture.candidateSha}.md`]);
      assert.equal(files.some((name) => name.startsWith("approval")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePrepareFixture();
    try {
      writePrepareEvidence(fixture, { authorization: prepareAuthorization({ actions: ["publish"] }) });
      const missing = runGate(prepareArgs(fixture));
      assert.equal(missing.status, 1, missing.output);
      assert.match(missing.output, /FAIL EVIDENCE/);
      assert.match(missing.output, /publish requires non-empty version and tag/);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.equal(readFileSync(fixture.verdictPath, "utf8"), "VERDICT: PASS\nAll acceptance checks passed.\n");

      writePrepareEvidence(fixture, {
        authorization: prepareAuthorization({ actions: ["publish"], version: "1.2.3", tag: "v1.2.3" }),
      });
      const prepared = runGate(prepareArgs(fixture));
      assert.equal(prepared.status, 0, prepared.output);
      const approval = JSON.parse(readFileSync(join(fixture.issueDir, "approval-publish.json"), "utf8"));
      assert.equal(approval.action, "publish");
      assert.equal(approval.version, "1.2.3");
      assert.equal(approval.tag, "v1.2.3");
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
    } finally {
      fixture.cleanup();
    }
  }
});

test("prepare rejects inconsistent existing evidence and reruns identically", () => {
  const fixture = makePrepareFixture();
  try {
    const verdictBefore = readFileSync(fixture.verdictPath);
    writePrepareEvidence(fixture, { authorization: prepareAuthorization() });
    write(fixture.dispatchPath, JSON.stringify({ stale: true }));
    const conflict = runGate(prepareArgs(fixture));
    assert.equal(conflict.status, 1, conflict.output);
    assert.match(conflict.output, /refusing to overwrite existing evidence/);
    assert.equal(readFileSync(fixture.dispatchPath, "utf8"), JSON.stringify({ stale: true }));
    assert.ok(readFileSync(fixture.verdictPath).equals(verdictBefore));
    assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);

    unlinkSync(fixture.dispatchPath);
    const first = runGate(prepareArgs(fixture));
    assert.equal(first.status, 0, first.output);
    const verdictPath = fixture.verdictPath;
    const approvalPath = join(fixture.issueDir, "approval-merge.json");
    const snapshot = [
      readFileSync(fixture.dispatchPath),
      readFileSync(verdictPath),
      readFileSync(approvalPath),
    ];
    assert.ok(snapshot[1].equals(verdictBefore));
    const rerun = runGate(prepareArgs(fixture));
    assert.equal(rerun.status, 0, rerun.output);
    assert.ok(readFileSync(fixture.dispatchPath).equals(snapshot[0]));
    assert.ok(readFileSync(verdictPath).equals(snapshot[1]));
    assert.ok(readFileSync(approvalPath).equals(snapshot[2]));

    write(approvalPath, JSON.stringify({ stale: true }));
    const approvalConflict = runGate(prepareArgs(fixture));
    assert.equal(approvalConflict.status, 1, approvalConflict.output);
    assert.match(approvalConflict.output, /refusing to overwrite existing evidence/);
    assert.equal(readFileSync(approvalPath, "utf8"), JSON.stringify({ stale: true }));
    assert.ok(readFileSync(fixture.dispatchPath).equals(snapshot[0]));
    assert.ok(readFileSync(verdictPath).equals(snapshot[1]));
  } finally {
    fixture.cleanup();
  }
});

test("format-only report defects stay advisory while missing acceptance and wildcard approvals block", () => {
  {
    const fixture = makeFixture();
    try {
      const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      unlinkSync(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`));
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--approval", writeApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL G1/);
      assert.match(result.output, /FAIL H1/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      write(verdictPath, [
        `Candidate-SHA: ${fixture.candidateSha}`,
        `Manifest-SHA256: ${fixture.manifestSha}`,
        "Verifier-Handle: ver-1",
        "",
        "VERDICT: PASS",
        "",
        "raw verifier output",
      ].join("\n"));
      const approvalPath = join(fixture.issueDir, "approval-format.json");
      write(approvalPath, JSON.stringify({
        action: "merge",
        sha: fixture.candidateSha,
        approvedBy: " user:format ",
        quote: " I approve this merge. ",
        approvedAt: new Date().toISOString(),
        annotation: "extra formatting field",
      }, null, 2));
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--approval", approvalPath,
      ]);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /FORMAT \(advisory\)/);
      assert.match(result.output, /PASS APPROVAL/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
      assert.notEqual(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      write(verdictPath, readFileSync(verdictPath, "utf8").replace(
        `Candidate-SHA: ${fixture.candidateSha}`,
        `Candidate-SHA: ${"b".repeat(40)}`,
      ));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /Candidate-SHA .* does not match candidate/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      const lines = readFileSync(verdictPath, "utf8").split("\n");
      const withoutHeaderManifest = lines.filter((line) => !line.startsWith("Manifest-SHA256:"));
      withoutHeaderManifest.push(`Manifest-SHA256: ${fixture.manifestSha}`);
      write(verdictPath, withoutHeaderManifest.join("\n"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /no Manifest-SHA256/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const booleanApproval = join(fixture.issueDir, "approval-boolean.json");
      write(booleanApproval, "true\n");
      for (const [index, approvalPath] of [
        booleanApproval,
        writeApproval(fixture, { approvedBy: "*", fileName: "approval-wildcard-approver.json" }),
        writeApproval(fixture, { quote: "*", fileName: "approval-wildcard-quote.json" }),
        writeApproval(fixture, { action: "*", fileName: "approval-wildcard-action.json" }),
      ].entries()) {
        const result = runGate([
          "merge",
          "--coordinator", fixture.coordinator,
          "--candidate", fixture.candidate,
          "--issue", SLUG,
          "--approval", approvalPath,
        ]);
        assert.equal(result.status, 1, `case ${index}: ${result.output}`);
        assert.match(result.output, /FAIL APPROVAL/);
      }
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
    } finally {
      fixture.cleanup();
    }
  }
});

test("push and publish refuse external actions without authentic approval", () => {
  {
    const fixture = makePublishFixture();
    try {
      const result = runGate(["publish", "--coordinator", fixture.coordinator]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);

      const wrongAction = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "merge", sha: fixture.head }),
      ]);
      assert.equal(wrongAction.status, 1, wrongAction.output);
      assert.match(wrongAction.output, /FAIL APPROVAL/);
      assert.match(wrongAction.output, /does not match publish/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const remote = addRemote(fixture);
      const head = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
      const missing = runGate(["push", "--coordinator", fixture.coordinator]);
      assert.equal(missing.status, 1, missing.output);
      assert.match(missing.output, /FAIL APPROVAL/);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);

      const wrongAction = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", writeApproval(fixture, { action: "merge", sha: head }),
      ]);
      assert.equal(wrongAction.status, 1, wrongAction.output);
      assert.match(wrongAction.output, /FAIL APPROVAL/);
      assert.match(wrongAction.output, /does not match push/);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);
    } finally {
      fixture.cleanup();
    }
  }
});

function writeRawVerdict(fixture, raw) {
  write(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`), [
    `Candidate-SHA: ${fixture.candidateSha}`,
    `Manifest-SHA256: ${fixture.manifestSha}`,
    "Verifier-Handle: ver-1",
    raw,
  ].join("\n"));
}

test("G1 reads the actual raw verdict line and ignores body references", () => {
  {
    const fixture = makeFixture();
    try {
      const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      writeRawVerdict(fixture, ["VERDICT: FAIL", "Acceptance failed.", "Body quote:", "VERDICT: PASS"].join("\n"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL G1/);
      assert.match(result.output, /VERDICT: FAIL/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      writeRawVerdict(fixture, ["VERDICT: PASS", "All checks passed.", "Body quote:", "VERDICT: FAIL"].join("\n"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PASS G1/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      writeRawVerdict(fixture, ["Preamble", "VERDICT: PASS", "All checks passed."].join("\n"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /PASS G1/);
      assert.match(result.output, /FORMAT \(advisory\)/);
      assert.match(result.output, /title\/heading line\(s\)/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      writeRawVerdict(fixture, ["VERDICT: PASS", "VERDICT: FAIL", "Body"].join("\n"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL G1/);
      assert.match(result.output, /conflicting verdict lines/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      writeRawVerdict(fixture, ["VERDICT: PASS", "VERDICT: PASS", "Body"].join("\n"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL G1/);
      assert.match(result.output, /multiple verdict lines/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("prepare rejects leading conflicting raw verdict lines", () => {
  const fixture = makePrepareFixture({ rawVerdict: "VERDICT: PASS\nVERDICT: FAIL\nBody\n" });
  try {
    writePrepareEvidence(fixture, { authorization: prepareAuthorization() });
    const result = runGate(prepareArgs(fixture));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL VERDICT/);
    assert.match(result.output, /conflicting verdict lines/);
    assert.equal(existsSync(fixture.dispatchPath), false);
    assert.equal(readFileSync(fixture.verdictPath, "utf8"), "VERDICT: PASS\nVERDICT: FAIL\nBody\n");
    assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
  } finally {
    fixture.cleanup();
  }
});

function runGateCountingConfigReads(args, configPath, fixtureRoot) {
  const hookPath = join(fixtureRoot, "count-config-reads.cjs");
  const countPath = join(fixtureRoot, "config-reads.log");
  write(
    hookPath,
    [
      "const fs = require('fs');",
      "const original = fs.readFileSync;",
      "fs.readFileSync = function(path, ...rest) {",
      "  try {",
      "    if (String(path) === process.env.COUNT_CONFIG_PATH) fs.appendFileSync(process.env.COUNT_CONFIG_FILE, '1\\n');",
      "  } catch {}",
      "  return original.call(this, path, ...rest);",
      "};",
    ].join("\n")
  );
  rmSync(countPath, { force: true });
  const result = spawnSync(process.execPath, ["--require", hookPath, GATE, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      COUNT_CONFIG_PATH: configPath,
      COUNT_CONFIG_FILE: countPath,
    },
  });
  const count = existsSync(countPath)
    ? readFileSync(countPath, "utf8").split("\n").filter(Boolean).length
    : 0;
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    count,
  };
}

test("merge aggregates independent blocking failures, repair hints, and retains main ref", () => {
  const fixture = makeFixture({ check: 'node -e "process.exit(5)"' });
  try {
    write(join(fixture.coordinator, "src", "impl.js"), "export const value = 700;\n");
    git(fixture.coordinator, ["add", "src/impl.js"]);
    git(fixture.coordinator, ["commit", "-m", "advance main"]);
    const advancedMain = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    write(join(fixture.coordinator, "src", "impl.js"), "export const value = 701;\n");
    write(join(fixture.candidate, "untracked-scratch.txt"), "dirty\n");
    const manifest = JSON.parse(readFileSync(fixture.manifestPath, "utf8"));
    manifest.criteria[0].blob = "c".repeat(40);
    write(fixture.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    unlinkSync(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`));
    const manifestBefore = readFileSync(fixture.manifestPath);

    const result = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--target-branch", "main",
    ]);
    assert.equal(result.status, 1, result.output);
    for (const id of ["CANDIDATE", "APPROVAL", "G1", "G2", "G3", "G5", "H1", "F1"]) {
      assert.match(result.output, new RegExp(`FAIL ${id}`), result.output);
      assert.match(result.output, new RegExp(`HINT ${id}:`), result.output);
    }
    assert.match(result.output, /G5: .*candidate/i);
    assert.match(result.output, /staged\/unstaged/i);
    assert.doesNotMatch(result.output, /MERGED/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), advancedMain);
    assert.ok(readFileSync(fixture.manifestPath).equals(manifestBefore), "gate must not rewrite evidence");
  } finally {
    fixture.cleanup();
  }
});

test("protected-path failures aggregate while format advice stays separated from blocking facts", () => {
  {
    const fixture = makeFixture();
    try {
      const mainBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      write(join(fixture.candidate, ".rope", "config.json"), JSON.stringify({ check: "true" }));
      git(fixture.candidate, ["add", ".rope/config.json"]);
      git(fixture.candidate, ["commit", "-m", "touch protected config"]);
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL G4/);
      assert.match(result.output, /FAIL G1/);
      assert.match(result.output, /FAIL G2/);
      assert.match(result.output, /HINT G4:/);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainBefore);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const mainBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      write(verdictPath, [
        `Candidate-SHA: ${fixture.candidateSha}`,
        `Manifest-SHA256: ${fixture.manifestSha}`,
        "Verifier-Handle: ver-1",
        "# Verifier Report",
        "",
        "VERDICT: PASS",
        "accepted",
      ].join("\n"));
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.match(result.output, /FORMAT \(advisory\)/);
      assert.ok(result.output.indexOf("FAIL APPROVAL") < result.output.indexOf("FORMAT (advisory)"));
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainBefore);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ handles: { executor: "ver-1", orchestrator: "orch-1", verifier: "ver-1" } });
    try {
      const mainBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      write(verdictPath, [
        `Candidate-SHA: ${fixture.candidateSha}`,
        `Manifest-SHA256: ${fixture.manifestSha}`,
        "Verifier-Handle: ver-1",
        "",
        "VERDICT: PASS",
        "accepted",
      ].join("\n"));
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--approval", writeApproval(fixture),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /FORMAT \(advisory\)/);
      assert.ok(result.output.indexOf("FAIL H1") < result.output.indexOf("FORMAT (advisory)"));
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainBefore);
    } finally {
      fixture.cleanup();
    }
  }
});

test("delivery-gate loads the coordinator config once per CLI invocation", () => {
  const fixture = makeFixture();
  try {
    const configPath = join(fixture.coordinator, ".rope", "config.json");
    const dryRun = runGateCountingConfigReads(["dry-run", "--repo", fixture.coordinator], configPath, fixture.root);
    assert.equal(dryRun.status, 0, dryRun.output);
    assert.equal(dryRun.count, 1, dryRun.output);

    const checked = runGateCountingConfigReads(checkArgs(fixture), configPath, fixture.root);
    assert.equal(checked.status, 0, checked.output);
    assert.equal(checked.count, 1, checked.output);

    const merged = runGateCountingConfigReads([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", writeApproval(fixture),
    ], configPath, fixture.root);
    assert.equal(merged.status, 0, merged.output);
    assert.equal(merged.count, 1, merged.output);
  } finally {
    fixture.cleanup();
  }
});

test("prepare and dry-run aggregate independent validation failures without writing", () => {
  {
    const fixture = makePrepareFixture();
    try {
      unlinkSync(fixture.manifestPath);
      writePrepareEvidence(fixture, {
        handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "exec-1" },
        authorization: prepareAuthorization()
      });
      const result = runGate(prepareArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL EVIDENCE/);
      assert.match(result.output, /FAIL MANIFEST/);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.equal(readFileSync(fixture.verdictPath, "utf8"), "VERDICT: PASS\nAll acceptance checks passed.\n");
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const configPath = join(fixture.coordinator, ".rope", "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      delete config.check;
      write(configPath, JSON.stringify(config, null, 2));
      const manifest = JSON.parse(readFileSync(fixture.manifestPath, "utf8"));
      manifest.criteria[0].blob = "abc";
      write(fixture.manifestPath, JSON.stringify(manifest, null, 2));
      const result = runGate(["dry-run", "--repo", fixture.coordinator]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL config/);
      assert.match(result.output, /FAIL manifest/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("push and publish aggregate static blocking failures without external action", () => {
  {
    const fixture = makeFixture();
    try {
      const remote = addRemote(fixture);
      write(join(fixture.coordinator, "junk.txt"), "untracked\n");
      const result = runGate(["push", "--coordinator", fixture.coordinator]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL CLEAN/);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.match(result.output, /HINT CLEAN:/);
      assert.match(result.output, /HINT APPROVAL:/);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePublishFixture();
    try {
      write(join(fixture.coordinator, "src", "impl.js"), "export const value = 12;\n");
      const result = runGate([
        "publish",
        "--coordinator", fixture.coordinator,
        "--approval", publishApproval(fixture, { action: "push" }),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL CLEAN/);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.equal(existsSync(join(fixture.coordinator, "published.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }
});

test("prepare rejects coordinator-supplied verdictFile and missing canonical handoff without writing or running checks", () => {
  {
    const fixture = makeRunLogFixture();
    try {
      unlinkSync(fixture.dispatchPath);
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      unlinkSync(verdictPath);
      const fabricated = join(fixture.root, "forged-verdict.md");
      write(fabricated, [
        `Candidate-SHA: ${fixture.candidateSha}`,
        `Manifest-SHA256: ${fixture.manifestSha}`,
        "Verifier-Handle: any-verifier",
        "VERDICT: PASS",
        "All checks passed.",
      ].join("\n"));
      const evidencePath = join(fixture.root, "evidence.json");
      write(evidencePath, JSON.stringify({
        handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "any-verifier" },
        seats: { executor: 1, verifier: 1 },
        model: "test-model",
        segment: "slice-1",
        verdictFile: fabricated,
        authorization: prepareAuthorization(),
      }, null, 2));
      const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const result = runGate([
        "prepare",
        "--coordinator", fixture.coordinator,
        "--issue", SLUG,
        "--candidate-sha", fixture.candidateSha,
        "--evidence", evidencePath,
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL EVIDENCE/);
      assert.match(result.output, /verdictFile/);
      assert.match(result.output, /Verifier[^\n]*direct|directly/i);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.equal(existsSync(verdictPath), false);
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
      assert.equal(fixture.runCount(), 0);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
      const merged = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
      ]);
      assert.equal(merged.status, 1, merged.output);
      assert.match(merged.output, /FAIL APPROVAL/);
      assert.match(merged.output, /FAIL G1/);
      assert.match(merged.output, /FAIL H1/);
      assert.equal(fixture.runCount(), 0);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePrepareFixture();
    try {
      unlinkSync(fixture.verdictPath);
      writePrepareEvidence(fixture);
      const result = runGate(prepareArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL VERDICT/);
      assert.match(result.output, /HINT VERDICT: .*Verifier/i);
      assert.equal(existsSync(fixture.verdictPath), false);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makePrepareFixture();
    try {
      const verdictBefore = readFileSync(fixture.verdictPath);
      writePrepareEvidence(fixture, { verdictFile: fixture.verdictSourcePath });
      const result = runGate(prepareArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL EVIDENCE/);
      assert.match(result.output, /verdictFile/);
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
      assert.ok(readFileSync(fixture.verdictPath).equals(verdictBefore));
    } finally {
      fixture.cleanup();
    }
  }
});

test("replaceability of canonical verdict after prepare fails digest binding and blocks rebinding", () => {
  const fixture = makePrepareFixture({ rawVerdict: "VERDICT: PASS\nAll acceptance checks passed.\n" });
  try {
    writePrepareEvidence(fixture);
    const prepared = runGate(prepareArgs(fixture));
    assert.equal(prepared.status, 0, prepared.output);
    const originalDispatch = readFileSync(fixture.dispatchPath);
    const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();

    write(fixture.verdictPath, "VERDICT: PASS\nReplaced report body.\n");
    const checked = runGate(checkArgs(fixture));
    assert.equal(checked.status, 1, checked.output);
    assert.match(checked.output, /PASS G1/);
    assert.match(checked.output, /FAIL H1/);
    assert.match(checked.output, /sha256/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);

    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", writeApproval(fixture),
    ]);
    assert.equal(merged.status, 1, merged.output);
    assert.match(merged.output, /FAIL H1/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);

    const rerun = runGate(prepareArgs(fixture));
    assert.equal(rerun.status, 1, rerun.output);
    assert.match(rerun.output, /FAIL PREPARE/);
    assert.match(rerun.output, /refusing to overwrite existing evidence/);
    assert.ok(readFileSync(fixture.dispatchPath).equals(originalDispatch));
    assert.equal(readFileSync(fixture.verdictPath, "utf8"), "VERDICT: PASS\nReplaced report body.\n");
  } finally {
    fixture.cleanup();
  }
});

test("old-candidate verdict at a new candidate path and reused dispatch fail prepare and merge", () => {
  const fixture = makePrepareFixture();
  try {
    write(
      fixture.verdictPath,
      [
        `Candidate-SHA: ${fixture.candidateSha}`,
        `Manifest-SHA256: ${fixture.manifestSha}`,
        "Verifier-Handle: ver-1",
        "VERDICT: PASS",
        "All acceptance checks passed.",
      ].join("\n") + "\n",
    );
    writePrepareEvidence(fixture);
    const prepared = runGate(prepareArgs(fixture));
    assert.equal(prepared.status, 0, prepared.output);
    const oldReport = readFileSync(fixture.verdictPath);

    write(join(fixture.candidate, "src", "impl.js"), "export const value = 3;\n");
    git(fixture.candidate, ["add", "src/impl.js"]);
    git(fixture.candidate, ["commit", "-m", "next candidate change"]);
    const newSha = git(fixture.candidate, ["rev-parse", "HEAD"]).toLowerCase();
    const newVerdictPath = join(fixture.issueDir, `verdict-${newSha}.md`);
    write(newVerdictPath, oldReport);

    writePrepareEvidence(fixture);
    const prepareNew = runGate([
      "prepare",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--candidate-sha", newSha,
      "--evidence", fixture.evidencePath,
    ]);
    assert.equal(prepareNew.status, 1, prepareNew.output);
    assert.match(prepareNew.output, /FAIL VERDICT/);
    assert.match(prepareNew.output, /Candidate-SHA .*conflict/);
    assert.equal(existsSync(fixture.dispatchPath), true);
    assert.ok(readFileSync(newVerdictPath).equals(oldReport));

    const before = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", writeApproval(fixture),
    ]);
    assert.equal(merged.status, 1, merged.output);
    assert.match(merged.output, /FAIL H1/);
    assert.match(merged.output, /Candidate-SHA .*does not match|dispatch.json candidateSha/s);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
  } finally {
    fixture.cleanup();
  }
});

test("prepare preserves an existing headerless verdict and binds it by dispatch digest", () => {
  const raw = "# 验收结论\n\n验收通过\n全部验收项通过\n";
  const fixture = makePrepareFixture({ rawVerdict: raw });
  try {
    const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
    const rawBytes = Buffer.from(raw, "utf8");
    write(verdictPath, rawBytes);
    writePrepareEvidence(fixture);

    const prepared = runGate(prepareArgs(fixture));
    assert.equal(prepared.status, 0, prepared.output);
    assert.match(prepared.output, /FORMAT \(advisory\)/);
    assert.ok(readFileSync(verdictPath).equals(rawBytes));
    assert.doesNotMatch(readFileSync(verdictPath, "utf8"), /^Candidate-SHA:/);    const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
    assert.equal(dispatch.verdictSha256, sha256(rawBytes));

    const checked = runGate(checkArgs(fixture));
    assert.equal(checked.status, 0, checked.output);
    assert.match(checked.output, /PASS G1/);
    assert.match(checked.output, /PASS H1/);
    assert.match(checked.output, /FORMAT \(advisory\)/);
    assert.ok(readFileSync(verdictPath).equals(rawBytes));

    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", writeApproval(fixture),
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, /PASS G1/);
    assert.match(merged.output, /PASS H1/);
    assert.match(merged.output, /FORMAT \(advisory\)/);
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("headerless verdict needs dispatch digest binding and digest rejects replaced reports", () => {
  {
    const fixture = makeFixture();
    try {
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      write(verdictPath, "VERDICT: PASS\naccepted\n");
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /PASS G1/);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /headerless|verdictSha256|metadata header/i);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ handles: { executor: "ver-1", orchestrator: "orch-1", verifier: "ver-1" } });
    try {
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      const rawBytes = Buffer.from("VERDICT: PASS\naccepted\n", "utf8");
      write(verdictPath, rawBytes);
      const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
      dispatch.verdictSha256 = sha256(rawBytes);
      write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /PASS G1/);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /equals executor/);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const verdictPath = join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`);
      const original = readFileSync(verdictPath);
      const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
      dispatch.verdictSha256 = sha256(original);
      write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
      write(verdictPath, original.toString("utf8").replace("raw verifier output", "replaced output"));
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /PASS G1/);
      assert.match(result.output, /FAIL H1/);
      assert.match(result.output, /verdictSha256|sha256/i);
    } finally {
      fixture.cleanup();
    }
  }
});

test("prepare rejects conflicting verifier metadata and merge rejects old candidate reports", () => {
  const fixture = makePrepareFixture();
  try {
    const oldSha = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const conflicting = [
      ["Candidate-SHA", `Candidate-SHA: ${oldSha}\nManifest-SHA256: ${fixture.manifestSha}\nVerifier-Handle: ver-1\nVERDICT: PASS\n`],
      ["Manifest-SHA256", `Candidate-SHA: ${fixture.candidateSha}\nManifest-SHA256: ${"0".repeat(64)}\nVerifier-Handle: ver-1\nVERDICT: PASS\n`],
      ["Verifier-Handle", `Candidate-SHA: ${fixture.candidateSha}\nManifest-SHA256: ${fixture.manifestSha}\nVerifier-Handle: other-verifier\nVERDICT: PASS\n`],
    ];
    for (const [key, raw] of conflicting) {
      writeFileSync(fixture.verdictPath, raw);
      writePrepareEvidence(fixture);
      const result = runGate(prepareArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL VERDICT/);
      assert.match(result.output, new RegExp(`${key} .*conflict`));
      assert.equal(existsSync(fixture.dispatchPath), false);
      assert.equal(readFileSync(fixture.verdictPath, "utf8"), raw);
    }
  } finally {
    fixture.cleanup();
  }

  const mergeFixture = makeFixture();
  try {
    const oldSha = git(mergeFixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    write(join(mergeFixture.issueDir, `verdict-${mergeFixture.candidateSha}.md`), [
      `Candidate-SHA: ${oldSha}`,
      `Manifest-SHA256: ${mergeFixture.manifestSha}`,
      "Verifier-Handle: ver-1",
      "VERDICT: PASS",
    ].join("\n"));
    const result = runGate(checkArgs(mergeFixture));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL H1/);
    assert.match(result.output, /Candidate-SHA .* does not match candidate/);
  } finally {
    mergeFixture.cleanup();
  }
});

test("unauthorized or candidate-unsafe merge skips the project check and cache", () => {
  {
    const fixture = makeRunLogFixture();
    try {
      const mainBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.match(result.output, /FAIL G5:/);
      assert.match(result.output, /project check not run.*approval/i);
      assert.match(result.output, /HINT G5:/);
      assert.doesNotMatch(result.output, /MERGED/);
      assert.equal(fixture.runCount(), 0);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), false);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainBefore);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      const mainBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const manifest = JSON.parse(readFileSync(fixture.manifestPath, "utf8"));
      manifest.criteria[0].blob = "c".repeat(40);
      write(fixture.manifestPath, JSON.stringify(manifest, null, 2));
      unlinkSync(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`));
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
      ]);
      assert.equal(result.status, 1, result.output);
      for (const id of ["APPROVAL", "G1", "G2", "G3", "G5", "H1"]) {
        assert.match(result.output, new RegExp(`FAIL ${id}`), result.output);
        assert.match(result.output, new RegExp(`HINT ${id}:`), result.output);
      }
      assert.match(result.output, /FAIL G5:.*project check not run/i);
      assert.equal(fixture.runCount(), 0);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), false);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainBefore);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      const result = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--approval", writeApproval(fixture, { sha: "a".repeat(40), fileName: "approval-bad.json" }),
      ]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.match(result.output, /FAIL G5:/);
      assert.match(result.output, /HINT G5:/);
      assert.equal(fixture.runCount(), 0);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      write(join(fixture.candidate, "src", "impl.js"), "export const value = 9;\n");
      const result = runGate(checkArgs(fixture));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL CANDIDATE/);
      assert.match(result.output, /FAIL G5:.*project check not run.*candidate worktree is dirty/i);
      assert.match(result.output, /HINT G5:/);
      assert.equal(fixture.runCount(), 0);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), false);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeRunLogFixture();
    try {
      const merged = runGate([
        "merge",
        "--coordinator", fixture.coordinator,
        "--candidate", fixture.candidate,
        "--issue", SLUG,
        "--approval", writeApproval(fixture),
      ]);
      assert.equal(merged.status, 0, merged.output);
      assert.match(merged.output, /PASS G5: check command exited 0/);
      assert.equal(fixture.runCount(), 1);
      assert.equal(existsSync(join(fixture.issueDir, "check-cache.json")), true);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
    } finally {
      fixture.cleanup();
    }
  }
});
