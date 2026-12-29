import { createHash } from "node:crypto";
import { spawnAsync } from "../lib/concurrency.mjs";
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

export const GATE = fileURLToPath(new URL("../../skills/rope-go/scripts/delivery-gate.mjs", import.meta.url));
export const SLUG = "s2-approval-recovery";
export const CONSENT = {
  approvedBy: "user:test-user",
  quote: "I approve this delivery action.",
  approvedAt: "2026-12-28T05:07:37Z",
};

const VERIFIER = "ver-1";

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function existsFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export async function git(cwd, args, options = {}) {
  const result = await spawnAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "S2 Experiment",
      GIT_AUTHOR_EMAIL: "s2@example.test",
      GIT_COMMITTER_NAME: "S2 Experiment",
      GIT_COMMITTER_EMAIL: "s2@example.test",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...(options.env ?? {}),
    },
  });
  if (!options.allowFail && result.status !== 0) {
    throw new Error(result.stderr || result.stdout || result.error?.message || "");
  }
  return {
    status: result.status,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
  };
}

export async function gitOut(cwd, args) {
  return (await git(cwd, args)).stdout;
}

function blobSha(text) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
}

export async function gate(args, env = {}) {
  const result = await spawnAsync(process.execPath, [GATE, ...args], {
    env: { ...process.env, ...env },
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

export function recoveryPayload(output) {
  const match = output.match(/^RECOVERY RECEIPT: (.+)$/m);
  if (!match) throw new Error(`missing RECOVERY RECEIPT line:\n${output}`);
  return match[1];
}

export async function makeFixture({ removeDocPaths = false, addRemote = false, remoteSleepMs = 0, publishCommand = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "s2-experiment-"));
  try {
    return await buildFixture(root, { removeDocPaths, addRemote, remoteSleepMs, publishCommand });
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

async function buildFixture(root, { removeDocPaths, addRemote, remoteSleepMs, publishCommand }) {
  const coordinator = join(root, "coord");
  const candidate = join(root, "candidate");
  const issueDir = join(coordinator, ".rope", "issues", SLUG);
  mkdirSync(coordinator, { recursive: true });
  await git(coordinator, ["init", "-b", "main"]);
  const config = {
    check: 'node -e "process.exit(0)"',
    checkScripts: ["scripts/check.mjs"],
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
      publishCommand: publishCommand ?? "node scripts/publish.mjs",
      tagPrefix: "v",
    },
  };
  if (removeDocPaths) delete config.delivery.docPaths;
  write(join(coordinator, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const criteriaText = "# criteria\nacceptance\n";
  write(join(coordinator, "docs", "criteria.md"), criteriaText);
  write(join(coordinator, "docs", "notes.md"), "initial notes\n");
  write(join(coordinator, "scripts", "check.mjs"), "process.exit(0);\n");
  write(join(coordinator, "scripts", "version.mjs"), "console.log('1.2.3');\n");
  write(
    join(coordinator, "scripts", "publish.mjs"),
    [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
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
  write(join(coordinator, "src", "impl.js"), "export const value = 1;\n");
  await git(coordinator, ["add", "."]);
  await git(coordinator, ["commit", "-m", "base"]);
  const baseSha = (await gitOut(coordinator, ["rev-parse", "HEAD"])).toLowerCase();
  write(
    join(issueDir, "manifest.json"),
    JSON.stringify({
      issue: SLUG,
      criteria: [{ path: "docs/criteria.md", blob: blobSha(criteriaText) }],
      acceptance: ["delivery gate passes"],
      budget: { maxRounds: 2 },
    }, null, 2),
  );
  const manifestSha = sha256(readFileSync(join(issueDir, "manifest.json")));
  write(
    join(coordinator, ".rope", "host-record.json"),
    JSON.stringify({
      ok: true,
      result: {
        dispatch: {
          id: "ctx-ver-1",
          taskId: "task-ver-1",
          assigneeHandle: VERIFIER,
          status: "completed",
          failureCount: 0,
          lastFailure: null,
          terminationReason: null,
        },
        worker: {
          dispatchId: "ctx-ver-1",
          state: "succeeded",
          stage: "settled",
          agentTerminalHandle: VERIFIER,
          startOptions: {
            launch: {
              requested: { agent: "verify-a", model: "provider/verifier", effort: "medium" },
              effective: { agent: "verify-a", model: "provider/verifier", effort: "medium" },
            },
          },
        },
        projection: { stage: { worker: "succeeded", dispatch: "completed" }, outcome: "succeeded" },
      },
    }, null, 2),
  );
  write(
    join(coordinator, ".rope", "host-verify.mjs"),
    [
      'import { readFileSync } from "node:fs";',
      'process.stdout.write(readFileSync(new URL("./host-record.json", import.meta.url), "utf8"));',
      "",
    ].join("\n"),
  );
  await git(coordinator, ["worktree", "add", "-b", "feature", candidate, "main"]);
  write(join(candidate, "src", "impl.js"), "export const value = 2;\n");
  await git(candidate, ["add", "src/impl.js"]);
  await git(candidate, ["commit", "-m", "candidate change"]);
  const candidateSha = (await gitOut(candidate, ["rev-parse", "HEAD"])).toLowerCase();

  let remote = null;
  let remoteCounter = null;
  if (addRemote) {
    remote = join(root, "origin.git");
    await git(root, ["init", "--bare", "-b", "main", remote]);
    await git(coordinator, ["remote", "add", "origin", remote]);
    remoteCounter = join(root, "remote-pre-receive-count.txt");
    write(
      join(remote, "hooks", "pre-receive"),
      [
        "#!/bin/sh",
        `echo x >> '${remoteCounter}'`,
        ...(remoteSleepMs
          ? [`node -e 'const end = Date.now() + ${remoteSleepMs}; while (Date.now() < end) {}'`]
          : []),
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(join(remote, "hooks", "pre-receive"), 0o755);
  }

  return {
    root,
    coordinator,
    candidate,
    remote,
    remoteCounter,
    issueDir,
    baseSha,
    candidateSha,
    manifestSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function writeApproval(fixture, name, fields) {
  const path = join(fixture.issueDir, name);
  write(path, JSON.stringify({
    approvedBy: CONSENT.approvedBy,
    quote: CONSENT.quote,
    approvedAt: CONSENT.approvedAt,
    targetBranch: "main",
    ...fields,
  }, null, 2));
  return path;
}

export async function commitOn(cwd, rel, content, message = "update") {
  write(join(cwd, rel), content);
  await git(cwd, ["add", rel]);
  await git(cwd, ["commit", "-m", message]);
  return (await gitOut(cwd, ["rev-parse", "HEAD"])).toLowerCase();
}

export function manualProjectCheckRecord(coordinator, sha, verdictBytes) {
  const configBytes = readFileSync(join(coordinator, ".rope", "config.json"));
  const command = JSON.parse(configBytes.toString("utf8")).check ?? "";
  const configured = typeof command === "string" && command.trim().length > 0;
  return {
    schema: 1,
    candidateSha: sha,
    configSha256: sha256(configBytes),
    command,
    verdictSha256: sha256(verdictBytes),
    result: configured ? "passed" : "not-configured",
    exitCode: configured ? 0 : null,
    signal: null,
  };
}

export function writeVerdictAndDispatch(fixture, sha) {
  write(
    join(fixture.issueDir, `verdict-${sha}.md`),
    [
      `Candidate-SHA: ${sha}`,
      `Manifest-SHA256: ${fixture.manifestSha}`,
      `Verifier-Handle: ${VERIFIER}`,
      "VERDICT: PASS",
      "",
    ].join("\n"),
  );
  const verdict = readFileSync(join(fixture.issueDir, `verdict-${sha}.md`));
  write(
    join(fixture.issueDir, "dispatch.json"),
    JSON.stringify({
      issue: SLUG,
      candidateSha: sha,
      manifestSha256: fixture.manifestSha,
      handles: { executor: "exec-1", orchestrator: "orch-1", verifier: VERIFIER },
      verifierReceipt: {
        dispatchId: "ctx-ver-1",
        taskId: "task-ver-1",
        handle: VERIFIER,
        host: "verify-a",
        agent: "verify-a",
        model: "provider/verifier",
        effort: "medium",
      },
      model: "test-model",
      seats: { executor: 1, verifier: 1 },
      segment: "final verification",
      verdictSha256: sha256(verdict),
      projectCheck: manualProjectCheckRecord(fixture.coordinator, sha, verdict),
    }, null, 2),
  );
}

export function issueFiles(fixture) {
  return readdirSync(fixture.issueDir).sort();
}
