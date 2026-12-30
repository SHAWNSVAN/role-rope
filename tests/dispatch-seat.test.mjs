import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile, chmod, stat, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseSeatLabel, seatHeterogeneityRelation } from "../skills/rope-go/scripts/dispatch-seat.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOOL = join(ROOT, "skills", "rope-go", "scripts", "dispatch-seat.mjs");
const GATE = join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs");
const INSTALLER = join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs");
const ROLE_NAMES = ["coordinator", "orchestrator", "executor", "verifier"];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function configAlpha() {
  return {
    check: "true",
    checkScripts: [],
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
      executorText: { host: "cb", model: "vendor/text-alpha", thinking: "medium" },
      orchestrator: { host: "pi", model: "vendor/orch-alpha", thinking: "high" },
      verifier: [
        { host: "pi", model: "vendor/ver-alpha-same", thinking: "high" },
        { host: "cb", model: "vendor/ver-alpha-one", thinking: "medium" },
        { host: "mm", model: "vendor/ver-alpha-two", thinking: "high" },
      ],
    },
    heterogeneity: {
      families: {
        "alpha-reasoning": [
          { host: "pi", model: "vendor/reasoning-alpha" },
          { host: "pi", model: "vendor/ver-alpha-same" },
        ],
        "alpha-cb": [
          { host: "cb", model: "vendor/text-alpha" },
          { host: "cb", model: "vendor/ver-alpha-one" },
        ],
        "alpha-mm": [{ host: "mm", model: "vendor/ver-alpha-two" }],
      },
      pairs: [],
    },
    dispatch: {
      command: "orca orchestration worker-start --environment local",
      agent: "pi",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --handle <id>",
      resumeCommand: "none",
    },
  };
}

function configBeta() {
  return {
    check: "true",
    checkScripts: [],
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "codex", model: "acme/beta-exec", thinking: "high" },
      executorText: { host: "claude", model: "acme/beta-text", thinking: "low" },
      orchestrator: { host: "codex", model: "acme/beta-orch", thinking: "high" },
      verifier: [
        { host: "claude", model: "acme/beta-ver-shared", thinking: "medium" },
        { host: "gemini", model: "acme/beta-ver-other", thinking: "high" },
      ],
    },
    heterogeneity: {
      families: {
        "beta-exec": [{ host: "codex", model: "acme/beta-exec" }],
        "beta-text": [{ host: "claude", model: "acme/beta-text" }],
        "beta-other": [{ host: "gemini", model: "acme/beta-ver-other" }],
      },
      pairs: [
        {
          a: { host: "codex", model: "acme/beta-exec" },
          b: { host: "claude", model: "acme/beta-ver-shared" },
        },
      ],
    },
    dispatch: {
      command: "orca orchestration worker-start --environment local",
      agent: "codex",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --handle <id>",
      resumeCommand: "none",
    },
  };
}

async function makeProject(prefix, config, options = {}) {
  const root = await mkdtemp(join(tmpdir(), `${prefix}-`));
  if (options.git !== false) {
    const init = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
  }
  if (config !== null) {
    await mkdir(join(root, ".rope"), { recursive: true });
    await writeFile(join(root, ".rope", "config.json"), JSON.stringify(config, null, 2));
  }
  return root;
}

async function writeJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(value, null, 2));
  return filePath;
}

function runTool(args, options = {}) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    env: options.env ?? process.env,
  });
  let json = null;
  if ((result.stdout ?? "").trim()) {
    try {
      json = JSON.parse(result.stdout);
    } catch {
      json = null;
    }
  }
  return { ...result, output: `${result.stdout ?? ""}${result.stderr ?? ""}`, json };
}

