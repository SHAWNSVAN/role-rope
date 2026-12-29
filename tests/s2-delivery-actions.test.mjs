import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GATE = fileURLToPath(new URL("../skills/rope-go/scripts/delivery-gate.mjs", import.meta.url));
const SLUG = "s2-demo";
const VERIFIER_HANDLE = "ver-1";
const CONSENT = {
  approvedBy: "user:test-user",
  quote: "I approve this delivery action.",
  approvedAt: "2026-12-28T05:07:37Z",
};
const VERIFIER_SEAT = { host: "verify-a", model: "provider/verifier-a", thinking: "medium" };

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function git(cwd, args, options = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "S2 Test",
      GIT_AUTHOR_EMAIL: "s2@example.test",
      GIT_COMMITTER_NAME: "S2 Test",
      GIT_COMMITTER_EMAIL: "s2@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...(options.env ?? {}),
    },
  });
  if (!options.allowFail) assert.equal(result.status, 0, result.stderr || result.stdout);
  return {
    status: result.status,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function gitOut(cwd, args, options = {}) {
  return git(cwd, args, options).stdout;
}

function blobSha(text) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function runGate(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [GATE, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function runGateAsync(args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [GATE, ...args], {
      env: { ...process.env, ...extraEnv },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code, signal) => {
      resolve({ status: code, signal, stdout, stderr, output: `${stdout}${stderr}` });
    });
  });
}

function baseConfig(coordinator, overrides = {}) {
  const config = {
    check: 'node -e "process.exit(0)"',
    checkScripts: ["scripts/check.mjs"],
    seats: { executor: 1, verifier: 1 },
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
      executorText: { host: "text-host", model: "provider/text-model", thinking: "medium" },
      orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
      verifier: [VERIFIER_SEAT],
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
      ...(overrides.delivery ?? {}),
    },
  };
  if (overrides.removeDocPaths) delete config.delivery.docPaths;
  return config;
}

function makeFixture({ overrides = {}, addRemote = false, remoteHook = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "s2-delivery-"));
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  const manifestPath = join(issueDir, "manifest.json");
  mkdirSync(coordinator, { recursive: true });
  git(coordinator, ["init", "-b", "main"]);
  const config = baseConfig(coordinator, overrides);
  write(join(coordinator, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "docs", "notes.md"), "initial notes\n");
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "scripts", "version.mjs"), "console.log('1.2.3');\n");
  write(
    join(coordinator, "scripts", "publish.mjs"),
    [
      'import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";',
      'const counterPath = ".rope/publish-count.txt";',
      'const mode = process.env.FAKE_PUBLISH_MODE ?? "ok";',
      'if (mode === "noop-fail") process.exit(3);',
      'const count = existsSync(counterPath) ? Number(readFileSync(counterPath, "utf8")) : 0;',
      'writeFileSync(counterPath, String(count + 1));',
      'if (mode === "busy") { const end = Date.now() + 250; while (Date.now() < end) {} }',
      'if (mode === "fail") process.exit(4);',
      "",
    ].join("\n"),
  );
  write(join(coordinator, "package.json"), JSON.stringify({ name: "fixture", version: "1.2.3" }, null, 2));
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  git(coordinator, ["add", "."]);
  git(coordinator, ["commit", "-m", "base"]);
  const baseSha = gitOut(coordinator, ["rev-parse", "HEAD"]).toLowerCase();
  const manifest = {
    issue: SLUG,
    criteria: [{ path: "docs/criteria.md", blob: blobSha(criteriaText) }],
    acceptance: ["delivery gate passes"],
    budget: { maxRounds: 2 },
  };
  write(manifestPath, JSON.stringify(manifest, null, 2));
  const manifestSha = sha256(readFileSync(manifestPath));
  write(
    join(coordinator, ".rope", "host-record.json"),
    JSON.stringify({
      ok: true,
      result: {
        dispatch: {
          id: "ctx-ver-1",
          taskId: "task-ver-1",
          assigneeHandle: VERIFIER_HANDLE,
          status: "completed",
          failureCount: 0,
          lastFailure: null,
          terminationReason: null,
        },
        worker: {
          dispatchId: "ctx-ver-1",
          state: "succeeded",
          stage: "settled",
          agentTerminalHandle: VERIFIER_HANDLE,
          startOptions: {
            launch: {
              requested: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
              effective: { agent: "verify-a", model: "provider/verifier-a", effort: "medium" },
            },
          },
        },
        projection: {
          stage: { worker: "succeeded", dispatch: "completed" },
          outcome: "succeeded",
        },
      },
    }, null, 2),
  );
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
  const candidateSha = gitOut(candidate, ["rev-parse", "HEAD"]).toLowerCase();

  let remote = null;
  let remoteCounter = null;
  if (addRemote) {
    remote = join(root, "origin.git");
    git(root, ["init", "--bare", "-b", "main", remote]);
    git(coordinator, ["remote", "add", "origin", remote]);
    if (remoteHook) {
      const hooksDir = join(remote, "hooks");
      remoteCounter = join(root, "remote-pre-receive-count.txt");
      write(
        join(hooksDir, "pre-receive"),
        [
          "#!/bin/sh",
          `echo x >> '${remoteCounter}'`,
          ...(remoteHook.sleepMs
            ? [`node -e 'const end = Date.now() + ${remoteHook.sleepMs}; while (Date.now() < end) {}'`]
            : []),
          "exit 0",
          "",
        ].join("\n"),
      );
      chmodSync(join(hooksDir, "pre-receive"), 0o755);
    }
  }

  const fixture = {
    root,
    coordinator,
    candidate,
    remote,
    remoteCounter,
    issueDir,
    manifestPath,
    baseSha,
    candidateSha,
    manifestSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  return fixture;
}

function writeVerdict(fixture, sha) {
  write(
    join(fixture.issueDir, `verdict-${sha}.md`),
    [
      `Candidate-SHA: ${sha}`,
      `Manifest-SHA256: ${fixture.manifestSha}`,
      `Verifier-Handle: ${VERIFIER_HANDLE}`,
      "VERDICT: PASS",
      "",
      "independent verifier pass",
    ].join("\n"),
  );
  return sha256(readFileSync(join(fixture.issueDir, `verdict-${sha}.md`)));
}

