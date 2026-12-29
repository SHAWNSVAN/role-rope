import { existsFile, gate, git, gitOut, makeFixture, recoveryPayload, writeApproval, writeVerdictAndDispatch } from "./lib.mjs";
import { boundedConcurrency, installInterruptHandling, runBounded } from "../lib/concurrency.mjs";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const runner = installInterruptHandling();

function reportLine(name, ok, detail) {
  return `${ok ? "OK" : "BAD"} ${name}: ${detail}`;
}

const scenarios = [
  // 1. Push receipt write failure -> remote applied once, unresolved intent, retry blocked, manual recovery idempotent.
  async () => {
    const fixture = await makeFixture({ addRemote: true });
    try {
      writeVerdictAndDispatch(fixture, fixture.baseSha);
      const approval = writeApproval(fixture, "approval-push.json", { action: "push", sha: fixture.baseSha });
      const receiptPath = join(fixture.issueDir, `receipt-push-${fixture.baseSha}.json`);
      mkdirSync(receiptPath, { recursive: true });
      const first = await gate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      const remoteCount1 = readFileSync(fixture.remoteCounter, "utf8").trim().split(/\n/).length;
      const intentPath = join(fixture.issueDir, `intent-push-${fixture.baseSha}.json`);
      const intentBytes = readFileSync(intentPath);
      const intent = JSON.parse(intentBytes.toString());
      const retry = await gate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
      const remoteCount2 = readFileSync(fixture.remoteCounter, "utf8").trim().split(/\n/).length;
      const payload = recoveryPayload(first.output);
      const payloadPath = join(fixture.root, "payload.json");
      writeFileSync(payloadPath, payload);
      rmSync(receiptPath, { recursive: true, force: true });
      const recorded = await gate(["record-receipt", "--file", receiptPath, "--payload-file", payloadPath]);
      const receiptBytes = readFileSync(receiptPath);
      const duplicate = await gate(["record-receipt", "--file", receiptPath, "--payload-file", payloadPath]);
      const conflictPayload = join(fixture.root, "conflict.json");
      writeFileSync(conflictPayload, JSON.stringify({ ...JSON.parse(payload), remote: "elsewhere" }));
      const conflict = await gate(["record-receipt", "--file", receiptPath, "--payload-file", conflictPayload]);
      return reportLine(
        "E3 push receipt-write-failure",
        first.status === 1 && /FAIL RECEIPT/.test(first.output) && /^RECOVERY RECEIPT: /m.test(first.output) &&
          remoteCount1 === 1 && retry.status === 1 && remoteCount2 === 1 &&
          intent.state === "pending" && intent.remote === "origin" && intent.previousSha === fixture.baseSha &&
          recorded.status === 0 && duplicate.status === 0 && readFileSync(receiptPath).equals(receiptBytes) &&
          conflict.status === 1 && readFileSync(intentPath).equals(intentBytes),
        `first=${first.status} recovery_line=true remote_pre_receive_count=${remoteCount1} retry=${retry.status} count_after_retry=${remoteCount2} ` +
          `intent_pending=${intent.state === "pending"} intent_old_ref=${intent.previousSha.slice(0, 8)} intent_remote=${intent.remote} ` +
          `manual_record=${recorded.status} idempotent_repeat=${duplicate.status} conflict=${conflict.status} intent_unchanged=${readFileSync(intentPath).equals(intentBytes)}`
      );
    } finally {
      fixture.cleanup();
    }
  },

  // 2. Publish process interruption via SIGKILL after fake publish side effect -> persisted intent blocks restart.
  async () => {
    const fixture = await makeFixture({
      publishCommand: 'node scripts/publish.mjs; if [ "$FAKE_PUBLISH_MODE" = kill ]; then kill -9 $PPID; fi',
    });
    try {
      const sha = fixture.baseSha;
      writeVerdictAndDispatch(fixture, sha);
      await git(fixture.coordinator, ["tag", "v1.2.3", sha]);
      const approval = writeApproval(fixture, "approval-publish.json", {
        action: "publish", sha, version: "1.2.3", tag: "v1.2.3",
      });
      const args = ["publish", "--coordinator", fixture.coordinator, "--approval", approval];
      const killed = await gate(args, { FAKE_PUBLISH_MODE: "kill" });
      const count1 = readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8");
      const intentPath = join(fixture.issueDir, `intent-publish-${sha}.json`);
      const intent = JSON.parse(readFileSync(intentPath, "utf8"));
      const receiptAbsentAfterKill = !existsFile(join(fixture.issueDir, `receipt-publish-${sha}.json`));
      const detailPayload = {
        action: "publish",
        sha,
        targetBranch: "main",
        version: "1.2.3",
        tag: "v1.2.3",
        completedAt: new Date(Date.parse(intent.createdAt) + 1000).toISOString(),
        verifiedBy: "user:test-user",
        evidence: "publisher audit log shows one completed release",
      };
      const payloadPath = join(fixture.root, "publish-payload.json");
      writeFileSync(payloadPath, JSON.stringify(detailPayload));
      const retry = await gate(args);
      const count2 = readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8");
      const recorded = await gate([
        "record-receipt",
        "--coordinator", fixture.coordinator,
        "--issue", fixture.issueDir.split("/").pop(),
        "--file", join(fixture.issueDir, `receipt-publish-${sha}.json`),
        "--payload-file", payloadPath,
      ]);
      const after = await gate(args);
      const count3 = readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8");
      return reportLine(
        "E3 publish-kill-restart",
        killed.status === null && killed.signal === "SIGKILL" && count1 === "1" && intent.state === "pending" &&
          intent.version === "1.2.3" && intent.tag === "v1.2.3" && receiptAbsentAfterKill &&
          retry.status === 1 && count2 === "1" && recorded.status === 0 && after.status === 1 && count3 === "1",
        `killed=${killed.status}/${killed.signal} publish_command_count=${count1} intent_pending=${intent.state === "pending"} ` +
          `intent_version_tag=${intent.version}/${intent.tag} retry=${retry.status} count_after_retry=${count2} ` +
          `manual_record=${recorded.status} retry_after_record=${after.status} count_after=${count3}`
      );
    } finally {
      fixture.cleanup();
    }
  },

  // 3. Concurrent publish -> fake publish command count stays 1.
  async () => {
    const fixture = await makeFixture();
    try {
      const sha = fixture.baseSha;
      writeVerdictAndDispatch(fixture, sha);
      await git(fixture.coordinator, ["tag", "v1.2.3", sha]);
      const approval = writeApproval(fixture, "approval-publish.json", {
        action: "publish", sha, version: "1.2.3", tag: "v1.2.3",
      });
      const args = ["publish", "--coordinator", fixture.coordinator, "--approval", approval];
      const results = await Promise.all([gate(args, { FAKE_PUBLISH_MODE: "busy" }), gate(args, { FAKE_PUBLISH_MODE: "busy" })]);
      const statuses = results.map((r) => r.status).sort();
      const count = readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8");
      return reportLine(
        "E3 concurrent-publish",
        statuses[0] === 0 && statuses[1] === 1 && count === "1",
        `statuses=${statuses.join(",")} publish_command_count=${count}`
      );
    } finally {
      fixture.cleanup();
    }
  },

  // 4. Publish command fails before side effect -> release-intent with evidence allows attempt-2; conflict rejected.
  async () => {
    const fixture = await makeFixture();
    try {
      const sha = fixture.baseSha;
      writeVerdictAndDispatch(fixture, sha);
      await git(fixture.coordinator, ["tag", "v1.2.3", sha]);
      const approval = writeApproval(fixture, "approval-publish.json", {
        action: "publish", sha, version: "1.2.3", tag: "v1.2.3",
      });
      const args = ["publish", "--coordinator", fixture.coordinator, "--approval", approval];
      const failed = await gate(args, { FAKE_PUBLISH_MODE: "noop-fail" });
      const intentPath = join(fixture.issueDir, `intent-publish-${sha}.json`);
      const intentBytes = readFileSync(intentPath);
      const badEvidencePath = join(fixture.root, "bad-release.json");
      writeFileSync(badEvidencePath, JSON.stringify({
        action: "publish", sha, targetBranch: "main", version: "9.9.9", tag: "v1.2.3",
        verifiedBy: "user:test-user", verifiedAt: new Date().toISOString(),
        reason: "audit", evidence: "release log absent",
      }));
      const conflict = await gate([
        "release-intent", "--coordinator", fixture.coordinator,
        "--issue", fixture.issueDir.split("/").pop(),
        "--intent", intentPath, "--evidence-file", badEvidencePath,
      ]);
      const evidencePath = join(fixture.root, "release.json");
      writeFileSync(evidencePath, JSON.stringify({
        action: "publish", sha, targetBranch: "main", version: "1.2.3", tag: "v1.2.3",
        verifiedBy: "user:test-user", verifiedAt: new Date().toISOString(),
        reason: "publisher exited before recording any release", evidence: "publisher audit log is empty",
      }));
      const released = await gate([
        "release-intent", "--coordinator", fixture.coordinator,
        "--issue", fixture.issueDir.split("/").pop(),
        "--intent", intentPath, "--evidence-file", evidencePath,
      ]);
      const releasedAgain = await gate([
        "release-intent", "--coordinator", fixture.coordinator,
        "--issue", fixture.issueDir.split("/").pop(),
        "--intent", intentPath, "--evidence-file", evidencePath,
      ]);
      const retry = await gate(args);
      const count = readFileSync(join(fixture.coordinator, ".rope", "publish-count.txt"), "utf8");
      return reportLine(
        "E3 publish-release-and-retry",
        failed.status === 1 && conflict.status === 1 && released.status === 0 && releasedAgain.status === 0 &&
          retry.status === 0 && count === "1" && readFileSync(intentPath).equals(intentBytes) &&
          existsFile(join(fixture.issueDir, `intent-publish-${sha}-attempt-2.json`)),
        `noop_fail=${failed.status} release_conflict=${conflict.status} released=${released.status} idempotent_release=${releasedAgain.status} ` +
          `retry_after_release=${retry.status} publish_command_count=${count} intent_unchanged=${readFileSync(intentPath).equals(intentBytes)}`
      );
    } finally {
      fixture.cleanup();
    }
  },

  // 5. Legacy pending merge intent remains recoverable after exact-SHA merge; false release conflicts, manual receipt idempotent.
  async () => {
    const fixture = await makeFixture();
    try {
      writeFileSync(join(fixture.coordinator, ".git", "info", "exclude"), ".rope/\n");
      const merged = await gate([
        "merge", "--repo", fixture.coordinator, "--target-branch", "main",
        "--candidate-sha", fixture.candidateSha,
      ]);
      const mainMoved = (await gitOut(fixture.coordinator, ["rev-parse", "main"])) === fixture.candidateSha;
      const intentPath = join(fixture.issueDir, `intent-merge-${fixture.candidateSha}.json`);
      writeFileSync(intentPath, JSON.stringify({
        action: "merge", sha: fixture.candidateSha, previousSha: fixture.baseSha,
        targetBranch: "main", state: "pending", createdAt: new Date().toISOString(),
      }, null, 2));
      const intentBytes = readFileSync(intentPath);
      const intent = JSON.parse(intentBytes.toString());
      const badReleasePath = join(fixture.root, "merge-release.json");
      writeFileSync(badReleasePath, JSON.stringify({
        action: "merge", sha: fixture.candidateSha, targetBranch: "main", previousSha: fixture.baseSha,
        verifiedBy: "user:test-user", verifiedAt: new Date().toISOString(),
        reason: "claim no merge", evidence: "manual note",
      }));
      const falseRelease = await gate([
        "release-intent", "--coordinator", fixture.coordinator,
        "--issue", fixture.issueDir.split("/").pop(),
        "--intent", intentPath, "--evidence-file", badReleasePath,
      ]);
      const payloadPath = join(fixture.root, "merge-payload.json");
      writeFileSync(payloadPath, JSON.stringify({
        action: "merge", sha: fixture.candidateSha, candidateSha: fixture.candidateSha,
        previousSha: fixture.baseSha, targetBranch: "main", completedAt: new Date().toISOString(),
      }));
      const receiptPath = join(fixture.issueDir, `receipt-merge-${fixture.candidateSha}.json`);
      const recorded = await gate([
        "record-receipt", "--coordinator", fixture.coordinator,
        "--issue", fixture.issueDir.split("/").pop(),
        "--file", receiptPath, "--payload-file", payloadPath,
      ]);
      const duplicate = await gate(["record-receipt", "--file", receiptPath, "--payload-file", payloadPath]);
      return reportLine(
        "E3 legacy-merge-intent-recovery",
        merged.status === 0 && mainMoved && intent.state === "pending" && intent.previousSha === fixture.baseSha &&
          falseRelease.status === 1 && recorded.status === 0 && duplicate.status === 0 &&
          readFileSync(intentPath).equals(intentBytes),
        `merged=${merged.status} main_moved=${mainMoved} intent_old_ref=${intent.previousSha.slice(0, 8)} ` +
          `false_release_conflict=${falseRelease.status} manual_record=${recorded.status} ` +
          `idempotent_repeat=${duplicate.status} intent_unchanged=${readFileSync(intentPath).equals(intentBytes)}`
      );
    } finally {
      fixture.cleanup();
    }
  },
];

const lines = await runBounded(scenarios, (scenario) => scenario(), {
  concurrency: boundedConcurrency(),
  signal: runner.signal,
}).catch((error) => {
  if (runner.interrupted()) {
    runner.disposeSignals();
    process.exit(runner.exitCode());
  }
  throw error;
});

console.log(lines.join("\n"));
if (lines.some((line) => line.startsWith("BAD"))) process.exit(1);