function runInstaller(target) {
  const result = spawnSync(process.execPath, [INSTALLER, "--target", target], {
    encoding: "utf8",
  });
  return { ...result, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function git(cwd, args) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function normalizedReceipt(seat, sourceId = "ctx_executor") {
  return {
    seat: { host: seat.host, model: seat.model, thinking: seat.thinking },
    source: "host-worker-receipt",
    sourceId,
  };
}

function workerShowReceipt(seat, overrides = {}) {
  return {
    ok: true,
    result: {
      dispatch: { id: overrides.sourceId ?? "ctx_worker_show", status: overrides.dispatchStatus ?? "completed" },
      worker: {
        dispatchId: overrides.sourceId ?? "ctx_worker_show",
        state: overrides.workerState ?? "succeeded",
        stage: "settled",
        startOptions: {
          launch: {
            requested: overrides.requested ?? { agent: seat.host, model: seat.model, effort: seat.thinking },
            effective: overrides.effective ?? { agent: seat.host, model: seat.model, effort: seat.thinking },
          },
          runtime: {
            source: "admitted",
            model: (overrides.effective ?? seat).model,
            effort: (overrides.effective ?? seat).thinking,
          },
        },
      },
      projection: { outcome: overrides.workerState === "failed" ? "failed" : "succeeded" },
    },
  };
}

function fakeOrcaScript({ agents, workerStart }) {
  const agentList = Object.keys(agents).map((id) => ({ id, name: id }));
  return `#!${process.execPath}
"use strict";
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.ORCA_FAKE_LOG) {
  fs.appendFileSync(process.env.ORCA_FAKE_LOG, JSON.stringify(args) + "\\n");
}
const get = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const usedSeat = { agent: get("--agent"), model: get("--model"), effort: get("--effort") };
if (args[0] === "agent" && args[1] === "installed") {
  console.log(JSON.stringify({ ok: true, result: { agents: ${JSON.stringify(agentList)} } }));
  process.exit(0);
}
if (args[0] === "agent" && args[1] === "models") {
  const host = get("--agent");
  const models = ${JSON.stringify(agents)}[host];
  if (!models) {
    console.error("unknown host " + host);
    process.exit(2);
  }
  console.log(JSON.stringify({ ok: true, result: { agent: host, models } }));
  process.exit(0);
}
let workerExitCode;
if (args[0] === "orchestration" && args[1] === "worker-start") {
  ${workerStart}
  process.exit(typeof workerExitCode === "undefined" ? 0 : workerExitCode);
}
console.error("unexpected fake orca invocation: " + args.join(" "));
process.exit(2);
`;
}

async function writeFakeOrca(binDir, spec) {
  await mkdir(binDir, { recursive: true });
  const file = join(binDir, "orca");
  await writeFile(file, fakeOrcaScript(spec));
  await chmod(file, 0o755);
  return file;
}

function fakeEnv(binDir, logPath, extra = {}) {
  return {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH}`,
    ...(logPath ? { ORCA_FAKE_LOG: logPath } : {}),
    ...extra,
  };
}

function readLog(logPath) {
  if (!existsSync(logPath)) return [];
  const lines = readFileSyncSync(logPath).trim().split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line));
}

function readFileSyncSync(filePath) {
  return spawnSync("cat", [filePath], { encoding: "utf8" }).stdout ?? "";
}

const DEFAULT_AGENTS = {
  pi: [
    { id: "vendor/reasoning-alpha", efforts: ["medium", "high"] },
    { id: "vendor/orch-alpha", efforts: ["high"] },
    { id: "vendor/ver-alpha-same", efforts: [{ value: "high" }] },
  ],
  cb: [
    { id: "vendor/text-alpha", chatEfforts: ["medium", "high"] },
    { id: "vendor/ver-alpha-one", efforts: ["medium", "high"] },
  ],
  mm: [{ id: "vendor/ver-alpha-two", efforts: ["high"] }],
  codex: [
    { id: "acme/beta-exec", efforts: ["high"] },
    { id: "acme/beta-orch", efforts: ["high"] },
  ],
  claude: [
    { id: "acme/beta-text", efforts: ["low", "medium"] },
    { id: "acme/beta-ver-shared", efforts: ["medium", "high"] },
  ],
  gemini: [{ id: "acme/beta-ver-other", efforts: ["high"] }],
};

const DEFAULT_WORKER_START = `
  const seat = usedSeat;
  console.log(JSON.stringify({
    ok: true,
    result: {
      dispatchId: "ctx_" + String(usedSeat.agent) + "_" + String(usedSeat.model).replace(/[^A-Za-z0-9]+/g, "_"),
      taskId: "task_fake",
      state: "ready",
      startOptions: {
        launch: { requested: seat, effective: seat },
        runtime: { source: "admitted", model: seat.model, effort: seat.effort }
      }
    }
  }));
`;

test("M1 installer distributes dispatch-seat byte-for-byte and preserves config, custom fields, and roles", async () => {
  const root = await mkdtemp(join(tmpdir(), "ds-m1-install-"));
  try {
    const config = configAlpha();
    config.customFlag = { keep: true };
    await mkdir(join(root, ".rope"), { recursive: true });
    await writeFile(join(root, ".rope", "config.json"), JSON.stringify(config, null, 2));
    const first = runInstaller(root);
    assert.equal(first.status, 0, first.output);
    assert.match(first.output, /初始化完成/);
    const source = await readFile(TOOL);
    const installed = join(root, ".rope", "scripts", "dispatch-seat.mjs");
    assert.deepEqual(await readFile(installed), source);
    const mode = (await stat(installed)).mode;
    assert.ok((mode & 0o111) !== 0, "dispatch-seat.mjs must be executable");
    for (const role of ROLE_NAMES) {
      assert.ok((await stat(join(root, ".rope", "roles", `${role}.md`))).size > 0);
    }
    const configPath = join(root, ".rope", "config.json");
    assert.equal(JSON.parse(await readFile(configPath, "utf8")).customFlag.keep, true);
    await writeFile(join(root, ".rope", "roles", "verifier.md"), "# Custom Verifier\n- keep\n");
    await writeFile(installed, "stale\n");
    const second = runInstaller(root);
    assert.equal(second.status, 0, second.output);
    assert.deepEqual(await readFile(installed), source);
    assert.equal(
      await readFile(join(root, ".rope", "roles", "verifier.md"), "utf8"),
      "# Custom Verifier\n- keep\n"
    );
    const coordinator = await readFile(join(root, ".rope", "roles", "coordinator.md"), "utf8");
    assert.match(coordinator, /vendor\/reasoning-alpha/);
    assert.match(coordinator, /vendor\/text-alpha/);
    assert.ok(
      coordinator.indexOf("pi/vendor/ver-alpha-same") <
        coordinator.indexOf("cb/vendor/ver-alpha-one") &&
        coordinator.indexOf("cb/vendor/ver-alpha-one") <
          coordinator.indexOf("mm/vendor/ver-alpha-two"),
      "verifier seats must render in configured order"
    );
    assert.match(coordinator, /dispatch-seat\.mjs/);
    assert.match(coordinator, /record/);
    assert.match(coordinator, /history/);
    assert.match(coordinator, /unfreeze/);
    assert.match(coordinator, /宿主原生入口/);
    assert.doesNotMatch(coordinator, /\{\{/);
    const verifier = await readFile(join(root, ".rope", "roles", "verifier.md"), "utf8");
    assert.equal(verifier.includes("Custom Verifier"), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M1 invalid heterogeneity is rejected by installer and shared delivery-gate validation with named paths", async () => {
  const invalidConfigs = [
    {
      label: "empty family",
      mutate: (cfg) => {
        cfg.heterogeneity.families.empty = [];
      },
      pattern: /config\.heterogeneity\.families\.empty must be a non-empty array/,
    },
    {
      label: "empty seat field",
      mutate: (cfg) => {
        cfg.heterogeneity.families["alpha-mm"][0].host = "  ";
      },
      pattern: /config\.heterogeneity\.families\.alpha-mm\[0\]\.host must be a non-empty string/,
    },
    {
      label: "seat in two families",
      mutate: (cfg) => {
        cfg.heterogeneity.families["alpha-mm"].push({ host: "pi", model: "vendor/reasoning-alpha" });
      },
      pattern: /config\.heterogeneity\.families\.alpha-mm\[1\] conflicts with config\.heterogeneity\.families\.alpha-reasoning/,
    },
    {
      label: "pair same identity",
      mutate: (cfg) => {
        cfg.heterogeneity.pairs.push({
          a: { host: "pi", model: "vendor/reasoning-alpha" },
          b: { host: "pi", model: "vendor/reasoning-alpha" },
        });
      },
      pattern: /config\.heterogeneity\.pairs\[0\] must pair two different seat identities/,
    },
    {
      label: "pair conflicts with family",
      mutate: (cfg) => {
        cfg.heterogeneity.pairs.push({
          a: { host: "pi", model: "vendor/reasoning-alpha" },
          b: { host: "pi", model: "vendor/ver-alpha-same" },
        });
      },
      pattern: /config\.heterogeneity\.pairs\[0\] conflicts with config\.heterogeneity\.families\.alpha-reasoning/,
    },
  ];
  for (const item of invalidConfigs) {
    const root = await makeProject("ds-m1-invalid", null, { git: false });
    try {
      const cfg = configAlpha();
      item.mutate(cfg);
      await mkdir(join(root, ".rope"), { recursive: true });
      await writeFile(join(root, ".rope", "config.json"), JSON.stringify(cfg, null, 2));
      const installer = runInstaller(root);
      assert.equal(installer.status, 1, `${item.label}: ${installer.output}`);
      assert.match(installer.output, /初始化未完成/);
      assert.match(installer.output, item.pattern, item.label);
      await assert.rejects(() => stat(join(root, ".rope", "scripts", "dispatch-seat.mjs")));
      await assert.rejects(() => stat(join(root, ".rope", "roles", "executor.md")));
      const gate = spawnSync(process.execPath, [GATE, "dry-run", "--repo", root], { encoding: "utf8" });
      assert.equal(gate.status, 1, item.label);
      assert.match(`${gate.stdout}${gate.stderr}`, item.pattern, item.label);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  const legacyRoot = await makeProject("ds-m1-legacy", null, { git: false });
  try {
    const cfg = configAlpha();
    delete cfg.heterogeneity;
    await mkdir(join(legacyRoot, ".rope"), { recursive: true });
    await writeFile(join(legacyRoot, ".rope", "config.json"), JSON.stringify(cfg, null, 2));
    const installer = runInstaller(legacyRoot);
    assert.equal(installer.status, 0, installer.output);
    assert.match(installer.output, /初始化完成/);
  } finally {
    await rm(legacyRoot, { recursive: true, force: true });
  }
});

test("M1 templates and docs collect heterogeneity without baked defaults while preserving ordered seats", async () => {
  const example = JSON.parse(await readFile(join(ROOT, ".rope", "config.example.json"), "utf8"));
  assert.ok(example.heterogeneity.families);
  assert.ok(Array.isArray(example.heterogeneity.pairs));
  const skill = await readFile(join(ROOT, "skills", "rope-init", "SKILL.md"), "utf8");
  const templates = await readFile(join(ROOT, "skills", "rope-init", "references", "templates.md"), "utf8");
  const reference = await readFile(join(ROOT, "skills", "rope-init", "references", "role-kit-config.md"), "utf8");
  for (const text of [skill, templates, reference]) {
    assert.match(text, /heterogeneity/);
    assert.match(text, /families/);
    assert.match(text, /pairs/);
    assert.doesNotMatch(text, /\bmcode\b|\bhy4|\bhy-family\b/i);
  }
  assert.match(reference, /configured pairs/);
  assert.match(reference, /do not assert a verified underlying model\s+family/);
  assert.match(reference, /dispatch-seat\.mjs/);
  assert.match(reference, /git-common-dir/);
  assert.match(reference, /shared-seat|shared by all worktrees|shared across worktrees|shares it while different/i);
  for (const role of ROLE_NAMES) {
    const body = await readFile(join(ROOT, "skills", "rope-init", "references", "role-kit", "roles", `${role}.md`), "utf8");
    for (const forbidden of ["mcode", "hy4flash", "magpie", "codebuddy", "MiniMax", "/Users/"]) {
      assert.equal(body.includes(forbidden), false, `${role}.md contains baked default ${forbidden}`);
    }
  }
});

test("M2 fixed role preview selects configured seats for two virtual projects; timed state blocks and recovers", async () => {
  const alpha = await makeProject("ds-m2-alpha", configAlpha());
  try {
    for (const [role, expected] of [
      ["executor", { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" }],
      ["executorText", { host: "cb", model: "vendor/text-alpha", thinking: "medium" }],
      ["orchestrator", { host: "pi", model: "vendor/orch-alpha", thinking: "high" }],
    ]) {
      const preview = runTool(["preview", "--repo", alpha, "--role", role, "--json"]);
      assert.equal(preview.status, 0, preview.output);
      assert.equal(preview.json.status, "selected");
      assert.deepEqual(preview.json.selected, expected);
      assert.equal(preview.json.reason, "available");
    }
    const record = runTool([
      "record",
      "--repo",
      alpha,
      "--seat",
      "pi/vendor/reasoning-alpha",
      "--category",
      "timed",
      "--reason",
      "rate limit window",
      "--diagnostics",
      "explicit manual timed",
      "--source-id",
      "user-1",
      "--recover-at",
      "2026-02-01T12:00:00+08:00",
      "--now",
      "2026-02-01T10:00:00+08:00",
      "--json",
    ]);
    assert.equal(record.status, 0, record.output);
    const blocked = runTool([
      "preview",
      "--repo",
      alpha,
      "--role",
      "executor",
      "--now",
      "2026-02-01T11:00:00+08:00",
      "--json",
    ]);
    assert.equal(blocked.status, 1, blocked.output);
    assert.equal(blocked.json.status, "blocked");
    assert.equal(blocked.json.reason, "timed-unavailable");
    const recovered = runTool([
      "preview",
      "--repo",
      alpha,
      "--role",
      "executor",
      "--now",
      "2026-02-01T12:00:00+08:00",
      "--json",
    ]);
    assert.equal(recovered.status, 0, recovered.output);
    assert.equal(recovered.json.status, "selected");
    assert.equal(recovered.json.reason, "timed-recovered");
  } finally {
    await rm(alpha, { recursive: true, force: true });
  }
  const beta = await makeProject("ds-m2-beta", configBeta());
  try {
    const preview = runTool(["preview", "--repo", beta, "--role", "executorText", "--json"]);
    assert.equal(preview.status, 0, preview.output);
    assert.deepEqual(preview.json.selected, {
      host: "claude",
      model: "acme/beta-text",
      thinking: "low",
    });
  } finally {
    await rm(beta, { recursive: true, force: true });
  }
});

test("M2 verifier preview uses different executor identities, strict order, same-family skips, pairs, unknown blocks and exhaustion", async () => {
  const alpha = await makeProject("ds-m2-ver-alpha", configAlpha());
  try {
    const executorReceipt = await writeJson(
      join(alpha, "receipt-executor.json"),
      normalizedReceipt(configAlpha().agents.executor, "ctx_exec_alpha")
    );
    const textReceipt = await writeJson(
      join(alpha, "receipt-text.json"),
      workerShowReceipt(configAlpha().agents.executorText, { sourceId: "ctx_text_alpha" })
    );
    const forExecutor = runTool([
      "preview",
      "--repo",
      alpha,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      executorReceipt,
      "--json",
    ]);
    assert.equal(forExecutor.status, 0, forExecutor.output);
    assert.equal(forExecutor.json.status, "selected");
    assert.equal(forExecutor.json.selected.model, "vendor/ver-alpha-one");
    assert.equal(forExecutor.json.candidates[0].decision, "skipped");
    assert.equal(forExecutor.json.candidates[0].reason, "same-family");
    assert.equal(forExecutor.json.candidates[1].decision, "selected");
    assert.equal(forExecutor.json.candidates[1].reason, "available");
    assert.equal(forExecutor.json.candidates[1].details.source, "families");
    assert.equal(forExecutor.json.executor.sourceId, "ctx_exec_alpha");

    const forText = runTool([
      "preview",
      "--repo",
      alpha,
      "--role",
      "verifier",
      "--for-role",
      "executorText",
      "--executor-receipt",
      textReceipt,
      "--json",
    ]);
    assert.equal(forText.status, 0, forText.output);
    assert.equal(forText.json.status, "selected");
    assert.equal(forText.json.selected.model, "vendor/ver-alpha-same");
    assert.notEqual(forText.json.selected.model, forExecutor.json.selected.model);
    assert.equal(forText.json.executor.sourceId, "ctx_text_alpha");
  } finally {
    await rm(alpha, { recursive: true, force: true });
  }

  const beta = await makeProject("ds-m2-ver-beta", configBeta());
  try {
    const pairReceipt = await writeJson(
      join(beta, "receipt-pair.json"),
      normalizedReceipt(configBeta().agents.executor, "ctx_beta_exec")
    );
    const pairPreview = runTool([
      "preview",
      "--repo",
      beta,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      pairReceipt,
      "--json",
    ]);
    assert.equal(pairPreview.status, 0, pairPreview.output);
    assert.equal(pairPreview.json.status, "selected");
    assert.equal(pairPreview.json.selected.model, "acme/beta-ver-shared");
    assert.equal(pairPreview.json.candidates[0].details.source, "pairs");
    assert.equal(pairPreview.json.candidates[0].details.configuredPair, true);
    assert.match(pairPreview.json.candidates[0].details.detail, /configured heterogeneous pair/);

    const unknownTextReceipt = await writeJson(
      join(beta, "receipt-unknown.json"),
      normalizedReceipt(configBeta().agents.executorText, "ctx_beta_text")
    );
    const unknown = runTool([
      "preview",
      "--repo",
      beta,
      "--role",
      "verifier",
      "--for-role",
      "executorText",
      "--executor-receipt",
      unknownTextReceipt,
      "--json",
    ]);
    assert.equal(unknown.status, 1, unknown.output);
    assert.equal(unknown.json.status, "blocked");
    assert.equal(unknown.json.reason, "unknown-family");
    assert.equal(unknown.json.candidates.length, 1);
    assert.equal(unknown.json.candidates[0].decision, "blocked");
    assert.equal(unknown.json.candidates[0].reason, "unknown-family");
  } finally {
    await rm(beta, { recursive: true, force: true });
  }

  const exhaustCfg = configAlpha();
  exhaustCfg.agents.verifier = [
    { host: "pi", model: "vendor/ver-alpha-same", thinking: "high" },
    { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
  ];
  const exhausted = await makeProject("ds-m2-exhaust", exhaustCfg);
  try {
    const receipt = await writeJson(
      join(exhausted, "receipt.json"),
      normalizedReceipt(exhaustCfg.agents.executor, "ctx_exhaust")
    );
    const run = runTool([
      "preview",
      "--repo",
      exhausted,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      receipt,
      "--json",
    ]);
    assert.equal(run.status, 1, run.output);
    assert.equal(run.json.status, "exhausted");
    assert.equal(run.json.reason, "exhausted");
    assert.equal(run.json.candidates.length, 2);
    assert.ok(run.json.candidates.every((c) => c.decision === "skipped" && c.reason === "same-family"));
  } finally {
    await rm(exhausted, { recursive: true, force: true });
  }
});

test("M2 verifier preview blocked state skips timed/usage/mechanism candidates, recovers timed, and blocks unknown executor receipts", async () => {
  const root = await makeProject("ds-m2-state", configAlpha());
  try {
    const seatOne = configAlpha().agents.verifier[1];
    const seatTwo = configAlpha().agents.verifier[2];
    const recordOne = runTool([
      "record",
      "--repo",
      root,
      "--seat",
      `${seatOne.host}/${seatOne.model}`,
      "--category",
      "timed",
      "--reason",
      "temporary",
      "--diagnostics",
      "explicit",
      "--source-id",
      "u1",
      "--recover-at",
      "2026-03-01T12:00:00Z",
      "--now",
      "2026-03-01T10:00:00Z",
      "--json",
    ]);
    assert.equal(recordOne.status, 0, recordOne.output);
    const recordTwo = runTool([
      "record",
      "--repo",
      root,
      "--seat",
      `${seatTwo.host}/${seatTwo.model}`,
      "--category",
      "usage",
      "--reason",
      "usage exhausted",
      "--diagnostics",
      "explicit quota",
      "--source-id",
      "u2",
      "--now",
      "2026-03-01T10:00:00Z",
      "--json",
    ]);
    assert.equal(recordTwo.status, 0, recordTwo.output);
    const receipt = await writeJson(
      join(root, "receipt.json"),
      normalizedReceipt(configAlpha().agents.executor, "ctx_state")
    );
    const before = runTool([
      "preview",
      "--repo",
      root,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      receipt,
      "--now",
      "2026-03-01T11:00:00Z",
      "--json",
    ]);
    assert.equal(before.status, 1, before.output);
    assert.equal(before.json.status, "exhausted");
    assert.equal(before.json.candidates[0].reason, "same-family");
    assert.equal(before.json.candidates[1].reason, "timed-unavailable");
    assert.equal(before.json.candidates[2].reason, "usage-frozen");
    const after = runTool([
      "preview",
      "--repo",
      root,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      receipt,
      "--now",
      "2026-03-01T12:00:00Z",
      "--json",
    ]);
    assert.equal(after.status, 0, after.output);
    assert.equal(after.json.status, "selected");
    assert.equal(after.json.selected.model, seatOne.model);
    assert.equal(after.json.reason, "timed-recovered");
    assert.equal(after.json.candidates[1].reason, "timed-recovered");

    const unknownReceiptPath = await writeJson(join(root, "unknown.json"), {
      seat: { host: "wrong", model: "wrong/model", thinking: "high" },
      source: "host",
      sourceId: "ctx_wrong",
    });
    const unknown = runTool([
      "preview",
      "--repo",
      root,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      unknownReceiptPath,
      "--json",
    ]);
    assert.equal(unknown.status, 1, unknown.output);
    assert.equal(unknown.json.status, "blocked");
    assert.equal(unknown.json.reason, "unknown-executor");

    const mismatchPath = await writeJson(join(root, "mismatch.json"), {
      ok: true,
      result: {
        dispatch: { id: "ctx_mismatch", status: "completed" },
        worker: {
          dispatchId: "ctx_mismatch",
          state: "succeeded",
          startOptions: {
            launch: {
              requested: { agent: "pi", model: "vendor/reasoning-alpha", effort: "high" },
              effective: { agent: "pi", model: "vendor/other", effort: "high" },
            },
          },
        },
        projection: { outcome: "succeeded" },
      },
    });
    const mismatch = runTool([
      "preview",
      "--repo",
      root,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      mismatchPath,
      "--json",
    ]);
    assert.equal(mismatch.status, 1, mismatch.output);
    assert.equal(mismatch.json.reason, "unknown-executor");
    assert.equal(mismatch.json.details.detailCode, "receipt-seat-mismatch");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M2 slash-bearing seat labels and identities parse and compare by first slash with thinking ignored for family", () => {
  assert.deepEqual(parseSeatLabel("pi/magpie/group/executor"), {
    host: "pi",
    model: "magpie/group/executor",
  });
  assert.deepEqual(parseSeatLabel("  host.a/vendor/model:tag  "), {
    host: "host.a",
    model: "vendor/model:tag",
  });
  assert.equal(parseSeatLabel("no-slash"), null);
  assert.equal(parseSeatLabel("/missing-host"), null);
  assert.equal(parseSeatLabel("host/"), null);
  const het = {
    families: {
      f: [{ host: "pi", model: "vendor/model/one", thinking: "low" }],
      g: [{ host: "cb", model: "vendor/model/two", thinking: "high" }],
    },
    pairs: [{ a: { host: "mm", model: "vendor/model/three" }, b: { host: "codex", model: "x/y" } }],
  };
  assert.equal(
    seatHeterogeneityRelation(
      { host: "pi", model: "vendor/model/one", thinking: "high" },
      { host: "cb", model: "vendor/model/two", thinking: "low" },
      het
    ).kind,
    "heterogeneous"
  );
  assert.equal(
    seatHeterogeneityRelation(
      { host: "pi", model: "vendor/model/one", thinking: "high" },
      { host: "pi", model: "vendor/model/one", thinking: "low" },
      het
    ).kind,
    "same-family"
  );
  assert.equal(
    seatHeterogeneityRelation(
      { host: "mm", model: "vendor/model/three", thinking: "low" },
      { host: "codex", model: "x/y", thinking: "high" },
      het
    ).source,
    "pairs"
  );
  assert.equal(
    seatHeterogeneityRelation(
      { host: "pi", model: "vendor/model/one" },
      { host: "cb", model: "unknown/model" },
      het
    ).kind,
    "unknown"
  );
});

test("M2 multi-segment slash seat CLI record and identity matching works with --seat and --host/--model", async () => {
  const root = await makeProject("ds-m2-slash", configAlpha());
  try {
    const record = runTool([
      "record",
      "--repo",
      root,
      "--seat",
      "pi/magpie/group/executor",
      "--category",
      "usage",
      "--reason",
      "quota",
      "--diagnostics",
      "slash model",
      "--source-id",
      "slash-1",
      "--now",
      "2026-01-01T00:00:00Z",
      "--json",
    ]);
    assert.equal(record.status, 0, record.output);
    assert.deepEqual(record.json.event.seat, { host: "pi", model: "magpie/group/executor" });
    const byHostModel = runTool([
      "record",
      "--repo",
      root,
      "--host",
      "codex",
      "--model",
      "vendor/model/with/slashes",
      "--category",
      "mechanism",
      "--reason",
      "bug",
      "--diagnostics",
      "d",
      "--source-id",
      "slash-2",
      "--now",
      "2026-01-01T00:00:00Z",
      "--json",
    ]);
    assert.equal(byHostModel.status, 0, byHostModel.output);
    assert.deepEqual(byHostModel.json.event.seat, {
      host: "codex",
      model: "vendor/model/with/slashes",
    });
    const history = runTool([
      "history",
      "--repo",
      root,
      "--seat",
      "pi/magpie/group/executor",
      "--now",
      "2026-01-01T01:00:00Z",
      "--json",
    ]);
    assert.equal(history.status, 0, history.output);
    assert.equal(history.json.events.length, 1);
    assert.deepEqual(history.json.events[0].seat, { host: "pi", model: "magpie/group/executor" });
    const usage = runTool([
      "history",
      "--repo",
      root,
      "--seat",
      "pi/magpie/group/executor",
      "--now",
      "2026-01-01T01:00:00Z",
      "--json",
    ]);
    assert.equal(usage.json.current[0].reason, "usage-frozen");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M3 timed lifecycle, fixed clock expiry, usage/mechanism freezes, explicit unfreeze and history linkage", async () => {
  const root = await makeProject("ds-m3-lifecycle", configAlpha());
  try {
    const timedRecord = runTool([
      "record",
      "--repo",
      root,
      "--seat",
      "cb/vendor/ver-alpha-one",
      "--category",
      "timed",
      "--reason",
      "window",
      "--diagnostics",
      "explicit timed",
      "--source-id",
      "man-timed",
      "--recover-at",
      "2026-01-01T12:00:00+08:00",
      "--now",
      "2026-01-01T10:00:00+08:00",
      "--json",
    ]);
    assert.equal(timedRecord.status, 0, timedRecord.output);
    assert.equal(timedRecord.json.event.sourceType, "manual");
    assert.equal(timedRecord.json.event.recoverAt, "2026-01-01T12:00:00+08:00");
    const timedId = timedRecord.json.event.id;
    const activeHistory = runTool([
      "history",
      "--repo",
      root,
      "--seat",
      "cb/vendor/ver-alpha-one",
      "--now",
      "2026-01-01T11:00:00+08:00",
      "--json",
    ]);
    assert.equal(activeHistory.status, 0, activeHistory.output);
    assert.equal(activeHistory.json.current[0].effective, true);
    assert.equal(activeHistory.json.current[0].reason, "timed-unavailable");
    assert.equal(activeHistory.json.events[0].status, "active");
    const expiredHistory = runTool([
      "history",
      "--repo",
      root,
      "--seat",
      "cb/vendor/ver-alpha-one",
      "--now",
      "2026-01-01T12:00:00+08:00",
      "--json",
    ]);
    assert.equal(expiredHistory.json.current[0].effective, false);
    assert.equal(expiredHistory.json.current[0].state, "expired");
    assert.equal(expiredHistory.json.current[0].reason, "timed-recovered");
    assert.equal(expiredHistory.json.events[0].status, "expired");
    const unfreezeExpired = runTool([
      "unfreeze",
      "--repo",
      root,
      "--event",
      timedId,
      "--source-id",
      "man-unf",
      "--reason",
      "recovered",
      "--now",
      "2026-01-01T12:00:00+08:00",
      "--json",
    ]);
    assert.equal(unfreezeExpired.status, 1, unfreezeExpired.output);
    assert.match(unfreezeExpired.output, /not the current effective failure|no active failure/i);
    const unchanged = runTool(["history", "--repo", root, "--now", "2026-01-01T12:00:00+08:00", "--json"]);
    assert.equal(unchanged.json.events.length, 1);

    const usageRecord = runTool([
      "record",
      "--repo",
      root,
      "--seat",
      "cb/vendor/text-alpha",
      "--category",
      "usage",
      "--reason",
      "quota",
      "--diagnostics",
      "usage diagnostics",
      "--source-id",
      "man-usage",
      "--now",
      "2026-01-01T10:00:00+08:00",
      "--json",
    ]);
    assert.equal(usageRecord.status, 0, usageRecord.output);
    const usageId = usageRecord.json.event.id;
    const unfreeze = runTool([
      "unfreeze",
      "--repo",
      root,
      "--seat",
      "cb/vendor/text-alpha",
      "--source-id",
      "man-unf-2",
      "--reason",
      "user cleared quota",
      "--diagnostics",
      "explicit unfreeze",
      "--now",
      "2026-01-01T10:30:00+08:00",
      "--json",
    ]);
    assert.equal(unfreeze.status, 0, unfreeze.output);
    assert.equal(unfreeze.json.status, "unfrozen");
    assert.equal(unfreeze.json.event.unfreezesEventId, usageId);
    const afterUnfreeze = runTool(["history", "--repo", root, "--now", "2026-01-01T11:00:00+08:00", "--json"]);
    assert.equal(afterUnfreeze.status, 0, afterUnfreeze.output);
    assert.equal(afterUnfreeze.json.events.length, 3);
    const usageEvent = afterUnfreeze.json.events.find((event) => event.id === usageId);
    assert.equal(usageEvent.status, "unfrozen");
    assert.equal(usageEvent.unfrozenBy, unfreeze.json.event.id);
    const usageCurrent = afterUnfreeze.json.current.find((entry) => entry.seat.model === "vendor/text-alpha");
    assert.equal(usageCurrent.state, "unfrozen");
    assert.equal(usageCurrent.effective, false);
    const unfreezeAgain = runTool([
      "unfreeze",
      "--repo",
      root,
      "--seat",
      "cb/vendor/text-alpha",
      "--source-id",
      "man-unf-2",
      "--reason",
      "again",
      "--now",
      "2026-01-01T10:40:00+08:00",
      "--json",
    ]);
    assert.equal(unfreezeAgain.status, 1, unfreezeAgain.output);
    assert.equal(
      runTool(["history", "--repo", root, "--now", "2026-01-01T11:00:00+08:00", "--json"]).json.events.length,
      3
    );

    const mechanismRecord = runTool([
      "record",
      "--repo",
      root,
      "--seat",
      "mm/vendor/ver-alpha-two",
      "--category",
      "mechanism",
      "--reason",
      "binary crash",
      "--diagnostics",
      "stack trace retained",
      "--source-id",
      "man-mech",
      "--now",
      "2026-01-01T10:00:00+08:00",
      "--json",
    ]);
    assert.equal(mechanismRecord.status, 0, mechanismRecord.output);
    const mechId = mechanismRecord.json.event.id;
    const mechanismPreview = runTool([
      "preview",
      "--repo",
      root,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      await writeJson(
        join(root, "receipt.json"),
        normalizedReceipt(configAlpha().agents.executor, "ctx_lifecycle")
      ),
      "--now",
      "2026-01-01T11:00:00+08:00",
      "--json",
    ]);
    assert.equal(mechanismPreview.json.status, "exhausted");
    assert.equal(mechanismPreview.json.reason, "exhausted");
    assert.equal(mechanismPreview.json.candidates[0].reason, "same-family");
    assert.equal(mechanismPreview.json.candidates[1].reason, "timed-unavailable");
    assert.equal(mechanismPreview.json.candidates[2].reason, "mechanism-frozen");
    assert.equal(mechanismPreview.json.candidates[2].details.diagnostics, "stack trace retained");
    const unfreezeMech = runTool([
      "unfreeze",
      "--repo",
      root,
      "--event",
      mechId,
      "--source-id",
      "man-unf-mech",
      "--reason",
      "repaired",
      "--now",
      "2026-01-01T10:50:00+08:00",
      "--json",
    ]);
    assert.equal(unfreezeMech.status, 0, unfreezeMech.output);
    assert.equal(unfreezeMech.json.failureEventId, mechId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M3 invalid times and manual arguments fail safely without writing state", async () => {
  const root = await makeProject("ds-m3-invalid-manual", configAlpha());
  try {
    const cases = [
      {
        args: [
          "record", "--repo", root, "--seat", "pi/x", "--category", "timed",
          "--reason", "r", "--diagnostics", "d", "--source-id", "s",
          "--now", "2026-01-01T10:00:00+08:00", "--json",
        ],
        pattern: /missing-recover-at|--recover-at/,
      },
      {
        args: [
          "record", "--repo", root, "--seat", "pi/x", "--category", "timed",
          "--reason", "r", "--diagnostics", "d", "--source-id", "s",
          "--recover-at", "2026-01-01T12:00:00", "--now", "2026-01-01T10:00:00+08:00", "--json",
        ],
        pattern: /timezone/,
      },
      {
        args: [
          "record", "--repo", root, "--seat", "pi/x", "--category", "timed",
          "--reason", "r", "--diagnostics", "d", "--source-id", "s",
          "--recover-at", "2026-01-01T09:00:00+08:00", "--now", "2026-01-01T10:00:00+08:00", "--json",
        ],
        pattern: /later than/,
      },
      {
        args: [
          "record", "--repo", root, "--seat", "pi/x", "--category", "shared-mechanism",
          "--reason", "r", "--diagnostics", "d", "--source-id", "s", "--json",
        ],
        pattern: /category/,
      },
      {
        args: [
          "record", "--repo", root, "--seat", "bad", "--category", "usage",
          "--reason", "r", "--diagnostics", "d", "--source-id", "s", "--json",
        ],
        pattern: /--seat/
      },
      {
        args: [
          "record", "--repo", root, "--seat", "pi/x", "--category", "usage",
          "--reason", "r", "--source-id", "s", "--json",
        ],
        pattern: /diagnostics/,
      },
    ];
    for (const item of cases) {
      const run = runTool(item.args);
      assert.equal(run.status, 1, `${item.pattern}: ${run.output}`);
      assert.match(run.output, item.pattern);
    }
    const history = runTool(["history", "--repo", root, "--json"]);
    assert.equal(history.status, 0, history.output);
    assert.equal(history.json.events.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M3 structured receipts require explicit fields, never infer categories, and stop on shared/unattributable failures", async () => {
  const root = await makeProject("ds-m3-receipts", configAlpha());
  try {
    const invalidReceipts = [
      {
        name: "text-only-timeout-429",
        value: {
          seat: { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
          sourceId: "receipt-text",
          reason: "429 Too Many Requests and timeout",
          diagnostics: "launch failure",
          lastError: "timeout 429",
          failedStage: "launch",
        },
        pattern: /missing-explicit-category|category/,
      },
      {
        name: "timed-no-recover",
        value: {
          seat: { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
          category: "timed",
          sourceId: "r2",
          reason: "window",
          diagnostics: "explicit",
        },
        pattern: /recoverAt/,
      },
      {
        name: "timed-bad-recover-tz",
        value: {
          seat: { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
          category: "timed",
          sourceId: "r3",
          reason: "window",
          diagnostics: "explicit",
          recoverAt: "2026-03-01T12:00:00",
        },
        pattern: /timezone/,
      },
      {
        name: "usage-no-seat",
        value: {
          category: "usage",
          sourceId: "r4",
          reason: "quota",
          diagnostics: "explicit",
        },
        pattern: /seat/,
      },
      {
        name: "usage-no-source",
        value: {
          seat: { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
          category: "usage",
          reason: "quota",
          diagnostics: "explicit",
        },
        pattern: /sourceId/,
      },
      {
        name: "mechanism-no-diagnostics",
        value: {
          seat: { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
          category: "mechanism",
          sourceId: "r6",
          reason: "crash",
        },
        pattern: /diagnostics/,
      },
    ];
    for (const item of invalidReceipts) {
      const path = await writeJson(join(root, `${item.name}.json`), item.value);
      const run = runTool([
        "record",
        "--repo",
        root,
        "--receipt",
        path,
        "--now",
        "2026-03-01T10:00:00Z",
        "--json",
      ]);
      assert.equal(run.status, 1, `${item.name}: ${run.output}`);
      assert.match(run.output, item.pattern, item.name);
    }
    let history = runTool(["history", "--repo", root, "--now", "2026-03-01T11:00:00Z", "--json"]);
    assert.equal(history.json.events.length, 0);

    for (const [category, extra] of [
      [
        "shared-mechanism",
        { dispatchId: "ctx_shared", taskId: "task_shared", handle: "term_shared", nextCommands: ["orca orchestration worker-show --dispatch ctx_shared"] },
      ],
      ["unattributable", { requestId: "req_unattr", recovery: { taskId: "task_unattr" } }],
    ]) {
      const path = await writeJson(join(root, `${category}.json`), {
        category,
        sourceId: `receipt-${category}`,
        reason: `${category} cause`,
        diagnostics: `${category} diagnostics`,
        ...extra,
      });
      const run = runTool([
        "record",
        "--repo",
        root,
        "--receipt",
        path,
        "--now",
        "2026-03-01T10:00:00Z",
        "--json",
      ]);
      assert.equal(run.status, 1, run.output);
      assert.equal(run.json.status, "stopped");
      assert.equal(run.json.stopDispatch, true);
      assert.equal(run.json.stateChanged, false);
      assert.equal(run.json.reason, category);
      if (category === "shared-mechanism") {
        assert.equal(run.json.recovery.dispatchId, "ctx_shared");
        assert.equal(run.json.recovery.taskId, "task_shared");
        assert.equal(run.json.recovery.handle, "term_shared");
        assert.ok(run.json.recovery.nextCommands);
      } else {
        assert.equal(run.json.recovery.requestId, "req_unattr");
        assert.equal(run.json.recovery.taskId, "task_unattr");
      }
    }
    history = runTool(["history", "--repo", root, "--now", "2026-03-01T11:00:00Z", "--json"]);
    assert.equal(history.json.events.length, 0);
    assert.equal(
      existsSync(join(root, ".rope", "dispatch-seat-state.json")),
      false
    );
    const commonDir = git(root, ["rev-parse", "--git-common-dir"]);
    const statePath = join(root, commonDir, "rope", "dispatch-seat-state.json");
    assert.equal(existsSync(statePath), false);

    const validPath = await writeJson(join(root, "valid-timed.json"), {
      seat: { host: "pi", model: "vendor/reasoning-alpha", thinking: "high" },
      category: "timed",
      sourceId: "host-structured-1",
      reason: "explicit window",
      diagnostics: "structured evidence",
      recoverAt: "2026-03-01T12:00:00+08:00",
      dispatchId: "ctx_valid",
    });
    const valid = runTool([
      "record",
      "--repo",
      root,
      "--receipt",
      validPath,
      "--now",
      "2026-03-01T10:00:00+08:00",
      "--json",
    ]);
    assert.equal(valid.status, 0, valid.output);
    assert.equal(valid.json.status, "recorded");
    assert.equal(valid.json.sourceType, "host-receipt");
    assert.equal(valid.json.event.category, "timed");
    assert.equal(valid.json.event.recoverAt, "2026-03-01T12:00:00+08:00");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M3 independent concurrent record processes serialize without losing writes; corrupt state fails naming path", async () => {
  const root = await makeProject("ds-m3-concurrent", configAlpha());
  try {
    const spawnRecord = (seat, sourceId) =>
      new Promise((resolvePromise, reject) => {
        const child = spawn(
          process.execPath,
          [
            TOOL,
            "record",
            "--repo",
            root,
            "--seat",
            seat,
            "--category",
            "mechanism",
            "--reason",
            "concurrent",
            "--diagnostics",
            `diag-${sourceId}`,
            "--source-id",
            sourceId,
            "--now",
            "2026-04-01T10:00:00Z",
            "--json",
          ],
          { encoding: "utf8" }
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
      });
    const results = await Promise.all([
      spawnRecord("seat/a", "concurrent-a"),
      spawnRecord("seat/b", "concurrent-b"),
      spawnRecord("seat/c", "concurrent-c"),
    ]);
    for (const result of results) {
      assert.equal(result.code, 0, `${result.stdout}${result.stderr}`);
    }
    const history = runTool(["history", "--repo", root, "--now", "2026-04-01T11:00:00Z", "--json"]);
    assert.equal(history.status, 0, history.output);
    assert.equal(history.json.events.length, 3);
    assert.deepEqual(
      history.json.events.map((event) => event.sourceId).sort(),
      ["concurrent-a", "concurrent-b", "concurrent-c"]
    );
    const commonDir = git(root, ["rev-parse", "--git-common-dir"]);
    const statePath = join(root, commonDir, "rope", "dispatch-seat-state.json");
    const corruptBytes = "{\"schema\":1,\"events\": [BROKEN";
    await writeFile(statePath, corruptBytes);
    const corruptHistory = runTool(["history", "--repo", root, "--json"]);
    assert.equal(corruptHistory.status, 1, corruptHistory.output);
    assert.match(corruptHistory.output, /corrupt dispatch seat state/);
    assert.ok(corruptHistory.output.includes(statePath));
    const corruptRecord = runTool([
      "record",
      "--repo",
      root,
      "--seat",
      "seat/d",
      "--category",
      "usage",
      "--reason",
      "r",
      "--diagnostics",
      "d",
      "--source-id",
      "d",
      "--json",
    ]);
    assert.equal(corruptRecord.status, 1, corruptRecord.output);
    assert.ok(corruptRecord.output.includes(statePath));
    assert.equal(await readFile(statePath, "utf8"), corruptBytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M4 project worktrees share state while two projects with identical seats stay isolated", async () => {
  const projectOne = await makeProject("ds-m4-one", configAlpha());
  const projectTwo = await makeProject("ds-m4-two", configAlpha());
  let worktreeBase;
  try {
    git(projectOne, ["config", "user.email", "test@example.com"]);
    git(projectOne, ["config", "user.name", "Test"]);
    git(projectOne, ["add", ".rope/config.json"]);
    git(projectOne, ["commit", "-q", "-m", "init"]);
    worktreeBase = await mkdtemp(join(tmpdir(), "ds-m4-wt-"));
    const worktree = join(worktreeBase, "wt");
    git(projectOne, ["worktree", "add", "-q", worktree, "-b", "wt-branch"]);
    const record = runTool([
      "record",
      "--repo",
      projectOne,
      "--seat",
      "pi/vendor/reasoning-alpha",
      "--category",
      "usage",
      "--reason",
      "quota",
      "--diagnostics",
      "shared across worktrees",
      "--source-id",
      "m4-record",
      "--now",
      "2026-05-01T10:00:00Z",
      "--json",
    ]);
    assert.equal(record.status, 0, record.output);
    const wtHistory = runTool([
      "history",
      "--repo",
      worktree,
      "--now",
      "2026-05-01T11:00:00Z",
      "--json",
    ]);
    assert.equal(wtHistory.status, 0, wtHistory.output);
    assert.equal(wtHistory.json.events.length, 1);
    assert.equal(wtHistory.json.current[0].reason, "usage-frozen");
    const wtPreview = runTool(["preview", "--repo", worktree, "--role", "executor", "--json"]);
    assert.equal(wtPreview.status, 1, wtPreview.output);
    assert.equal(wtPreview.json.reason, "usage-frozen");
    const commonDirOne = git(projectOne, ["rev-parse", "--git-common-dir"]);
    assert.ok(
      existsSync(join(projectOne, commonDirOne, "rope", "dispatch-seat-state.json")),
      "state must live in git common-dir"
    );
    assert.equal(existsSync(join(worktree, ".rope", "dispatch-seat-state.json")), false);
    assert.equal(existsSync(join(projectOne, ".rope", "dispatch-seat-state.json")), false);

    const unfreezeFromWt = runTool([
      "unfreeze",
      "--repo",
      worktree,
      "--seat",
      "pi/vendor/reasoning-alpha",
      "--source-id",
      "m4-unfreeze",
      "--reason",
      "clear quota",
      "--now",
      "2026-05-01T10:30:00Z",
      "--json",
    ]);
    assert.equal(unfreezeFromWt.status, 0, unfreezeFromWt.output);
    const mainPreview = runTool(["preview", "--repo", projectOne, "--role", "executor", "--json"]);
    assert.equal(mainPreview.status, 0, mainPreview.output);
    assert.equal(mainPreview.json.status, "selected");

    const twoHistory = runTool([
      "history",
      "--repo",
      projectTwo,
      "--now",
      "2026-05-01T11:00:00Z",
      "--json",
    ]);
    assert.equal(twoHistory.status, 0, twoHistory.output);
    assert.equal(twoHistory.json.events.length, 0);
    const twoPreview = runTool(["preview", "--repo", projectTwo, "--role", "executor", "--json"]);
    assert.equal(twoPreview.status, 0, twoPreview.output);
    assert.equal(twoPreview.json.status, "selected");
    const recordTwo = runTool([
      "record",
      "--repo",
      projectTwo,
      "--seat",
      "pi/vendor/reasoning-alpha",
      "--category",
      "mechanism",
      "--reason",
      "local mechanism",
      "--diagnostics",
      "project-two only",
      "--source-id",
      "m4-two",
      "--now",
      "2026-05-01T10:00:00Z",
      "--json",
    ]);
    assert.equal(recordTwo.status, 0, recordTwo.output);
    const oneAfterTwo = runTool([
      "history",
      "--repo",
      projectOne,
      "--now",
      "2026-05-01T11:00:00Z",
      "--json",
    ]);
    assert.equal(oneAfterTwo.json.events.length, 2);
  } finally {
    await rm(projectOne, { recursive: true, force: true });
    await rm(projectTwo, { recursive: true, force: true });
    await rm(worktreeBase, { recursive: true, force: true });
  }
});

test("M5 capability evidence missing, unsupported model, or unknown thinking blocks before worker-start", async () => {
  const root = await makeProject("ds-m5-cap", configAlpha());
  try {
    const spec = join(root, "spec.md");
    await writeFile(spec, "task\n");
    const scenarios = [
      {
        name: "missing-orca",
        env: () => {
          const empty = join(root, "empty-bin");
          return { ...process.env, PATH: empty };
        },
        pattern: /capability-evidence-missing|blocked/,
      },
      {
        name: "host-not-installed",
        agents: {
          cb: DEFAULT_AGENTS.cb,
          mm: DEFAULT_AGENTS.mm,
        },
        workerStart: DEFAULT_WORKER_START,
        pattern: /host-not-installed/,
      },
      {
        name: "model-not-found",
        agents: {
          pi: [{ id: "vendor/other-model", efforts: ["high"] }],
          cb: DEFAULT_AGENTS.cb,
          mm: DEFAULT_AGENTS.mm,
        },
        workerStart: DEFAULT_WORKER_START,
        pattern: /model-not-found/,
      },
      {
        name: "thinking-unsupported",
        agents: {
          ...DEFAULT_AGENTS,
          pi: [{ id: "vendor/reasoning-alpha", efforts: ["low", "medium"] }],
        },
        workerStart: DEFAULT_WORKER_START,
        pattern: /thinking-unsupported/,
      },
      {
        name: "efforts-known-false-insufficient",
        agents: {
          ...DEFAULT_AGENTS,
          pi: [{ id: "vendor/reasoning-alpha", effortsKnown: false, efforts: ["low"] }],
        },
        workerStart: DEFAULT_WORKER_START,
        pattern: /capability-evidence-insufficient/,
      },
      {
        name: "no-effort-catalog",
        agents: {
          ...DEFAULT_AGENTS,
          pi: [{ id: "vendor/reasoning-alpha" }],
        },
        workerStart: DEFAULT_WORKER_START,
        pattern: /capability-evidence-insufficient/,
      },
    ];
    for (const scenario of scenarios) {
      await mkdir(join(root, "empty-bin"), { recursive: true });
      const binDir = await mkdtemp(join(root, `${scenario.name}-bin-`));
      const logPath = join(root, `${scenario.name}.log`);
      if (scenario.agents) {
        await writeFakeOrca(binDir, {
          agents: scenario.agents,
          workerStart: scenario.workerStart,
        });
      }
      const env = scenario.env ? scenario.env() : fakeEnv(binDir, logPath);
      const run = runTool(
        [
          "dispatch",
          "--repo",
          root,
          "--role",
          "executor",
          "--worktree",
          "current",
          "--spec-file",
          spec,
          "--json",
        ],
        { env }
      );
      assert.equal(run.status, 1, `${scenario.name}: ${run.output}`);
      assert.equal(run.json.status, "blocked", scenario.name);
      assert.match(run.json.reason, scenario.pattern, scenario.name);
      if (scenario.agents) {
        const calls = readLog(logPath);
        assert.equal(
          calls.some((args) => args[0] === "orchestration" && args[1] === "worker-start"),
          false,
          `${scenario.name} must not start a worker after missing capability evidence`
        );
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M5 dispatch appends selected seat args, verifies host requested/effective receipts, and uses matching verifier candidates per executor", async () => {
  const alpha = await makeProject("ds-m5-dispatch-alpha", configAlpha());
  const beta = await makeProject("ds-m5-dispatch-beta", configBeta());
  try {
    const binDir = await mkdtemp(join(tmpdir(), "ds-m5-bin-"));
    const logPath = join(alpha, "dispatch.log");
    await writeFakeOrca(binDir, { agents: DEFAULT_AGENTS, workerStart: DEFAULT_WORKER_START });
    const env = fakeEnv(binDir, logPath);
    const specAlpha = join(alpha, "spec.md");
    const specBeta = join(beta, "spec.md");
    await writeFile(specAlpha, "alpha task\n");
    await writeFile(specBeta, "beta task\n");
    const fixed = runTool(
      [
        "dispatch",
        "--repo",
        alpha,
        "--role",
        "executor",
        "--worktree",
        "identity:alpha",
        "--spec-file",
        specAlpha,
        "--title",
        "Slice 1",
        "--json",
      ],
      { env }
    );
    assert.equal(fixed.status, 0, fixed.output);
    assert.equal(fixed.json.status, "started");
    assert.deepEqual(fixed.json.selected, configAlpha().agents.executor);
    const calls = readLog(logPath);
    const workerCalls = calls.filter((args) => args[0] === "orchestration" && args[1] === "worker-start");
    assert.equal(workerCalls.length, 1);
    const call = workerCalls[0];
    const valueOf = (flag) => call[call.indexOf(flag) + 1];
    assert.equal(valueOf("--agent"), configAlpha().agents.executor.host);
    assert.equal(valueOf("--model"), configAlpha().agents.executor.model);
    assert.equal(valueOf("--effort"), configAlpha().agents.executor.thinking);
    assert.equal(valueOf("--worktree"), "identity:alpha");
    assert.equal(valueOf("--spec-file"), specAlpha);
    assert.ok(call.includes("--json"));
    assert.ok(call.includes("--full"));
    assert.equal(valueOf("--task-title"), "Slice 1");
    assert.ok(
      calls.some(
        (args) =>
          args.join(" ") === "agent installed --json"
      )
    );
    assert.ok(
      calls.some(
        (args) =>
          args[0] === "agent" &&
          args[1] === "models" &&
          args.includes(configAlpha().agents.executor.host)
      )
    );

    for (const [project, cfg, role, forRole] of [
      [alpha, configAlpha(), "verifier", "executor"],
      [alpha, configAlpha(), "verifier", "executorText"],
      [beta, configBeta(), "verifier", "executor"],
    ]) {
      const receiptPath = await writeJson(
        join(project, `receipt-${forRole}.json`),
        normalizedReceipt(cfg.agents[forRole], `ctx_${forRole}_${project.endsWith("beta") ? "b" : "a"}`)
      );
      const beforeLog = readLog(logPath).length;
      const specPath = join(project, "spec.md");
      if (!existsSync(specPath)) await writeFile(specPath, "task\n");
      const run = runTool(
        [
          "dispatch",
          "--repo",
          project,
          "--role",
          role,
          "--for-role",
          forRole,
          "--executor-receipt",
          receiptPath,
          "--worktree",
          "current",
          "--spec-file",
          specPath,
          "--json",
        ],
        { env }
      );
      assert.equal(run.status, 0, run.output);
      assert.equal(run.json.status, "started", `${project} ${forRole}`);
      const newCalls = readLog(logPath).slice(beforeLog);
      const starts = newCalls.filter((args) => args[0] === "orchestration" && args[1] === "worker-start");
      assert.equal(starts.length, 1);
      const selectedSeat = run.json.selected;
      const startArgs = starts[0];
      const getArg = (flag) => startArgs[startArgs.indexOf(flag) + 1];
      assert.equal(getArg("--agent"), selectedSeat.host);
      assert.equal(getArg("--model"), selectedSeat.model);
      assert.equal(getArg("--effort"), selectedSeat.thinking);
      assert.equal(run.json.attempts[0].receipt.seat.model, selectedSeat.model);
    }
  } finally {
    await rm(alpha, { recursive: true, force: true });
    await rm(beta, { recursive: true, force: true });
  }
});

test("M5 dispatch stops on seat mismatch, unknown outcome, residual-resource failure, and only falls back on explicit seat-unavailable without resources", async () => {
  const root = await makeProject("ds-m5-outcomes", configAlpha());
  try {
    const spec = join(root, "spec.md");
    await writeFile(spec, "task\n");
    const receiptPath = await writeJson(
      join(root, "receipt.json"),
      normalizedReceipt(configAlpha().agents.executor, "ctx_outcomes")
    );
    const runScenario = async (name, workerStartBody, role = "verifier") => {
      const binDir = await mkdtemp(join(tmpdir(), `ds-m5-${name}-`));
      const logPath = join(root, `${name}.log`);
      await writeFakeOrca(binDir, { agents: DEFAULT_AGENTS, workerStart: workerStartBody });
      const args = ["dispatch", "--repo", root, "--role", role];
      if (role === "verifier") {
        args.push("--for-role", "executor", "--executor-receipt", receiptPath);
      }
      args.push("--worktree", "current", "--spec-file", spec, "--json");
      const run = runTool(args, { env: fakeEnv(binDir, logPath) });
      const starts = readLog(logPath).filter(
        (call) => call[0] === "orchestration" && call[1] === "worker-start"
      );
      return { run, starts };
    };

    const mismatch = await runScenario(
      "mismatch",
      `
        const seat = usedSeat;
        const effective = { agent: seat.agent, model: seat.model + "-other", effort: seat.effort };
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_mismatch", taskId: "task_m", state: "ready", startOptions: { launch: { requested: seat, effective }, runtime: { source: "admitted", model: effective.model, effort: effective.effort } } } }));
      `
    );
    assert.equal(mismatch.run.status, 1, mismatch.run.output);
    assert.equal(mismatch.run.json.status, "stopped");
    assert.equal(mismatch.run.json.reason, "seat-mismatch");
    assert.equal(mismatch.starts.length, 1, "must not try next verifier candidate after seat mismatch");
    assert.equal(mismatch.run.json.recovery.dispatchId, "ctx_mismatch");
    assert.equal(mismatch.run.json.recovery.taskId, "task_m");

    const requestedMismatch = await runScenario(
      "requested-mismatch",
      `
        const seat = usedSeat;
        const requested = { agent: seat.agent, model: seat.model, effort: seat.effort };
        const effective = { agent: seat.agent, model: seat.model, effort: "different" };
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_reqmismatch", state: "ready", startOptions: { launch: { requested, effective } } } }));
      `
    );
    assert.equal(requestedMismatch.run.status, 1, requestedMismatch.run.output);
    assert.equal(requestedMismatch.run.json.status, "stopped");
    assert.equal(requestedMismatch.run.json.reason, "seat-mismatch");
    assert.equal(requestedMismatch.starts.length, 1);

    const noLaunch = await runScenario(
      "no-launch",
      `
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_nolaunch", taskId: "task_n", state: "ready" } }));
      `
    );
    assert.equal(noLaunch.run.status, 1, noLaunch.run.output);
    assert.equal(noLaunch.run.json.status, "stopped");
    assert.equal(noLaunch.run.json.reason, "seat-unverified");
    assert.equal(noLaunch.run.json.recovery.dispatchId, "ctx_nolaunch");
    assert.equal(noLaunch.starts.length, 1);

    const unknown = await runScenario(
      "unknown",
      `
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_unknown", taskId: "task_u", handle: "term_u", state: "outcome_unknown", nextCommands: ["orca orchestration worker-show --dispatch ctx_unknown"] } }));
        workerExitCode = 1;
      `
    );
    assert.equal(unknown.run.status, 1, unknown.run.output);
    assert.equal(unknown.run.json.status, "stopped");
    assert.equal(unknown.run.json.reason, "outcome-unknown");
    assert.equal(unknown.run.json.recovery.dispatchId, "ctx_unknown");
    assert.equal(unknown.run.json.recovery.handle, "term_u");
    assert.ok(unknown.run.json.recovery.nextCommands);
    assert.equal(unknown.starts.length, 1);

    const noJson = await runScenario(
      "no-json",
      `
        console.error("host transport timeout without receipt");
        workerExitCode = 1;
      `
    );
    assert.equal(noJson.run.status, 1, noJson.run.output);
    assert.equal(noJson.run.json.reason, "outcome-unknown");
    assert.equal(noJson.starts.length, 1);

    const residual = await runScenario(
      "residual",
      `
        const seat = usedSeat;
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_residual", taskId: "task_r", outcome: "failed", failedStage: "seat_unavailable", residualResources: [{ kind: "terminal", id: "term_r" }], startOptions: { launch: { requested: seat, effective: seat } } } }));
        workerExitCode = 1;
      `
    );
    assert.equal(residual.run.status, 1, residual.run.output);
    assert.equal(residual.run.json.reason, "failed-with-residual-resource");
    assert.equal(residual.starts.length, 1, "residual resources must stop fallback");
    assert.equal(residual.run.json.recovery.dispatchId, "ctx_residual");

    const liveTerminal = await runScenario(
      "live-terminal",
      `
        const seat = usedSeat;
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_live", taskId: "task_l", outcome: "failed", failedStage: "seat_unavailable", terminal: "term_live", effects: [{ kind: "terminal", role: "agent", action: "created", id: "term_live" }], startOptions: { launch: { requested: seat, effective: seat } } } }));
        workerExitCode = 1;
      `
    );
    assert.equal(liveTerminal.run.status, 1, liveTerminal.run.output);
    assert.equal(liveTerminal.run.json.reason, "failed-with-residual-resource");
    assert.equal(liveTerminal.starts.length, 1);

  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M5 verifier dispatch falls back only after explicit seat-unavailable with no resources, exhausts otherwise", async () => {
  const root = await makeProject("ds-m5-fallback", configAlpha());
  try {
    const spec = join(root, "spec.md");
    await writeFile(spec, "task\n");
    const receiptPath = await writeJson(
      join(root, "receipt.json"),
      normalizedReceipt(configAlpha().agents.executor, "ctx_fallback")
    );
    const binDir = await mkdtemp(join(tmpdir(), "ds-m5-fallback-bin-"));
    const logPath = join(root, "fallback.log");
    const counter = join(root, "counter.txt");
    const workerStart = `
      const fs2 = require("node:fs");
      const count = fs2.existsSync(process.env.ORCA_FAKE_COUNTER) ? Number(fs2.readFileSync(process.env.ORCA_FAKE_COUNTER, "utf8")) : 0;
      fs2.writeFileSync(process.env.ORCA_FAKE_COUNTER, String(count + 1));
      const seat = usedSeat;
      if (count === 0) {
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_first_fail", taskId: "task_f", outcome: "failed", failedStage: "seat_unavailable", residualResources: [], effects: [{ kind: "worktree", action: "reused", id: "wt" }], startOptions: { launch: { requested: seat, effective: seat } } } }));
        workerExitCode = 1;
      } else {
        console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_second_ok", taskId: "task_s", state: "ready", startOptions: { launch: { requested: seat, effective: seat }, runtime: { source: "admitted", model: seat.model, effort: seat.effort } } } }));
      }
    `;
    await writeFakeOrca(binDir, { agents: DEFAULT_AGENTS, workerStart });
    const env = fakeEnv(binDir, logPath, { ORCA_FAKE_COUNTER: counter });
    const run = runTool(
      [
        "dispatch",
        "--repo",
        root,
        "--role",
        "verifier",
        "--for-role",
        "executor",
        "--executor-receipt",
        receiptPath,
        "--worktree",
        "current",
        "--spec-file",
        spec,
        "--json",
      ],
      { env }
    );
    assert.equal(run.status, 0, run.output);
    assert.equal(run.json.status, "started");
    assert.equal(run.json.selected.model, "vendor/ver-alpha-two");
    assert.equal(run.json.attempts.length, 2);
    assert.equal(run.json.attempts[0].status, "failed-seat-unavailable");
    assert.equal(run.json.attempts[0].reason, "seat-unavailable");
    assert.equal(run.json.attempts[0].seat.model, "vendor/ver-alpha-one");
    assert.equal(run.json.attempts[1].status, "started");
    assert.equal(run.json.attempts[1].seat.model, "vendor/ver-alpha-two");
    const starts = readLog(logPath).filter(
      (call) => call[0] === "orchestration" && call[1] === "worker-start"
    );
    assert.equal(starts.length, 2);

    await writeFile(counter, "0");
    await writeFile(
      join(binDir, "orca"),
      fakeOrcaScript({
        agents: DEFAULT_AGENTS,
        workerStart: `
          const fs2 = require("node:fs");
          const count = fs2.existsSync(process.env.ORCA_FAKE_COUNTER) ? Number(fs2.readFileSync(process.env.ORCA_FAKE_COUNTER, "utf8")) : 0;
          fs2.writeFileSync(process.env.ORCA_FAKE_COUNTER, String(count + 1));
          const seat = usedSeat;
          console.log(JSON.stringify({ ok: true, result: { dispatchId: "ctx_fail_" + count, taskId: "task_fail", outcome: "failed", failedStage: "seat_unavailable", residualResources: [], startOptions: { launch: { requested: seat, effective: seat } } } }));
          workerExitCode = 1;
        `,
      })
    );
    await chmod(join(binDir, "orca"), 0o755);
    const logPath2 = join(root, "fallback-all.log");
    const exhausted = runTool(
      [
        "dispatch",
        "--repo",
        root,
        "--role",
        "verifier",
        "--for-role",
        "executor",
        "--executor-receipt",
        receiptPath,
        "--worktree",
        "current",
        "--spec-file",
        spec,
        "--json",
      ],
      { env: fakeEnv(binDir, logPath2, { ORCA_FAKE_COUNTER: counter }) }
    );
    assert.equal(exhausted.status, 1, exhausted.output);
    assert.equal(exhausted.json.status, "exhausted");
    assert.equal(exhausted.json.attempts.length, 2);
    assert.equal(exhausted.json.attempts[0].status, "failed-seat-unavailable");
    assert.equal(exhausted.json.attempts[1].status, "failed-seat-unavailable");
    assert.equal(exhausted.json.attempts[0].seat.model, "vendor/ver-alpha-one");
    assert.equal(exhausted.json.attempts[1].seat.model, "vendor/ver-alpha-two");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M5 isolated installed project E2E uses installed dispatch-seat tool with simulated host receipts", async () => {
  const root = await makeProject("ds-m5-installed", configAlpha());
  try {
    const install = runInstaller(root);
    assert.equal(install.status, 0, install.output);
    const installedTool = join(root, ".rope", "scripts", "dispatch-seat.mjs");
    assert.deepEqual(await readFile(installedTool), await readFile(TOOL));
    const binDir = await mkdtemp(join(tmpdir(), "ds-m5-installed-bin-"));
    const logPath = join(root, "installed.log");
    await writeFakeOrca(binDir, { agents: DEFAULT_AGENTS, workerStart: DEFAULT_WORKER_START });
    const spec = join(root, "task.md");
    await writeFile(spec, "installed e2e\n");
    const env = fakeEnv(binDir, logPath);
    const receipt = await writeJson(
      join(root, "exec-receipt.json"),
      normalizedReceipt(configAlpha().agents.executor, "ctx_installed_exec")
    );
    const run = spawnSync(
      process.execPath,
      [
        installedTool,
        "dispatch",
        "--repo",
        root,
        "--role",
        "verifier",
        "--for-role",
        "executor",
        "--executor-receipt",
        receipt,
        "--worktree",
        "current",
        "--spec-file",
        spec,
        "--json",
      ],
      { encoding: "utf8", env, cwd: root }
    );
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.status, "started");
    assert.equal(parsed.selected.model, "vendor/ver-alpha-one");
    assert.equal(parsed.attempts[0].receipt.seat.model, "vendor/ver-alpha-one");
    const starts = readLog(logPath).filter(
      (call) => call[0] === "orchestration" && call[1] === "worker-start"
    );
    assert.equal(starts.length, 1);
    const stateRecord = spawnSync(
      process.execPath,
      [
        installedTool,
        "record",
        "--repo",
        root,
        "--seat",
        "cb/vendor/ver-alpha-one",
        "--category",
        "timed",
        "--reason",
        "installed timed",
        "--diagnostics",
        "installed record",
        "--source-id",
        "installed-rec",
        "--recover-at",
        "2026-06-01T12:00:00Z",
        "--now",
        "2026-06-01T10:00:00Z",
        "--json",
      ],
      { encoding: "utf8", cwd: root }
    );
    assert.equal(stateRecord.status, 0, `${stateRecord.stdout}${stateRecord.stderr}`);
    const history = spawnSync(
      process.execPath,
      [installedTool, "history", "--repo", root, "--now", "2026-06-01T11:00:00Z", "--json"],
      { encoding: "utf8", cwd: root }
    );
    assert.equal(history.status, 0, `${history.stdout}${history.stderr}`);
    assert.equal(JSON.parse(history.stdout).events.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M6 dispatch rejects existing-window, reply, replay, and unknown args before any transport or capability query", async () => {
  const root = await makeProject("ds-m6-native", configAlpha());
  try {
    const spec = join(root, "spec.md");
    await writeFile(spec, "task\n");
    const binDir = await mkdtemp(join(tmpdir(), "ds-m6-bin-"));
    const logPath = join(root, "m6.log");
    await writeFakeOrca(binDir, { agents: DEFAULT_AGENTS, workerStart: DEFAULT_WORKER_START });
    const env = fakeEnv(binDir, logPath);
    const cases = [
      [["--terminal", "term_x"], "worker-start --terminal"],
      [["--retry-of", "ctx_old"], "worker-start --retry-of"],
      [["--retry-request", "req_old"], "worker-start --retry-request"],
      [["--for", "msg_1"], "worker-start --for"],
      [["--reply"], "reply --id"],
      [["--reply-to", "msg_2"], "reply --id"],
      [["--message-id", "msg_3"], "reply --id"],
      [["--existing-window", "win"], "worker-start --terminal"],
      [["--window", "win"], "worker-start --terminal"],
      [["--item", "3"], "worker-start --item"],
      [["--bogus", "value"], "orca orchestration"],
    ];
    for (const [extra, expectedHint] of cases) {
      const run = runTool(
        [
          "dispatch",
          "--repo",
          root,
          "--role",
          "executor",
          "--worktree",
          "current",
          "--spec-file",
          spec,
          ...extra,
          "--json",
        ],
        { env }
      );
      assert.equal(run.status, 1, `${extra[0]}: ${run.output}`);
      assert.equal(run.json.status, "blocked", extra[0]);
      assert.equal(run.json.reason, "unsupported-native-argument", extra[0]);
      assert.ok(
        run.json.error.includes(expectedHint),
        `${extra[0]} error should name ${expectedHint}: ${run.json.error}`
      );
      assert.match(run.json.error, /orca orchestration/);
    }
    assert.equal(existsSync(logPath), false, "dispatch must not invoke any transport for rejected args");
    const state = runTool(["history", "--repo", root, "--json"]);
    assert.equal(state.json.events.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M6 preview and history are read-only, do not invoke host transport or mutate state", async () => {
  const root = await makeProject("ds-m6-readonly", configAlpha());
  try {
    const binDir = await mkdtemp(join(tmpdir(), "ds-m6-ro-bin-"));
    const logPath = join(root, "ro.log");
    await writeFakeOrca(binDir, { agents: DEFAULT_AGENTS, workerStart: DEFAULT_WORKER_START });
    const env = fakeEnv(binDir, logPath);
    const receipt = await writeJson(
      join(root, "receipt.json"),
      normalizedReceipt(configAlpha().agents.executor, "ctx_readonly")
    );
    const preview = runTool(
      [
        "preview",
        "--repo",
        root,
        "--role",
        "verifier",
        "--for-role",
        "executor",
        "--executor-receipt",
        receipt,
        "--json",
      ],
      { env }
    );
    assert.equal(preview.status, 0, preview.output);
    assert.equal(preview.json.status, "selected");
    const history = runTool(["history", "--repo", root, "--json"], { env });
    assert.equal(history.status, 0, history.output);
    assert.equal(history.json.events.length, 0);
    assert.equal(existsSync(logPath), false);
    assert.equal(existsSync(join(root, ".rope", "dispatch-seat-state.json")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

