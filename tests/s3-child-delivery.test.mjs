import test from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  GATE,
  SLUG,
  assertParentUnchanged,
  baseEvidence,
  checkOnlyExternal,
  externalArgs,
  git,
  issueHasNoRope,
  makeE4Fixture,
  prepareExternal,
  publishAuthorization,
  runBrief,
  runGate,
  sha256,
  writeFile,
  writeExternalEvidence,
  writeVerdict,
} from "../experiments/s3-child-delivery/lib.mjs";

test("E4 external mode runs brief, preflight, prepare, check-only and local delivery for two independent child repos with same SHA and slug", () => {
  const fixture = makeE4Fixture();
  try {
    for (const label of ["A", "B"]) {
      const entry = fixture.repos[label];
      const beforeMain = git(entry.repo, ["rev-parse", "main"]).stdout.trim();

      const brief = runBrief(fixture, label, "verifier");
      assert.equal(brief.status, 0, brief.output);
      const briefText = readFileSync(brief.briefPath, "utf8");
      assert.match(briefText, new RegExp(`Delivery tool: \`${GATE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\``));
      assert.ok(briefText.includes(`Target repo: \`${realpathSync(entry.repo)}\``));
      assert.ok(briefText.includes(`Delivery config: \`${entry.configPath}\``));
      assert.ok(briefText.includes(`Evidence root: \`${realpathSync(entry.mgmt)}\``));
      assert.ok(
        briefText.includes(
          `Merge evidence: write the final independent verdict directly to \`${entry.verdictPath}\` for candidate \`${fixture.candidateSha}\`.`,
        ),
      );
      assert.ok(issueHasNoRope(entry));

      const preflight = runGate(
        ["preflight", ...externalArgs(fixture, label, ["--issue", SLUG])],
        { cwd: fixture.parent },
      );
      assert.equal(preflight.status, 0, preflight.output);
      assert.match(preflight.output, /PASS config/);
      assert.match(preflight.output, /PASS MANIFEST/);
      assert.ok(issueHasNoRope(entry));

      writeVerdict(fixture, label);
      const prepared = prepareExternal(fixture, label, {
        authorization: publishAuthorization({}),
      });
      assert.equal(prepared.status, 0, prepared.output);
      assert.match(prepared.output, /PASS PREPARE/);
      assert.equal(existsSync(entry.bindingPath), true);
      const binding = JSON.parse(readFileSync(entry.bindingPath, "utf8"));
      assert.equal(binding.schema, 1);
      assert.equal(binding.repoCommonDir, realpathSync(join(entry.repo, ".git")));
      assert.equal(binding.configSha256, sha256(readFileSync(entry.configPath)));
      assert.ok(issueHasNoRope(entry));

      const checked = checkOnlyExternal(fixture, label);
      assert.equal(checked.status, 0, checked.output);
      for (const id of ["G1", "G2", "G3", "G4", "G5", "H1", "F1"]) {
        assert.match(checked.output, new RegExp(`PASS ${id}`));
      }
      const cache = JSON.parse(readFileSync(join(entry.issueDir, "check-cache.json"), "utf8"));
      assert.deepEqual(cache.fingerprint.binding, {
        repoCommonDir: binding.repoCommonDir,
        configSha256: binding.configSha256,
      });
      assert.ok(issueHasNoRope(entry));

      const merged = runGate(
        [
          "merge",
          ...externalArgs(fixture, label, [
            "--candidate-sha",
            fixture.candidateSha,
            "--issue",
            SLUG,
            "--approval",
            join(entry.issueDir, "approval-merge.json"),
          ]),
        ],
        { cwd: fixture.parent },
      );
      assert.equal(merged.status, 0, merged.output);
      assert.match(merged.output, /PASS APPROVAL/);
      assert.match(merged.output, /MERGED main/);
      assert.equal(git(entry.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);
      assert.equal(git(entry.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase() !== beforeMain, true);
      const mergeIntent = JSON.parse(
        readFileSync(join(entry.issueDir, `intent-merge-${fixture.candidateSha}.json`), "utf8"),
      );
      assert.deepEqual(mergeIntent.repoBinding, {
        repoCommonDir: binding.repoCommonDir,
        configSha256: binding.configSha256,
      });
      assert.ok(issueHasNoRope(entry));

      git(entry.repo, ["tag", "v1.2.3"]);
      const pushed = runGate(
        [
          "push",
          ...externalArgs(fixture, label, [
            "--issue",
            SLUG,
            "--approval",
            join(entry.issueDir, "approval-push.json"),
          ]),
        ],
        { cwd: fixture.parent },
      );
      assert.equal(pushed.status, 0, pushed.output);
      assert.match(pushed.output, /PUSHED main to origin/);
      assert.equal(
        git(entry.remote, ["rev-parse", "refs/heads/main"]).stdout.trim().toLowerCase(),
        fixture.candidateSha,
      );
      assert.ok(issueHasNoRope(entry));

      const published = runGate(
        [
          "publish",
          ...externalArgs(fixture, label, [
            "--issue",
            SLUG,
            "--approval",
            join(entry.issueDir, "approval-publish.json"),
          ]),
        ],
        { cwd: fixture.parent },
      );
      assert.equal(published.status, 0, published.output);
      assert.match(published.output, /PUBLISHED 1\.2\.3 \(v1\.2\.3\)/);
      const publishLog = readFileSync(join(entry.mgmt, "publish-log.txt"), "utf8").trim().split(/\n/);
      assert.equal(realpathSync(publishLog[0]), realpathSync(entry.repo));
      assert.equal(realpathSync(readFileSync(join(entry.mgmt, "check-cwd.txt"), "utf8")), realpathSync(entry.repo));
      assert.ok(issueHasNoRope(entry));
    }

    assertParentUnchanged(assert, fixture);

    const entryA = fixture.repos.A;
    const mixed = runGate(
      ["preflight", "--repo", entryA.repo, "--config", entryA.configPath, "--issue", SLUG],
      { cwd: fixture.parent },
    );
    assert.equal(mixed.status, 1, mixed.output);
    assert.match(mixed.output, /external mode requires --config <file> and --evidence-root <root> together/);

    const inherited = runGate(["preflight", "--repo", entryA.repo, "--issue", SLUG], {
      cwd: fixture.parent,
    });
    assert.equal(inherited.status, 1, inherited.output);
    assert.match(inherited.output, /missing \.rope\/config\.json/);
    assert.ok(issueHasNoRope(entryA));
    assertParentUnchanged(assert, fixture);
  } finally {
    fixture.cleanup();
  }
});

test("E4 external binding rejects swapped configs/evidence, config byte changes, moved or recloned targets, and accepts same-repo worktrees", () => {
  const fixture = makeE4Fixture();
  try {
    for (const label of ["A", "B"]) {
      writeVerdict(fixture, label);
      const prepared = prepareExternal(fixture, label);
      assert.equal(prepared.status, 0, prepared.output);
      assert.equal(checkOnlyExternal(fixture, label).status, 0);
    }
    const entryA = fixture.repos.A;
    const entryB = fixture.repos.B;
    const configBytesA = readFileSync(entryA.configPath);

    const swappedToBConfig = runGate(
      [
        "merge",
        "--check-only",
        "--repo",
        entryA.repo,
        "--config",
        entryB.configPath,
        "--evidence-root",
        entryA.mgmt,
        "--candidate-sha",
        fixture.candidateSha,
        "--issue",
        SLUG,
      ],
      { cwd: fixture.parent },
    );
    assert.equal(swappedToBConfig.status, 1, swappedToBConfig.output);
    assert.match(swappedToBConfig.output, /FAIL BINDING: repository\/config binding mismatch/);

    const swappedToAConfig = runGate(
      [
        "merge",
        "--check-only",
        "--repo",
        entryB.repo,
        "--config",
        entryA.configPath,
        "--evidence-root",
        entryB.mgmt,
        "--candidate-sha",
        fixture.candidateSha,
        "--issue",
        SLUG,
      ],
      { cwd: fixture.parent },
    );
    assert.equal(swappedToAConfig.status, 1, swappedToAConfig.output);
    assert.match(swappedToAConfig.output, /FAIL BINDING: repository\/config binding mismatch/);

    const backupB = join(fixture.root, "backupB-issue");
    cpSync(entryB.issueDir, backupB, { recursive: true });
    rmSync(entryB.issueDir, { recursive: true, force: true });
    cpSync(entryA.issueDir, entryB.issueDir, { recursive: true });
    const swappedEvidence = checkOnlyExternal(fixture, "B");
    assert.equal(swappedEvidence.status, 1, swappedEvidence.output);
    assert.match(swappedEvidence.output, /FAIL BINDING: repository\/config binding mismatch/);
    rmSync(entryB.issueDir, { recursive: true, force: true });
    cpSync(backupB, entryB.issueDir, { recursive: true });

    writeFileSync(entryA.configPath, Buffer.concat([configBytesA, Buffer.from("\n")]));
    const changedConfig = checkOnlyExternal(fixture, "A");
    assert.equal(changedConfig.status, 1, changedConfig.output);
    assert.match(changedConfig.output, /FAIL BINDING: repository\/config binding mismatch/);
    const changedPreflight = runGate(
      ["preflight", ...externalArgs(fixture, "A", ["--issue", SLUG])],
      { cwd: fixture.parent },
    );
    assert.equal(changedPreflight.status, 1, changedPreflight.output);
    assert.match(changedPreflight.output, /FAIL BINDING: repository\/config binding mismatch/);
    writeFileSync(entryA.configPath, configBytesA);

    const linked = join(fixture.root, "repoA-linked");
    git(entryA.repo, ["checkout", "--detach", "main"]);
    git(entryA.repo, ["worktree", "add", linked, "main"]);
    const sharedWorktree = checkOnlyExternal(fixture, "A", linked);
    assert.equal(sharedWorktree.status, 0, sharedWorktree.output);
    assert.match(sharedWorktree.output, /PASS F1/);

    const moved = join(fixture.root, "repoA-moved");
    renameSync(entryA.repo, moved);
    const movedCheck = checkOnlyExternal(fixture, "A", moved);
    assert.equal(movedCheck.status, 1, movedCheck.output);
    assert.match(movedCheck.output, /FAIL BINDING: repository\/config binding mismatch/);
    renameSync(moved, entryA.repo);

    const reclone = join(fixture.root, "repoA-reclone");
    git(fixture.root, ["clone", "--no-hardlinks", "--branch", "main", fixture.source, reclone]);
    const recloned = checkOnlyExternal(fixture, "A", reclone);
    assert.equal(recloned.status, 1, recloned.output);
    assert.match(recloned.output, /FAIL BINDING: repository\/config binding mismatch/);

    assert.equal(git(entryA.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
    assert.equal(git(entryB.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
    assert.ok(issueHasNoRope(entryA));
    assert.ok(issueHasNoRope(entryB));
    assertParentUnchanged(assert, fixture);
  } finally {
    fixture.cleanup();
  }
});

test("E4 external push and publish reject binding mismatch before intent or side effect", () => {
  const fixture = makeE4Fixture();
  try {
    const entryA = fixture.repos.A;
    const entryB = fixture.repos.B;
    writeVerdict(fixture, "A");
    const prepared = prepareExternal(fixture, "A", {
      authorization: publishAuthorization(),
    });
    assert.equal(prepared.status, 0, prepared.output);
    const merged = runGate(
      [
        "merge",
        ...externalArgs(fixture, "A", [
          "--candidate-sha", fixture.candidateSha,
          "--issue", SLUG,
          "--approval", join(entryA.issueDir, "approval-merge.json"),
        ]),
      ],
      { cwd: fixture.parent },
    );
    assert.equal(merged.status, 0, merged.output);
    git(entryA.repo, ["tag", "v1.2.3"]);

    const mainBefore = git(entryA.repo, ["rev-parse", "main"]).stdout.trim();
    const remoteBefore = git(entryA.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFailure: true });
    const filesBefore = readdirSync(entryA.issueDir).sort();
    const publishLogPath = join(entryA.mgmt, "publish-log.txt");
    const publishLogBefore = existsSync(publishLogPath) ? readFileSync(publishLogPath) : null;
    const bindings = [
      ["swap-config", entryA.repo, entryB.configPath, entryA.mgmt],
      ["swap-evidence-root", entryA.repo, entryA.configPath, entryB.mgmt],
      ["swap-repo", entryB.repo, entryA.configPath, entryA.mgmt],
    ];
    for (const action of ["push", "publish"]) {
      for (const [label, repo, configPath, mgmt] of bindings) {
        const run = runGate(
          [
            action,
            "--repo", repo,
            "--config", configPath,
            "--evidence-root", mgmt,
            "--issue", SLUG,
            "--approval", join(entryA.issueDir, `approval-${action}.json`),
          ],
          { cwd: fixture.parent },
        );
        assert.equal(run.status, 1, `${action} ${label}: ${run.output}`);
        assert.match(run.output, /FAIL BINDING/, `${action} ${label}: ${run.output}`);
        assert.equal(git(entryA.repo, ["rev-parse", "main"]).stdout.trim(), mainBefore);
        const remoteAfter = git(entryA.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFailure: true });
        assert.equal(remoteAfter.status, remoteBefore.status);
        assert.equal(remoteAfter.stdout.trim(), remoteBefore.stdout.trim());
        assert.equal(existsSync(join(entryA.issueDir, `intent-${action}-${fixture.candidateSha}.json`)), false);
        assert.equal(existsSync(join(entryA.issueDir, `receipt-${action}-${fixture.candidateSha}.json`)), false);
        assert.deepEqual(readdirSync(entryA.issueDir).sort(), filesBefore);
        assert.deepEqual(existsSync(publishLogPath) ? readFileSync(publishLogPath) : null, publishLogBefore);
      }
    }
    assertParentUnchanged(assert, fixture);
  } finally {
    fixture.cleanup();
  }
});

test("E4 external mode binds record-receipt and release-intent evidence to target repo and config bytes", () => {
  const fixture = makeE4Fixture();
  try {
    const entry = fixture.repos.A;
    writeVerdict(fixture, "A");
    const prepared = prepareExternal(fixture, "A", {
      authorization: publishAuthorization({ actions: ["merge", "publish"] }),
    });
    assert.equal(prepared.status, 0, prepared.output);
    const merged = runGate(
      [
        "merge",
        ...externalArgs(fixture, "A", [
          "--candidate-sha",
          fixture.candidateSha,
          "--issue",
          SLUG,
          "--approval",
          join(entry.issueDir, "approval-merge.json"),
        ]),
      ],
      { cwd: fixture.parent },
    );
    assert.equal(merged.status, 0, merged.output);
    git(entry.repo, ["tag", "v1.2.3"]);
    writeFile(join(entry.mgmt, "publish.mjs"), "process.exit(1);\n");

    const failedPublish = runGate(
      [
        "publish",
        ...externalArgs(fixture, "A", [
          "--issue",
          SLUG,
          "--approval",
          join(entry.issueDir, "approval-publish.json"),
        ]),
      ],
      { cwd: fixture.parent },
    );
    assert.equal(failedPublish.status, 1, failedPublish.output);
    assert.match(failedPublish.output, /FAIL PUBLISH/);
    const intent1Path = join(entry.issueDir, `intent-publish-${fixture.candidateSha}.json`);
    const intent1 = JSON.parse(readFileSync(intent1Path, "utf8"));
    assert.ok(intent1.repoBinding);

    const payloadPath = join(fixture.root, "payload-a.json");
    writeFile(
      payloadPath,
      JSON.stringify({
        action: "publish",
        sha: fixture.candidateSha,
        targetBranch: "main",
        version: "1.2.3",
        tag: "v1.2.3",
        completedAt: new Date(Date.parse(intent1.createdAt) + 1000).toISOString(),
        verifiedBy: "user:s3-e4",
        evidence: "local publisher log shows one completed release",
      }),
    );
    const configBytes = readFileSync(entry.configPath);
    writeFileSync(entry.configPath, Buffer.concat([configBytes, Buffer.from("\n")]));
    const recordRejected = runGate(
      [
        "record-receipt",
        ...externalArgs(fixture, "A", [
          "--issue",
          SLUG,
          "--file",
          join(entry.issueDir, `receipt-publish-${fixture.candidateSha}.json`),
          "--payload-file",
          payloadPath,
        ]),
      ],
      { cwd: fixture.parent },
    );
    assert.equal(recordRejected.status, 1, recordRejected.output);
    assert.match(recordRejected.output, /FAIL BINDING: repository\/config binding mismatch/);
    writeFileSync(entry.configPath, configBytes);

    const releasePath = join(fixture.root, "release-a.json");
    writeFile(
      releasePath,
      JSON.stringify({
        action: "publish",
        sha: fixture.candidateSha,
        targetBranch: "main",
        version: "1.2.3",
        tag: "v1.2.3",
        verifiedBy: "user:s3-e4",
        verifiedAt: new Date().toISOString(),
        reason: "fake publisher exited before recording release",
        evidence: "publisher log has no release record",
      }),
    );
    const moved = join(fixture.root, "repoA-moved");
    renameSync(entry.repo, moved);
    const releaseRejected = runGate(
      [
        "release-intent",
        "--repo",
        moved,
        "--config",
        entry.configPath,
        "--evidence-root",
        entry.mgmt,
        "--issue",
        SLUG,
        "--intent",
        intent1Path,
        "--evidence-file",
        releasePath,
      ],
      { cwd: fixture.parent },
    );
    assert.equal(releaseRejected.status, 1, releaseRejected.output);
    assert.match(releaseRejected.output, /FAIL BINDING: repository\/config binding mismatch/);
    renameSync(moved, entry.repo);

    const released = runGate(
      [
        "release-intent",
        ...externalArgs(fixture, "A", [
          "--issue",
          SLUG,
          "--intent",
          intent1Path,
          "--evidence-file",
          releasePath,
        ]),
      ],
      { cwd: fixture.parent },
    );
    assert.equal(released.status, 0, released.output);
    assert.match(released.output, /PASS RELEASE INTENT/);

    const failedAttempt2 = runGate(
      [
        "publish",
        ...externalArgs(fixture, "A", [
          "--issue",
          SLUG,
          "--approval",
          join(entry.issueDir, "approval-publish.json"),
        ]),
      ],
      { cwd: fixture.parent },
    );
    assert.equal(failedAttempt2.status, 1, failedAttempt2.output);
    const intent2Path = join(entry.issueDir, `intent-publish-${fixture.candidateSha}-attempt-2.json`);
    const intent2 = JSON.parse(readFileSync(intent2Path, "utf8"));
    assert.ok(intent2.repoBinding);

    const payload2Path = join(fixture.root, "payload-a2.json");
    writeFile(
      payload2Path,
      JSON.stringify({
        action: "publish",
        sha: fixture.candidateSha,
        targetBranch: "main",
        version: "1.2.3",
        tag: "v1.2.3",
        completedAt: new Date(Date.parse(intent2.createdAt) + 1000).toISOString(),
        verifiedBy: "user:s3-e4",
        evidence: "local publisher log shows one completed release",
      }),
    );
    const recorded = runGate(
      [
        "record-receipt",
        ...externalArgs(fixture, "A", [
          "--issue",
          SLUG,
          "--file",
          join(entry.issueDir, `receipt-publish-${fixture.candidateSha}.json`),
          "--payload-file",
          payload2Path,
        ]),
      ],
      { cwd: fixture.parent },
    );
    assert.equal(recorded.status, 0, recorded.output);
    assert.match(recorded.output, /PASS RECORD RECEIPT/);
    assertParentUnchanged(assert, fixture);
    assert.ok(issueHasNoRope(entry));
  } finally {
    fixture.cleanup();
  }
});
