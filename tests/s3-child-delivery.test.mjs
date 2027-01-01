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
  externalArgs,
  git,
  issueHasNoRope,
  makeE4Fixture,
  prepareExternal,
  authorization,
  runBrief,
  runGate,
  writeFile,
  writeExternalEvidence,
  writeVerdict,
} from "../experiments/s3-child-delivery/lib.mjs";


function externalPreflight(fixture, label, repoOverride = null) {
  const entry = fixture.repos[label];
  return runGate(
    [
      "preflight",
      "--repo", repoOverride ?? entry.repo,
      "--config", entry.configPath,
      "--evidence-root", entry.mgmt,
      "--issue", SLUG,
    ],
    { cwd: fixture.parent },
  );
}

test("E4 external mode runs brief, preflight, prepare, and exact-SHA local delivery for two independent child repos with same SHA and slug", () => {
  const fixture = makeE4Fixture();
  try {
    for (const label of ["A", "B"]) {
      const entry = fixture.repos[label];
      const beforeMain = git(entry.repo, ["rev-parse", "main"]).stdout.trim();

      const brief = runBrief(fixture, label, "verifier");
      assert.equal(brief.status, 0, brief.output);
      const briefText = readFileSync(brief.specPath, "utf8");
      assert.match(briefText, new RegExp(`Delivery tool: \`${GATE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\``));
      assert.ok(briefText.includes(`Target repo: \`${realpathSync(entry.repo)}\``));
      assert.ok(briefText.includes(`Delivery config: \`${entry.configPath}\``));
      assert.ok(briefText.includes(`Evidence root: \`${realpathSync(entry.mgmt)}\``));
      assert.ok(
        briefText.includes(
          `Merge evidence: write the final independent verdict directly to \`${entry.verdictPath}\` for candidate \`${fixture.candidateSha}\`.`,
        ),
      );
      assert.equal(readFileSync(brief.briefPath, "utf8").includes("Merge evidence:"), false);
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
        authorization: authorization({}),
      });
      assert.equal(prepared.status, 0, prepared.output);
      assert.match(prepared.output, /PASS PREPARE/);
      assert.equal(existsSync(entry.bindingPath), true);
      const binding = JSON.parse(readFileSync(entry.bindingPath, "utf8"));
      assert.equal(binding.schema, 1);
      assert.equal(binding.repoCommonDir, realpathSync(join(entry.repo, ".git")));
      assert.ok(issueHasNoRope(entry));

      const filesBeforeMerge = readdirSync(entry.issueDir).sort();
      const merged = runGate(
        [
          "merge",
          "--repo", entry.repo,
          "--target-branch", "main",
          "--candidate-sha", fixture.candidateSha,
        ],
        { cwd: fixture.parent },
      );
      assert.equal(merged.status, 0, merged.output);
      assert.match(merged.output, /MERGED main/);
      assert.equal(git(entry.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);
      assert.equal(git(entry.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase() !== beforeMain, true);
      assert.deepEqual(readdirSync(entry.issueDir).sort(), filesBeforeMerge);
      assert.equal(existsSync(join(entry.issueDir, "check-cache.json")), false);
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

test("E4 external binding rejects swapped evidence, moved or recloned targets, and accepts same-repo worktrees", () => {
  const fixture = makeE4Fixture();
  try {
    for (const label of ["A", "B"]) {
      writeVerdict(fixture, label);
      const prepared = prepareExternal(fixture, label);
      assert.equal(prepared.status, 0, prepared.output);
      const preflight = externalPreflight(fixture, label);
      assert.equal(preflight.status, 0, preflight.output);
    }
    const entryA = fixture.repos.A;
    const entryB = fixture.repos.B;

    const backupB = join(fixture.root, "backupB-issue");
    cpSync(entryB.issueDir, backupB, { recursive: true });
    rmSync(entryB.issueDir, { recursive: true, force: true });
    cpSync(entryA.issueDir, entryB.issueDir, { recursive: true });
    const swappedEvidence = externalPreflight(fixture, "B");
    assert.equal(swappedEvidence.status, 1, swappedEvidence.output);
    assert.match(swappedEvidence.output, /FAIL BINDING: repository binding mismatch/);
    rmSync(entryB.issueDir, { recursive: true, force: true });
    cpSync(backupB, entryB.issueDir, { recursive: true });

    const linked = join(fixture.root, "repoA-linked");
    git(entryA.repo, ["checkout", "--detach", "main"]);
    git(entryA.repo, ["worktree", "add", linked, "main"]);
    const sharedWorktree = externalPreflight(fixture, "A", linked);
    assert.equal(sharedWorktree.status, 0, sharedWorktree.output);
    assert.match(sharedWorktree.output, /PASS config/);

    const moved = join(fixture.root, "repoA-moved");
    renameSync(entryA.repo, moved);
    const movedCheck = externalPreflight(fixture, "A", moved);
    assert.equal(movedCheck.status, 1, movedCheck.output);
    assert.match(movedCheck.output, /FAIL BINDING: repository binding mismatch/);
    renameSync(moved, entryA.repo);

    const reclone = join(fixture.root, "repoA-reclone");
    git(fixture.root, ["clone", "--no-hardlinks", "--branch", "main", fixture.source, reclone]);
    const recloned = externalPreflight(fixture, "A", reclone);
    assert.equal(recloned.status, 1, recloned.output);
    assert.match(recloned.output, /FAIL BINDING: repository binding mismatch/);

    assert.equal(git(entryA.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
    assert.equal(git(entryB.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.baseSha);
    assert.ok(issueHasNoRope(entryA));
    assert.ok(issueHasNoRope(entryB));
    assertParentUnchanged(assert, fixture);
  } finally {
    fixture.cleanup();
  }
});
