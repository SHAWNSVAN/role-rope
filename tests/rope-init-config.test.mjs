import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const INSTALLER = join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs");
const ROLE_NAMES = ["coordinator", "orchestrator", "executor", "verifier"];
const VALID_CONFIG = {
  check: "true",
  checkScripts: [],
  seats: { executor: 1, verifier: 1 },
  worktreeSetup: "host-managed",
  agents: {
    executor: {
      harness: "native",
      host: "test-host",
      model: "provider/executor-model",
      thinking: "medium",
      family: "executor-family",
    },
    executorText: {
      harness: "native",
      host: "text-host",
      model: "provider/text-executor-model",
      thinking: "medium",
      family: "text-family",
    },
    orchestrator: {
      harness: "native",
      host: "test-host",
      model: "provider/orchestrator-model",
      thinking: "medium",
      family: "orchestrator-family",
    },
    verifier: [
      {
        harness: "native",
        host: "verify-a",
        model: "provider/verifier-a",
        thinking: "medium",
        family: "verify-a-family",
      },
      {
        harness: "native",
        host: "verify-b",
        model: "provider/verifier-b",
        thinking: "high",
        family: "verify-b-family",
      },
    ],
  },
  harnesses: {
    native: [
      "orca",
      "orchestration",
      "worker-start",
      "--spec-file",
      "{specFile}",
      "--worktree",
      "{worktree}",
      "--agent",
      "{host}",
      "--model",
      "{model}",
      "--effort",
      "{thinking}",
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
    assert.match(run.output, /not executed/);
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
    const coordinator = await readFile(join(target, ".rope", "roles", "coordinator.md"), "utf8");
    assert.match(coordinator, /\.rope\/scripts\/delivery-gate\.mjs/);
    const orchestrator = await readFile(join(target, ".rope", "roles", "orchestrator.md"), "utf8");
    assert.match(orchestrator, /\.rope\/scripts\/delivery-gate\.mjs/);

    const dryRun = spawnSync(
      process.execPath,
      [join(target, ".rope", "scripts", "delivery-gate.mjs"), "preflight", "--repo", target],
      { encoding: "utf8" }
    );
    assert.equal(dryRun.status, 0, `${dryRun.stdout ?? ""}${dryRun.stderr ?? ""}`);

    await writeFile(join(target, ".rope", "scripts", "delivery-gate.mjs"), "stale\n");
    const second = runInstaller(target);
    assert.equal(second.status, 0, second.output);
    assert.equal(
      await readFile(join(target, ".rope", "scripts", "delivery-gate.mjs"), "utf8"),
      gateSource
    );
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


test("CodeBuddy harness allows only the approved -y exception and other harnesses keep no bypass or restriction flags", async () => {
  const expectedCodeBuddy = [
    "codebuddy",
    "-p",
    "-y",
    "--model",
    "{model}",
    "--effort",
    "{thinking}",
    "{spec}",
  ];
  const forbiddenFlags = [
    /^-y$/,
    /^--dangerously-skip-permissions$/,
    /^--permission/,
    /^--max-/,
    /^--tools?$/,
    /^--allowedTools$/,
    /^--no-session-persistence$/,
  ];
  const assertHarnesses = (harnesses) => {
    assert.deepEqual(harnesses["codebuddy-cli"], expectedCodeBuddy);
    for (const [name, template] of Object.entries(harnesses)) {
      assert.ok(Array.isArray(template) && template.length > 0, `${name} template`);
      if (name === "codebuddy-cli") {
        assert.deepEqual(template.filter((item) => item === "-y"), ["-y"]);
        assert.equal(template.some((item) => /^--dangerously-skip-permissions$/.test(item)), false);
        for (const item of template) {
          if (item === "-y") continue;
          assert.equal(forbiddenFlags.some((pattern) => pattern.test(item)), false, `${name}: ${item}`);
        }
      } else {
        for (const item of template) {
          assert.equal(forbiddenFlags.some((pattern) => pattern.test(item)), false, `${name}: ${item}`);
        }
      }
    }
  };

  const example = JSON.parse(
    await readFile(join(ROOT, ".rope", "config.example.json"), "utf8")
  );
  assertHarnesses(example.harnesses);

  const templatesDoc = await readFile(
    join(ROOT, "skills", "rope-init", "references", "templates.md"),
    "utf8"
  );
  const templateConfigs = [...templatesDoc.matchAll(/```json\n([\s\S]*?)```/g)]
    .map((match) => JSON.parse(match[1]))
    .filter((block) => block.harnesses);
  assert.equal(templateConfigs.length, 1);
  assert.equal(Object.hasOwn(templateConfigs[0].dispatch, "timeoutMs"), false);
  assertHarnesses(templateConfigs[0].harnesses);

  const target = await mkdtemp(join(tmpdir(), "rope-init-codebuddy-y-"));
  try {
    const config = {
      ...VALID_CONFIG,
      agents: {
        executor: { ...VALID_CONFIG.agents.executor, harness: "orca-native" },
        executorText: { ...VALID_CONFIG.agents.executorText, harness: "orca-native" },
        orchestrator: { ...VALID_CONFIG.agents.orchestrator, harness: "orca-native" },
        verifier: [
          {
            harness: "codebuddy-cli",
            host: "codebuddy",
            model: "hy4.1-flash-free",
            thinking: "medium",
            family: "hy",
          },
          {
            harness: "mcode-cli",
            host: "mcode",
            model: "minimax-code",
            thinking: "high",
            family: "minimax",
          },
        ],
      },
      harnesses: example.harnesses,
    };
    await writeConfig(target, config);
    const run = runInstaller(target);
    assert.equal(run.status, 0, run.output);
    const installedConfig = JSON.parse(
      await readFile(join(target, ".rope", "config.json"), "utf8")
    );
    assert.deepEqual(installedConfig.harnesses, example.harnesses);

    const preview = spawnSync(
      process.execPath,
      [
        join(target, ".rope", "scripts", "dispatch-seat.mjs"),
        "preview",
        "--repo",
        target,
        "--role",
        "verifier",
        "--terminal",
        "new",
        "--keep-open",
        "close",
        "--executor-model",
        "provider/executor-model",
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(preview.status, 0, preview.stderr);
    const selected = JSON.parse(preview.stdout);
    assert.equal(selected.seat.harness, "codebuddy-cli");
    assert.deepEqual(selected.argv.slice(0, 4), ["codebuddy", "-p", "-y", "--model"]);
  } finally {
    await rm(target, { recursive: true, force: true });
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

test("invalid config fails the delivery-gate preflight and reports incomplete initialization", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-dryrun-"));
  try {
    await writeConfig(target, { ...VALID_CONFIG, checkScripts: "../outside.sh" });
    const run = runInstaller(target);
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /初始化未完成: preflight failed/);
    assert.match(run.output, /FAIL config/);
    await assertRolesAndAgents(target);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("installer does not execute configured project check during init and keeps written files", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-check-"));
  try {
    const marker = join(target, "ran.txt");
    const check = `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')"`;
    await writeConfig(target, { ...VALID_CONFIG, check });
    const run = runInstaller(target);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /初始化完成/);
    assert.match(run.output, /not executed/);
    assert.ok(run.output.includes(check), run.output);
    await assert.rejects(() => stat(marker));
    await assertRolesAndAgents(target);
    assert.equal(
      JSON.parse(await readFile(join(target, ".rope", "config.json"), "utf8")).check,
      check
    );
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("empty check fields initialize without executing any detected command", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-empty-check-"));
  try {
    const emptyConfig = { ...VALID_CONFIG, check: "", checkScripts: [] };
    await writeConfig(target, emptyConfig);
    const run = runInstaller(target);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /初始化完成/);
    assert.match(run.output, /not executed/);
    const config = JSON.parse(await readFile(join(target, ".rope", "config.json"), "utf8"));
    assert.equal(config.check, "");
    assert.deepEqual(config.checkScripts, []);
    const gate = spawnSync(
      process.execPath,
      [join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs"), "preflight", "--repo", target],
      { encoding: "utf8" }
    );
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
    assert.match(gate.stdout, /PASS config/);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("installer preserves existing custom config and manual routes without executing check", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-custom-"));
  try {
    const marker = join(target, "custom-ran.txt");
    const customConfig = {
      ...VALID_CONFIG,
      check: `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')"`,
      checkScripts: ["scripts/check.sh"],
      worktreeSetup: "./scripts/worktree-setup.sh",
      seats: { executor: 2, verifier: 3 },
    };
    await writeConfig(target, customConfig);
    const configPath = join(target, ".rope", "config.json");
    const configBefore = await readFile(configPath, "utf8");
    const routesPath = join(target, ".rope", "routes.md");
    const routesText = "# Routes\n\n- Manual acceptance exception: keep this reason\n";
    await writeFile(routesPath, routesText);
    const run = runInstaller(target);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /初始化完成/);
    assert.match(run.output, /not executed/);
    assert.equal(await readFile(configPath, "utf8"), configBefore);
    assert.equal(await readFile(routesPath, "utf8"), routesText);
    await assert.rejects(() => stat(marker));
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("installer and delivery gate share the same config validation contract", async () => {
  const target = await mkdtemp(join(tmpdir(), "rope-init-shared-validator-"));
  try {
    await writeConfig(target, {
      ...VALID_CONFIG,
      agents: {
        ...VALID_CONFIG.agents,
        executor: { harness: "native", host: "", model: "provider/executor-model", thinking: "medium", family: "executor-family" },
      },
    });
    const installer = runInstaller(target);
    assert.equal(installer.status, 1, installer.output);
    assert.match(installer.output, /config\.agents\.executor\.host must be a non-empty string/);
    const gate = spawnSync(
      process.execPath,
      [join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs"), "preflight", "--repo", target],
      { encoding: "utf8" }
    );
    assert.equal(gate.status, 1, gate.stdout + gate.stderr);
    assert.match(gate.stdout, /config\.agents\.executor\.host must be a non-empty string/);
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

test("install-roles renders executorSkillPrompt only when dispatch.executorSkill is configured", async () => {
  const disabled = await mkdtemp(join(tmpdir(), "rope-init-skill-off-"));
  const enabled = await mkdtemp(join(tmpdir(), "rope-init-skill-on-"));
  try {
    await writeConfig(disabled, VALID_CONFIG);
    let run = runInstaller(disabled);
    assert.equal(run.status, 0, run.output);
    for (const role of ["coordinator", "orchestrator"]) {
      const body = await readFile(join(disabled, ".rope", "roles", `${role}.md`), "utf8");
      assert.equal(body.includes("i-have-adhd"), false);
      assert.equal(body.includes("用 /"), false);
      assert.doesNotMatch(body, /\{\{dispatch\.executorSkillPrompt\}\}/);
    }

    await writeConfig(enabled, {
      ...VALID_CONFIG,
      dispatch: { ...VALID_CONFIG.dispatch, executorSkill: "i-have-adhd" },
    });
    run = runInstaller(enabled);
    assert.equal(run.status, 0, run.output);
    const directive =
      "用 /i-have-adhd skill 输出；Required-evidence 对账表与 errors: N | completed: M/T 优先，不因输出精简省略。";
    for (const role of ["coordinator", "orchestrator"]) {
      const body = await readFile(join(enabled, ".rope", "roles", `${role}.md`), "utf8");
      assert.ok(body.includes(directive), role);
      assert.doesNotMatch(body, /\{\{dispatch\.executorSkillPrompt\}\}/);
    }
    const verifier = await readFile(join(enabled, ".rope", "roles", "verifier.md"), "utf8");
    assert.equal(verifier.includes("i-have-adhd"), false);
  } finally {
    await rm(disabled, { recursive: true, force: true });
    await rm(enabled, { recursive: true, force: true });
  }
});
