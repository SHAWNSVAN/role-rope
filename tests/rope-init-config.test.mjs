import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;
const INSTALLER = join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs");
const ROLE_NAMES = ["coordinator", "orchestrator", "executor", "verifier"];
const VALID_CONFIG = {
  check: "true",
  checkScripts: [],
  seats: { executor: 1, verifier: 1 },
  worktreeSetup: "host-managed",
  agents: {
    executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
    executorText: { host: "text-host", model: "provider/text-executor-model", thinking: "medium" },
    orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
    verifier: [
      { host: "verify-a", model: "provider/verifier-a", thinking: "medium" },
      { host: "verify-b", model: "provider/verifier-b", thinking: "high" },
    ],
  },
  dispatch: {
    command: "test-dispatch --worktree",
    agent: "test-agent",
    promptPrefix: "Read AGENTS.override.md first.",
    closeCommand: "test-close --handle <id>",
    resumeCommand: "test-resume --stopped",
  },
};

function runInstaller(target) {
  const result = spawnSync("node", [INSTALLER, "--target", target], { encoding: "utf8" });
  return { ...result, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

async function writeConfig(target, config) {
  await mkdir(join(target, ".rope"), { recursive: true });
  await writeFile(join(target, ".rope", "config.json"), JSON.stringify(config));
}

async function assertRolesAndAgents(target) {
  for (const role of ROLE_NAMES) {
    const body = await readFile(join(target, ".rope", "roles", `${role}.md`), "utf8");
    assert.ok(body.length > 0, `${role}.md is empty`);
  }
  const entry = await readFile(join(target, "AGENTS.md"), "utf8");
  assert.match(entry, /<!-- role-rope:start -->/);
}

test("valid config with passing check reports initialization complete", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-ok-"));
  try {
    await writeConfig(target, VALID_CONFIG);
    const run = runInstaller(target);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /初始化完成/);
    assert.doesNotMatch(run.output, /初始化未完成/);
    await assertRolesAndAgents(target);
    const executor = await readFile(join(target, ".rope", "roles", "executor.md"), "utf8");
    assert.match(executor, /provider\/executor-model/);
    assert.match(executor, /provider\/text-executor-model/);
    assert.match(executor, /AGENTS\.override\.md/);
    assert.doesNotMatch(executor, /\{\{/);
    const coordinator = await readFile(join(target, ".rope", "roles", "coordinator.md"), "utf8");
    assert.match(coordinator, /verify-a\/provider\/verifier-a/);
    assert.match(coordinator, /provider\/text-executor-model/);
    assert.match(coordinator, /verify-b\/provider\/verifier-b/);
    assert.ok(
      coordinator.indexOf("verify-a/provider/verifier-a") <
        coordinator.indexOf("verify-b/provider/verifier-b"),
      "verifier seats must render in config order"
    );
    assert.match(coordinator, /test-dispatch --worktree/);
    const entry = await readFile(join(target, "AGENTS.md"), "utf8");
    assert.match(entry, /test-dispatch --worktree/);
    assert.doesNotMatch(entry, /\{\{/);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("installer copies project scripts from single sources and refreshes them", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-scripts-"));
  try {
    await writeConfig(target, VALID_CONFIG);
    const first = runInstaller(target);
    assert.equal(first.status, 0, first.output);
    const gateSource = await readFile(
      join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs"),
      "utf8"
    );
    const briefSource = await readFile(
      join(ROOT, "skills", "rope-init", "scripts", "prepare-worktree-brief.mjs"),
      "utf8"
    );
    await assert.doesNotReject(() =>
      readFile(join(target, ".rope", "scripts", "delivery-gate.mjs"), "utf8")
    );
    assert.equal(
      await readFile(join(target, ".rope", "scripts", "delivery-gate.mjs"), "utf8"),
      gateSource
    );
    assert.equal(
      await readFile(join(target, ".rope", "scripts", "prepare-worktree-brief.mjs"), "utf8"),
      briefSource
    );
    await assert.rejects(() => stat(join(target, ".rope", "scripts", "agent-monitor.mjs")));
    const coordinator = await readFile(join(target, ".rope", "roles", "coordinator.md"), "utf8");
    assert.match(coordinator, /\.rope\/scripts\/delivery-gate\.mjs/);
    assert.doesNotMatch(coordinator, /merge-gate\.mjs/);
    const orchestrator = await readFile(join(target, ".rope", "roles", "orchestrator.md"), "utf8");
    assert.match(orchestrator, /\.rope\/scripts\/delivery-gate\.mjs/);

    const dryRun = spawnSync(
      process.execPath,
      [join(target, ".rope", "scripts", "delivery-gate.mjs"), "dry-run", "--repo", target],
      { encoding: "utf8" }
    );
    assert.equal(dryRun.status, 0, `${dryRun.stdout ?? ""}${dryRun.stderr ?? ""}`);

    await writeFile(join(target, ".rope", "scripts", "delivery-gate.mjs"), "stale\n");
    await writeFile(join(target, ".rope", "scripts", "merge-gate.mjs"), "legacy\n");
    await writeFile(join(target, ".rope", "scripts", "agent-monitor.mjs"), "legacy monitor\n");
    const second = runInstaller(target);
    assert.equal(second.status, 0, second.output);
    assert.equal(
      await readFile(join(target, ".rope", "scripts", "delivery-gate.mjs"), "utf8"),
      gateSource
    );
    await assert.rejects(() => stat(join(target, ".rope", "scripts", "merge-gate.mjs")));
    await assert.rejects(() => stat(join(target, ".rope", "scripts", "agent-monitor.mjs")));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("legacy dispatch.overrideFile is accepted and ignored", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-legacy-override-"));
  try {
    await writeConfig(target, {
      ...VALID_CONFIG,
      dispatch: { ...VALID_CONFIG.dispatch, overrideFile: "LOCAL_BRIEF.md" },
    });
    const run = runInstaller(target);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /初始化完成/);
    const generated = [
      await readFile(join(target, "AGENTS.md"), "utf8"),
      ...(await Promise.all(
        ROLE_NAMES.map((role) => readFile(join(target, ".rope", "roles", `${role}.md`), "utf8"))
      )),
    ];
    for (const body of generated) {
      assert.match(body, /AGENTS\.override\.md/);
      assert.doesNotMatch(body, /LOCAL_BRIEF\.md/);
      assert.doesNotMatch(body, /\{\{dispatch\.overrideFile\}\}/);
    }
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("resumeCommand none is valid and renders as unavailable instead of a command", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-resume-none-"));
  try {
    await writeConfig(target, {
      ...VALID_CONFIG,
      dispatch: { ...VALID_CONFIG.dispatch, resumeCommand: "none" },
    });
    const run = runInstaller(target);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /初始化完成/);
    const orchestrator = await readFile(join(target, ".rope", "roles", "orchestrator.md"), "utf8");
    assert.match(orchestrator, /宿主未提供恢复命令，无需执行/);
    assert.doesNotMatch(orchestrator, /`none`/);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("missing dispatch reports preset-selection guidance instead of raw command fields", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-no-dispatch-"));
  try {
    const { dispatch, ...withoutDispatch } = VALID_CONFIG;
    await writeConfig(target, withoutDispatch);
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: .*choose a detected dispatch preset \(or the advanced custom path\)/);
    assert.doesNotMatch(run.output, /ask the user for command/);
    await assert.rejects(() => stat(join(target, ".rope", "roles", "executor.md")));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("rope-init docs point to single-source config and override references", async () => {
  const skill = await readFile(join(ROOT, "skills", "rope-init", "SKILL.md"), "utf8");
  assert.match(skill, /detect-harness\.mjs/);
  assert.match(skill, /Do not ask the user to type or memorize/);
  assert.match(skill, /advanced custom path/);
  assert.match(skill, /resumeCommand: "none"` means the host provides no supported resume/);
  assert.match(skill, /dispatch\.agent` is not preset-defaulted/);
  assert.match(skill, /derive it from the\s+user's selected `executor\.host`/);
  assert.match(skill, /\[references\/templates\.md\]\(references\/templates\.md\)/);
  assert.match(skill, /\[references\/role-kit-config\.md\]\(references\/role-kit-config\.md\)/);
  assert.match(skill, /`executorText` for text\/office\/daily tasks/);
  assert.match(skill, /start the ordered verifier seats from `mcode`/);
  assert.doesNotMatch(skill, /## Role contract|## Task|Base: <sha>/);

  const templates = await readFile(
    join(ROOT, "skills", "rope-init", "references", "templates.md"),
    "utf8"
  );
  assert.match(templates, /`<skill-dir>\/scripts\/detect-harness\.mjs`/);
  assert.match(templates, /Never ask the user to type/);
  assert.match(templates, /AGENTS\.override\.md/);
  assert.match(templates, /\[role-kit-config\.md\]\(role-kit-config\.md\)/);
  assert.doesNotMatch(templates, /## Role contract|## Task|Base: <sha>/);
  assert.doesNotMatch(templates, /"overrideFile":/);
  assert.match(templates, /"command": "orca orchestration worker-start --environment local"/);
  assert.match(templates, /"executorText": \{ "host": "<host>", "model": "<model>", "thinking": "<effort>" \}/);
  assert.match(templates, /"agent": "<selected executor\.host>"/);
  assert.match(templates, /"closeCommand": "orca orchestration worker-release --dispatch <dispatch_id>"/);
  assert.match(templates, /"resumeCommand": "orca orchestration send --to dispatch:<dispatch_id>/);
  assert.doesNotMatch(templates, /Ask the user for every value below/);

  const reference = await readFile(
    join(ROOT, "skills", "rope-init", "references", "role-kit-config.md"),
    "utf8"
  );
  assert.match(reference, /\.rope\/scripts\/prepare-worktree-brief\.mjs/);
  assert.match(reference, /run it from the project checkout root that contains the installed\s+`\.rope\/scripts\/`/i);
  assert.match(reference, /absolute issue-file\s+path/);
  assert.match(reference, /`<skill-dir>\/scripts\/detect-harness\.mjs`/);
  assert.match(reference, /## Role contract/);
  assert.match(reference, /## Task/);
  assert.match(reference, /Base: <sha>/);
  assert.match(reference, /dispatch\.overrideFile/);
  assert.match(reference, /does not install a Monitor or observer process/);
  assert.match(reference, /agents\.executorText/);
  assert.match(reference, /first\s+heterogeneous seat/);

  const spec = await readFile(join(ROOT, ".rope", "specs", "role-kit-config.md"), "utf8");
  assert.match(spec, /\.\.\/\.\.\/skills\/rope-init\/references\/role-kit-config\.md/);
  assert.doesNotMatch(spec, /dispatch\.overrideFile|## Role contract|## Task/);

  for (const readme of ["README.md", "README.zh-CN.md"]) {
    const body = await readFile(join(ROOT, readme), "utf8");
    assert.match(body, /skills\/rope-init\/references\/role-kit-config\.md/);
    assert.doesNotMatch(body, /dispatch\.overrideFile|## Role contract|## Task|Base: <sha>/);
  }
  assert.match(
    await readFile(join(ROOT, "README.md"), "utf8"),
    /`AGENTS\.md` is absent and\s+`CLAUDE\.md` exists/
  );
  assert.match(
    await readFile(join(ROOT, "README.zh-CN.md"), "utf8"),
    /`AGENTS\.md` 不存在且只有 `CLAUDE\.md`/
  );

  const legacyOnlyReference = [
    "skills/rope-init/SKILL.md",
    "skills/rope-init/references/templates.md",
    "skills/rope-init/references/role-kit/AGENTS.md",
    ...ROLE_NAMES.map((role) => `skills/rope-init/references/role-kit/roles/${role}.md`),
    "README.md",
    "README.zh-CN.md",
    ".rope/specs/role-kit-config.md",
  ];
  for (const file of legacyOnlyReference) {
    assert.doesNotMatch(
      await readFile(join(ROOT, file), "utf8"),
      /dispatch\.overrideFile/,
      `${file} must not duplicate the legacy overrideFile note`
    );
  }
});

test("missing config reports incomplete initialization without writing rendered roles", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-missing-"));
  try {
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: .*missing \.rope\/config\.json/);
    await assert.rejects(() => stat(join(target, ".rope", "roles", "coordinator.md")));
    await assert.rejects(() => stat(join(target, "AGENTS.md")));
    await assert.rejects(() => stat(join(target, ".rope", "config.json")));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("config without executorText reports a clear initialization failure", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-no-text-executor-"));
  try {
    const { executorText, ...withoutTextExecutor } = VALID_CONFIG.agents;
    await writeConfig(target, { ...VALID_CONFIG, agents: withoutTextExecutor });
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: .*config\.agents\.executorText must be an object/);
    await assert.rejects(() => stat(join(target, ".rope", "roles", "executor.md")));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("config without agents reports a clear initialization failure", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-no-agents-"));
  try {
    const { agents, ...withoutAgents } = VALID_CONFIG;
    await writeConfig(target, withoutAgents);
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: .*config\.agents is required/);
    await assert.rejects(() => stat(join(target, ".rope", "roles", "executor.md")));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("config with invalid dispatch field reports a clear initialization failure", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-bad-dispatch-"));
  try {
    await writeConfig(target, {
      ...VALID_CONFIG,
      dispatch: { ...VALID_CONFIG.dispatch, command: "  " },
    });
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: .*config\.dispatch\.command must be a non-empty string/);
    await assert.rejects(() => stat(join(target, ".rope", "roles", "executor.md")));
    await assert.rejects(() => stat(join(target, ".rope", "scripts", "delivery-gate.mjs")));
    await assert.rejects(() => stat(join(target, ".rope", "scripts", "merge-gate.mjs")));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("config with invalid delivery field reports a clear initialization failure", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-bad-delivery-"));
  try {
    await writeConfig(target, {
      ...VALID_CONFIG,
      delivery: { mainBranch: "  " },
    });
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: .*config\.delivery\.mainBranch must be a non-empty string/);
    await assert.rejects(() => stat(join(target, ".rope", "roles", "executor.md")));
    await assert.rejects(() => stat(join(target, ".rope", "scripts", "delivery-gate.mjs")));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("invalid config fails the delivery-gate dry-run and reports incomplete initialization", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-dryrun-"));
  try {
    await writeConfig(target, { ...VALID_CONFIG, checkScripts: "../outside.sh" });
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: dry-run failed/);
    assert.match(run.output, /FAIL config/);
    await assertRolesAndAgents(target);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("failing project check reports incomplete initialization and keeps written files", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-check-"));
  try {
    await writeConfig(target, { ...VALID_CONFIG, check: "false" });
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: check command failed/);
    await assertRolesAndAgents(target);
    assert.ok((await readFile(join(target, ".rope", "config.json"), "utf8")).includes("false"));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("repeated installs preserve custom roles and config", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-repeat-"));
  try {
    await mkdir(join(target, ".rope", "roles"), { recursive: true });
    await writeFile(join(target, ".rope", "roles", "verifier.md"), "# Custom Verifier\n- keep custom role\n");
    const customConfig = { ...VALID_CONFIG, checkScripts: ["scripts/check.sh"] };
    await writeConfig(target, customConfig);

    const first = runInstaller(target);
    assert.equal(first.status, 0, first.output);
    const entryAfterFirst = await readFile(join(target, "AGENTS.md"), "utf8");

    const second = runInstaller(target);
    assert.equal(second.status, 0, second.output);
    assert.match(second.output, /初始化完成/);
    assert.equal(
      await readFile(join(target, ".rope", "roles", "verifier.md"), "utf8"),
      "# Custom Verifier\n- keep custom role\n"
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(target, ".rope", "config.json"), "utf8")),
      customConfig
    );
    assert.equal(await readFile(join(target, "AGENTS.md"), "utf8"), entryAfterFirst);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});
