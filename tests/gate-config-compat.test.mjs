import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateConfig } from "../skills/rope-go/scripts/delivery-gate.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOOL = join(ROOT, "skills", "rope-go", "scripts", "dispatch-seat.mjs");
const GATE = join(ROOT, "skills", "rope-go", "scripts", "delivery-gate.mjs");
const INSTALLER = join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cliConfig() {
  return {
    check: "true",
    checkScripts: [],
    worktreeSetup: "host-managed",
    agents: {
      executor: { host: "pi", model: "vendor/reasoning", thinking: "high" },
      executorText: { host: "cb", model: "vendor/paid", thinking: "medium" },
      orchestrator: { host: "pi", model: "vendor/orch", thinking: "high" },
      verifier: [
        { host: "cb", model: "vendor/free", thinking: "medium", transport: "cli-array" },
        { host: "cb", model: "vendor/paid", thinking: "medium", transport: "cli-array" },
        { host: "mcode", model: "vendor/object-model", thinking: "medium", transport: "cli-object" },
        { host: "pi", model: "vendor/native-ver", thinking: "high" },
      ],
    },
    transports: {
      "cli-array": {
        kind: "one-shot-cli",
        command: "fake-array",
        args: [
          "-p",
          "--model",
          "{model}",
          "--effort",
          "{thinking}",
          "--output-format",
          "json",
          "--tools",
          "",
          "--spec-file",
          "{specFile}",
          "--worktree",
          "{worktree}",
          "--repo",
          "{repo}",
        ],
        timeoutMs: 5000,
        capability: {
          command: "fake-array-cap",
          args: ["--help"],
          contains: ["--model", "--effort", "{model}", "{thinking}"],
        },
        receipt: {
          format: "json",
          effectiveSeat: { model: "providerData.requestModelId" },
          resultSelector: { type: "result" },
          successSelector: { subtype: "success", is_error: false },
          failureSelector: { is_error: true },
          sessionIdPath: "session_id",
          resultPath: "result",
        },
      },
      "cli-object": {
        kind: "one-shot-cli",
        command: "fake-object",
        args: [
          "exec",
          "--output-format",
          "json",
          "--model",
          "{model}",
          "--effort",
          "{thinking}",
          "--cwd",
          "{worktree}",
          "--repo",
          "{repo}",
          "{spec}",
        ],
        timeoutMs: 5000,
        capability: {
          command: "fake-object-cap",
          args: ["exec", "--help"],
          contains: ["--model", "--effort"],
        },
        receipt: {
          format: "json",
          effectiveSeat: {
            model: { join: ["model.providerId", "model.modelId"], separator: "/" },
          },
          resultSelector: { type: "exec.result" },
          successSelector: { status: "succeeded" },
          failureSelector: { status: "failed" },
          sessionIdPath: "sessionId",
          resultPath: "output",
        },
      },
    },
    heterogeneity: {
      families: {
        hy: [
          { host: "cb", model: "vendor/free" },
          { host: "cb", model: "vendor/paid" },
        ],
        minimax: [{ host: "mcode", model: "vendor/object-model" }],
      },
      pairs: [
        {
          a: { host: "pi", model: "vendor/reasoning" },
          b: { host: "cb", model: "vendor/free" },
        },
        {
          a: { host: "pi", model: "vendor/reasoning" },
          b: { host: "cb", model: "vendor/paid" },
        },
        {
          a: { host: "pi", model: "vendor/reasoning" },
          b: { host: "mcode", model: "vendor/object-model" },
        },
        {
          a: { host: "pi", model: "vendor/reasoning" },
          b: { host: "pi", model: "vendor/native-ver" },
        },
        {
          a: { host: "cb", model: "vendor/paid" },
          b: { host: "pi", model: "vendor/native-ver" },
        },
      ],
    },
    dispatch: {
      command: "orca orchestration worker-start --environment local",
      agent: "pi",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "none",
      resumeCommand: "none",
    },
  };
}

function writeConfig(root, config) {
  return writeFile(join(root, ".rope", "config.json"), JSON.stringify(config, null, 2));
}

function git(cwd, args) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