function writeDispatch(fixture, sha) {
  const verdict = readFileSync(join(fixture.issueDir, `verdict-${sha}.md`));
  write(
    join(fixture.issueDir, "dispatch.json"),
    JSON.stringify({
      issue: SLUG,
      candidateSha: sha,
      manifestSha256: fixture.manifestSha,
      handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
      verifierReceipt: {
        dispatchId: "ctx-ver-1",
        taskId: "task-ver-1",
        handle: VERIFIER_HANDLE,
        host: "verify-a",
        agent: "verify-a",
        model: "provider/verifier-a",
        effort: "medium",
      },
      model: "test-model",
      seats: { executor: 1, verifier: 1 },
      segment: "final verification",
      verdictSha256: sha256(verdict),
    }, null, 2),
  );
}

function acceptSha(fixture, sha) {
  writeVerdict(fixture, sha);
  writeDispatch(fixture, sha);
}

function writeApproval(fixture, fileName, fields) {
  const path = join(fixture.issueDir, fileName);
  write(path, JSON.stringify({
    approvedBy: CONSENT.approvedBy,
    quote: CONSENT.quote,
    approvedAt: CONSENT.approvedAt,
    targetBranch: "main",
    ...fields,
  }, null, 2));
  return path;
}

function writeEvidence(fixture, authorization) {
  const path = join(fixture.root, "evidence.json");
  write(path, JSON.stringify({
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: VERIFIER_HANDLE,
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
    },
    seats: { executor: 1, verifier: 1 },
    model: "test-model",
    segment: "final verification",
    ...(authorization ? { authorization } : {}),
  }, null, 2));
  return path;
}

function commitOn(cwd, rel, content, message = "update") {
  write(join(cwd, rel), content);
  git(cwd, ["add", rel]);
  git(cwd, ["commit", "-m", message]);
  return gitOut(cwd, ["rev-parse", "HEAD"]).toLowerCase();
}

function commitEmpty(cwd, message = "empty") {
  git(cwd, ["commit", "--allow-empty", "-m", message]);
  return gitOut(cwd, ["rev-parse", "HEAD"]).toLowerCase();
}

function issueFiles(fixture) {
  return readdirSync(fixture.issueDir).sort();
}

function recoveryPayload(output) {
  const match = output.match(/^RECOVERY RECEIPT: (.+)$/m);
  assert.ok(match, `missing recovery receipt line in:\n${output}`);
  return match[1];
}

test("E2 single doc follow-up inherits approval through prepare and merge, records one use, and old verdict never passes new SHA", () => {
  const fixture = makeFixture();
  try {
    writeVerdict(fixture, fixture.candidateSha);
    writeDispatch(fixture, fixture.candidateSha);
    const parentApproval = writeApproval(fixture, "approval-merge.json", {
      action: "merge",
      sha: fixture.candidateSha,
    });
    const parentBytes = readFileSync(parentApproval);
    const oldDispatch = readFileSync(join(fixture.issueDir, "dispatch.json"));

    const childSha = commitOn(fixture.candidate, "docs/notes.md", "post-action note\n");

    const precheckOld = runGate([
      "merge", "--check-only",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
    ]);
    assert.equal(precheckOld.status, 1, precheckOld.output);
    assert.match(precheckOld.output, /FAIL G1: .*missing verdict-/);
    writeVerdict(fixture, childSha);

    const evidence = writeEvidence(fixture, { actions: ["merge"], ...CONSENT });
    const prepared = runGate([
      "prepare",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--candidate-sha", childSha,
      "--evidence", evidence,
    ]);
    assert.equal(prepared.status, 0, prepared.output);
    assert.ok(readFileSync(parentApproval).equals(parentBytes), "parent approval must stay unchanged");
    assert.ok(
      readFileSync(join(fixture.issueDir, `dispatch-${fixture.candidateSha}.json`)).equals(oldDispatch),
      "old dispatch candidate binding must be preserved",
    );
    const newDispatch = JSON.parse(readFileSync(join(fixture.issueDir, "dispatch.json"), "utf8"));
    assert.equal(newDispatch.candidateSha, childSha);
    const childApprovalPath = join(fixture.issueDir, `approval-merge-${childSha}.json`);
    assert.equal(existsSync(childApprovalPath), true, issueFiles(fixture).join(","));
    const childApproval = JSON.parse(readFileSync(childApprovalPath, "utf8"));
    assert.equal(childApproval.sha, childSha);
    assert.equal(childApproval.inheritsFrom, "approval-merge.json");
    assert.equal(childApproval.action, "merge");
    const childApprovalBytes = readFileSync(childApprovalPath);
    const preparedAgain = runGate([
      "prepare",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--candidate-sha", childSha,
      "--evidence", evidence,
    ]);
    assert.equal(preparedAgain.status, 0, preparedAgain.output);
    assert.ok(readFileSync(childApprovalPath).equals(childApprovalBytes));

    const before = gitOut(fixture.coordinator, ["rev-parse", "main"]).toLowerCase();
    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", childApprovalPath,
    ]);
    assert.equal(merged.status, 0, merged.output);
    assert.match(merged.output, /PASS APPROVAL/);
    assert.equal(gitOut(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), childSha);
    assert.ok(readFileSync(parentApproval).equals(parentBytes), "parent approval must stay unchanged after action");

    const overridePath = join(fixture.issueDir, `approval-override-merge-${fixture.candidateSha}.json`);
    assert.equal(existsSync(overridePath), true, issueFiles(fixture).join(","));
    const override = JSON.parse(readFileSync(overridePath, "utf8"));
    assert.equal(override.action, "merge");
    assert.equal(override.originalSha, fixture.candidateSha);
    assert.equal(override.newSha, childSha);
    assert.equal(override.originalApproval, "approval-merge.json");
    assert.match(override.semanticReview, /human/i);

    const intentPath = join(fixture.issueDir, `intent-merge-${childSha}.json`);
    const intent = JSON.parse(readFileSync(intentPath, "utf8"));
    assert.equal(intent.state, "pending");
    assert.equal(intent.previousSha, before);
    assert.equal(intent.sha, childSha);
    assert.equal(intent.action, "merge");

    const receipt = JSON.parse(readFileSync(join(fixture.issueDir, `receipt-merge-${childSha}.json`), "utf8"));
    assert.equal(receipt.action, "merge");
    assert.equal(receipt.sha, childSha);
    assert.equal(receipt.previousSha, before);
    assert.equal(receipt.targetBranch, "main");
    assert.ok(Number.isFinite(Date.parse(receipt.completedAt)));
    assert.ok(Date.parse(receipt.completedAt) >= Date.parse(intent.createdAt));
    const resolution = JSON.parse(
      readFileSync(join(fixture.issueDir, `resolution-merge-${childSha}.json`), "utf8"),
    );
    assert.equal(resolution.resolution, "completed");
    assert.equal(resolution.receipt, `receipt-merge-${childSha}.json`);

    assert.ok(readFileSync(intentPath, "utf8").includes('"state": "pending"'), "intent initial state stays immutable");
  } finally {
    fixture.cleanup();
  }
});

