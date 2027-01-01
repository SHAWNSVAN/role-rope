import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = join(ROOT, "skills", "rope-go", "scripts", "dispatch-seat.mjs");
const INSTALLER = join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs");

const FAKE_HARNESS = `
import { writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const mode = argv[0];
if (mode === "sleep") await new Promise((resolve) => setTimeout(resolve, Number(argv[1]) || 2000));
if (mode === "signal") {
  process.kill(process.pid, "SIGTERM");
  await new Promise(() => {});
}
if (mode === "exit7") {
  process.stdout.write("fake stdout line\\n");
  process.stderr.write("fake stderr line\\n");
  process.exit(7);
}
if (mode === "marker") {
  writeFileSync(argv[1], "ran");
  process.exit(0);
}
process.stdout.write(JSON.stringify({ argv, cwd: process.cwd() }) + "\\n");
`;

const FAKE_ORCA = `#!/usr/bin/env node
const args = process.argv.slice(2);
const [kind, action] = args;
function rows(name) {
  return JSON.parse(process.env[name] || "[]");
}
if (kind === "terminal" && action === "list") {
  console.log(JSON.stringify({ ok: true, result: { terminals: rows("FAKE_ORCA_TERMINALS") } }));
} else if (kind === "agent" && action === "list") {
  console.log(JSON.stringify({ ok: true, result: { agents: rows("FAKE_ORCA_AGENTS") } }));
} else {
  console.log(JSON.stringify({ ok: true, result: { argv: args } }));
}
`;

function writeFakeOrca(dir) {
  const file = join(dir, "fake-orca.mjs");
  writeFileSync(file, FAKE_ORCA);
  chmodSync(file, 0o755);
  return file;
}

function seat(harness, host, model, thinking, family) {
  return { harness, host, model, thinking, family };
}

function makeFixture(options = {}) {
  const root = mkdtempSync(join(tmpdir(), "dispatch-seat-"));
  const fakePath = join(root, "fake-harness.mjs");
  writeFileSync(fakePath, FAKE_HARNESS);
  const config = {
    agents: {
      executor: seat("native", "pi", "magpie/group/executor", "high", "pi-executor"),
      executorText: seat("native", "pi", "magpie/group/text", "medium", "pi-text"),
      orchestrator: seat("native", "pi", "magpie/group/orchestrator", "high", "pi-orchestrator"),
      verifier: [
        seat("codebuddy", "codebuddy", "hy4.1-flash-free", "medium", "hy"),
        seat("codebuddy", "codebuddy", "hy4.1-flash-paid", "high", "hy"),
        seat("mcode", "mcode", "minimax-code", "high", "minimax"),
        seat("pi-v", "pi", "magpie/group/verifier", "high", "pi-verifier"),
      ],
    },
    harnesses: {
      native: [
        "node",
        fakePath,
        "native",
        "{role}",
        "{host}",
        "{model}",
        "{thinking}",
        "{family}",
        "{worktree}",
        "{specFile}",
        "{title}",
        "{spec}",
      ],
      codebuddy: ["node", fakePath, "codebuddy", "{model}", "{thinking}", "{spec}"],
      mcode: ["node", fakePath, "mcode", "{model}", "{thinking}", "{spec}"],
      "pi-v": ["node", fakePath, "pi-v", "{model}", "{thinking}", "{spec}"],
    },
  };
  if (options.mutateConfig) options.mutateConfig(config, fakePath);
  writeConfig(root, config);
  return { root, fakePath, config, specPath: join(root, "task-spec.md") };
}

function writeConfig(root, config) {
  mkdirSync(join(root, ".rope"), { recursive: true });
  writeFileSync(join(root, ".rope", "config.json"), JSON.stringify(config, null, 2));
}

function writeFailureFile(root, lines) {
  mkdirSync(join(root, ".rope"), { recursive: true });
  const content = lines.join("\n") + (lines.length ? "\n" : "");
  writeFileSync(join(root, ".rope", "seat-failures.local.tsv"), content);
  return content;
}

function failurePath(root) {
  return join(root, ".rope", "seat-failures.local.tsv");
}