test("one-shot transport config validates, preserves transports on full validation, and rejects invalid shapes with named paths", async () => {
  const valid = cliConfig();
  const roleKit = validateConfig(valid, { roleKitOnly: true });
  assert.equal(roleKit.ok, true, roleKit.error);
  assert.deepEqual(roleKit.config.transports, valid.transports);
  const full = validateConfig(valid);
  assert.equal(full.ok, true, full.error);
  assert.deepEqual(full.config.transports, valid.transports);
  assert.equal(full.config.agents.verifier[0].transport, "cli-array");

  const legacy = clone(valid);
  delete legacy.transports;
  for (const role of ["executor", "executorText", "orchestrator"]) {
    delete legacy.agents[role].transport;
  }
  for (const seat of legacy.agents.verifier) delete seat.transport;
  assert.equal(validateConfig(legacy, { roleKitOnly: true }).ok, true);
  assert.equal(validateConfig(legacy).ok, true);

  const example = JSON.parse(await readFile(join(ROOT, ".rope", "config.example.json"), "utf8"));
  assert.equal(validateConfig(example).ok, true);

  const experiment = JSON.parse(
    await readFile(join(ROOT, "experiments", "orca-dispatch-seats", "config-cli-instance.json"), "utf8")
  );
  assert.equal(validateConfig(experiment).ok, true);

  const invalidCases = [
    {
      label: "unknown seat transport reference",
      mutate: (cfg) => {
        cfg.agents.verifier[0].transport = "missing-transport";
      },
      pattern: /config\.agents\.verifier\[0\]\.transport references unknown transport "missing-transport"/,
    },
    {
      label: "unknown kind",
      mutate: (cfg) => {
        cfg.transports["cli-array"].kind = "daemon";
      },
      pattern: /config\.transports\.cli-array\.kind must be "one-shot-cli"/,
    },
    {
      label: "missing capability",
      mutate: (cfg) => {
        delete cfg.transports["cli-array"].capability;
      },
      pattern: /config\.transports\.cli-array\.capability is required/,
    },
    {
      label: "missing capability contains",
      mutate: (cfg) => {
        cfg.transports["cli-array"].capability.contains = [];
      },
      pattern: /config\.transports\.cli-array\.capability\.contains must be a non-empty array/,
    },
    {
      label: "spec placeholder in capability contains",
      mutate: (cfg) => {
        cfg.transports["cli-array"].capability.contains.push("{spec}");
      },
      pattern: /config\.transports\.cli-array\.capability\.contains\[.*\] contains unsupported placeholder \{spec\}/,
    },
    {
      label: "missing receipt",
      mutate: (cfg) => {
        delete cfg.transports["cli-array"].receipt;
      },
      pattern: /config\.transports\.cli-array\.receipt is required/,
    },
    {
      label: "missing effectiveSeat model",
      mutate: (cfg) => {
        cfg.transports["cli-array"].receipt.effectiveSeat = { host: "providerData.host" };
      },
      pattern: /config\.transports\.cli-array\.receipt\.effectiveSeat\.model is required/,
    },
    {
      label: "bad selector structure",
      mutate: (cfg) => {
        cfg.transports["cli-array"].receipt.resultSelector = { type: { nested: true } };
      },
      pattern: /config\.transports\.cli-array\.receipt\.resultSelector\.type must be a scalar value/,
    },
    {
      label: "empty success selector",
      mutate: (cfg) => {
        cfg.transports["cli-array"].receipt.successSelector = {};
      },
      pattern: /config\.transports\.cli-array\.receipt\.successSelector must be a non-empty object/,
    },
    {
      label: "bad effectiveSeat join",
      mutate: (cfg) => {
        cfg.transports["cli-object"].receipt.effectiveSeat.model = { join: [], separator: "/" };
      },
      pattern: /config\.transports\.cli-object\.receipt\.effectiveSeat\.model\.join must be a non-empty array/,
    },
    {
      label: "unsupported arg placeholder",
      mutate: (cfg) => {
        cfg.transports["cli-array"].args.push("{bogus}");
      },
      pattern: /config\.transports\.cli-array\.args\[.*\] contains unsupported placeholder \{bogus\}/,
    },
    {
      label: "missing model placeholder",
      mutate: (cfg) => {
        cfg.transports["cli-array"].args = ["--effort", "{thinking}", "{specFile}"];
      },
      pattern: /config\.transports\.cli-array\.args must include the \{model\} placeholder/,
    },
    {
      label: "missing thinking placeholder",
      mutate: (cfg) => {
        cfg.transports["cli-array"].args = ["--model", "{model}", "{specFile}"];
      },
      pattern: /config\.transports\.cli-array\.args must include the \{thinking\} placeholder/,
    },
    {
      label: "missing spec placeholder",
      mutate: (cfg) => {
        cfg.transports["cli-array"].args = ["--model", "{model}", "--effort", "{thinking}"];
      },
      pattern: /config\.transports\.cli-array\.args must include \{spec\} or \{specFile\}/,
    },
    {
      label: "invalid timeout",
      mutate: (cfg) => {
        cfg.transports["cli-array"].timeoutMs = 999;
      },
      pattern: /config\.transports\.cli-array\.timeoutMs must be an integer between 1000 and 1800000/,
    },
  ];

  for (const item of invalidCases) {
    const cfg = cliConfig();
    item.mutate(cfg);
    const roleKitResult = validateConfig(cfg, { roleKitOnly: true });
    assert.equal(roleKitResult.ok, false, item.label);
    assert.match(roleKitResult.error, item.pattern, item.label);
    const fullResult = validateConfig(cfg);
    assert.equal(fullResult.ok, false, item.label);
    assert.match(fullResult.error, item.pattern, item.label);

    const root = await mkdtemp(join(tmpdir(), "cli-config-invalid-"));
    try {
      await mkdir(join(root, ".rope"), { recursive: true });
      await writeConfig(root, cfg);
      const installer = spawnSync(process.execPath, [INSTALLER, "--target", root], {
        encoding: "utf8",
      });
      assert.equal(installer.status, 1, item.label);
      assert.match(`${installer.stdout}${installer.stderr}`, item.pattern, item.label);
      assert.equal(existsSync(join(root, ".rope", "scripts", "dispatch-seat.mjs")), false);
      const gate = spawnSync(process.execPath, [GATE, "dry-run", "--repo", root], {
        encoding: "utf8",
      });
      assert.equal(gate.status, 1, item.label);
      assert.match(`${gate.stdout}${gate.stderr}`, item.pattern, item.label);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

function runInstaller(root) {
  return spawnSync(process.execPath, [INSTALLER, "--target", root], { encoding: "utf8" });
}

test("legacy heterogeneity config validation remains accepted by installer and delivery gate", async () => {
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
        cfg.heterogeneity.families.minimax[0].host = "  ";
      },
      pattern: /config\.heterogeneity\.families\.minimax\[0\]\.host must be a non-empty string/,
    },
    {
      label: "seat in two families",
      mutate: (cfg) => {
        cfg.heterogeneity.families.minimax.push({ host: "cb", model: "vendor/free" });
      },
      pattern: /config\.heterogeneity\.families\.minimax\[1\] conflicts with config\.heterogeneity\.families\.hy/,
    },
    {
      label: "pair same identity",
      mutate: (cfg) => {
        cfg.heterogeneity.pairs = [
          { a: { host: "mcode", model: "vendor/object-model" }, b: { host: "mcode", model: "vendor/object-model" } },
        ];
      },
      pattern: /config\.heterogeneity\.pairs\[0\] must pair two different seat identities/,
    },
    {
      label: "pair conflicts with family",
      mutate: (cfg) => {
        cfg.heterogeneity.pairs = [
          { a: { host: "cb", model: "vendor/free" }, b: { host: "cb", model: "vendor/paid" } },
        ];
      },
      pattern: /config\.heterogeneity\.pairs\[0\] conflicts with config\.heterogeneity\.families\.hy/,
    },
  ];
  for (const item of invalidConfigs) {
    const root = await mkdtemp(join(tmpdir(), "gate-compat-invalid-"));
    try {
      const cfg = cliConfig();
      item.mutate(cfg);
      await mkdir(join(root, ".rope"), { recursive: true });
      await writeConfig(root, cfg);
      const installer = runInstaller(root);
      assert.equal(installer.status, 1, `${item.label}: ${installer.stdout ?? ""}${installer.stderr ?? ""}`);
      assert.match(`${installer.stdout ?? ""}${installer.stderr ?? ""}`, /初始化未完成/);
      assert.match(`${installer.stdout ?? ""}${installer.stderr ?? ""}`, item.pattern, item.label);
      assert.equal(existsSync(join(root, ".rope", "scripts", "dispatch-seat.mjs")), false);
      assert.equal(existsSync(join(root, ".rope", "roles", "executor.md")), false);
      const gate = spawnSync(process.execPath, [GATE, "dry-run", "--repo", root], { encoding: "utf8" });
      assert.equal(gate.status, 1, item.label);
      assert.match(`${gate.stdout ?? ""}${gate.stderr ?? ""}`, item.pattern, item.label);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  const legacyRoot = await mkdtemp(join(tmpdir(), "gate-compat-legacy-"));
  try {
    const cfg = cliConfig();
    delete cfg.heterogeneity;
    await mkdir(join(legacyRoot, ".rope"), { recursive: true });
    await writeConfig(legacyRoot, cfg);
    const installer = runInstaller(legacyRoot);
    assert.equal(installer.status, 0, `${installer.stdout ?? ""}${installer.stderr ?? ""}`);
    assert.match(installer.stdout, /初始化完成/);
  } finally {
    await rm(legacyRoot, { recursive: true, force: true });
  }
});