test("E2 push and publish inherit once, bind new SHA/object/time, and reject reuse or cross-target inheritance", () => {
  {
    const fixture = makeFixture({ addRemote: true });
    try {
      const parent = writeApproval(fixture, "approval-push-parent.json", {
        action: "push",
        sha: fixture.baseSha,
      });
      const parentBytes = readFileSync(parent);
      const childSha = commitOn(fixture.coordinator, "docs/receipt.md", "push receipt note\n");
      const child = writeApproval(fixture, "approval-push.json", {
        action: "push",
        sha: childSha,
        inheritsFrom: "approval-push-parent.json",
      });
      acceptSha(fixture, childSha);
      const pushed = runGate(["push", "--coordinator", fixture.coordinator, "--approval", child]);
      assert.equal(pushed.status, 0, pushed.output);
      assert.equal(gitOut(fixture.remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), childSha);
      assert.ok(readFileSync(parent).equals(parentBytes));
      const receipt = JSON.parse(readFileSync(join(fixture.issueDir, `receipt-push-${childSha}.json`), "utf8"));
      assert.equal(receipt.action, "push");
      assert.equal(receipt.sha, childSha);
      assert.equal(receipt.remote, "origin");
      assert.equal(receipt.targetBranch, "main");
      assert.ok(Date.parse(receipt.completedAt) >= Date.parse(
        JSON.parse(readFileSync(join(fixture.issueDir, `intent-push-${childSha}.json`), "utf8")).createdAt,
      ));
      const marker = join(fixture.issueDir, `approval-override-push-${fixture.baseSha}.json`);
      assert.equal(existsSync(marker), true);

      const sibling = gitOut(fixture.coordinator, ["rev-parse", fixture.baseSha]).toLowerCase();
      git(fixture.coordinator, ["checkout", "-b", "sibling", sibling]);
      const siblingSha = commitOn(fixture.coordinator, "docs/receipt.md", "second doc note\n");
      git(fixture.coordinator, ["checkout", "main"]);
      git(fixture.coordinator, ["reset", "--hard", siblingSha]);
      acceptSha(fixture, siblingSha);
      const reuse = writeApproval(fixture, "approval-push-reuse.json", {
        action: "push",
        sha: siblingSha,
        inheritsFrom: "approval-push-parent.json",
      });
      const second = runGate(["push", "--coordinator", fixture.coordinator, "--approval", reuse]);
      assert.equal(second.status, 1, second.output);
      assert.match(second.output, /FAIL APPROVAL/);
      assert.match(second.output, /override already used|already used/);
      assert.equal(gitOut(fixture.remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), childSha);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const parent = writeApproval(fixture, "approval-publish-parent.json", {
        action: "publish",
        sha: fixture.baseSha,
        version: "1.2.3",
        tag: "v1.2.3",
      });
      const childSha = commitOn(fixture.coordinator, "docs/release.md", "publish receipt note\n");
      git(fixture.coordinator, ["tag", "v1.2.3", childSha]);
      const child = writeApproval(fixture, "approval-publish.json", {
        action: "publish",
        sha: childSha,
        version: "1.2.3",
        tag: "v1.2.3",
        inheritsFrom: "approval-publish-parent.json",
      });
      acceptSha(fixture, childSha);
      const published = runGate(["publish", "--coordinator", fixture.coordinator, "--approval", child]);
      assert.equal(published.status, 0, published.output);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
      const receipt = JSON.parse(readFileSync(join(fixture.issueDir, `receipt-publish-${childSha}.json`), "utf8"));
      assert.equal(receipt.action, "publish");
      assert.equal(receipt.sha, childSha);
      assert.equal(receipt.version, "1.2.3");
      assert.equal(receipt.tag, "v1.2.3");
      assert.equal(receipt.targetBranch, "main");
      assert.ok(Date.parse(receipt.completedAt) >= Date.parse(
        JSON.parse(readFileSync(join(fixture.issueDir, `intent-publish-${childSha}.json`), "utf8")).createdAt,
      ));
      assert.ok(readFileSync(parent).length > 0);

      const retry = runGate(["publish", "--coordinator", fixture.coordinator, "--approval", child]);
      assert.equal(retry.status, 1, retry.output);
      assert.match(retry.output, /FAIL (INTENT|RECEIPT)|existing receipt|already completed/);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      writeApproval(fixture, "approval-publish-parent.json", {
        action: "publish",
        sha: fixture.baseSha,
        version: "1.2.3",
        tag: "v1.2.3",
      });
      const childSha = commitOn(fixture.coordinator, "docs/release.md", "publish receipt note\n");
      git(fixture.coordinator, ["tag", "v1.2.3", childSha]);
      const child = writeApproval(fixture, "approval-publish.json", {
        action: "publish",
        sha: childSha,
        version: "1.2.4",
        tag: "v1.2.3",
        inheritsFrom: "approval-publish-parent.json",
      });
      const result = runGate(["publish", "--coordinator", fixture.coordinator, "--approval", child]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.match(result.output, /target|version|differ/);
      assert.equal(existsSync(join(fixture.coordinator, ".rope", "publish-count.txt")), false);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E2 inheritance rejects two commits, disallowed/protected paths, missing docPaths, cross-action, altered consent, empty diff, and multi-hop", () => {
  const rejectedCases = [
    {
      name: "two follow-up commits",
      pattern: /exactly one follow-up commit/,
      setup(fixture) {
        const parent = writeApproval(fixture, "approval-push-parent.json", {
          action: "push",
          sha: fixture.baseSha,
        });
        commitOn(fixture.coordinator, "docs/a.md", "one\n");
        const childSha = commitOn(fixture.coordinator, "docs/a.md", "two\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
          }),
          parent,
        };
      },
    },
    {
      name: "non-doc path",
      pattern: /disallowed change/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        const childSha = commitOn(fixture.coordinator, "src/impl.js", "export const value = 3;\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "unlisted doc path",
      pattern: /disallowed change/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        const childSha = commitOn(fixture.coordinator, "README.md", "unlisted\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "protected check script",
      pattern: /protected path/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        const childSha = commitOn(fixture.coordinator, "scripts/check.mjs", "process.exit(0); // changed\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "protected config path",
      pattern: /protected path/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        const configPath = join(fixture.coordinator, ".rope", "config.json");
        const config = JSON.parse(readFileSync(configPath, "utf8"));
        config.note = "changed";
        writeFileSync(configPath, JSON.stringify(config, null, 2));
        git(fixture.coordinator, ["add", ".rope/config.json"]);
        git(fixture.coordinator, ["commit", "-m", "change config"]);
        const childSha = gitOut(fixture.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "cross target branch",
      pattern: /targetBranch|target branch/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        const childSha = commitOn(fixture.coordinator, "docs/a.md", "doc\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, targetBranch: "feature", inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "cross action",
      pattern: /does not match push/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "merge", sha: fixture.baseSha });
        const childSha = commitOn(fixture.coordinator, "docs/a.md", "doc\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "altered consent",
      pattern: /consent fields differ/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        const childSha = commitOn(fixture.coordinator, "docs/a.md", "doc\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json", quote: "another consent",
          }),
        };
      },
    },
    {
      name: "empty diff",
      pattern: /non-empty diff/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        const childSha = commitEmpty(fixture.coordinator);
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "same SHA inheritance",
      pattern: /same SHA|same sha/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: fixture.baseSha, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
    {
      name: "multi-hop chain",
      pattern: /multi-hop/,
      setup(fixture) {
        writeApproval(fixture, "approval-push-grand.json", { action: "push", sha: fixture.baseSha });
        const first = commitOn(fixture.coordinator, "docs/a.md", "one\n");
        writeApproval(fixture, "approval-push-parent.json", {
          action: "push", sha: first, inheritsFrom: "approval-push-grand.json",
        });
        const second = commitOn(fixture.coordinator, "docs/a.md", "two\n");
        return {
          approval: writeApproval(fixture, "approval-push.json", {
            action: "push", sha: second, inheritsFrom: "approval-push-parent.json",
          }),
        };
      },
    },
  ];

  for (const item of rejectedCases) {
    const fixture = makeFixture({ addRemote: item.name === "two follow-up commits" });
    try {
      const prepared = item.setup(fixture);
      if (item.name === "two follow-up commits" || item.name === "cross action") {
        // keep setup simple; no remote needed for error path except remote target check
        if (!fixture.remote) {
          assert.ok(prepared.approval);
        }
      }
      const result = runGate([
        "push",
        "--coordinator", fixture.coordinator,
        "--approval", prepared.approval,
      ]);
      assert.equal(result.status, 1, `${item.name}: ${result.output}`);
      assert.match(result.output, /FAIL APPROVAL/, item.name);
      assert.match(result.output, item.pattern, `${item.name}: ${result.output}`);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture({ overrides: { removeDocPaths: true } });
    try {
      writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
      const childSha = commitOn(fixture.coordinator, "docs/a.md", "doc\n");
      const approval = writeApproval(fixture, "approval-push.json", {
        action: "push", sha: childSha, inheritsFrom: "approval-push-parent.json",
      });
      const result = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL APPROVAL/);
      assert.match(result.output, /docPaths/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E2 copying old verdict to new candidate never passes prepare or merge", () => {
  const fixture = makeFixture();
  try {
    writeVerdict(fixture, fixture.candidateSha);
    writeDispatch(fixture, fixture.candidateSha);
    const oldVerdict = readFileSync(join(fixture.issueDir, `verdict-${fixture.candidateSha}.md`));
    writeApproval(fixture, "approval-merge.json", { action: "merge", sha: fixture.candidateSha });

    const childSha = commitOn(fixture.candidate, "docs/notes.md", "doc update\n");
    write(join(fixture.issueDir, `verdict-${childSha}.md`), oldVerdict);
    const evidence = writeEvidence(fixture, { actions: ["merge"], ...CONSENT });
    const prepared = runGate([
      "prepare",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--candidate-sha", childSha,
      "--evidence", evidence,
    ]);
    assert.equal(prepared.status, 1, prepared.output);
    assert.match(prepared.output, /FAIL VERDICT/);
    assert.match(prepared.output, /Candidate-SHA .*conflict/);

    const childApproval = writeApproval(fixture, "approval-merge-child.json", {
      action: "merge", sha: childSha, inheritsFrom: "approval-merge.json",
    });
    const merged = runGate([
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", childApproval,
    ]);
    assert.equal(merged.status, 1, merged.output);
    assert.match(merged.output, /FAIL H1/);
    assert.equal(gitOut(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.baseSha);
  } finally {
    fixture.cleanup();
  }
});

test("E3 push persists intent before remote side effect, blocks retry after receipt failure/crash, and recovers only by manual registration", () => {
  {
    const fixture = makeFixture({ addRemote: true, remoteHook: { sleepMs: 100 } });
    try {
      const head = fixture.baseSha;
      acceptSha(fixture, head);
      const approval = writeApproval(fixture, "approval-push.json", { action: "push", sha: head });
      const receiptDir = join(fixture.issueDir, `receipt-push-${head}.json`);
      mkdirSync(receiptDir, { recursive: true });

      const first = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(first.status, 1, first.output);
      assert.match(first.output, /FAIL RECEIPT/);
      assert.doesNotMatch(first.output, /^PUSHED/m);
      const payloadText = recoveryPayload(first.output);
      const payload = JSON.parse(payloadText);
      assert.equal(payload.action, "push");
      assert.equal(payload.sha, head);
      assert.equal(payload.remote, "origin");
      assert.equal(payload.targetBranch, "main");
      assert.equal(readFileSync(fixture.remoteCounter, "utf8").trim().split(/\n/).length, 1);
      assert.equal(gitOut(fixture.remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), head);

      const intentPath = join(fixture.issueDir, `intent-push-${head}.json`);
      const intentBytes = readFileSync(intentPath);
      const intent = JSON.parse(intentBytes.toString());
      assert.equal(intent.state, "pending");
      assert.equal(intent.remote, "origin");
      assert.equal(intent.targetBranch, "main");
      assert.equal(intent.sha, head);
      assert.equal(existsSync(join(fixture.issueDir, `resolution-push-${head}.json`)), false);

      const restart = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(restart.status, 1, restart.output);
      assert.match(restart.output, /FAIL (INTENT|RECOVERY)/);
      assert.equal(readFileSync(fixture.remoteCounter, "utf8").trim().split(/\n/).length, 1);
      assert.ok(readFileSync(intentPath).equals(intentBytes), "original intent bytes preserved");

      rmSync(receiptDir, { recursive: true, force: true });
      const payloadPath = join(fixture.root, "recovery-payload.json");
      write(payloadPath, payloadText);
      const recorded = runGate([
        "record-receipt",
        "--coordinator", fixture.coordinator,
        "--issue", SLUG,
        "--file", join(fixture.issueDir, `receipt-push-${head}.json`),
        "--payload-file", payloadPath,
      ]);
      assert.equal(recorded.status, 0, recorded.output);
      const receiptBytes = readFileSync(join(fixture.issueDir, `receipt-push-${head}.json`));
      assert.equal(JSON.parse(receiptBytes.toString()).completedAt, payload.completedAt);
      const resolutionPath = join(fixture.issueDir, `resolution-push-${head}.json`);
      assert.equal(JSON.parse(readFileSync(resolutionPath, "utf8")).resolution, "completed");
      assert.ok(readFileSync(intentPath).equals(intentBytes));

      const duplicate = runGate([
        "record-receipt",
        "--file", join(fixture.issueDir, `receipt-push-${head}.json`),
        "--payload-file", payloadPath,
      ]);
      assert.equal(duplicate.status, 0, duplicate.output);
      assert.ok(readFileSync(join(fixture.issueDir, `receipt-push-${head}.json`)).equals(receiptBytes));

      const conflictPayload = { ...payload, remote: "elsewhere" };
      const conflictPath = join(fixture.root, "conflict-payload.json");
      write(conflictPath, JSON.stringify(conflictPayload));
      const conflict = runGate([
        "record-receipt",
        "--file", join(fixture.issueDir, `receipt-push-${head}.json`),
        "--payload-file", conflictPath,
      ]);
      assert.equal(conflict.status, 1, conflict.output);
      assert.match(conflict.output, /FAIL (RECORD|RECOVERY)/);

      const retryAfterRecord = runGate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(retryAfterRecord.status, 1, retryAfterRecord.output);
      assert.match(retryAfterRecord.output, /FAIL (INTENT|RECEIPT)|existing receipt|already completed/);
      assert.equal(readFileSync(fixture.remoteCounter, "utf8").trim().split(/\n/).length, 1);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E3 concurrent push and publish execute external side effect once; publish interruption and release require evidence", async () => {
  {
    const fixture = makeFixture({ addRemote: true, remoteHook: { sleepMs: 250 } });
    try {
      const head = fixture.baseSha;
      acceptSha(fixture, head);
      const approval = writeApproval(fixture, "approval-push.json", { action: "push", sha: head });
      const args = ["push", "--coordinator", fixture.coordinator, "--approval", approval];
      const [one, two] = await Promise.all([runGateAsync(args), runGateAsync(args)]);
      const statuses = [one.status, two.status].sort();
      assert.equal(statuses[0], 0, `${one.output}\n---\n${two.output}`);
      assert.equal(statuses[1], 1, `${one.output}\n---\n${two.output}`);
      assert.equal(readFileSync(fixture.remoteCounter, "utf8").trim().split(/\n/).length, 1);
      assert.equal(gitOut(fixture.remote, ["rev-parse", "refs/heads/main"]).toLowerCase(), head);
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const head = fixture.baseSha;
      acceptSha(fixture, head);
      const approval = writeApproval(fixture, "approval-publish.json", {
        action: "publish", sha: head, version: "1.2.3", tag: "v1.2.3",
      });
      git(fixture.coordinator, ["tag", "v1.2.3", head]);
      const args = ["publish", "--coordinator", fixture.coordinator, "--approval", approval];
      const [one, two] = await Promise.all([
        runGateAsync(args, { FAKE_PUBLISH_MODE: "busy" }),
        runGateAsync(args, { FAKE_PUBLISH_MODE: "busy" }),
      ]);
      const statuses = [one.status, two.status].sort();
      assert.equal(statuses[0], 0, `${one.output}\n---\n${two.output}`);
      assert.equal(statuses[1], 1, `${one.output}\n---\n${two.output}`);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const head = fixture.baseSha;
      acceptSha(fixture, head);
      const approval = writeApproval(fixture, "approval-publish.json", {
        action: "publish", sha: head, version: "1.2.3", tag: "v1.2.3",
      });
      git(fixture.coordinator, ["tag", "v1.2.3", head]);
      const args = ["publish", "--coordinator", fixture.coordinator, "--approval", approval];
      const interrupted = runGate(args, { FAKE_PUBLISH_MODE: "fail" });
      assert.equal(interrupted.status, 1, interrupted.output);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
      const intentPath = join(fixture.issueDir, `intent-publish-${head}.json`);
      const intent = JSON.parse(readFileSync(intentPath, "utf8"));
      assert.equal(intent.state, "pending");
      assert.equal(intent.version, "1.2.3");
      assert.equal(intent.tag, "v1.2.3");
      assert.equal(existsSync(join(fixture.issueDir, `resolution-publish-${head}.json`)), false);

      const retry = runGate(args);
      assert.equal(retry.status, 1, retry.output);
      assert.match(retry.output, /FAIL (INTENT|RECOVERY)/);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");

      const badEvidence = join(fixture.root, "bad-release.json");
      write(badEvidence, JSON.stringify({
        action: "publish", sha: head, targetBranch: "main", version: "9.9.9", tag: "v1.2.3",
        verifiedBy: "user:test-user", verifiedAt: new Date().toISOString(),
        reason: "platform audit showed no publish", evidence: "publish log absent",
      }));
      const conflict = runGate([
        "release-intent",
        "--coordinator", fixture.coordinator,
        "--issue", SLUG,
        "--intent", intentPath,
        "--evidence-file", badEvidence,
      ]);
      assert.equal(conflict.status, 1, conflict.output);
      assert.match(conflict.output, /FAIL (RELEASE|RECOVERY)/);

      const releaseEvidence = join(fixture.root, "release.json");
      const evidence = {
        action: "publish", sha: head, targetBranch: "main", version: "1.2.3", tag: "v1.2.3",
        verifiedBy: "user:test-user",
        verifiedAt: new Date().toISOString(),
        reason: "fake publisher exited before recording release",
        evidence: "publisher audit log has no release record",
      };
      write(releaseEvidence, JSON.stringify(evidence));
      const released = runGate([
        "release-intent",
        "--coordinator", fixture.coordinator,
        "--issue", SLUG,
        "--intent", intentPath,
        "--evidence-file", releaseEvidence,
      ]);
      assert.equal(released.status, 0, released.output);
      const resolution1 = join(fixture.issueDir, `resolution-publish-${head}.json`);
      assert.equal(JSON.parse(readFileSync(resolution1, "utf8")).resolution, "released");
      assert.ok(readFileSync(intentPath, "utf8").includes('"state": "pending"'));

      const retryAfterRelease = runGate(args);
      assert.equal(retryAfterRelease.status, 0, retryAfterRelease.output);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "2");
      assert.equal(existsSync(join(fixture.issueDir, `intent-publish-${head}-attempt-2.json`)), true);
      assert.equal(JSON.parse(readFileSync(resolution1, "utf8")).resolution, "released");
    } finally {
      fixture.cleanup();
    }
  }

  {
    const fixture = makeFixture();
    try {
      const head = fixture.baseSha;
      acceptSha(fixture, head);
      const approval = writeApproval(fixture, "approval-publish.json", {
        action: "publish", sha: head, version: "1.2.3", tag: "v1.2.3",
      });
      git(fixture.coordinator, ["tag", "v1.2.3", head]);
      const args = ["publish", "--coordinator", fixture.coordinator, "--approval", approval];
      const receiptDir = join(fixture.issueDir, `receipt-publish-${head}.json`);
      mkdirSync(receiptDir, { recursive: true });
      const failed = runGate(args);
      assert.equal(failed.status, 1, failed.output);
      assert.match(failed.output, /FAIL RECEIPT/);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
      const payload = recoveryPayload(failed.output);
      assert.equal(JSON.parse(payload).version, "1.2.3");
      assert.equal(JSON.parse(payload).tag, "v1.2.3");
      const retry = runGate(args);
      assert.equal(retry.status, 1, retry.output);
      assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
      rmSync(receiptDir, { recursive: true, force: true });
      const payloadPath = join(fixture.root, "publish-payload.json");
      write(payloadPath, payload);
      const recorded = runGate([
        "record-receipt",
        "--file", join(fixture.issueDir, `receipt-publish-${head}.json`),
        "--payload-file", payloadPath,
      ]);
      assert.equal(recorded.status, 0, recorded.output);
      assert.equal(JSON.parse(readFileSync(join(fixture.issueDir, `resolution-publish-${head}.json`), "utf8")).resolution, "completed");
      const duplicate = runGate([
        "record-receipt",
        "--file", join(fixture.issueDir, `receipt-publish-${head}.json`),
        "--payload-file", payloadPath,
      ]);
      assert.equal(duplicate.status, 0, duplicate.output);
    } finally {
      fixture.cleanup();
    }
  }
});

test("E3 merge receipt failure keeps accurate old ref intent, rejects false release, and manual receipt registration is idempotent", () => {
  const fixture = makeFixture();
  try {
    writeVerdict(fixture, fixture.candidateSha);
    writeDispatch(fixture, fixture.candidateSha);
    const approval = writeApproval(fixture, "approval-merge.json", {
      action: "merge", sha: fixture.candidateSha,
    });
    const receiptDir = join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`);
    mkdirSync(receiptDir, { recursive: true });
    const args = [
      "merge",
      "--coordinator", fixture.coordinator,
      "--candidate", fixture.candidate,
      "--issue", SLUG,
      "--approval", approval,
    ];
    const failed = runGate(args);
    assert.equal(failed.status, 1, failed.output);
    assert.match(failed.output, /FAIL RECEIPT/);
    assert.doesNotMatch(failed.output, /^MERGED/m);
    assert.equal(gitOut(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);

    const intentPath = join(fixture.issueDir, `intent-merge-${fixture.candidateSha}.json`);
    const intentBytes = readFileSync(intentPath);
    const intent = JSON.parse(intentBytes.toString());
    assert.equal(intent.action, "merge");
    assert.equal(intent.previousSha, fixture.baseSha);
    assert.equal(intent.targetBranch, "main");
    assert.equal(intent.state, "pending");

    const retry = runGate(args);
    assert.equal(retry.status, 1, retry.output);
    assert.match(retry.output, /FAIL (INTENT|RECOVERY)/);
    assert.equal(gitOut(fixture.coordinator, ["rev-parse", "main"]).toLowerCase(), fixture.candidateSha);

    const releaseEvidence = join(fixture.root, "merge-release.json");
    write(releaseEvidence, JSON.stringify({
      action: "merge", sha: fixture.candidateSha, targetBranch: "main", previousSha: fixture.baseSha,
      verifiedBy: "user:test-user", verifiedAt: new Date().toISOString(),
      reason: "claim merge did not happen", evidence: "manual note",
    }));
    const falseRelease = runGate([
      "release-intent",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--intent", intentPath,
      "--evidence-file", releaseEvidence,
    ]);
    assert.equal(falseRelease.status, 1, falseRelease.output);
    assert.match(falseRelease.output, /FAIL (RELEASE|RECOVERY)/);

    const payloadText = recoveryPayload(failed.output);
    const payload = JSON.parse(payloadText);
    assert.equal(payload.previousSha, fixture.baseSha);
    assert.equal(payload.sha, fixture.candidateSha);
    assert.equal(payload.targetBranch, "main");
    rmSync(receiptDir, { recursive: true, force: true });
    const payloadPath = join(fixture.root, "merge-payload.json");
    write(payloadPath, payloadText);
    const recorded = runGate([
      "record-receipt",
      "--coordinator", fixture.coordinator,
      "--issue", SLUG,
      "--file", join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`),
      "--payload-file", payloadPath,
    ]);
    assert.equal(recorded.status, 0, recorded.output);
    const receiptBytes = readFileSync(join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`));
    const duplicate = runGate([
      "record-receipt",
      "--file", join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`),
      "--payload-file", payloadPath,
    ]);
    assert.equal(duplicate.status, 0, duplicate.output);
    assert.ok(readFileSync(join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`)).equals(receiptBytes));
    assert.ok(readFileSync(intentPath).equals(intentBytes), "intent initial state remains immutable");
    assert.equal(
      JSON.parse(readFileSync(join(fixture.issueDir, `resolution-merge-${fixture.candidateSha}.json`), "utf8")).resolution,
      "completed",
    );
  } finally {
    fixture.cleanup();
  }
});

test("E3 process interruption after publish side effect leaves immutable pending intent and blocks restart until manual receipt registration", () => {
  const fixture = makeFixture({
    overrides: {
      delivery: {
        publishCommand: 'node scripts/publish.mjs; if [ "$FAKE_PUBLISH_MODE" = kill ]; then kill -9 $PPID; fi',
      },
    },
  });
  try {
    const head = fixture.baseSha;
    acceptSha(fixture, head);
    const approval = writeApproval(fixture, "approval-publish.json", {
      action: "publish", sha: head, version: "1.2.3", tag: "v1.2.3",
    });
    git(fixture.coordinator, ["tag", "v1.2.3", head]);
    const args = ["publish", "--coordinator", fixture.coordinator, "--approval", approval];
    const killed = runGate(args, { FAKE_PUBLISH_MODE: "kill" });
    assert.equal(killed.status, null, killed.output);
    assert.equal(killed.signal, "SIGKILL");
    assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
    const intentPath = join(fixture.issueDir, `intent-publish-${head}.json`);
    const intentBytes = readFileSync(intentPath);
    const intent = JSON.parse(intentBytes.toString());
    assert.equal(intent.state, "pending");
    assert.equal(intent.version, "1.2.3");
    assert.equal(intent.tag, "v1.2.3");
    assert.equal(existsSync(join(fixture.issueDir, `receipt-publish-${head}.json`)), false);

    const restart = runGate(args);
    assert.equal(restart.status, 1, restart.output);
    assert.match(restart.output, /FAIL (INTENT|RECOVERY)/);
    assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");

    const payloadPath = join(fixture.root, "kill-payload.json");
    write(payloadPath, JSON.stringify({
      action: "publish", sha: head, targetBranch: "main", version: "1.2.3", tag: "v1.2.3",
      completedAt: new Date(Date.parse(intent.createdAt) + 1000).toISOString(),
      verifiedBy: "user:test-user", evidence: "publisher audit log shows one completed release",
    }));
    const recorded = runGate([
      "record-receipt", "--coordinator", fixture.coordinator, "--issue", SLUG,
      "--file", join(fixture.issueDir, `receipt-publish-${head}.json`),
      "--payload-file", payloadPath,
    ]);
    assert.equal(recorded.status, 0, recorded.output);
    assert.ok(readFileSync(intentPath).equals(intentBytes));
    const retryAfterRecord = runGate(args);
    assert.equal(retryAfterRecord.status, 1, retryAfterRecord.output);
    assert.equal(readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8"), "1");
  } finally {
    fixture.cleanup();
  }
});

function writeAcceptanceVariant(fixture, sha, options = {}) {
  const verdictText = [
    `Candidate-SHA: ${options.verdictCandidate ?? sha}`,
    `Manifest-SHA256: ${options.manifestSha256 ?? fixture.manifestSha}`,
    `Verifier-Handle: ${options.verdictHandle ?? VERIFIER_HANDLE}`,
    `VERDICT: ${options.conclusion ?? "PASS"}`,
    "",
    "independent verifier report",
  ].join("\n");
  const verdictPath = join(fixture.issueDir, `verdict-${sha}.md`);
  write(verdictPath, verdictText);
  const verdictBytes = readFileSync(verdictPath);
  const dispatch = {
    issue: SLUG,
    candidateSha: options.dispatchCandidate ?? sha,
    manifestSha256: options.manifestSha256 ?? fixture.manifestSha,
    handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER_HANDLE, ...(options.handles ?? {}) },
    verifierReceipt: {
      dispatchId: "ctx-ver-1",
      taskId: "task-ver-1",
      handle: VERIFIER_HANDLE,
      host: "verify-a",
      agent: "verify-a",
      model: "provider/verifier-a",
      effort: "medium",
      ...(options.verifierReceipt ?? {}),
    },
    model: "test-model",
    seats: { executor: 1, verifier: 1 },
    segment: "final verification",
    verdictSha256: options.dispatchDigest ?? sha256(verdictBytes),
  };
  write(join(fixture.issueDir, "dispatch.json"), JSON.stringify(dispatch, null, 2));
  return { verdictPath, verdictBytes };
}

function bumpHostRecord(fixture) {
  const path = join(fixture.coordinator, ".rope", "host-record.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.result.dispatch.assigneeHandle = "intruder";
  record.result.worker.agentTerminalHandle = "intruder";
  write(path, JSON.stringify(record, null, 2));
}

function bumpHostSeat(fixture) {
  const path = join(fixture.coordinator, ".rope", "host-record.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.result.worker.startOptions.launch.effective.agent = "exec-1";
  write(path, JSON.stringify(record, null, 2));
}

test("D1 merge, push, and publish require fresh independent acceptance for the current target SHA", () => {
  const failureSpecs = [
    {
      name: "missing-new-verdict",
      setup() {},
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
    },
    {
      name: "parent-old-verdict",
      setup(fixture, ctx) { acceptSha(fixture, ctx.parentSha); },
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
    },
    {
      name: "other-sha-verdict",
      setup(fixture, ctx) { acceptSha(fixture, ctx.otherSha); },
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`missing verdict-${ctx.childSha}.md`),
    },
    {
      name: "fail-verdict",
      setup(fixture, ctx) { writeAcceptanceVariant(fixture, ctx.childSha, { conclusion: "FAIL" }); },
      expect: (output, ctx) => /FAIL G1/.test(output) && output.includes(`verdict-${ctx.childSha}.md has VERDICT: FAIL`),
    },
    {
      name: "tampered-verdict",
      setup(fixture, ctx) {
        const written = writeAcceptanceVariant(fixture, ctx.childSha);
        writeFileSync(written.verdictPath, `${written.verdictBytes.toString("utf8")}tampered\n`);
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "tampered-dispatch",
      setup(fixture, ctx) { writeAcceptanceVariant(fixture, ctx.childSha, { manifestSha256: "0".repeat(64) }); },
      expect: (output) => /FAIL G2/.test(output),
    },
    {
      name: "tampered-manifest",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        const manifestPath = join(fixture.coordinator, ".rope", "issues", SLUG, "manifest.json");
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        writeFileSync(manifestPath, JSON.stringify({ ...manifest, goal: "tampered manifest" }, null, 2));
      },
      expect: (output) => /FAIL (G2|G3)/.test(output),
    },
    {
      name: "tampered-evidence",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        bumpHostRecord(fixture);
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "seat-mismatch",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        bumpHostSeat(fixture);
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "identity-handle-mismatch",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha, {
          handles: { verifier: "exec-1" },
          verifierReceipt: { handle: "exec-1" },
        });
      },
      expect: (output) => /FAIL H1/.test(output),
    },
    {
      name: "candidate-mismatch",
      setup(fixture, ctx) { writeAcceptanceVariant(fixture, ctx.childSha, { dispatchCandidate: ctx.parentSha }); },
      expect: (output, ctx) => /FAIL (G2|H1)/.test(output) && output.includes(ctx.parentSha),
    },
    {
      name: "config-mismatch",
      setup(fixture, ctx) {
        writeAcceptanceVariant(fixture, ctx.childSha);
        writeFileSync(join(fixture.coordinator, ".rope", "config.json"), "{ invalid config\n");
      },
      expect: (output) => /FAIL (CONFIG|G4|H1)/.test(output) && /config/i.test(output),
    },
  ];

  function actionContext(action, fixture) {
    const parentSha = action === "merge" ? fixture.candidateSha : fixture.baseSha;
    writeApproval(fixture, `approval-${action}-parent.json`, {
      action,
      sha: parentSha,
      ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
    });
    const childSha = commitOn(
      action === "merge" ? fixture.candidate : fixture.coordinator,
      `docs/${action}-note.md`,
      `${action} receipt note\n`,
    );
    if (action === "publish") git(fixture.coordinator, ["tag", "-f", "v1.2.3", childSha]);
    const childApproval = writeApproval(fixture, `approval-${action}-child.json`, {
      action,
      sha: childSha,
      inheritsFrom: `approval-${action}-parent.json`,
      ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
    });
    const command =
      action === "merge"
        ? ["merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate, "--issue", SLUG, "--approval", childApproval]
        : [action, "--coordinator", fixture.coordinator, "--approval", childApproval];
    return { parentSha, childSha, parentApproval: join(fixture.issueDir, `approval-${action}-parent.json`), childApproval, command };
  }

  function sideEffect(action, fixture) {
    if (action === "push") {
      return gitOut(fixture.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFail: true });
    }
    if (action === "publish") {
      const counter = join(fixture.coordinator, ".rope", "publish-count.txt");
      return existsSync(counter) ? readFileSync(counter, "utf8") : null;
    }
    return gitOut(fixture.coordinator, ["rev-parse", "main"]);
  }

  for (const action of ["push", "publish", "merge"]) {
    for (const spec of failureSpecs) {
      const fixture = makeFixture({ addRemote: action === "push" });
      try {
        const ctx = actionContext(action, fixture);
        ctx.otherSha = action === "merge" ? fixture.baseSha : fixture.candidateSha;
        spec.setup(fixture, ctx);
        const beforeFiles = issueFiles(fixture).filter((name) => name !== "check-cache.json");
        const beforeState = sideEffect(action, fixture);
        const run = runGate(ctx.command);
        const afterFiles = issueFiles(fixture).filter((name) => name !== "check-cache.json");
        assert.equal(run.status, 1, `${action} ${spec.name}: ${run.output}`);
        assert.ok(spec.expect(run.output, ctx), `${action} ${spec.name}: ${run.output}`);
        assert.equal(sideEffect(action, fixture), beforeState, `${action} ${spec.name} side effect`);
        assert.equal(existsSync(join(fixture.issueDir, `approval-override-${action}-${ctx.parentSha}.json`)), false);
        assert.equal(existsSync(join(fixture.issueDir, `intent-${action}-${ctx.childSha}.json`)), false);
        assert.equal(existsSync(join(fixture.issueDir, `receipt-${action}-${ctx.childSha}.json`)), false);
        assert.deepEqual(afterFiles, beforeFiles, `${action} ${spec.name} evidence files`);
      } finally {
        fixture.cleanup();
      }
    }

    const fixture = makeFixture({ addRemote: action === "push" });
    try {
      const ctx = actionContext(action, fixture);
      writeAcceptanceVariant(fixture, ctx.childSha);
      const parentBytes = readFileSync(ctx.parentApproval);
      const run = runGate(ctx.command);
      assert.equal(run.status, 0, `${action} fresh PASS: ${run.output}`);
      const expectedState = action === "push" || action === "merge" ? ctx.childSha : "1";
      assert.equal(sideEffect(action, fixture), expectedState);
      const overrideName = `approval-override-${action}-${ctx.parentSha}.json`;
      assert.equal(existsSync(join(fixture.issueDir, overrideName)), true);
      const intent = JSON.parse(readFileSync(join(fixture.issueDir, `intent-${action}-${ctx.childSha}.json`), "utf8"));
      const receipt = JSON.parse(readFileSync(join(fixture.issueDir, `receipt-${action}-${ctx.childSha}.json`), "utf8"));
      assert.equal(intent.approvalOverride, overrideName);
      assert.equal(receipt.action, action);
      assert.equal(receipt.sha, ctx.childSha);
      assert.ok(Date.parse(receipt.completedAt) >= Date.parse(intent.createdAt));
      assert.ok(readFileSync(ctx.parentApproval).equals(parentBytes));
    } finally {
      fixture.cleanup();
    }
  }

  for (const action of ["push", "publish"]) {
    const fixture = makeFixture({ addRemote: action === "push" });
    try {
      const sha = fixture.baseSha;
      if (action === "publish") git(fixture.coordinator, ["tag", "v1.2.3", sha]);
      const approval = writeApproval(fixture, `approval-${action}.json`, {
        action,
        sha,
        ...(action === "publish" ? { version: "1.2.3", tag: "v1.2.3" } : {}),
      });
      const beforeFiles = issueFiles(fixture);
      const beforeState = sideEffect(action, fixture);
      const run = runGate([action, "--coordinator", fixture.coordinator, "--approval", approval]);
      assert.equal(run.status, 1, `${action} direct missing: ${run.output}`);
      assert.ok(/FAIL G1/.test(run.output) && run.output.includes(`missing verdict-${sha}.md`), run.output);
      assert.equal(sideEffect(action, fixture), beforeState);
      assert.deepEqual(issueFiles(fixture), beforeFiles);
    } finally {
      fixture.cleanup();
    }
  }
});