function runSeat(args, options = {}) {
  let fullArgs = args;
  if (!options.noRequiredDefaults && (args[0] === "preview" || args[0] === "dispatch")) {
    fullArgs = [...args];
    if (!fullArgs.includes("--terminal")) fullArgs.push("--terminal", "new");
    if (!fullArgs.includes("--keep-open")) fullArgs.push("--keep-open", "close");
  }
  if (fullArgs[0] === "dispatch" && !options.noOverride) {
    const index = fullArgs.indexOf("--worktree");
    const target = index !== -1 ? resolve(options.cwd ?? ROOT, fullArgs[index + 1]) : options.cwd ?? ROOT;
    const override = join(target, "AGENTS.override.md");
    if (existsSync(target) && !existsSync(override)) writeFileSync(override, "# Rules\n");
  }
  const result = spawnSync(process.execPath, [SOURCE, ...fullArgs], {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    ...(options.env ? { env: options.env } : {}),
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function previewJson(args, env) {
  const result = runSeat(["preview", ...args, "--json"], env ? { env } : {});
  assert.equal(result.status, 0, result.output);
  return JSON.parse(result.stdout);
}

function writeSpec(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return content;
}

test("fixed roles select their configured seat and render every placeholder into distinct argv items", () => {
  const fixture = makeFixture();
  try {
    const spec = "Read docs/a b.md\nand report --not-a-flag; $HOME `literal`\n";
    writeSpec(fixture.specPath, spec);
    const target = join(fixture.root, "target-worktree");
    mkdirSync(target);

    for (const [role, model, family] of [
      ["executor", "magpie/group/executor", "pi-executor"],
      ["executorText", "magpie/group/text", "pi-text"],
      ["orchestrator", "magpie/group/orchestrator", "pi-orchestrator"],
    ]) {
      const result = previewJson([
        "--repo",
        fixture.root,
        "--role",
        role,
        "--worktree",
        target,
        "--spec-file",
        fixture.specPath,
        "--title",
        "Fixed seat title",
      ]);
      assert.equal(result.role, role);
      assert.equal(result.seat.model, model);
      assert.equal(result.seat.family, family);
      assert.equal(result.seatLabel, `pi/${model}`);
      assert.deepEqual(result.argv, [
        "node",
        fixture.fakePath,
        "native",
        role,
        "pi",
        model,
        family === "pi-executor" ? "high" : role === "executorText" ? "medium" : "high",
        family,
        target,
        fixture.specPath,
        "Fixed seat title",
        spec,
      ]);
      assert.equal(result.cwd, target);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("verifier scans configured order, skips same-family seats, and gives HY seats one family", () => {
  const fixture = makeFixture({
    mutateConfig(config) {
      config.agents.executor = seat("codebuddy", "codebuddy", "hy4.1-flash-free", "high", "hy");
    },
  });
  try {
    const result = previewJson([
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "hy4.1-flash-free",
    ]);
    assert.equal(result.seat.model, "minimax-code");
    assert.equal(result.seat.family, "minimax");
    assert.deepEqual(
      result.skipped.map((entry) => [entry.seat, entry.reason]),
      [
        ["codebuddy/hy4.1-flash-free", "same-family"],
        ["codebuddy/hy4.1-flash-paid", "same-family"],
      ]
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("verifier treats Pi executor and verifier routing groups as different declared families", () => {
  const fixture = makeFixture({
    mutateConfig(config) {
      config.agents.executor = seat("pi-v", "pi", "magpie/group/executor", "high", "pi-executor");
      config.agents.verifier = [seat("pi-v", "pi", "magpie/group/verifier", "high", "pi-verifier")];
    },
  });
  try {
    const result = previewJson([
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
    ]);
    assert.equal(result.seat.model, "magpie/group/verifier");
    assert.equal(result.seat.family, "pi-verifier");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("verifier skips active local failures, ignores expired rows, and keeps empty recovery rows active", () => {
  const fixture = makeFixture();
  try {
    writeFailureFile(fixture.root, [
      "codebuddy/hy4.1-flash-free\tmanual probe\t2099-01-01T00:00:00Z",
    ]);
    let result = previewJson([
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
    ]);
    assert.equal(result.seat.model, "hy4.1-flash-paid");
    assert.deepEqual(result.skipped.map((entry) => entry.seat), ["codebuddy/hy4.1-flash-free"]);

    writeFailureFile(fixture.root, [
      "codebuddy/hy4.1-flash-free\texpired probe\t2000-01-01T00:00:00Z",
    ]);
    result = previewJson([
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
    ]);
    assert.equal(result.seat.model, "hy4.1-flash-free");
    assert.deepEqual(result.skipped, []);

    writeFailureFile(fixture.root, [
      "codebuddy/hy4.1-flash-free\tpersistent probe\t",
      "codebuddy/hy4.1-flash-paid\tmanual probe\t2099-01-01T00:00:00+08:00",
    ]);
    result = previewJson([
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
    ]);
    assert.equal(result.seat.model, "minimax-code");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("fixed role with an active local failure reports no available seat", () => {
  const fixture = makeFixture();
  try {
    writeFailureFile(fixture.root, ["pi/magpie/group/executor\tmanual\t2099-01-01T00:00:00Z"]);
    const result = runSeat([
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "executor",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /no available executor seat/);
    assert.match(result.output, /marked failed/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("unknown executor model, missing family, unknown harness, missing fields, and no candidate fail clearly", () => {
  const fixture = makeFixture();
  try {
    let result = runSeat([
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "unknown/model",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /unknown executor model/);

    result = runSeat(["preview", "--repo", fixture.root, "--role", "verifier"]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /requires --executor-model/);

    const missingFamily = structuredClone(fixture.config);
    delete missingFamily.agents.verifier[0].family;
    writeConfig(fixture.root, missingFamily);
    result = runSeat([
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /config\.agents\.verifier\[0\]\.family must be a non-empty string/);

    const unknownHarness = structuredClone(fixture.config);
    unknownHarness.agents.executor.harness = "missing-harness";
    writeConfig(fixture.root, unknownHarness);
    result = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /references unknown harness "missing-harness"/);

    const missingHarnesses = structuredClone(fixture.config);
    delete missingHarnesses.harnesses;
    writeConfig(fixture.root, missingHarnesses);
    result = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /config\.harnesses must be a non-empty object/);

    const sameFamilyOnly = structuredClone(fixture.config);
    sameFamilyOnly.agents.executor.family = "hy";
    sameFamilyOnly.agents.executor.model = "hy4.1-flash-free";
    sameFamilyOnly.agents.verifier = [
      seat("codebuddy", "codebuddy", "hy4.1-flash-free", "medium", "hy"),
      seat("codebuddy", "codebuddy", "hy4.1-flash-paid", "high", "hy"),
    ];
    writeConfig(fixture.root, sameFamilyOnly);
    result = runSeat([
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "hy4.1-flash-free",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /no available verifier seat/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("invalid failure file lines, seats, and timezone-less recovery times are input errors", () => {
  const fixture = makeFixture();
  try {
    for (const [line, pattern] of [
      ["codebuddy/hy4.1-flash-free\treason", /expected 3 tab-separated fields/],
      ["not-a-seat\treason\t2099-01-01T00:00:00Z", /expected host\/model/],
      ["codebuddy/hy4.1-flash-free\treason\t2099-01-01T00:00:00", /expected ISO 8601 with timezone/],
      ["codebuddy/hy4.1-flash-free\t\t2099-01-01T00:00:00Z", /missing reason/],
    ]) {
      writeFailureFile(fixture.root, [line]);
      const result = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
      assert.notEqual(result.status, 0, line);
      assert.match(result.output, pattern, line);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("failure state belongs to the initiating worktree, not the target worktree or git common dir", () => {
  const outer = mkdtempSync(join(tmpdir(), "dispatch-seat-worktrees-"));
  const repoA = join(outer, "A");
  const repoB = join(outer, "B");
  try {
    mkdirSync(repoA, { recursive: true });
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Seat Test",
      GIT_AUTHOR_EMAIL: "seat@example.test",
      GIT_COMMITTER_NAME: "Seat Test",
      GIT_COMMITTER_EMAIL: "seat@example.test",
    };
    execFileSync("git", ["init", "-b", "main"], { cwd: repoA, env });
    writeFileSync(join(repoA, "README.md"), "base\n");
    execFileSync("git", ["add", "."], { cwd: repoA, env });
    execFileSync("git", ["commit", "-m", "base"], { cwd: repoA, env });
    execFileSync("git", ["worktree", "add", "-b", "branch-b", repoB], { cwd: repoA, env });

    const fakePath = join(outer, "fake-harness.mjs");
    writeFileSync(fakePath, FAKE_HARNESS);
    const base = {
      agents: {
        executor: seat("native", "pi", "magpie/group/executor", "high", "pi-executor"),
        executorText: seat("native", "pi", "magpie/group/text", "medium", "pi-text"),
        orchestrator: seat("native", "pi", "magpie/group/orchestrator", "high", "pi-orchestrator"),
        verifier: [
          seat("codebuddy", "codebuddy", "hy4.1-flash-free", "medium", "hy"),
          seat("mcode", "mcode", "minimax-code", "high", "minimax"),
        ],
      },
      harnesses: {
        native: ["node", fakePath, "native", "{role}", "{worktree}", "{specFile}", "{spec}"],
        codebuddy: ["node", fakePath, "codebuddy", "{model}", "{spec}"],
        mcode: ["node", fakePath, "mcode", "{model}", "{spec}"],
      },
    };
    writeConfig(repoA, base);
    writeConfig(repoB, base);
    const failureA = writeFailureFile(repoA, [
      "codebuddy/hy4.1-flash-free\tmanual A\t2099-01-01T00:00:00Z",
    ]);
    const specPath = join(outer, "spec.md");
    writeSpec(specPath, "read target file\n");

    const fromA = previewJson([
      "--repo",
      repoA,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
      "--worktree",
      repoB,
      "--spec-file",
      specPath,
    ]);
    assert.equal(fromA.seat.model, "minimax-code");
    const fromB = previewJson([
      "--repo",
      repoB,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
      "--worktree",
      repoA,
      "--spec-file",
      specPath,
    ]);
    assert.equal(fromB.seat.model, "hy4.1-flash-free");

    const dispatched = runSeat([
      "dispatch",
      "--repo",
      repoA,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
      "--worktree",
      repoB,
      "--spec-file",
      specPath,
    ]);
    assert.equal(dispatched.status, 0, dispatched.output);
    const payload = JSON.parse(dispatched.stdout.trim());
    assert.equal(payload.cwd, realpathSync(repoB));
    assert.equal(readFileSync(failurePath(repoA), "utf8"), failureA);
    assert.equal(existsSync(failurePath(repoB)), false);
    const commonDir = execFileSync(
      "git",
      ["-C", repoA, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", env }
    ).trim();
    assert.equal(existsSync(join(commonDir, "rope", "dispatch-seat-state.json")), false);
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test("preview and dispatch share the exact same argv and dispatch propagates success and cwd", () => {
  const fixture = makeFixture();
  try {
    const spec = "one task argument with spaces\n--flag\n";
    writeSpec(fixture.specPath, spec);
    const target = join(fixture.root, "target");
    mkdirSync(target);
    const args = [
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--worktree",
      target,
      "--spec-file",
      fixture.specPath,
      "--title",
      "E2E title",
    ];
    const preview = previewJson(args);
    const result = runSeat(["dispatch", ...args]);
    assert.equal(result.status, 0, result.output);
    const payload = JSON.parse(result.stdout.trim());
    assert.deepEqual(payload.argv, preview.argv.slice(2));
    assert.equal(payload.cwd, realpathSync(target));
    assert.equal(payload.argv.includes(spec), true);
    assert.equal(payload.argv.includes("E2E title"), true);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("start failure and nonzero exit report clearly, keep failure file unchanged, and never start the next seat", () => {
  const fixture = makeFixture({
    mutateConfig(config, fakePath) {
      config.agents.verifier = [
        seat("missing", "missing-host", "missing-model", "high", "missing-family"),
        seat("marker", "marker-host", "marker-model", "high", "marker-family"),
      ];
      config.harnesses.missing = ["definitely-not-a-real-command-xyz", "{spec}"];
      config.harnesses.marker = ["node", fakePath, "marker", "{worktree}/should-not-exist.marker"];
    },
  });
  try {
    writeSpec(fixture.specPath, "spec\n");
    const failureContent = writeFailureFile(fixture.root, [
      "marker-host/marker-model\tkeep me\t2099-01-01T00:00:00Z",
    ]);
    const marker = join(fixture.root, "should-not-exist.marker");
    const args = [
      "dispatch",
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
      "--worktree",
      fixture.root,
      "--spec-file",
      fixture.specPath,
    ];
    const missing = runSeat(args);
    assert.notEqual(missing.status, 0);
    assert.match(missing.output, /failed to start harness/);
    assert.equal(readFileSync(failurePath(fixture.root), "utf8"), failureContent);
    assert.equal(existsSync(marker), false);

    const nonzero = makeFixture({
      mutateConfig(config, fakePath) {
        config.agents.executor = seat("exit7", "exit-host", "exit-model", "high", "exit-family");
        config.agents.verifier = [seat("exit7", "exit-host", "exit-model", "high", "exit-family")];
        config.harnesses.exit7 = ["node", fakePath, "exit7", "{spec}"];
      },
    });
    try {
      writeSpec(nonzero.specPath, "spec\n");
      const content = writeFailureFile(nonzero.root, [
        "pi/magpie/group/orchestrator\tkeep me\t2099-01-01T00:00:00Z",
      ]);
      const run = runSeat([
        "preview",
        "--repo",
        nonzero.root,
        "--role",
        "orchestrator",
      ]);
      assert.notEqual(run.status, 0, "locally failed orchestrator blocks before launch");
      assert.equal(readFileSync(failurePath(nonzero.root), "utf8"), content);

      const noFailureRoot = makeFixture({
        mutateConfig(config, fakePath) {
          config.agents.executor = seat("exit7", "exit-host", "exit-model", "high", "exit-family");
          config.harnesses.exit7 = ["node", fakePath, "exit7", "{spec}"];
        },
      });
      try {
        writeSpec(noFailureRoot.specPath, "spec\n");
        const boundary = writeFailureFile(noFailureRoot.root, [
          "other/seat\tuntouched\t2099-01-01T00:00:00Z",
        ]);
        const result = runSeat([
          "dispatch",
          "--repo",
          noFailureRoot.root,
          "--role",
          "executor",
          "--worktree",
          noFailureRoot.root,
          "--spec-file",
          noFailureRoot.specPath,
        ]);
        assert.equal(result.status, 7, result.output);
        assert.match(result.stdout, /fake stdout line/);
        assert.match(result.stderr, /fake stderr line/);
        assert.match(result.stderr, /harness exited with status 7/);
        assert.equal(readFileSync(failurePath(noFailureRoot.root), "utf8"), boundary);
      } finally {
        rmSync(noFailureRoot.root, { recursive: true, force: true });
      }
    } finally {
      rmSync(nonzero.root, { recursive: true, force: true });
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("dispatch runs a slow harness without a timeout option and preview has no timeout information", () => {
  const fixture = makeFixture({
    mutateConfig(config, fakePath) {
      config.dispatch = {
        command: "test-dispatch --worktree",
        agent: "test-agent",
        promptPrefix: "Read AGENTS.override.md first.",
        closeCommand: "test-close --handle <id>",
        resumeCommand: "test-resume --stopped",
        verifyReceiptCommand: "test-receipt --dispatch <dispatch_id>",
      };
      config.agents.executor = seat("slow", "slow-host", "slow-model", "high", "slow-family");
      config.harnesses.slow = ["node", fakePath, "sleep", "350", "{spec}"];
    },
  });
  try {
    writeSpec(fixture.specPath, "spec\n");
    const preview = previewJson([
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--worktree",
      fixture.root,
      "--spec-file",
      fixture.specPath,
    ]);
    assert.equal(preview.argv.includes("350"), true);
    assert.equal(Object.hasOwn(preview, "timeoutMs"), false);
    assert.doesNotMatch(JSON.stringify(preview), /timeout/i);

    const hookPath = join(fixture.root, "spawn-sync-hook.cjs");
    writeFileSync(
      hookPath,
      [
        'const fs = require("node:fs");',
        'const childProcess = require("node:child_process");',
        'const { syncBuiltinESMExports } = require("node:module");',
        "const originalSpawnSync = childProcess.spawnSync;",
        "childProcess.spawnSync = function patchedSpawnSync(...args) {",
        "  const options = args[2];",
        "  fs.writeFileSync(process.env.SPAWN_OPTIONS_LOG, JSON.stringify({",
        "    optionKeys: options ? Object.keys(options).sort() : [],",
        '    hasTimeout: options ? Object.hasOwn(options, "timeout") : false,',
        '    hasKillSignal: options ? Object.hasOwn(options, "killSignal") : false,',
        "  }));",
        "  return originalSpawnSync.apply(this, args);",
        "};",
        "syncBuiltinESMExports();",
        "",
      ].join("\n")
    );
    const logPath = join(fixture.root, "spawn-options.json");
    writeFileSync(join(fixture.root, "AGENTS.override.md"), "# Rules\n");
    const content = writeFailureFile(fixture.root, [
      "other/seat\tuntouched\t2099-01-01T00:00:00Z",
    ]);
    const started = Date.now();
    const result = spawnSync(
      process.execPath,
      [
        SOURCE,
        "dispatch",
        "--repo",
        fixture.root,
        "--role",
        "executor",
        "--terminal",
        "new",
        "--keep-open",
        "close",
        "--worktree",
        fixture.root,
        "--spec-file",
        fixture.specPath,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_OPTIONS: `--require=${hookPath}`,
          SPAWN_OPTIONS_LOG: logPath,
        },
      }
    );
    const elapsed = Date.now() - started;
    assert.equal(result.status, 0, `${result.stdout ?? ""}${result.stderr ?? ""}`);
    assert.ok(elapsed >= 300, `expected the slow harness to finish after delay, elapsed ${elapsed}ms`);
    const payload = JSON.parse(result.stdout.trim());
    assert.equal(payload.argv[0], "sleep");
    assert.equal(payload.argv[1], "350");
    const observed = JSON.parse(readFileSync(logPath, "utf8"));
    assert.deepEqual(observed.optionKeys, ["cwd", "stdio"]);
    assert.equal(observed.hasTimeout, false);
    assert.equal(observed.hasKillSignal, false);
    assert.equal(readFileSync(failurePath(fixture.root), "utf8"), content);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("signal-terminated harness reports the signal, exits 1, and keeps failure state unchanged", () => {
  const fixture = makeFixture({
    mutateConfig(config, fakePath) {
      config.agents.executor = seat("signal", "signal-host", "signal-model", "high", "signal-family");
      config.harnesses.signal = ["node", fakePath, "signal", "{spec}"];
    },
  });
  try {
    writeSpec(fixture.specPath, "spec\n");
    const content = writeFailureFile(fixture.root, [
      "other/seat\tuntouched\t2099-01-01T00:00:00Z",
    ]);
    const result = runSeat([
      "dispatch",
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--worktree",
      fixture.root,
      "--spec-file",
      fixture.specPath,
    ]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.stderr, /harness terminated by signal SIGTERM/);
    assert.equal(readFileSync(failurePath(fixture.root), "utf8"), content);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("dispatch.timeoutMs and timeoutMs placeholder are rejected while other dispatch settings remain accepted", () => {
  const fixture = makeFixture();
  try {
    writeSpec(fixture.specPath, "spec\n");
    const allowed = structuredClone(fixture.config);
    allowed.dispatch = {
      command: "test-dispatch --worktree",
      agent: "test-agent",
      promptPrefix: "Read AGENTS.override.md first.",
      closeCommand: "test-close --handle <id>",
      resumeCommand: "test-resume --stopped",
      verifyReceiptCommand: "test-receipt --dispatch <dispatch_id>",
    };
    writeConfig(fixture.root, allowed);
    const preview = previewJson([
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--worktree",
      fixture.root,
      "--spec-file",
      fixture.specPath,
    ]);
    assert.equal(preview.seat.model, "magpie/group/executor");
    const launched = runSeat([
      "dispatch",
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--worktree",
      fixture.root,
      "--spec-file",
      fixture.specPath,
    ]);
    assert.equal(launched.status, 0, launched.output);

    const timed = structuredClone(allowed);
    timed.dispatch.timeoutMs = 900000;
    writeConfig(fixture.root, timed);
    const rejected = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.output, /config\.dispatch\.timeoutMs is no longer supported/);

    const placeholder = structuredClone(allowed);
    placeholder.harnesses.native = [...placeholder.harnesses.native, "{timeoutMs}"];
    writeConfig(fixture.root, placeholder);
    const unknown = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.output, /unknown placeholder \{timeoutMs\}/);

    const badDispatch = structuredClone(allowed);
    badDispatch.dispatch = "not-an-object";
    writeConfig(fixture.root, badDispatch);
    const wrongType = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
    assert.notEqual(wrongType.status, 0);
    assert.match(wrongType.output, /config\.dispatch must be an object/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("old commands, old options, and retired config entries are rejected", () => {
  const fixture = makeFixture();
  try {
    for (const command of ["record", "history", "unfreeze"]) {
      const result = runSeat([command, "--repo", fixture.root, "--role", "executor"]);
      assert.notEqual(result.status, 0, command);
      assert.match(result.output, /only preview and dispatch are supported/, command);
    }
    for (const args of [
      ["preview", "--repo", fixture.root, "--role", "verifier", "--for-role", "executor"],
      ["preview", "--repo", fixture.root, "--role", "verifier", "--executor-receipt", "receipt.json"],
      ["preview", "--repo", fixture.root, "--role", "executor", "--now", "2026-01-01T00:00:00Z"],
    ]) {
      const result = runSeat(args);
      assert.notEqual(result.status, 0, args.join(" "));
      assert.match(result.output, /unknown option/);
    }
    for (const [key, value, pattern] of [
      ["transports", {}, /config\.transports is no longer supported/],
      ["heterogeneity", {}, /config\.heterogeneity is no longer supported/],
    ]) {
      const config = structuredClone(fixture.config);
      config[key] = value;
      writeConfig(fixture.root, config);
      const result = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
      assert.notEqual(result.status, 0, key);
      assert.match(result.output, pattern);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("installer copies dispatch-seat byte-for-byte and installs no old command entry", () => {
  const target = mkdtempSync(join(tmpdir(), "dispatch-seat-install-"));
  try {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Seat Test",
      GIT_AUTHOR_EMAIL: "seat@example.test",
      GIT_COMMITTER_NAME: "Seat Test",
      GIT_COMMITTER_EMAIL: "seat@example.test",
    };
    execFileSync("git", ["init", "-b", "main"], { cwd: target, env });
    const fakePath = join(target, "fake-harness.mjs");
    writeFileSync(fakePath, FAKE_HARNESS);
    const config = {
      check: "true",
      checkScripts: [],
      seats: { executor: 1, verifier: 1 },
      worktreeSetup: "host-managed",
      agents: {
        executor: seat("native", "pi", "magpie/group/executor", "high", "pi-executor"),
        executorText: seat("native", "pi", "magpie/group/text", "medium", "pi-text"),
        orchestrator: seat("native", "pi", "magpie/group/orchestrator", "high", "pi-orchestrator"),
        verifier: [
          seat("codebuddy", "codebuddy", "hy4.1-flash-free", "medium", "hy"),
          seat("mcode", "mcode", "minimax-code", "high", "minimax"),
        ],
      },
      harnesses: {
        native: ["node", fakePath, "native", "{role}", "{model}", "{spec}", "{specFile}"],
        codebuddy: ["node", fakePath, "codebuddy", "{model}", "{spec}"],
        mcode: ["node", fakePath, "mcode", "{model}", "{spec}"],
      },
      dispatch: {
        command: "test-dispatch --worktree",
        agent: "test-agent",
        promptPrefix: "Read AGENTS.override.md first.",
        closeCommand: "test-close --handle <id>",
        resumeCommand: "test-resume --stopped",
      },
    };
    writeConfig(target, config);
    const install = spawnSync(process.execPath, [INSTALLER, "--target", target], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(install.status, 0, `${install.stdout ?? ""}${install.stderr ?? ""}`);
    const installed = join(target, ".rope", "scripts", "dispatch-seat.mjs");
    assert.deepEqual(readFileSync(installed), readFileSync(SOURCE));
    assert.equal(Boolean(statSync(installed).mode & 0o111), true);
    const help = spawnSync(process.execPath, [installed, "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /preview/);
    assert.match(help.stdout, /dispatch/);
    assert.doesNotMatch(help.stdout, /record --|history --|unfreeze/);
    const preview = spawnSync(
      process.execPath,
      [
        installed,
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
        "magpie/group/executor",
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(JSON.parse(preview.stdout).seat.model, "hy4.1-flash-free");
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

test("config example installs through existing installer and previews fixed role, manual executor model, and family filter", () => {
  const target = mkdtempSync(join(tmpdir(), "dispatch-seat-example-"));
  try {
    const example = JSON.parse(readFileSync(join(ROOT, ".rope", "config.example.json"), "utf8"));
    example.harnesses["orca-native"][0] = writeFakeOrca(target);
    writeConfig(target, example);
    const install = spawnSync(process.execPath, [INSTALLER, "--target", target], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(install.status, 0, `${install.stdout ?? ""}${install.stderr ?? ""}`);

    const installed = join(target, ".rope", "scripts", "dispatch-seat.mjs");
    const preview = (args) =>
      spawnSync(process.execPath, [
        installed,
        "preview",
        "--repo",
        target,
        "--terminal",
        "new",
        "--keep-open",
        "close",
        "--json",
        ...args,
      ], {
        encoding: "utf8",
      });
    const fixed = preview(["--role", "executor"]);
    assert.equal(fixed.status, 0, fixed.stderr);
    const fixedSeat = JSON.parse(fixed.stdout).seat;
    assert.equal(fixedSeat.host, "<executor-host>");
    assert.equal(fixedSeat.model, "<provider>/<executor-model>");
    assert.equal(fixedSeat.harness, "orca-native");
    assert.equal(fixedSeat.family, "<executor-family>");

    const firstVerifier = preview(["--role", "verifier", "--executor-model", "<provider>/<executor-model>"]);
    assert.equal(firstVerifier.status, 0, firstVerifier.stderr);
    assert.equal(JSON.parse(firstVerifier.stdout).seat.model, "<provider>/<verifier-model-a>");

    const skipped = preview(["--role", "verifier", "--executor-model", "<provider>/<verifier-model-a>"]);
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.equal(JSON.parse(skipped.stdout).seat.model, "<provider>/<verifier-model-b>");
    assert.deepEqual(JSON.parse(skipped.stdout).argv.slice(0, 4), ["mcode", "exec", "--model", "<provider>/<verifier-model-b>"]);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

function makeOrcaFixture() {
  const root = mkdtempSync(join(tmpdir(), "dispatch-seat-orca-"));
  const fakeOrca = writeFakeOrca(root);
  const config = {
    agents: {
      executor: seat("orca-native", "pi", "magpie/group/executor", "high", "pi-executor"),
      executorText: seat("orca-native", "codebuddy", "hy4.1-flash-paid", "medium", "hy"),
      orchestrator: seat("orca-native", "pi", "magpie/group/orchestrator", "high", "pi-orchestrator"),
      verifier: [seat("codebuddy", "codebuddy", "hy4.1-flash-free", "medium", "hy")],
    },
    harnesses: {
      "orca-native": [
        fakeOrca,
        "orchestration",
        "worker-start",
        "--environment",
        "local",
        "--spec-file",
        "{specFile}",
        "{worktreeArgs}",
        "{keepOpenArgs}",
        "{launchTarget}",
        "--task-title",
        "{title}",
        "--json",
      ],
      codebuddy: ["true", "{model}", "{thinking}", "{spec}"],
    },
  };
  writeConfig(root, config);
  const specPath = join(root, "task-spec.md");
  writeSpec(specPath, "Do the task.\n");
  const worktree = join(root, "wt");
  mkdirSync(worktree);
  return { root, fakeOrca, specPath, worktree };
}

function orcaEnv(terminals, agents) {
  return {
    ...process.env,
    FAKE_ORCA_TERMINALS: JSON.stringify(terminals ?? []),
    FAKE_ORCA_AGENTS: JSON.stringify(agents ?? []),
  };
}

test("required inputs: --terminal and --keep-open must be present and valid", () => {
  const fixture = makeFixture();
  try {
    let result = runSeat(["preview", "--repo", fixture.root, "--role", "executor"], {
      noRequiredDefaults: true,
    });
    assert.equal(result.status, 1);
    assert.match(result.output, /--terminal is required/);

    result = runSeat(["preview", "--repo", fixture.root, "--role", "executor", "--terminal", "new"], {
      noRequiredDefaults: true,
    });
    assert.equal(result.status, 1);
    assert.match(result.output, /--keep-open is required/);

    result = runSeat([
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--terminal",
      "new",
      "--keep-open",
      "maybe",
    ], { noRequiredDefaults: true });
    assert.equal(result.status, 1);
    assert.match(result.output, /--keep-open must be keep or close/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("orca new dispatch renders keep-open and worktree args and preview lists idle subagents", () => {
  const fixture = makeOrcaFixture();
  try {
    const terminals = [
      { handle: "term_free", verdict: "live", connected: true, writable: true },
      { handle: "term_busy", verdict: "live", connected: true, writable: true },
      { handle: "term_exited", verdict: "exited", connected: false, writable: false },
      { handle: "term_noagent", verdict: "live", connected: true, writable: true },
    ];
    const agents = [
      { terminalHandle: "term_free", state: "done", title: "old task" },
      { terminalHandle: "term_busy", state: "working", title: "busy task" },
      { terminalHandle: "term_exited", state: "done", title: "gone task" },
    ];
    const env = orcaEnv(terminals, agents);
    const args = [
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--worktree",
      fixture.worktree,
      "--spec-file",
      fixture.specPath,
      "--title",
      "New task",
    ];
    const preview = previewJson([...args, "--terminal", "new", "--keep-open", "keep"], env);
    assert.deepEqual(preview.argv, [
      fixture.fakeOrca,
      "orchestration",
      "worker-start",
      "--environment",
      "local",
      "--spec-file",
      fixture.specPath,
      "--worktree",
      fixture.worktree,
      "--keep-open",
      "--agent",
      "pi",
      "--model",
      "magpie/group/executor",
      "--effort",
      "high",
      "--task-title",
      "New task",
      "--json",
    ]);
    assert.deepEqual(preview.idleSubagents, [{ handle: "term_free", title: "old task" }]);

    const human = runSeat(["preview", ...args, "--terminal", "new", "--keep-open", "keep"], { env });
    assert.equal(human.status, 0, human.output);
    assert.match(human.stdout, /idle-subagents: term_free old task/);

    const close = previewJson([...args, "--terminal", "new", "--keep-open", "close"], env);
    assert.ok(!close.argv.includes("--keep-open"));
    assert.ok(close.argv.includes("--worktree"));
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("orca resume replaces launch args with --terminal and omits worktree, agent, model, effort", () => {
  const fixture = makeOrcaFixture();
  try {
    const env = orcaEnv(
      [{ handle: "term_free", verdict: "live", connected: true, writable: true }],
      [{ terminalHandle: "term_free", state: "done", title: "old task" }]
    );
    const args = [
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--terminal",
      "term_free",
      "--keep-open",
      "close",
      "--worktree",
      fixture.worktree,
      "--spec-file",
      fixture.specPath,
      "--title",
      "Follow-up task",
    ];
    const preview = previewJson(args, env);
    assert.deepEqual(preview.argv, [
      fixture.fakeOrca,
      "orchestration",
      "worker-start",
      "--environment",
      "local",
      "--spec-file",
      fixture.specPath,
      "--terminal",
      "term_free",
      "--task-title",
      "Follow-up task",
      "--json",
    ]);
    assert.deepEqual(preview.idleSubagents, [{ handle: "term_free", title: "old task" }]);

    const kept = previewJson([...args.slice(0, 7), "keep", ...args.slice(8)], env);
    assert.ok(kept.argv.includes("--keep-open"));
    assert.deepEqual(kept.argv.slice(kept.argv.indexOf("--keep-open") - 1, kept.argv.indexOf("--keep-open") + 2), [
      fixture.specPath,
      "--keep-open",
      "--terminal",
    ]);

    const dispatched = runSeat(["dispatch", ...args], { env });
    assert.equal(dispatched.status, 0, dispatched.output);
    const receipt = JSON.parse(dispatched.stdout);
    assert.ok(receipt.result.argv.includes("--terminal"));
    assert.ok(!receipt.result.argv.includes("--worktree"));
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("orca resume rejects missing, exited, unbound, and busy handles with explicit errors", () => {
  const fixture = makeOrcaFixture();
  try {
    const args = [
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--keep-open",
      "close",
      "--worktree",
      fixture.worktree,
      "--spec-file",
      fixture.specPath,
    ];
    const cases = [
      ["term_missing", [], [], /no such terminal/],
      [
        "term_exited",
        [{ handle: "term_exited", verdict: "exited", connected: false, writable: false }],
        [{ terminalHandle: "term_exited", state: "done", title: "x" }],
        /not live and writable/,
      ],
      [
        "term_closed",
        [{ handle: "term_closed", verdict: "live", connected: false, writable: false }],
        [{ terminalHandle: "term_closed", state: "done", title: "x" }],
        /not live and writable/,
      ],
      [
        "term_noagent",
        [{ handle: "term_noagent", verdict: "live", connected: true, writable: true }],
        [],
        /no subagent record/,
      ],
      [
        "term_working",
        [{ handle: "term_working", verdict: "live", connected: true, writable: true }],
        [{ terminalHandle: "term_working", state: "working", title: "x" }],
        /not idle \(state=working\)/,
      ],
      [
        "term_waiting",
        [{ handle: "term_waiting", verdict: "live", connected: true, writable: true }],
        [{ terminalHandle: "term_waiting", state: "waiting", title: "x" }],
        /not idle \(state=waiting\)/,
      ],
    ];
    for (const [handle, terminals, agents, pattern] of cases) {
      const result = runSeat([...args, "--terminal", handle], { env: orcaEnv(terminals, agents) });
      assert.equal(result.status, 1, `${handle}: ${result.output}`);
      assert.match(result.output, pattern, handle);
      assert.ok(!result.stdout.includes("worker-start"), handle);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("harness without launch placeholders rejects resume and keep-open keep", () => {
  const fixture = makeOrcaFixture();
  try {
    const verifier = [
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "verifier",
      "--executor-model",
      "magpie/group/executor",
    ];
    let result = runSeat([...verifier, "--terminal", "term_x", "--keep-open", "close"]);
    assert.equal(result.status, 1);
    assert.match(result.output, /does not support --terminal term_x/);

    result = runSeat([...verifier, "--terminal", "new", "--keep-open", "keep"]);
    assert.equal(result.status, 1);
    assert.match(result.output, /does not support --keep-open keep/);

    result = runSeat([...verifier, "--terminal", "new", "--keep-open", "close"]);
    assert.equal(result.status, 0, result.output);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("multi-token placeholders must be standalone argv elements", () => {
  const fixture = makeFixture({
    mutateConfig(config) {
      config.harnesses.native[0] = "{title}-{launchTarget}";
    },
  });
  try {
    const result = runSeat(["preview", "--repo", fixture.root, "--role", "executor"]);
    assert.equal(result.status, 1);
    assert.match(result.output, /must be a standalone argv element/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("new dispatch requires a non-empty AGENTS.override.md in the target directory before launch", () => {
  const fixture = makeFixture();
  writeSpec(fixture.specPath, "Do the task.\n");
  try {
    const args = [
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--terminal",
      "new",
      "--keep-open",
      "close",
      "--worktree",
      fixture.root,
      "--spec-file",
      fixture.specPath,
    ];
    const preview = runSeat(["preview", ...args.slice(0, args.indexOf("--spec-file"))], {
      noOverride: true,
    });
    assert.equal(preview.status, 0, preview.output);

    const missing = runSeat(["dispatch", ...args], { noOverride: true });
    assert.equal(missing.status, 1);
    assert.match(missing.output, /new dispatch requires a readable .*AGENTS\.override\.md/);
    assert.equal(missing.stdout, "");

    writeFileSync(join(fixture.root, "AGENTS.override.md"), "   \n");
    const empty = runSeat(["dispatch", ...args], { noOverride: true });
    assert.equal(empty.status, 1);
    assert.match(empty.output, /new dispatch requires a non-empty .*AGENTS\.override\.md/);
    assert.equal(empty.stdout, "");

    writeFileSync(join(fixture.root, "AGENTS.override.md"), "# Rules\n");
    const ok = runSeat(["dispatch", ...args], { noOverride: true });
    assert.equal(ok.status, 0, ok.output);
    assert.equal(JSON.parse(ok.stdout).cwd, realpathSync(fixture.root));
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("resume and preview do not check AGENTS.override.md", () => {
  const fixture = makeOrcaFixture();
  try {
    const env = orcaEnv(
      [{ handle: "term_free", verdict: "live", connected: true, writable: true }],
      [{ terminalHandle: "term_free", state: "done", title: "old task" }]
    );
    const args = [
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--terminal",
      "term_free",
      "--keep-open",
      "close",
      "--worktree",
      fixture.worktree,
      "--spec-file",
      fixture.specPath,
    ];
    const preview = previewJson(args, env);
    assert.deepEqual(preview.idleSubagents, [{ handle: "term_free", title: "old task" }]);
    const dispatch = runSeat(["dispatch", ...args], { env, noOverride: true });
    assert.equal(dispatch.status, 0, dispatch.output);
    assert.ok(JSON.parse(dispatch.stdout).result.argv.includes("--terminal"));
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("--worktree must be an existing directory path, not a selector", () => {
  const fixture = makeFixture();
  try {
    const args = [
      "preview",
      "--repo",
      fixture.root,
      "--role",
      "executor",
      "--terminal",
      "new",
      "--keep-open",
      "close",
    ];
    for (const selector of ["current", "active", `path:${fixture.root}`, join(fixture.root, "missing")]) {
      const result = runSeat([...args, "--worktree", selector]);
      assert.equal(result.status, 1, selector);
      assert.match(result.output, /--worktree must be an existing directory/, selector);
    }
    const ok = runSeat([...args, "--worktree", fixture.root]);
    assert.equal(ok.status, 0, ok.output);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
