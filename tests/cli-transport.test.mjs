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

function arrayStdout({
  requestModelId = "vendor/free",
  sessionId = "{{nonce}}",
  result = "OK",
  subtype = "success",
  isError = false,
  records = null,
  resultExtra = {},
} = {}) {
  const list = records ?? [
    { type: "message", role: "user", providerData: {} },
    { type: "reasoning", providerData: { requestModelId, model: "vendor/base" } },
    { type: "message", role: "assistant", providerData: { requestModelId, model: "vendor/base" } },
  ];
  return JSON.stringify([
    ...list,
    {
      type: "result",
      subtype,
      is_error: isError,
      result,
      session_id: sessionId,
      ...resultExtra,
    },
  ]);
}

function objectStdout({
  providerId = "vendor",
  modelId = "object-model",
  sessionId = "{{nonce}}",
  output = "OK",
  status = "succeeded",
  extra = {},
} = {}) {
  return JSON.stringify({
    type: "exec.result",
    status,
    output,
    sessionId,
    model: { providerId, modelId },
    ...extra,
  });
}

function fakeBinScript(name, behavior) {
  return `#!${process.execPath}
"use strict";
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (process.env.FAKE_CLI_LOG) {
  fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({
    bin: ${JSON.stringify(name)},
    argv,
    cwd: process.cwd(),
    pid: process.pid,
    ppid: process.ppid,
  }) + "\\n");
}
const behavior = ${JSON.stringify(behavior)};
let picked = behavior;
if (Array.isArray(behavior.routes)) {
  picked = behavior.routes.find((route) => argv.join(" ").includes(route.match)) ?? behavior;
}
const replace = (value) =>
  String(value ?? "")
    .replace(/\\{\\{pid\\}\\}/g, String(process.pid))
    .replace(/\\{\\{cwd\\}\\}/g, process.cwd())
    .replace(/\\{\\{args\\}\\}/g, JSON.stringify(argv))
    .replace(/\\{\\{nonce\\}\\}/g, process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2));
if (picked.killSignal) process.kill(process.pid, picked.killSignal);
if (picked.sleepMs) {
  const end = Date.now() + picked.sleepMs;
  while (Date.now() < end) {}
}
if (picked.stdout !== undefined) process.stdout.write(replace(picked.stdout));
if (picked.stderr !== undefined) process.stderr.write(replace(picked.stderr));
if (picked.signalAfterOutput) process.kill(process.pid, picked.signalAfterOutput);
process.exit(picked.exitCode ?? 0);
`;
}

async function writeFakeBin(binDir, name, behavior) {
  await mkdir(binDir, { recursive: true });
  const file = join(binDir, name);
  await writeFile(file, fakeBinScript(name, behavior));
  await chmod(file, 0o755);
  return file;
}

async function writeDefaultCaps(binDir) {
  await writeFakeBin(binDir, "fake-array-cap", {
    stdout: "--model --effort vendor/free vendor/paid vendor/object-model medium\n",
  });
  await writeFakeBin(binDir, "fake-object-cap", {
    stdout: "exec --model --effort --output-format\n",
  });
}

