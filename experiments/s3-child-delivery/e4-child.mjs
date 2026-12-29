import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GATE,
  SLUG,
  assertParentUnchanged,
  checkOnlyExternalAsync,
  externalArgs,
  git,
  issueHasNoRope,
  makeE4Fixture,
  prepareExternalAsync,
  publishAuthorization,
  runBriefAsync,
  runGateAsync,
  sha256,
  writeFile,
  writeVerdict,
} from "./lib.mjs";
import { boundedConcurrency, installInterruptHandling, runBounded } from "../lib/concurrency.mjs";

const runner = installInterruptHandling();
const concurrency = boundedConcurrency();
const results = [];

function formatRecord(kind, name, detail) {
  return `[E4] ${kind} ${name}: ${detail}`;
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
  return formatRecord("PASS", name, firstLine(result.output));
}

function expectBindingReject(name, result) {
  assert.equal(result.status, 1, `${name} unexpectedly passed:\n${result.output}`);
  assert.match(result.output, /FAIL BINDING: repository\/config binding mismatch/);
  return formatRecord("REJECT", name, bindingFailureLine(result.output));
}

async function checkSameRepoRegression() {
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
    const preflight = await runGateAsync(["preflight", "--coordinator", root, "--issue", SLUG], { cwd: root });
    assert.equal(preflight.status, 0, preflight.output);
    return formatRecord("PASS", "same-repo ordinary preflight", `${firstLine(preflight.output)} (${criteriaText.split("\n")[0]})`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runBriefAndPreflight(fixture) {
  const tasks = [];
  for (const label of ["A", "B"]) {
    const entry = fixture.repos[label];
    tasks.push({
      key: `brief${label}`,
      run: async () => {
        const brief = await runBriefAsync(fixture, label, "verifier");
        assert.equal(brief.status, 0, brief.output);
        const briefText = readFileSync(brief.briefPath, "utf8");
        assert.ok(briefText.includes(`Merge evidence: write the final independent verdict directly to \`${entry.verdictPath}\` for candidate \`${fixture.candidateSha}\`.`));
        return formatRecord("PASS", `brief ${label}`, `canonical=${entry.verdictPath}`);
      },
    });
    tasks.push({
      key: `preflight${label}`,
      run: async () =>
        expectPass(
          `preflight ${label}`,
          await runGateAsync(["preflight", ...externalArgs(fixture, label, ["--issue", SLUG])], { cwd: fixture.parent }),
          /PASS MANIFEST/,
        ),
    });
  }
  const taskResults = await runBounded(tasks, (task) => task.run(), { concurrency, signal: runner.signal });
  const records = new Map(tasks.map((task, index) => [task.key, taskResults[index]]));
  return ["A", "B"].flatMap((label) => [records.get(`brief${label}`), records.get(`preflight${label}`)]);
}

async function runPrepare(fixture) {
  return runBounded(
    ["A", "B"],
    async (label) => {
      const entry = fixture.repos[label];
      writeVerdict(fixture, label);
      const prepared = await prepareExternalAsync(fixture, label, { authorization: publishAuthorization() });
      const records = [expectPass(`prepare ${label}`, prepared, /PASS PREPARE/)];
      const binding = JSON.parse(readFileSync(entry.bindingPath, "utf8"));
      assert.equal(binding.repoCommonDir, realpathSync(join(entry.repo, ".git")));
      records.push(formatRecord("PASS", `binding ${label}`, `${binding.repoCommonDir} config=${binding.configSha256.slice(0, 12)}`));
      return records;
    },
    { concurrency, signal: runner.signal },
  );
}

async function runCheckAndSwapConfig(fixture) {
  const { A, B } = fixture.repos;
  const tasks = [];
  for (const label of ["A", "B"]) {
    tasks.push({
      key: `check${label}`,
      run: async () => {
        const entry = fixture.repos[label];
        const records = [expectPass(`check-only ${label}`, await checkOnlyExternalAsync(fixture, label), /PASS F1/)];
        assert.ok(issueHasNoRope(entry));
        return records;
      },
    });
  }
  tasks.push(
    {
      key: "swapConfigAB",
      run: async () => [
        expectBindingReject(
          "swap config A<-B",
          await runGateAsync(
            [
              "merge", "--check-only", "--repo", A.repo, "--config", B.configPath, "--evidence-root", A.mgmt,
              "--candidate-sha", fixture.candidateSha, "--issue", SLUG,
            ],
            { cwd: fixture.parent },
          ),
        ),
      ],
    },
    {
      key: "swapConfigBA",
      run: async () => [
        expectBindingReject(
          "swap config B<-A",
          await runGateAsync(
            [
              "merge", "--check-only", "--repo", B.repo, "--config", A.configPath, "--evidence-root", B.mgmt,
              "--candidate-sha", fixture.candidateSha, "--issue", SLUG,
            ],
            { cwd: fixture.parent },
          ),
        ),
      ],
    },
  );
  const taskResults = await runBounded(tasks, (task) => task.run(), { concurrency, signal: runner.signal });
  const records = new Map(tasks.map((task, index) => [task.key, taskResults[index]]));
  return {
    checkRecords: [records.get("checkA"), records.get("checkB")],
    swapConfigRecords: [...records.get("swapConfigAB"), ...records.get("swapConfigBA")],
  };
}

async function deliver(fixture, label) {
  const entry = fixture.repos[label];
  const records = [];
  const merge = await runGateAsync(
    ["merge", ...externalArgs(fixture, label, ["--candidate-sha", fixture.candidateSha, "--issue", SLUG, "--approval", join(entry.issueDir, "approval-merge.json")])],
    { cwd: fixture.parent },
  );
  records.push(expectPass(`merge ${label}`, merge, /MERGED main/));
  assert.equal(git(entry.repo, ["rev-parse", "main"]).stdout.trim().toLowerCase(), fixture.candidateSha);

  git(entry.repo, ["tag", "v1.2.3"]);
  const push = await runGateAsync(
    ["push", ...externalArgs(fixture, label, ["--issue", SLUG, "--approval", join(entry.issueDir, "approval-push.json")])],
    { cwd: fixture.parent },
  );
  records.push(expectPass(`push ${label} (local bare remote)`, push, /PUSHED main to origin/));
  assert.equal(git(entry.remote, ["rev-parse", "refs/heads/main"]).stdout.trim().toLowerCase(), fixture.candidateSha);

  const publish = await runGateAsync(
    ["publish", ...externalArgs(fixture, label, ["--issue", SLUG, "--approval", join(entry.issueDir, "approval-publish.json")])],
    { cwd: fixture.parent },
  );
  records.push(expectPass(`publish ${label} (fake publisher)`, publish, /PUBLISHED 1\.2\.3/));
  assert.equal(realpathSync(readFileSync(join(entry.mgmt, "publish-log.txt"), "utf8").trim()), realpathSync(entry.repo));
  assert.ok(issueHasNoRope(entry));
  assert.equal(existsSync(join(entry.repo, ".rope")), false);
  return records;
}

async function runMutationsAndDelivery(fixture) {
  const A = fixture.repos.A;
  const records = [];
  const linked = join(fixture.root, "repoA-linked");
  git(A.repo, ["checkout", "--detach", "main"]);
  git(A.repo, ["worktree", "add", linked, "main"]);
  const sharedWorktree = await checkOnlyExternalAsync(fixture, "A", linked);
  records.push(expectPass("same-repo worktree shares binding", sharedWorktree, /PASS F1/));
  git(A.repo, ["worktree", "remove", linked]);
  git(A.repo, ["checkout", "main"]);

  const reclone = join(fixture.root, "repoA-reclone");
  git(fixture.root, ["clone", "--no-hardlinks", "--branch", "main", fixture.source, reclone]);
  const moveCheck = async () => {
    const moved = join(fixture.root, "repoA-moved");
    renameSync(A.repo, moved);
    try {
      return expectBindingReject("move repo A", await checkOnlyExternalAsync(fixture, "A", moved));
    } finally {
      renameSync(moved, A.repo);
    }
  };
  const recloneCheck = async () => expectBindingReject("reclone repo A", await checkOnlyExternalAsync(fixture, "A", reclone));
  const pairRecords =
    concurrency >= 2
      ? await runBounded([moveCheck, recloneCheck], (task) => task(), { concurrency: 2, signal: runner.signal })
      : [await moveCheck(), await recloneCheck()];
  records.push(...pairRecords);
  records.push(...(await deliver(fixture, "A")));
  return records;
}

async function main() {
  const fixture = makeE4Fixture();
  try {
    const { A, B } = fixture.repos;
    const briefPreflightRecords = await runBriefAndPreflight(fixture);
    const prepareRecords = await runPrepare(fixture);
    const { checkRecords, swapConfigRecords } = await runCheckAndSwapConfig(fixture);
    results.push(
      ...[0, 1].flatMap((index) => [briefPreflightRecords[index * 2], briefPreflightRecords[index * 2 + 1], ...prepareRecords[index], ...checkRecords[index]]),
      ...swapConfigRecords,
    );

    const configBytesA = readFileSync(A.configPath);

    const snapshotA = join(fixture.root, "issueA-snapshot");
    cpSync(A.issueDir, snapshotA, { recursive: true });
    writeFileSync(A.configPath, Buffer.concat([configBytesA, Buffer.from("\n")]));
    let phaseRecords;
    try {
      phaseRecords = await runBounded(
        [
          async () => {
            const backupB = join(fixture.root, "backupB-issue");
            cpSync(B.issueDir, backupB, { recursive: true });
            rmSync(B.issueDir, { recursive: true, force: true });
            cpSync(snapshotA, B.issueDir, { recursive: true });
            try {
              return [expectBindingReject("swap evidence A into B", await checkOnlyExternalAsync(fixture, "B"))];
            } finally {
              rmSync(B.issueDir, { recursive: true, force: true });
              cpSync(backupB, B.issueDir, { recursive: true });
            }
          },
          async () => [expectBindingReject("change config bytes A", await checkOnlyExternalAsync(fixture, "A"))],
          async () => [
            expectBindingReject(
              "change config bytes A preflight",
              await runGateAsync(["preflight", ...externalArgs(fixture, "A", ["--issue", SLUG])], { cwd: fixture.parent }),
            ),
          ],
        ],
        (task) => task(),
        { concurrency, signal: runner.signal },
      );
    } finally {
      writeFileSync(A.configPath, configBytesA);
    }
    results.push(...phaseRecords.flat());

    const [mutationRecords, deliveryBRecords, sameRepoRecord] = await runBounded(
      [
        () => runMutationsAndDelivery(fixture),
        () => deliver(fixture, "B"),
        () => checkSameRepoRegression(),
      ],
      (task) => task(),
      { concurrency: Math.max(1, concurrency - 1), signal: runner.signal },
    );

    results.push(...mutationRecords, ...deliveryBRecords);
    assertParentUnchanged(assert, fixture);
    results.push(formatRecord("PASS", "isolation", `parent refs/config/check marker unchanged; child repos have no .rope; candidates=${fixture.candidateSha}`));
    results.push(sameRepoRecord);

    const passed = results.filter((line) => line.includes(" PASS ")).length;
    const rejected = results.filter((line) => line.includes(" REJECT ")).length;
    for (const line of results) console.log(line);
    console.log(`[E4] SUMMARY ${passed} passed, ${rejected} rejected`);
    console.log(`[E4] GATE ${GATE} sha256=${sha256(readFileSync(GATE)).slice(0, 12)}`);
  } finally {
    fixture.cleanup();
  }
}

main().catch((error) => {
  if (runner.interrupted()) {
    runner.disposeSignals();
    process.exit(runner.exitCode());
  }
  throw error;
});
