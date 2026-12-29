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
  write(join(coordinator, ".gitignore"), ".rope/issues/\n.rope/host-record.json\n.rope/host-verify.mjs\n");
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
  dispatch.projectCheck = manualProjectCheckRecord(fixture.coordinator, sha, verdict);
  write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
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

test("merge fast-forwards the exact accepted candidate into the target branch", () => {
  const fixture = makeFixture();
  try {
    const before = git(fixture.coordinator, ["rev-parse", "main"]);
    const merged = runGate([
      "merge",
      "--repo", fixture.coordinator,
      "--target-branch", "main",
      "--candidate-sha", fixture.candidateSha,
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, new RegExp(`MERGED main ${before.toLowerCase()} -> ${fixture.candidateSha}`));
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
    assert.match(readFileSync(join(fixture.coordinator, "src", "impl.js"), "utf8"), /value = 2/);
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

function makePrepareFixture({ rawVerdict = "VERDICT: PASS\nAll acceptance checks passed.\n", check } = {}) {
  const fixture = makeFixture(check === undefined ? {} : { check });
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

    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), before);
    const merged = runGate([
      "merge",
      "--repo", fixture.coordinator,
      "--target-branch", "main",
      "--candidate-sha", fixture.candidateSha,
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, /MERGED main/);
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

test("delivery-gate loads config once for config-driven commands and never for local merge", () => {
  const fixture = makeFixture();
  try {
    const configPath = join(fixture.coordinator, ".rope", "config.json");
    const dryRun = runGateCountingConfigReads(["dry-run", "--repo", fixture.coordinator], configPath, fixture.root);
    assert.equal(dryRun.status, 0, dryRun.output);
    assert.equal(dryRun.count, 1, dryRun.output);

    const merged = runGateCountingConfigReads([
      "merge",
      "--repo", fixture.coordinator,
      "--target-branch", "main",
      "--candidate-sha", fixture.candidateSha,
    ], configPath, fixture.root);
    assert.equal(merged.status, 0, merged.output);
    assert.equal(merged.count, 0, merged.output);
  } finally {
    fixture.cleanup();
  }

  const prepareFixture = makePrepareFixture();
  try {
    writePrepareEvidence(prepareFixture);
    const configPath = join(prepareFixture.coordinator, ".rope", "config.json");
    const prepared = runGateCountingConfigReads(prepareArgs(prepareFixture), configPath, prepareFixture.root);
    assert.equal(prepared.status, 0, prepared.output);
    assert.equal(prepared.count, 1, prepared.output);
  } finally {
    prepareFixture.cleanup();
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
    write(fixture.verdictPath, "VERDICT: PASS\nReplaced report body.\n");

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

    const merged = runGate([
      "merge",
      "--repo", fixture.coordinator,
      "--target-branch", "main",
      "--candidate-sha", fixture.candidateSha,
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, /MERGED main/);
    assert.ok(readFileSync(verdictPath).equals(rawBytes));
    assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("prepare rejects conflicting verifier metadata", () => {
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
});

function preparedPushFixture(options = {}) {
  const fixture = makePrepareFixture(options);
  writePrepareEvidence(fixture);
  const prepared = runGate(prepareArgs(fixture));
  assert.equal(prepared.status, 0, prepared.output);
  git(fixture.coordinator, ["merge", "--ff-only", "feature"]);
  const remote = addRemote(fixture);
  const approval = writeApproval(fixture, { action: "push", sha: fixture.candidateSha });
  return { fixture, remote, approval, prepared };
}

test("prepare executes configured check in an isolated candidate worktree and binds projectCheck for push", () => {
  const fixture = makePrepareFixture({
    check: (root) =>
      `node -e 'const fs=require("fs"); const impl=fs.readFileSync("src/impl.js","utf8"); if(!impl.includes("value = 2")) process.exit(9); fs.writeFileSync("isolated-only.txt","temp"); fs.appendFileSync(${JSON.stringify(join(root, "check-cwd.log"))}, process.cwd()+"\\n");'`,
  });
  try {
    writePrepareEvidence(fixture);
    const result = runGate(prepareArgs(fixture));
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /PASS PREPARE/);
    const dispatch = JSON.parse(readFileSync(fixture.dispatchPath, "utf8"));
    const configBytes = readFileSync(join(fixture.coordinator, ".rope", "config.json"));
    const verdictBytes = readFileSync(fixture.verdictPath);
    assert.deepEqual(dispatch.projectCheck, {
      schema: 1,
      candidateSha: fixture.candidateSha,
      configSha256: sha256(configBytes),
      command: JSON.parse(configBytes.toString("utf8")).check,
      verdictSha256: sha256(verdictBytes),
      result: "passed",
      exitCode: 0,
      signal: null,
    });
    const checkCwds = readFileSync(join(fixture.root, "check-cwd.log"), "utf8").trim().split(/\r?\n/);
    assert.equal(checkCwds.length, 1);
    assert.match(checkCwds[0], /delivery-gate-check-/);
    assert.notEqual(checkCwds[0], fixture.coordinator);
    assert.notEqual(checkCwds[0], fixture.candidate);
    assert.equal(existsSync(checkCwds[0]), false, "isolated check worktree must be cleaned up");
    assert.equal(existsSync(join(fixture.coordinator, "isolated-only.txt")), false);
    assert.equal(existsSync(join(fixture.candidate, "isolated-only.txt")), false);
    const worktrees = git(fixture.coordinator, ["worktree", "list", "--porcelain"])
      .split(/\r?\n/)
      .filter((line) => line.startsWith("worktree "));
    assert.equal(worktrees.length, 2);

    git(fixture.coordinator, ["merge", "--ff-only", "feature"]);
    const remote = addRemote(fixture);
    const approval = writeApproval(fixture, { action: "push", sha: fixture.candidateSha });
    const pushed = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    assert.equal(pushed.status, 0, pushed.output);
    assert.match(pushed.output, /PASS G1: .*project check passed/);
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("prepare rejects nonzero, signal, and launch-failed configured checks without writing evidence", () => {
  const cases = [
    {
      name: "nonzero",
      check: (root) =>
        `node -e 'require("fs").appendFileSync(${JSON.stringify(join(root, "failed-check.log"))},"run\\n"); console.log("configured failure"); process.exit(7)'`,
      pattern: /FAIL CHECK/,
      detail: /check failed \(exit 7\).*configured failure/s,
    },
    {
      name: "signal",
      check: "kill -TERM $$",
      pattern: /FAIL CHECK/,
      detail: /signal SIGTERM/,
    },
    {
      name: "launch-failure",
      check: "echo\u0000broken",
      pattern: /FAIL CHECK/,
      detail: /failed to start/,
    },
  ];
  for (const entry of cases) {
    const fixture = makePrepareFixture({ check: entry.check });
    try {
      writePrepareEvidence(fixture);
      const mainBefore = git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
      const result = runGate(prepareArgs(fixture));
      assert.equal(result.status, 1, `${entry.name}: ${result.output}`);
      assert.match(result.output, entry.pattern);
      assert.match(result.output, entry.detail);
      assert.equal(existsSync(fixture.dispatchPath), false, entry.name);
      assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false, entry.name);
      assert.equal(git(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), mainBefore);
      const worktrees = git(fixture.coordinator, ["worktree", "list", "--porcelain"])
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "));
      assert.equal(worktrees.length, 2, `${entry.name} leaves no temp worktree`);
      if (entry.name === "nonzero") {
        assert.equal(existsSync(join(fixture.root, "failed-check.log")), true);
      }
    } finally {
      fixture.cleanup();
    }
  }
});

test("malicious evidence cannot supply check results and prepare still runs the real check", () => {
  const fixture = makePrepareFixture({
    check: `node -e 'console.log("real check must fail"); process.exit(7)'`,
  });
  try {
    writePrepareEvidence(fixture, {
      projectCheck: { schema: 1, result: "passed", exitCode: 0, signal: null },
    });
    const forged = runGate(prepareArgs(fixture));
    assert.equal(forged.status, 1, forged.output);
    assert.match(forged.output, /FAIL EVIDENCE/);
    assert.match(forged.output, /evidence\.projectCheck is not accepted/);
    assert.equal(existsSync(fixture.dispatchPath), false);
    assert.equal(existsSync(join(fixture.issueDir, "approval-merge.json")), false);
  } finally {
    fixture.cleanup();
  }

  const plainFixture = makePrepareFixture({
    check: `node -e 'console.log("real check must fail"); process.exit(7)'`,
  });
  try {
    writePrepareEvidence(plainFixture);
    const checked = runGate(prepareArgs(plainFixture));
    assert.equal(checked.status, 1, checked.output);
    assert.match(checked.output, /FAIL CHECK/);
    assert.match(checked.output, /exit 7/);
    assert.equal(existsSync(plainFixture.dispatchPath), false);
  } finally {
    plainFixture.cleanup();
  }
});

test("stale or tampered projectCheck evidence is rejected by push before any remote action", () => {
  const { fixture, remote, approval } = preparedPushFixture();
  try {
    const originalBytes = readFileSync(fixture.dispatchPath);
    const original = JSON.parse(originalBytes);
    const mutations = [
      ["missing", (d) => delete d.projectCheck, /projectCheck record is missing/],
      ["candidate", (d) => { d.projectCheck.candidateSha = "a".repeat(40); }, /projectCheck candidateSha/],
      ["config-sha", (d) => { d.projectCheck.configSha256 = "0".repeat(64); }, /projectCheck configSha256/],
      ["command", (d) => { d.projectCheck.command = "node -e 'process.exit(1)'"; }, /projectCheck command .* does not match configured config\.check/],
      ["result", (d) => { d.projectCheck.result = "failed"; }, /projectCheck result .* is not passed/],
      ["exit-code", (d) => { d.projectCheck.exitCode = 7; }, /projectCheck exitCode 7 is not 0/],
      ["signal", (d) => { d.projectCheck.signal = "SIGTERM"; }, /projectCheck signal "SIGTERM" is not null/],
      ["verdict-sha", (d) => { d.projectCheck.verdictSha256 = "0".repeat(64); }, /projectCheck verdictSha256/],
    ];
    for (const [name, mutate, pattern] of mutations) {
      const dispatch = structuredClone(original);
      mutate(dispatch);
      write(fixture.dispatchPath, JSON.stringify(dispatch, null, 2));
      const result = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(result.status, 1, `${name}: ${result.output}`);
      assert.match(result.output, /FAIL G1/, name);
      assert.match(result.output, pattern, name);
      assert.equal(existsSync(join(remote, "refs", "heads", "main")), false, name);
      assert.equal(
        readdirSync(fixture.issueDir).some((file) => file.startsWith("intent-push-")),
        false,
        `${name} must not create a push intent`,
      );
    }
    write(fixture.dispatchPath, JSON.stringify(original, null, 2));
    const pushed = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    assert.equal(pushed.status, 0, pushed.output);
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});

test("config modification after prepare rejects stale accepted check evidence", () => {
  const { fixture, remote, approval } = preparedPushFixture();
  try {
    const configPath = join(fixture.coordinator, ".rope", "config.json");
    const originalConfig = readFileSync(configPath);
    const changed = JSON.parse(originalConfig.toString("utf8"));
    changed.check = `node -e 'process.exit(7)'`;
    write(configPath, JSON.stringify(changed, null, 2));
    const stale = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    assert.equal(stale.status, 1, stale.output);
    assert.match(stale.output, /FAIL G1/);
    assert.match(stale.output, /projectCheck configSha256/);
    assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);
    assert.equal(readdirSync(fixture.issueDir).some((file) => file.startsWith("intent-push-")), false);

    write(configPath, originalConfig);
    const pushed = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    assert.equal(pushed.status, 0, pushed.output);
  } finally {
    fixture.cleanup();
  }
});

test("different target candidate cannot reuse accepted projectCheck evidence", () => {
  const { fixture, remote } = preparedPushFixture();
  try {
    write(join(fixture.coordinator, "src", "impl.js"), "export const value = 3;\n");
    git(fixture.coordinator, ["add", "src/impl.js"]);
    git(fixture.coordinator, ["commit", "-m", "later candidate change"]);
    const laterSha = git(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
    const approval = writeApproval(fixture, { action: "push", sha: laterSha });
    const result = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL G1/);
    assert.match(result.output, /projectCheck candidateSha/);
    assert.match(result.output, new RegExp(`does not match candidate ${laterSha}`));
    assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);
  } finally {
    fixture.cleanup();
  }
});

test("empty config.check records and accepts legacy skip semantics without fabricating a pass", () => {
  const { fixture, remote, approval } = preparedPushFixture({ check: "" });
  try {
    const originalBytes = readFileSync(fixture.dispatchPath);
    const original = JSON.parse(originalBytes);
    assert.deepEqual(original.projectCheck, {
      schema: 1,
      candidateSha: fixture.candidateSha,
      configSha256: sha256(readFileSync(join(fixture.coordinator, ".rope", "config.json"))),
      command: "",
      verdictSha256: sha256(readFileSync(fixture.verdictPath)),
      result: "not-configured",
      exitCode: null,
      signal: null,
    });
    const forged = structuredClone(original);
    forged.projectCheck.result = "passed";
    write(fixture.dispatchPath, JSON.stringify(forged, null, 2));
    const rejected = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    assert.equal(rejected.status, 1, rejected.output);
    assert.match(rejected.output, /FAIL G1/);
    assert.match(rejected.output, /must be not-configured when config\.check is empty/);
    assert.equal(existsSync(join(remote, "refs", "heads", "main")), false);

    write(fixture.dispatchPath, JSON.stringify(original, null, 2));
    const pushed = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    assert.equal(pushed.status, 0, pushed.output);
    assert.match(pushed.output, /PASS G1: .*project check not configured/);
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), fixture.candidateSha);
  } finally {
    fixture.cleanup();
  }
});