async function setupProject(prefix, config = cliConfig()) {
  const root = await mkdtemp(join(tmpdir(), `${prefix}-`));
  spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8" });
  await mkdir(join(root, ".rope"), { recursive: true });
  await writeFile(join(root, ".rope", "config.json"), JSON.stringify(config, null, 2));
  const worktreeDir = join(root, "worktree");
  await mkdir(worktreeDir, { recursive: true });
  const specFile = join(root, "spec.md");
  await writeFile(specFile, "Reply with exactly OK.\n");
  const binDir = await mkdtemp(join(tmpdir(), `${prefix}-bin-`));
  const logPath = join(root, "cli.log");
  const env = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH}`,
    FAKE_CLI_LOG: logPath,
  };
  return {
    root,
    worktreeDir,
    specFile,
    binDir,
    logPath,
    env,
    async cleanup() {
      await rm(root, { recursive: true, force: true });
      await rm(binDir, { recursive: true, force: true });
    },
  };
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

async function readLog(logPath) {
  if (!existsSync(logPath)) return [];
  const text = await readFile(logPath, "utf8");
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function writeJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(value, null, 2));
  return filePath;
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

test("init docs, templates, and config example document transports without baked provider, model, or local path defaults", async () => {
  const files = [
    "skills/rope-init/SKILL.md",
    "skills/rope-init/references/templates.md",
    "skills/rope-init/references/role-kit-config.md",
    ".rope/config.example.json",
  ];
  const bodies = await Promise.all(files.map((file) => readFile(join(ROOT, file), "utf8")));
  for (const [index, body] of bodies.entries()) {
    assert.match(body, /transports/, files[index]);
    assert.match(body, /one-shot-cli/, files[index]);
    assert.match(body, /effectiveSeat/, files[index]);
    assert.match(body, /capability/, files[index]);
    assert.doesNotMatch(
      body,
      /\bcodebuddy\b|\bmcode\b|\bhy4\.1|\bMiniMax\b|\/Users\//i,
      `${files[index]} must not bake provider/model/path defaults`
    );
  }
  const reference = bodies[2];
  for (const token of [
    "{host}",
    "{model}",
    "{thinking}",
    "{spec}",
    "{specFile}",
    "{worktree}",
    "{repo}",
    "seatUnavailableSelector",
    "transport-unsupported-for-role",
    "fresh independent",
    "outcome-unknown",
    "seat-unverified",
    "seat-mismatch",
  ]) {
    assert.ok(reference.includes(token), `role-kit-config must document ${token}`);
  }
  const example = JSON.parse(bodies[3]);
  assert.equal(example.transports["<transport-name>"].kind, "one-shot-cli");
  assert.equal(example.agents.verifier[0].transport, "<transport-name>");
});

test("one-shot capability probe blocks missing command, non-zero exit, missing token, and boundary substring matches before launch", async () => {
  // Missing command.
  {
    const config = cliConfig();
    config.transports["cli-array"].capability.command = "definitely-missing-one-shot-cli";
    const fixture = await setupProject("cli-cap-missing", config);
    try {
      await writeFakeBin(fixture.binDir, "fake-array", {
        stdout: arrayStdout({ requestModelId: "vendor/free" }),
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          await writeJson(join(fixture.root, "exec.json"), {
            seat: config.agents.executor,
            source: "host-receipt",
            sourceId: "ctx_exec",
          }),
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, run.output);
      assert.equal(run.json.status, "blocked");
      assert.equal(run.json.reason, "capability-evidence-missing");
      assert.equal(run.json.attempts[0].capability.source, "transport capability probe");
      const log = await readLog(fixture.logPath);
      assert.equal(log.filter((entry) => entry.bin === "fake-array").length, 0);
    } finally {
      await fixture.cleanup();
    }
  }

  // Non-zero capability exit.
  {
    const fixture = await setupProject("cli-cap-exit");
    try {
      await writeFakeBin(fixture.binDir, "fake-array-cap", {
        stderr: "help failed\n",
        exitCode: 2,
      });
      await writeFakeBin(fixture.binDir, "fake-array", {
        stdout: arrayStdout({ requestModelId: "vendor/free" }),
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          await writeJson(join(fixture.root, "exec.json"), {
            seat: cliConfig().agents.executor,
            source: "host-receipt",
            sourceId: "ctx_exec",
          }),
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, run.output);
      assert.equal(run.json.status, "blocked");
      assert.equal(run.json.reason, "capability-evidence-missing");
      const log = await readLog(fixture.logPath);
      assert.equal(log.filter((entry) => entry.bin === "fake-array").length, 0);
    } finally {
      await fixture.cleanup();
    }
  }

  // Missing token blocks.
  {
    const fixture = await setupProject("cli-cap-token");
    try {
      await writeFakeBin(fixture.binDir, "fake-array-cap", {
        stdout: "--model --effort medium\n",
      });
      await writeFakeBin(fixture.binDir, "fake-array", {
        stdout: arrayStdout({ requestModelId: "vendor/free" }),
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          await writeJson(join(fixture.root, "exec.json"), {
            seat: cliConfig().agents.executor,
            source: "host-receipt",
            sourceId: "ctx_exec",
          }),
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, run.output);
      assert.equal(run.json.status, "blocked");
      assert.equal(run.json.reason, "capability-evidence-missing");
      const log = await readLog(fixture.logPath);
      assert.equal(log.filter((entry) => entry.bin === "fake-array").length, 0);
    } finally {
      await fixture.cleanup();
    }
  }

  // Separator boundary: hy4.1-flash must not match hy4.1-flash-paid.
  {
    const config = cliConfig();
    config.agents.verifier = [
      { host: "cb", model: "hy4.1-flash", thinking: "medium", transport: "cli-array" },
    ];
    config.heterogeneity = {
      families: {},
      pairs: [
        {
          a: { host: "pi", model: "vendor/reasoning" },
          b: { host: "cb", model: "hy4.1-flash" },
        },
      ],
    };
    config.transports["cli-array"].capability.contains = ["{model}"];
    const fixture = await setupProject("cli-cap-boundary", config);
    try {
      await writeFakeBin(fixture.binDir, "fake-array-cap", {
        stdout: "hy4.1-flash-paid\n",
      });
      await writeFakeBin(fixture.binDir, "fake-array", {
        stdout: arrayStdout({ requestModelId: "hy4.1-flash" }),
      });
      const evidencePath = await writeJson(join(fixture.root, "exec.json"), {
        seat: config.agents.executor,
        source: "host-receipt",
        sourceId: "ctx_exec",
      });
      const args = [
        "dispatch",
        "--repo",
        fixture.root,
        "--role",
        "verifier",
        "--for-role",
        "executor",
        "--executor-receipt",
        evidencePath,
        "--worktree",
        `path:${fixture.worktreeDir}`,
        "--spec-file",
        fixture.specFile,
        "--json",
      ];
      const blocked = runTool(args, { env: fixture.env });
      assert.equal(blocked.status, 1, blocked.output);
      assert.equal(blocked.json.status, "blocked");
      assert.equal(blocked.json.reason, "capability-evidence-missing");
      assert.equal(blocked.json.attempts[0].capability.missingTokens[0], "hy4.1-flash");
      assert.equal((await readLog(fixture.logPath)).filter((entry) => entry.bin === "fake-array").length, 0);

      await writeFakeBin(fixture.binDir, "fake-array-cap", {
        stdout: "hy4.1-flash medium\n",
      });
      const completed = runTool(args, { env: fixture.env });
      assert.equal(completed.status, 0, completed.output);
      assert.equal(completed.json.status, "completed");
      assert.equal(completed.json.effective.model, "hy4.1-flash");
    } finally {
      await fixture.cleanup();
    }
  }
});

test("one-shot array receipt completes with evidence aggregation, expanded args, resolved cwd, and empty arg elements", async () => {
  const config = cliConfig();
  const fixture = await setupProject("cli-array-ok", config);
  try {
    await writeDefaultCaps(fixture.binDir);
    const start = Date.now();
    await writeFakeBin(fixture.binDir, "fake-array", {
      stdout: arrayStdout({
        requestModelId: "vendor/free",
        sessionId: "{{nonce}}",
        result: "OK",
        records: [
          {
            type: "message",
            role: "user",
            providerData: { requestModelId: "vendor/free", host: "cb", effort: "medium" },
          },
          {
            type: "reasoning",
            providerData: { requestModelId: "vendor/free", model: "vendor/base" },
          },
        ],
      }),
    });
    const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
      seat: config.agents.executor,
      source: "host-receipt",
      sourceId: "ctx_exec_array",
    });
    const run = runTool(
      [
        "dispatch",
        "--repo",
        fixture.root,
        "--role",
        "verifier",
        "--for-role",
        "executor",
        "--executor-receipt",
        execReceipt,
        "--worktree",
        `path:${fixture.worktreeDir}`,
        "--spec-file",
        fixture.specFile,
        "--json",
      ],
      { env: fixture.env }
    );
    assert.equal(run.status, 0, run.output);
    assert.equal(run.json.ok, true);
    assert.equal(run.json.status, "completed");
    assert.equal(run.json.reason, "completed");
    assert.equal(run.json.selected.model, "vendor/free");
    assert.equal(run.json.receipt.kind, "one-shot-cli");
    assert.equal(run.json.receipt.transport, "cli-array");
    assert.deepEqual(run.json.receipt.requested, {
      host: "cb",
      model: "vendor/free",
      thinking: "medium",
      transport: "cli-array",
    });
    assert.deepEqual(run.json.receipt.effective, { model: "vendor/free" });
    assert.equal(run.json.receipt.evidence.model.path, "providerData.requestModelId");
    assert.equal(run.json.receipt.evidence.model.observed, "vendor/free");
    assert.equal(run.json.receipt.result, "OK");
    assert.match(run.json.receipt.sessionId, /^\d+-/);
    assert.equal(run.json.receipt.process.args.includes(""), true);
    assert.equal(run.json.attempts[0].status, "completed");
    assert.equal(run.json.attempts[0].receipt.sessionId, run.json.receipt.sessionId);
    assert.equal(run.json.attempts[0].evidence.model.observed, "vendor/free");

    const log = await readLog(fixture.logPath);
    const capEntry = log.find((entry) => entry.bin === "fake-array-cap");
    const launchEntry = log.find((entry) => entry.bin === "fake-array");
    assert.ok(capEntry && launchEntry);
    assert.equal(realpathSync(launchEntry.cwd), realpathSync(fixture.worktreeDir));
    const expectedArgs = [
      "-p",
      "--model",
      "vendor/free",
      "--effort",
      "medium",
      "--output-format",
      "json",
      "--tools",
      "",
      "--spec-file",
      fixture.specFile,
      "--worktree",
      fixture.worktreeDir,
      "--repo",
      fixture.root,
    ];
    assert.deepEqual(launchEntry.argv, expectedArgs);
    assert.deepEqual(run.json.args, expectedArgs);
    assert.equal(realpathSync(run.json.cwd), realpathSync(fixture.worktreeDir));
    assert.ok(launchEntry.pid > 0);
    assert.equal(launchEntry.pid !== launchEntry.ppid, true);
    assert.ok(run.json.receipt.process.pid > 0);
    assert.equal(run.json.receipt.capability.matchedTokens.includes("vendor/free"), true);
    assert.equal(run.json.receipt.capability.matchedTokens.includes("medium"), true);
    assert.equal(existsSync(join(fixture.root, ".rope", "dispatch-seat-state.json")), false);
    assert.equal(start > 0, true);
  } finally {
    await fixture.cleanup();
  }
});

test("one-shot configured host/thinking evidence is included only when observed and matching", async () => {
  const config = cliConfig();
  config.transports["cli-array"].receipt.effectiveSeat = {
    model: "providerData.requestModelId",
    host: "providerData.host",
    thinking: "providerData.effort",
  };
  const fixture = await setupProject("cli-seat-fields", config);
  try {
    await writeDefaultCaps(fixture.binDir);
    const stdout = JSON.stringify([
      {
        type: "reasoning",
        providerData: { requestModelId: "vendor/free", host: "cb", effort: "medium" },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "OK",
        session_id: "session-fields",
      },
    ]);
    await writeFakeBin(fixture.binDir, "fake-array", { stdout });
    const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
      seat: config.agents.executor,
      source: "host-receipt",
      sourceId: "ctx_exec",
    });
    const run = runTool(
      [
        "dispatch",
        "--repo",
        fixture.root,
        "--role",
        "verifier",
        "--for-role",
        "executor",
        "--executor-receipt",
        execReceipt,
        "--worktree",
        `path:${fixture.worktreeDir}`,
        "--spec-file",
        fixture.specFile,
        "--json",
      ],
      { env: fixture.env }
    );
    assert.equal(run.status, 0, run.output);
    assert.deepEqual(run.json.receipt.effective, {
      model: "vendor/free",
      host: "cb",
      thinking: "medium",
    });
    assert.equal(Object.hasOwn(run.json.receipt.evidence, "host"), true);
    assert.equal(Object.hasOwn(run.json.receipt.evidence, "thinking"), true);
  } finally {
    await fixture.cleanup();
  }
});

test("object receipt and text-executor preview skip same-family and same-identity candidates, expand {spec}, and select join-path model", async () => {
  const config = cliConfig();
  const fixture = await setupProject("cli-object-text", config);
  try {
    await writeDefaultCaps(fixture.binDir);
    await writeFakeBin(fixture.binDir, "fake-object", {
      stdout: objectStdout({
        providerId: "vendor",
        modelId: "object-model",
        sessionId: "{{nonce}}",
        output: "OK",
      }),
    });
    const execReceipt = await writeJson(join(fixture.root, "text-exec.json"), {
      seat: config.agents.executorText,
      source: "host-receipt",
      sourceId: "codebuddy-session-text",
      sourceType: "cli-one-shot-receipt",
    });
    const preview = runTool(
      [
        "preview",
        "--repo",
        fixture.root,
        "--role",
        "verifier",
        "--for-role",
        "executorText",
        "--executor-receipt",
        execReceipt,
        "--now",
        "2026-12-30T10:00:00+08:00",
        "--json",
      ],
      { env: fixture.env }
    );
    assert.equal(preview.status, 0, preview.output);
    assert.equal(preview.json.status, "selected");
    assert.equal(preview.json.candidates[0].reason, "same-family");
    assert.equal(preview.json.candidates[1].reason, "same-family");
    assert.equal(preview.json.candidates[1].details.source, "same-identity");
    assert.equal(preview.json.selected.model, "vendor/object-model");
    assert.equal(preview.json.selected.transport, "cli-object");
    assert.equal(preview.json.candidates[0].seat.transport, "cli-array");
    assert.equal(existsSync(fixture.logPath), false, "preview must not invoke capabilities or transports");

    const dispatch = runTool(
      [
        "dispatch",
        "--repo",
        fixture.root,
        "--role",
        "verifier",
        "--for-role",
        "executorText",
        "--executor-receipt",
        execReceipt,
        "--worktree",
        `path:${fixture.worktreeDir}`,
        "--spec-file",
        fixture.specFile,
        "--json",
      ],
      { env: fixture.env }
    );
    assert.equal(dispatch.status, 0, dispatch.output);
    assert.equal(dispatch.json.status, "completed");
    assert.equal(dispatch.json.selected.host, "mcode");
    assert.equal(dispatch.json.receipt.effective.model, "vendor/object-model");
    assert.equal(dispatch.json.receipt.evidence.model.path.join[0], "model.providerId");
    assert.equal(dispatch.json.receipt.evidence.model.path.separator, "/");
    assert.equal(dispatch.json.receipt.result, "OK");
    assert.match(dispatch.json.receipt.sessionId, /^\d+-/);
    const log = await readLog(fixture.logPath);
    const launch = log.find((entry) => entry.bin === "fake-object");
    assert.ok(launch);
    assert.equal(realpathSync(launch.cwd), realpathSync(fixture.worktreeDir));
    assert.equal(launch.argv[launch.argv.length - 1], "Reply with exactly OK.\n");
    assert.equal(launch.argv.includes(fixture.worktreeDir), true);
    assert.equal(launch.argv.includes(fixture.root), true);
    assert.equal(log.filter((entry) => entry.bin === "fake-array-cap").length, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("effectiveSeat evidence gaps, contradictions, and mismatches stop as seat-unverified or seat-mismatch without trying later candidates", async () => {
  const cases = [
    {
      label: "missing evidence",
      config: () => cliConfig(),
      stdout: arrayStdout({
        records: [{ type: "reasoning", providerData: { model: "vendor/base" } }],
      }),
      expectedReason: "seat-unverified",
    },
    {
      label: "contradictory evidence",
      config: () => cliConfig(),
      stdout: arrayStdout({
        records: [
          { type: "reasoning", providerData: { requestModelId: "vendor/free" } },
          { type: "message", role: "assistant", providerData: { requestModelId: "vendor/paid" } },
        ],
      }),
      expectedReason: "seat-unverified",
    },
    {
      label: "mismatched model",
      config: () => cliConfig(),
      stdout: arrayStdout({ requestModelId: "vendor/other" }),
      expectedReason: "seat-mismatch",
    },
    {
      label: "configured host missing",
      config: () => {
        const cfg = cliConfig();
        cfg.transports["cli-array"].receipt.effectiveSeat = {
          model: "providerData.requestModelId",
          host: "providerData.host",
        };
        return cfg;
      },
      stdout: arrayStdout({ requestModelId: "vendor/free" }),
      expectedReason: "seat-unverified",
    },
  ];
  for (const item of cases) {
    const config = item.config();
    const fixture = await setupProject(`cli-seat-${item.expectedReason}`, config);
    try {
      await writeDefaultCaps(fixture.binDir);
      await writeFakeBin(fixture.binDir, "fake-array", { stdout: item.stdout });
      await writeFakeBin(fixture.binDir, "fake-object", {
        stdout: objectStdout({ providerId: "vendor", modelId: "object-model" }),
      });
      const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
        seat: config.agents.executor,
        source: "host-receipt",
        sourceId: "ctx_exec",
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          execReceipt,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, `${item.label}: ${run.output}`);
      assert.equal(run.json.status, "stopped", item.label);
      assert.equal(run.json.reason, item.expectedReason, item.label);
      assert.equal(run.json.attempts.length, 1, item.label);
      assert.equal(run.json.recovery.transport, "cli-array");
      assert.equal(run.json.recovery.command, "fake-array");
      assert.equal(typeof run.json.recovery.exitStatus, "number");
      assert.equal(typeof run.json.recovery.stderrTail, "string");
      const log = await readLog(fixture.logPath);
      assert.equal(log.filter((entry) => entry.bin === "fake-object-cap").length, 0, item.label);
      assert.equal(log.filter((entry) => entry.bin === "fake-object").length, 0, item.label);
      assert.equal(existsSync(join(fixture.root, ".rope", "dispatch-seat-state.json")), false);
      const history = runTool(["history", "--repo", fixture.root, "--json"], { env: fixture.env });
      assert.equal(history.json.events.length, 0);
    } finally {
      await fixture.cleanup();
    }
  }
});

test("one-shot outcome-unknown cases stop without fallback, write no state, and emit recovery identifiers", async () => {
  const cases = [
    {
      label: "empty stdout with exit 0 and 429 stderr text",
      behavior: { stdout: "", stderr: "429 rate limited resets later (non-structured)", exitCode: 0 },
      assertExtra: (result) => {
        assert.match(result.recovery.stderrTail, /429 rate limited/);
        assert.equal(result.recovery.exitStatus, 0);
        assert.equal(result.attempts[0].transport, "cli-array");
      },
    },
    {
      label: "invalid JSON stdout",
      behavior: { stdout: "not json at all", exitCode: 0 },
      assertExtra: () => {},
    },
    {
      label: "non-zero exit with success record",
      behavior: {
        stdout: arrayStdout({ requestModelId: "vendor/free" }),
        exitCode: 3,
      },
      assertExtra: (result) => assert.equal(result.recovery.exitStatus, 3),
    },
    {
      label: "multiple result records",
      behavior: {
        stdout: JSON.stringify([
          { type: "result", subtype: "success", is_error: false, result: "OK", session_id: "s1" },
          { type: "result", subtype: "success", is_error: false, result: "OK", session_id: "s2" },
          { type: "reasoning", providerData: { requestModelId: "vendor/free" } },
        ]),
      },
      assertExtra: () => {},
    },
    {
      label: "record matches both success and failure selectors",
      behavior: {
        stdout: JSON.stringify([
          {
            type: "result",
            subtype: "success",
            is_error: false,
            result: "OK",
            session_id: "s-both",
            failure: true,
          },
          { type: "reasoning", providerData: { requestModelId: "vendor/free" } },
        ]),
      },
      configMutate: (cfg) => {
        cfg.transports["cli-array"].receipt.failureSelector = { failure: true };
      },
      assertExtra: () => {},
    },
    {
      label: "no record matches resultSelector",
      behavior: {
        stdout: JSON.stringify([{ type: "other", providerData: { requestModelId: "vendor/free" } }]),
      },
      assertExtra: () => {},
    },
    {
      label: "signal termination",
      behavior: { killSignal: "SIGKILL" },
      assertExtra: (result) => assert.equal(result.recovery.signal, "SIGKILL"),
    },
    {
      label: "timeout",
      behavior: {
        stdout: arrayStdout({ requestModelId: "vendor/free" }),
        sleepMs: 1500,
      },
      configMutate: (cfg) => {
        cfg.transports["cli-array"].timeoutMs = 1000;
      },
      assertExtra: (result) => assert.equal(result.recovery.timedOut, true),
    },
  ];

  for (const item of cases) {
    const config = cliConfig();
    if (item.configMutate) item.configMutate(config);
    const fixture = await setupProject("cli-unknown", config);
    try {
      await writeDefaultCaps(fixture.binDir);
      await writeFakeBin(fixture.binDir, "fake-array", item.behavior);
      await writeFakeBin(fixture.binDir, "fake-object", {
        stdout: objectStdout({ providerId: "vendor", modelId: "object-model" }),
      });
      const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
        seat: config.agents.executor,
        source: "host-receipt",
        sourceId: "ctx_exec",
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          execReceipt,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, `${item.label}: ${run.output}`);
      assert.equal(run.json.status, "stopped", item.label);
      assert.equal(run.json.reason, "outcome-unknown", item.label);
      assert.equal(run.json.attempts.length, 1, item.label);
      assert.equal(run.json.recovery.transport, "cli-array", item.label);
      assert.equal(run.json.recovery.command, "fake-array", item.label);
      assert.equal(typeof run.json.recovery.stderrTail, "string", item.label);
      item.assertExtra(run.json);
      const log = await readLog(fixture.logPath);
      assert.equal(log.filter((entry) => entry.bin === "fake-object-cap").length, 0, item.label);
      assert.equal(log.filter((entry) => entry.bin === "fake-object").length, 0, item.label);
      assert.equal(existsSync(join(fixture.root, ".rope", "dispatch-seat-state.json")), false);
      const history = runTool(["history", "--repo", fixture.root, "--json"], { env: fixture.env });
      assert.equal(history.json.events.length, 0);
    } finally {
      await fixture.cleanup();
    }
  }
});

test("structured seat-unavailable fallback requires matching selectors and normal synchronous exit, otherwise stops or exhausts", async () => {
  // Positive fallback from candidate 0 to the next ordered candidate (mcode-style object).
  {
    const config = cliConfig();
    config.agents.verifier = [config.agents.verifier[0], config.agents.verifier[2]];
    config.transports["cli-array"].receipt.seatUnavailableSelector = { subtype: "error" };
    const fixture = await setupProject("cli-fallback-ok", config);
    try {
      await writeDefaultCaps(fixture.binDir);
      await writeFakeBin(fixture.binDir, "fake-array", {
        stdout: arrayStdout({
          requestModelId: "vendor/free",
          sessionId: "session-failed-run",
          subtype: "error",
          isError: true,
          result: "seat unavailable",
        }),
        exitCode: 2,
      });
      await writeFakeBin(fixture.binDir, "fake-object", {
        stdout: objectStdout({
          providerId: "vendor",
          modelId: "object-model",
          sessionId: "session-object-ok",
          output: "OK",
        }),
      });
      // Make object candidate heterogeneous to the reasoning executor.
      const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
        seat: config.agents.executor,
        source: "host-receipt",
        sourceId: "ctx_exec",
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          execReceipt,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 0, run.output);
      assert.equal(run.json.status, "completed");
      assert.equal(run.json.selected.model, "vendor/object-model");
      assert.equal(run.json.attempts.length, 2);
      assert.equal(run.json.attempts[0].status, "failed-seat-unavailable");
      assert.equal(run.json.attempts[0].reason, "seat-unavailable");
      assert.equal(run.json.attempts[0].sessionId, "session-failed-run");
      assert.equal(run.json.attempts[1].status, "completed");
      const log = await readLog(fixture.logPath);
      const bins = log.map((entry) => entry.bin);
      assert.equal(bins.includes("fake-array-cap"), true);
      assert.equal(bins.includes("fake-array"), true);
      assert.equal(bins.includes("fake-object-cap"), true);
      assert.equal(bins.includes("fake-object"), true);
      assert.ok(
        bins.indexOf("fake-array") < bins.indexOf("fake-object-cap"),
        "fallback candidate must run capability probe before launch"
      );
    } finally {
      await fixture.cleanup();
    }
  }

  // Negative cases never fall back.
  const negativeCases = [
    {
      label: "seatUnavailableSelector not configured",
      configMutate: (cfg) => {
        delete cfg.transports["cli-array"].receipt.seatUnavailableSelector;
      },
      behavior: {
        stdout: arrayStdout({
          requestModelId: "vendor/free",
          subtype: "error",
          isError: true,
          result: "seat unavailable",
        }),
      },
      expectedReason: "dispatch-failed",
    },
    {
      label: "seatUnavailableSelector configured but not matched",
      configMutate: (cfg) => {
        cfg.transports["cli-array"].receipt.seatUnavailableSelector = { subtype: "other-error" };
      },
      behavior: {
        stdout: arrayStdout({
          requestModelId: "vendor/free",
          subtype: "error",
          isError: true,
          result: "seat unavailable",
        }),
      },
      expectedReason: "dispatch-failed",
    },
    {
      label: "non-seat failure",
      configMutate: (cfg) => {
        cfg.transports["cli-array"].receipt.seatUnavailableSelector = { subtype: "seat-unavailable" };
      },
      behavior: {
        stdout: arrayStdout({
          requestModelId: "vendor/free",
          subtype: "error",
          isError: true,
          result: "generic failure",
        }),
      },
      expectedReason: "dispatch-failed",
    },
    {
      label: "live resource迹象 even with matching selectors",
      configMutate: (cfg) => {
        cfg.transports["cli-array"].receipt.seatUnavailableSelector = { subtype: "error" };
      },
      behavior: {
        stdout: arrayStdout({
          requestModelId: "vendor/free",
          subtype: "error",
          isError: true,
          result: "seat unavailable",
          resultExtra: { terminal: "term_live" },
        }),
      },
      expectedReason: "dispatch-failed",
    },
    {
      label: "signal termination with matching failure record cannot fallback",
      configMutate: (cfg) => {
        cfg.transports["cli-array"].receipt.seatUnavailableSelector = { subtype: "error" };
      },
      behavior: {
        stdout: arrayStdout({
          requestModelId: "vendor/free",
          subtype: "error",
          isError: true,
          result: "seat unavailable",
        }),
        signalAfterOutput: "SIGKILL",
      },
      expectedReason: "dispatch-failed",
    },
  ];
  for (const item of negativeCases) {
    const config = cliConfig();
    item.configMutate(config);
    const fixture = await setupProject("cli-fallback-neg", config);
    try {
      await writeDefaultCaps(fixture.binDir);
      await writeFakeBin(fixture.binDir, "fake-array", item.behavior);
      await writeFakeBin(fixture.binDir, "fake-object", {
        stdout: objectStdout({ providerId: "vendor", modelId: "object-model" }),
      });
      const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
        seat: config.agents.executor,
        source: "host-receipt",
        sourceId: "ctx_exec",
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          execReceipt,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, `${item.label}: ${run.output}`);
      assert.equal(run.json.status, "stopped", item.label);
      assert.equal(run.json.reason, item.expectedReason, item.label);
      assert.equal(run.json.attempts.length, 1, item.label);
      const log = await readLog(fixture.logPath);
      assert.equal(log.filter((entry) => entry.bin === "fake-object-cap").length, 0, item.label);
      assert.equal(log.filter((entry) => entry.bin === "fake-object").length, 0, item.label);
      assert.equal(existsSync(join(fixture.root, ".rope", "dispatch-seat-state.json")), false);
    } finally {
      await fixture.cleanup();
    }
  }

  // Exhaustion when the only candidate fails explicit seat-unavailable.
  {
    const config = cliConfig();
    config.agents.verifier = [config.agents.verifier[0]];
    config.transports["cli-array"].receipt.seatUnavailableSelector = { subtype: "error" };
    const fixture = await setupProject("cli-fallback-exhausted", config);
    try {
      await writeDefaultCaps(fixture.binDir);
      await writeFakeBin(fixture.binDir, "fake-array", {
        stdout: arrayStdout({
          requestModelId: "vendor/free",
          subtype: "error",
          isError: true,
          result: "seat unavailable",
        }),
        exitCode: 1,
      });
      const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
        seat: config.agents.executor,
        source: "host-receipt",
        sourceId: "ctx_exec",
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          execReceipt,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, run.output);
      assert.equal(run.json.status, "exhausted");
      assert.equal(run.json.reason, "exhausted");
      assert.equal(run.json.attempts.length, 1);
      assert.equal(run.json.attempts[0].status, "failed-seat-unavailable");
      assert.equal(existsSync(join(fixture.root, ".rope", "dispatch-seat-state.json")), false);
    } finally {
      await fixture.cleanup();
    }
  }
});

test("one-shot receipt sessionIdPath/resultPath missing stops as outcome-unknown", async () => {
  const cases = [
    {
      label: "missing session id path",
      configMutate: (cfg) => {
        cfg.transports["cli-array"].receipt.sessionIdPath = "missing.session";
      },
      behavior: { stdout: arrayStdout({ requestModelId: "vendor/free" }) },
    },
    {
      label: "missing result path",
      configMutate: (cfg) => {
        cfg.transports["cli-array"].receipt.resultPath = "missing.output";
      },
      behavior: { stdout: arrayStdout({ requestModelId: "vendor/free" }) },
    },
  ];
  for (const item of cases) {
    const config = cliConfig();
    item.configMutate(config);
    const fixture = await setupProject("cli-receipt-paths", config);
    try {
      await writeDefaultCaps(fixture.binDir);
      await writeFakeBin(fixture.binDir, "fake-array", item.behavior);
      const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
        seat: config.agents.executor,
        source: "host-receipt",
        sourceId: "ctx_exec",
      });
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          execReceipt,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, `${item.label}: ${run.output}`);
      assert.equal(run.json.status, "stopped", item.label);
      assert.equal(run.json.reason, "outcome-unknown", item.label);
    } finally {
      await fixture.cleanup();
    }
  }
});

test("fixed roles may declare valid one-shot transport references but dispatch blocks transport-unsupported-for-role without invoking it", async () => {
  const config = cliConfig();
  for (const role of ["executor", "executorText", "orchestrator"]) {
    config.agents[role].transport = "cli-array";
  }
  assert.equal(validateConfig(config, { roleKitOnly: true }).ok, true);
  const fixture = await setupProject("cli-fixed-role", config);
  try {
    await writeDefaultCaps(fixture.binDir);
    await writeFakeBin(fixture.binDir, "fake-array", {
      stdout: arrayStdout({ requestModelId: "vendor/reasoning" }),
    });
    await writeFakeBin(fixture.binDir, "fake-object", {
      stdout: objectStdout({ providerId: "vendor", modelId: "object-model" }),
    });
    for (const role of ["executor", "executorText", "orchestrator"]) {
      const preview = runTool(["preview", "--repo", fixture.root, "--role", role, "--json"], {
        env: fixture.env,
      });
      assert.equal(preview.status, 0, `${role}: ${preview.output}`);
      assert.equal(preview.json.selected.transport, "cli-array", role);
      const dispatch = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          role,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(dispatch.status, 1, `${role}: ${dispatch.output}`);
      assert.equal(dispatch.json.status, "blocked", role);
      assert.equal(dispatch.json.reason, "transport-unsupported-for-role", role);
      assert.equal(dispatch.json.attempts.length, 0, role);
    }
    assert.equal(existsSync(fixture.logPath), false, "no transport or capability call allowed");
    assert.equal(existsSync(join(fixture.root, ".rope", "dispatch-seat-state.json")), false);
  } finally {
    await fixture.cleanup();
  }
});

test("one-shot dispatch starts a fresh process and session each time and never forwards reuse parameters", async () => {
  const config = cliConfig();
  const fixture = await setupProject("cli-fresh-session", config);
  try {
    await writeDefaultCaps(fixture.binDir);
    await writeFakeBin(fixture.binDir, "fake-array", {
      stdout: arrayStdout({ requestModelId: "vendor/free", sessionId: "{{nonce}}" }),
    });
    const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
      seat: config.agents.executor,
      source: "host-receipt",
      sourceId: "ctx_exec",
    });
    const args = [
      "dispatch",
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      execReceipt,
      "--worktree",
      `path:${fixture.worktreeDir}`,
      "--spec-file",
      fixture.specFile,
      "--json",
    ];
    const first = runTool(args, { env: fixture.env });
    const second = runTool(args, { env: fixture.env });
    assert.equal(first.status, 0, first.output);
    assert.equal(second.status, 0, second.output);
    assert.equal(first.json.status, "completed");
    assert.equal(second.json.status, "completed");
    assert.notEqual(first.json.receipt.sessionId, second.json.receipt.sessionId);
    const log = await readLog(fixture.logPath);
    const launches = log.filter((entry) => entry.bin === "fake-array");
    assert.equal(launches.length, 2);
    assert.notEqual(launches[0].pid, launches[1].pid);
    for (const launch of launches) {
      for (const reuseFlag of ["--session", "--resume", "--continue", "--terminal", "--reply"]) {
        assert.equal(launch.argv.includes(reuseFlag), false);
      }
    }
  } finally {
    await fixture.cleanup();
  }
});

test("one-shot dispatch rejects existing-window, reply, replay, and unknown arguments before capability or transport calls", async () => {
  const config = cliConfig();
  const fixture = await setupProject("cli-reject-args", config);
  try {
    await writeDefaultCaps(fixture.binDir);
    await writeFakeBin(fixture.binDir, "fake-array", {
      stdout: arrayStdout({ requestModelId: "vendor/free" }),
    });
    const execReceipt = await writeJson(join(fixture.root, "exec.json"), {
      seat: config.agents.executor,
      source: "host-receipt",
      sourceId: "ctx_exec",
    });
    const extras = [
      ["--terminal", "term_x"],
      ["--existing-window", "win"],
      ["--reply"],
      ["--reply-to", "msg_x"],
      ["--for", "msg_x"],
      ["--retry-of", "ctx_old"],
      ["--retry-request", "req_x"],
      ["--session", "sess_x"],
      ["--resume", "sess_x"],
      ["--continue"],
      ["--bogus", "x"],
    ];
    for (const extra of extras) {
      const run = runTool(
        [
          "dispatch",
          "--repo",
          fixture.root,
          "--role",
          "verifier",
          "--for-role",
          "executor",
          "--executor-receipt",
          execReceipt,
          "--worktree",
          `path:${fixture.worktreeDir}`,
          "--spec-file",
          fixture.specFile,
          ...extra,
          "--json",
        ],
        { env: fixture.env }
      );
      assert.equal(run.status, 1, `${extra[0]}: ${run.output}`);
      assert.equal(run.json.status, "blocked", extra[0]);
      assert.equal(run.json.reason, "unsupported-native-argument", extra[0]);
    }
    assert.equal(existsSync(fixture.logPath), false, "rejected args must not invoke any transport or capability");
  } finally {
    await fixture.cleanup();
  }
});

test("isolated real git common-dir E2E installs dispatch-seat and selects four-seat order for both executor types with fake CLIs", async () => {
  const config = cliConfig();
  const repo = await mkdtemp(join(tmpdir(), "cli-e2e-repo-"));
  const binDir = await mkdtemp(join(tmpdir(), "cli-e2e-bin-"));
  const worktreeDir = join(tmpdir(), `cli-e2e-wt-${Date.now()}`);
  const logPath = join(repo, "cli.log");
  const env = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH}`,
    FAKE_CLI_LOG: logPath,
  };
  try {
    spawnSync("git", ["init", "-q"], { cwd: repo, encoding: "utf8" });
    git(repo, ["config", "user.email", "e2e@example.test"]);
    git(repo, ["config", "user.name", "E2E"]);
    await writeFile(join(repo, "README.md"), "isolated\n");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-q", "-m", "init"]);
    git(repo, ["worktree", "add", "-q", worktreeDir, "-b", "cli-e2e"]);
    await mkdir(join(repo, ".rope"), { recursive: true });
    await writeConfig(repo, config);
    const installer = spawnSync(process.execPath, [INSTALLER, "--target", repo], {
      encoding: "utf8",
      cwd: repo,
    });
    assert.equal(installer.status, 0, `${installer.stdout}${installer.stderr}`);
    assert.match(installer.stdout, /初始化完成/);
    const installedTool = join(repo, ".rope", "scripts", "dispatch-seat.mjs");
    assert.deepEqual(await readFile(installedTool), await readFile(TOOL));
    const commonDir = git(repo, ["rev-parse", "--git-common-dir"]);
    const worktreeCommon = git(worktreeDir, ["rev-parse", "--git-common-dir"]);
    assert.equal(
      realpathSync(worktreeCommon.startsWith("/") ? worktreeCommon : join(worktreeDir, worktreeCommon)),
      realpathSync(join(repo, commonDir))
    );

    await writeDefaultCaps(binDir);
    await writeFakeBin(binDir, "fake-array", {
      stdout: arrayStdout({
        requestModelId: "vendor/paid",
        sessionId: "{{nonce}}",
        result: "OK",
        routes: [{ match: "vendor/free", stdout: arrayStdout({ requestModelId: "vendor/free", sessionId: "{{nonce}}" }) }],
      }),
    });
    await writeFakeBin(binDir, "fake-object", {
      stdout: objectStdout({
        providerId: "vendor",
        modelId: "object-model",
        sessionId: "{{nonce}}",
        output: "OK",
      }),
    });
    const specFile = join(repo, "minimal-spec.md");
    await writeFile(specFile, "Reply with exactly OK and nothing else.\n");
    const run = (args) => {
      const result = spawnSync(process.execPath, [installedTool, ...args], {
        encoding: "utf8",
        cwd: worktreeDir,
        env,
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
    };
    const fixedNow = "2026-12-30T16:00:00+08:00";
    const recoverAt = "2026-12-30T17:57:53+08:00";

    // Text executor: on clean state skip same-family and same-identity candidates, select object transport.
    const textReceipt = await writeJson(join(repo, "text-exec.json"), {
      seat: config.agents.executorText,
      source: "host-receipt",
      sourceId: "codebuddy-paid-session",
      sourceType: "cli-one-shot-receipt",
    });
    const textPreview = run([
      "preview",
      "--repo",
      repo,
      "--role",
      "verifier",
      "--for-role",
      "executorText",
      "--executor-receipt",
      textReceipt,
      "--now",
      fixedNow,
      "--json",
    ]);
    assert.equal(textPreview.status, 0, textPreview.output);
    assert.equal(textPreview.json.candidates[0].reason, "same-family");
    assert.equal(textPreview.json.candidates[1].details.source, "same-identity");
    assert.equal(textPreview.json.selected.model, "vendor/object-model");
    assert.equal(textPreview.json.candidates[2].details.kind, "heterogeneous");
    const textDispatch = run([
      "dispatch",
      "--repo",
      repo,
      "--role",
      "verifier",
      "--for-role",
      "executorText",
      "--executor-receipt",
      textReceipt,
      "--worktree",
      `path:${worktreeDir}`,
      "--spec-file",
      specFile,
      "--now",
      fixedNow,
      "--json",
    ]);
    assert.equal(textDispatch.status, 0, textDispatch.output);
    assert.equal(textDispatch.json.status, "completed");
    assert.equal(textDispatch.json.selected.host, "mcode");
    assert.equal(textDispatch.json.receipt.effective.model, "vendor/object-model");
    assert.match(textDispatch.json.receipt.sessionId, /^\d+-/);

    const record = run([
      "record",
      "--repo",
      repo,
      "--seat",
      "cb/vendor/free",
      "--category",
      "timed",
      "--reason",
      "observed 429 reset window",
      "--diagnostics",
      "429 reset at 2026-12-30 17:57:53 UTC+8",
      "--source-id",
      "free-429-session",
      "--recover-at",
      recoverAt,
      "--now",
      fixedNow,
      "--json",
    ]);
    assert.equal(record.status, 0, record.output);
    const statePath = join(repo, commonDir, "rope", "dispatch-seat-state.json");
    assert.equal(existsSync(statePath), true);
    assert.equal(existsSync(join(worktreeDir, ".rope", "dispatch-seat-state.json")), false);
    assert.equal(existsSync(join(repo, ".rope", "dispatch-seat-state.json")), false);

    // Reasoning executor: candidate 0 timed-unavailable, candidate 1 configured pair selected.
    const reasoningReceipt = await writeJson(join(repo, "reasoning-exec.json"), {
      seat: config.agents.executor,
      source: "host-receipt",
      sourceId: "ctx_reasoning",
    });
    const reasoningPreview = run([
      "preview",
      "--repo",
      repo,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      reasoningReceipt,
      "--now",
      fixedNow,
      "--json",
    ]);
    assert.equal(reasoningPreview.status, 0, reasoningPreview.output);
    assert.equal(reasoningPreview.json.candidates[0].reason, "timed-unavailable");
    assert.equal(reasoningPreview.json.selected.model, "vendor/paid");
    assert.equal(reasoningPreview.json.candidates[1].details.kind, "heterogeneous");
    assert.equal(reasoningPreview.json.candidates[1].details.source, "pairs");
    assert.equal(reasoningPreview.json.candidates[1].details.configuredPair, true);
    const reasoningDispatch = run([
      "dispatch",
      "--repo",
      repo,
      "--role",
      "verifier",
      "--for-role",
      "executor",
      "--executor-receipt",
      reasoningReceipt,
      "--worktree",
      `path:${worktreeDir}`,
      "--spec-file",
      specFile,
      "--now",
      fixedNow,
      "--json",
    ]);
    assert.equal(reasoningDispatch.status, 0, reasoningDispatch.output);
    assert.equal(reasoningDispatch.json.status, "completed");
    assert.equal(reasoningDispatch.json.selected.model, "vendor/paid");
    assert.equal(reasoningDispatch.json.receipt.effective.model, "vendor/paid");
    assert.match(reasoningDispatch.json.receipt.sessionId, /^\d+-/);

    const log = await readLog(logPath);
    const launches = log.filter((entry) => entry.bin === "fake-array" || entry.bin === "fake-object");
    assert.equal(launches.length, 2);
    for (const launch of launches) {
      assert.equal(realpathSync(launch.cwd), realpathSync(worktreeDir));
    }
    const objectLaunch = launches.find((entry) => entry.bin === "fake-object");
    assert.equal(objectLaunch.argv[objectLaunch.argv.length - 1], "Reply with exactly OK and nothing else.\n");
    assert.equal(objectLaunch.argv.includes(worktreeDir), true);
    assert.equal(objectLaunch.argv.includes(repo), true);
  } finally {
    await rm(worktreeDir, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
    await rm(binDir, { recursive: true, force: true });
  }
});
