import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GATE,
  SLUG,
  assertParentUnchanged,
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
  writeVerdict,
} from "./lib.mjs";

const results = [];

function record(kind, name, detail) {
  const line = `[E4] ${kind} ${name}: ${detail}`;
  results.push(line);
  console.log(line);
}

function firstLine(output) {
  return output.trim().split("\n")[0];
}

function bindingFailureLine(output) {
  return output.trim().split("\n").find((line) => line.startsWith("FAIL BINDING:")) ?? firstLine(output);
}

function expectPass(name, result, matcher) {
  assert.equal(result.status, 0, `${name} failed:\n${result.output}`);
  if (matcher) assert.match(result.output, matcher);
  record("PASS", name, firstLine(result.output));
}

function expectBindingReject(name, result) {
  assert.equal(result.status, 1, `${name} unexpectedly passed:\n${result.output}`);
  assert.match(result.output, /FAIL BINDING: repository\/config binding mismatch/);
  record("REJECT", name, bindingFailureLine(result.output));
}

function checkSameRepoRegression() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "rope-s3-same-")));
  try {
    mkdirSync(root, { recursive: true });
    git(root, ["init", "-b", "main"]);
    writeFile(join(root, "AGENTS.md"), "# Same Repo\n");
    writeFile(join(root, "docs", "criteria.md"), "# criteria\nsame repo\n");
    git(root, ["add", "."]);
    git(root, ["commit", "-m", "base"]);
    const config = {
      check: "node -e \"process.exit(0)\"",
      checkScripts: [],
      worktreeSetup: "host-managed",
      agents: {
        executor: { host: "h", model: "m", thinking: "medium" },
        executorText: { host: "h", model: "m", thinking: "medium" },
        orchestrator: { host: "h", model: "m", thinking: "medium" },
        verifier: [{ host: "h", model: "m", thinking: "medium" }],
      },
      dispatch: {
        command: "dispatch",
        agent: "agent",
        promptPrefix: "Read AGENTS.override.md first.",
        closeCommand: "close",
        resumeCommand: "resume",
        verifyReceiptCommand: "verify",
      },
      delivery: {
        mainBranch: "main",
        remote: "origin",
        versionCommand: "node -e \"console.log('1.0.0')\"",
        publishCommand: "node -e \"process.exit(0)\"",
        tagPrefix: "v",
        docPaths: ["docs/"],
      },
    };
    writeFile(join(root, ".rope", "config.json"), JSON.stringify(config, null, 2));
    const criteriaText = readFileSync(join(root, "docs", "criteria.md"), "utf8");
    const blob = git(root, ["hash-object", "docs/criteria.md"]).stdout.trim();
    writeFile(
      join(root, ".rope", "issues", SLUG, "manifest.json"),
      JSON.stringify({ issue: SLUG, criteria: [{ path: "docs/criteria.md", blob }], acceptance: ["ok"], budget: { maxRounds: 2 } }),
    );
    const preflight = runGate(["preflight", "--coordinator", root, "--issue", SLUG], { cwd: root });
    assert.equal(preflight.status, 0, preflight.output);
    record("PASS", "same-repo ordinary preflight", `${firstLine(preflight.output)} (${criteriaText.split("\n")[0]})`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const fixture = makeE4Fixture();
try {
  const { A, B } = fixture.repos;

  for (const label of ["A", "B"]) {
    const entry = fixture.repos[label];
    const brief = runBrief(fixture, label, "verifier");
    assert.equal(brief.status, 0, brief.output);
    const briefText = readFileSync(brief.briefPath, "utf8");
    assert.ok(briefText.includes(`Merge evidence: write the final independent verdict directly to \`${entry.verdictPath}\` for candidate \`${fixture.candidateSha}\`.`));
    record("PASS", `brief ${label}`, `canonical=${entry.verdictPath}`);

    const preflight = runGate(["preflight", ...externalArgs(fixture, label, ["--issue", SLUG])], { cwd: fixture.parent });
    expectPass(`preflight ${label}`, preflight, /PASS MANIFEST/);

    writeVerdict(fixture, label);
    const prepared = prepareExternal(fixture, label, { authorization: publishAuthorization() });
    expectPass(`prepare ${label}`, prepared, /PASS PREPARE/);
    const binding = JSON.parse(readFileSync(entry.bindingPath, "utf8"));
    assert.equal(binding.repoCommonDir, realpathSync(join(entry.repo, ".git")));
    record("PASS", `binding ${label}`, `${binding.repoCommonDir} config=${binding.configSha256.slice(0, 12)}`);

    const checked = checkOnlyExternal(fixture, label);
    expectPass(`check-only ${label}`, checked, /PASS F1/);
    assert.ok(issueHasNoRope(entry));
  }

  const configBytesA = readFileSync(A.configPath);
  expectBindingReject(
    "swap config A<-B",
    runGate(
      ["merge", "--check-only", "--repo", A.repo, "--config", B.configPath, "--evidence-root", A.mgmt, "--candidate-sha", fixture.candidateSha, "--issue", SLUG],
      { cwd: fixture.parent },
    ),
  );
  expectBindingReject(
    "swap config B<-A",
    runGate(
      ["merge", "--check-only", "--repo", B.repo, "--config", A.configPath, "--evidence-root", B.mgmt, "--candidate-sha", fixture.candidateSha, "--issue", SLUG],
      { cwd: fixture.parent },
    ),
  );

  const backupB = join(fixture.root, "backupB-issue");
  cpSync(B.issueDir, backupB, { recursive: true });
  rmSync(B.issueDir, { recursive: true, force: true });
  cpSync(A.issueDir, B.issueDir, { recursive: true });
  expectBindingReject("swap evidence A into B", checkOnlyExternal(fixture, "B"));
  rmSync(B.issueDir, { recursive: true, force: true });
  cpSync(backupB, B.issueDir, { recursive: true });

  writeFileSync(A.configPath, Buffer.concat([configBytesA, Buffer.from("\n")]));
  expectBindingReject("change config bytes A", checkOnlyExternal(fixture, "A"));
  expectBindingReject(
    "change config bytes A preflight",
    runGate(["preflight", ...externalArgs(fixture, "A", ["--issue", SLUG])], { cwd: fixture.parent }),
  );
  writeFileSync(A.configPath, configBytesA);

  const linked = join(fixture.root, "repoA-linked");
  git(A.repo, ["checkout", "--detach", "main"]);
  git(A.repo, ["worktree", "add", linked, "main"]);
  const sharedWorktree = checkOnlyExternal(fixture, "A", linked);
  expectPass("same-repo worktree shares binding", sharedWorktree, /PASS F1/);
  git(A.repo, ["worktree", "remove", linked]);
  git(A.repo, ["checkout", "main"]);

  const moved = join(fixture.root, "repoA-moved");
  renameSync(A.repo, moved);
  expectBindingReject("move repo A", checkOnlyExternal(fixture, "A", moved));
  renameSync(moved, A.repo);

  const reclone = join(fixture.root, "repoA-reclone");
  git(fixture.root, ["clone", "--no-hardlinks", "--branch", "main", fixture.source, reclone]);
  expectBindingReject("reclone repo A", checkOnlyExternal(fixture, "A", reclone));

  for (const label of ["A", "B"]) {
    const entry = fixture.repos[label];
    const merge = runGate(
      ["merge", ...externalArgs(fixture, label, ["--candidate-sha", fixture.candidateSha, "--issue", SLUG, "--approval", join(entry.issueDir, "approval-merge.json")])],
      { cwd: fixture.parent },
    );
    expectPass(`merge ${label}`, merge, /MERGED main/);
    assert.equal(git(entry.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);

    git(entry.repo, ["tag", "v1.2.3"]);
    const push = runGate(
      ["push", ...externalArgs(fixture, label, ["--issue", SLUG, "--approval", join(entry.issueDir, "approval-push.json")])],
      { cwd: fixture.parent },
    );
    expectPass(`push ${label} (local bare remote)`, push, /PUSHED main to origin/);
    assert.equal(git(entry.remote, ["rev-parse", "refs/heads/main"]).stdout.trim().toLowerCase(), fixture.candidateSha);

    const publish = runGate(
      ["publish", ...externalArgs(fixture, label, ["--issue", SLUG, "--approval", join(entry.issueDir, "approval-publish.json")])],
      { cwd: fixture.parent },
    );
    expectPass(`publish ${label} (fake publisher)`, publish, /PUBLISHED 1\.2\.3/);
    assert.equal(realpathSync(readFileSync(join(entry.mgmt, "publish-log.txt"), "utf8").trim()), realpathSync(entry.repo));
    assert.ok(issueHasNoRope(entry));
    assert.equal(existsSync(join(entry.repo, ".rope")), false);
  }

  assertParentUnchanged(assert, fixture);
  record("PASS", "isolation", `parent refs/config/check marker unchanged; child repos have no .rope; candidates=${fixture.candidateSha}`);

  checkSameRepoRegression();
  console.log(`[E4] SUMMARY ${results.filter((line) => line.includes(" PASS ")).length} passed, ${results.filter((line) => line.includes(" REJECT ")).length} rejected`);
  console.log(`[E4] GATE ${GATE} sha256=${sha256(readFileSync(GATE)).slice(0, 12)}`);
} finally {
  fixture.cleanup();
}
