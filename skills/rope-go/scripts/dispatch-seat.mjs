#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const PLACEHOLDERS = new Set([
  "repo",
  "role",
  "harness",
  "host",
  "model",
  "thinking",
  "family",
  "worktree",
  "specFile",
  "spec",
  "title",
  "executorModel",
]);

function usage() {
  console.log(`dispatch-seat

Usage:
  node .rope/scripts/dispatch-seat.mjs preview --repo <root> --role <executor|executorText|orchestrator|verifier> [--executor-model <model>] [--worktree <selector>] [--spec-file <path>] [--title <text>] [--json]
  node .rope/scripts/dispatch-seat.mjs dispatch --repo <root> --role <executor|executorText|orchestrator|verifier> [--executor-model <model>] --worktree <selector> --spec-file <path> [--title <text>] [--json]

preview selects one seat, prints its full argv, and starts nothing. dispatch uses
the same selection and argv and starts the harness directly without a shell or
runtime limit.
The local failure file is <repo>/.rope/seat-failures.local.tsv, owned by the
initiating worktree and read-only to this tool. Existing-window reply, follow-up,
and recovery remain native host commands; this tool only previews and starts new
dispatches.`);
}

function fail(message) {
  const error = new Error(message);
  error.isInputError = true;
  throw error;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function parseArgs(argv) {
  if (argv.length === 0) fail("missing command; expected preview or dispatch");
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  const command = argv[0];
  if (command !== "preview" && command !== "dispatch") {
    fail(`unsupported command "${command}"; only preview and dispatch are supported`);
  }
  const valueFlags = new Set([
    "--repo",
    "--role",
    "--executor-model",
    "--worktree",
    "--spec-file",
    "--title",
  ]);
  const options = { command, json: false };
  for (let index = 1; index < argv.length; index += 1) {
    let token = argv[index];
    let inlineValue;
    const equals = token.indexOf("=");
    if (token.startsWith("--") && equals !== -1) {
      inlineValue = token.slice(equals + 1);
      token = token.slice(0, equals);
    }
    if (token === "--json") {
      if (inlineValue !== undefined) fail("--json does not take a value");
      options.json = true;
      continue;
    }
    if (!valueFlags.has(token)) {
      fail(
        `unknown option "${token}" for ${command}; existing-window reply, follow-up, and recovery use native host commands`
      );
    }
    const value = inlineValue !== undefined ? inlineValue : argv[++index];
    if (value === undefined) fail(`${token} requires a value`);
    const key = token.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (Object.hasOwn(options, key)) fail(`duplicate option ${token}`);
    options[key] = value;
  }
  return options;
}

function validateHarnessTemplate(name, template) {
  if (!Array.isArray(template) || template.length === 0) {
    fail(`config.harnesses.${name} must be a non-empty argv array`);
  }
  for (let index = 0; index < template.length; index += 1) {
    const element = template[index];
    if (typeof element !== "string") {
      fail(`config.harnesses.${name}[${index}] must be a string`);
    }
    if (index === 0 && !isNonEmptyString(element)) {
      fail(`config.harnesses.${name}[0] must be a non-empty executable`);
    }
    for (const match of element.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)) {
      if (!PLACEHOLDERS.has(match[1])) {
        fail(`config.harnesses.${name}[${index}] contains unknown placeholder {${match[1]}}`);
      }
    }
  }
}

function validateSeat(seat, label, harnesses) {
  if (!isObject(seat)) {
    fail(`config.agents.${label} must be an object with harness, host, model, thinking, and family`);
  }
  for (const field of ["harness", "host", "model", "thinking", "family"]) {
    if (!isNonEmptyString(seat[field])) {
      fail(`config.agents.${label}.${field} must be a non-empty string`);
    }
  }
  if (!Object.hasOwn(harnesses, seat.harness)) {
    fail(`config.agents.${label}.harness references unknown harness "${seat.harness}"`);
  }
  return {
    harness: seat.harness,
    host: seat.host.trim(),
    model: seat.model.trim(),
    thinking: seat.thinking.trim(),
    family: seat.family.trim(),
  };
}

function loadConfig(repoRoot) {
  const configPath = path.join(repoRoot, ".rope", "config.json");
  let text;
  try {
    text = fs.readFileSync(configPath, "utf8");
  } catch (error) {
    fail(`cannot read ${configPath}: ${error.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    fail(`invalid JSON in ${configPath}: ${error.message}`);
  }
  if (!isObject(raw)) fail("config must be a JSON object");
  if (Object.hasOwn(raw, "transports")) {
    fail("config.transports is no longer supported; configure config.harnesses and per-seat harness");
  }
  if (Object.hasOwn(raw, "heterogeneity")) {
    fail("config.heterogeneity is no longer supported; put family directly on each agents seat");
  }
  if (!isObject(raw.harnesses) || Object.keys(raw.harnesses).length === 0) {
    fail("config.harnesses must be a non-empty object mapping harness names to argv arrays");
  }
  for (const [name, template] of Object.entries(raw.harnesses)) {
    if (!isNonEmptyString(name)) fail("config.harnesses names must be non-empty strings");
    validateHarnessTemplate(name, template);
  }
  if (!isObject(raw.agents)) {
    fail("config.agents must be an object with executor, executorText, orchestrator, and verifier seats");
  }
  const agents = {};
  for (const role of ["executor", "executorText", "orchestrator"]) {
    agents[role] = validateSeat(raw.agents[role], role, raw.harnesses);
  }
  if (!Array.isArray(raw.agents.verifier) || raw.agents.verifier.length === 0) {
    fail("config.agents.verifier must be a non-empty ordered array of seats");
  }
  agents.verifier = raw.agents.verifier.map((seat, index) =>
    validateSeat(seat, `verifier[${index}]`, raw.harnesses)
  );
  if (raw.dispatch !== undefined) {
    if (!isObject(raw.dispatch)) fail("config.dispatch must be an object when present");
    if (Object.hasOwn(raw.dispatch, "timeoutMs")) {
      fail("config.dispatch.timeoutMs is no longer supported; dispatch-seat imposes no runtime limit");
    }
  }
  return { agents, harnesses: raw.harnesses };
}

function seatLabel(seat) {
  return `${seat.host}/${seat.model}`;
}

function seatKey(label) {
  const slash = label.indexOf("/");
  if (slash <= 0 || slash === label.length - 1) return null;
  const host = label.slice(0, slash).trim();
  const model = label.slice(slash + 1).trim();
  if (!host || !model) return null;
  return `${host}\u0000${model}`;
}

function parseFailureTime(value, lineNumber) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    fail(`invalid recovery time on line ${lineNumber} of seat-failures.local.tsv: expected ISO 8601 with timezone, got "${value}"`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    fail(`invalid recovery time on line ${lineNumber} of seat-failures.local.tsv: "${value}"`);
  }
  return parsed;
}

function readLocalFailures(repoRoot, nowMs) {
  const filePath = path.join(repoRoot, ".rope", "seat-failures.local.tsv");
  if (!fs.existsSync(filePath)) return { filePath, active: new Map() };
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    fail(`cannot read ${filePath}: ${error.message}`);
  }
  const active = new Map();
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") continue;
    const lineNumber = index + 1;
    const fields = line.split("\t");
    if (fields.length !== 3) {
      fail(`invalid line ${lineNumber} in ${filePath}: expected 3 tab-separated fields`);
    }
    const seat = fields[0].trim();
    const reason = fields[1].trim();
    const recoverAt = fields[2].trim();
    const key = seatKey(seat);
    if (!key) fail(`invalid seat "${seat}" on line ${lineNumber} in ${filePath}: expected host/model`);
    if (!reason) fail(`missing reason on line ${lineNumber} in ${filePath}`);
    if (recoverAt === "") {
      active.set(key, { seat, reason, recoverAt: "" });
      continue;
    }
    const recoverMs = parseFailureTime(recoverAt, lineNumber);
    if (recoverMs > nowMs) {
      active.set(key, { seat, reason, recoverAt });
    }
  }
  return { filePath, active };
}

function lookupExecutorFamily(config, model) {
  if (!isNonEmptyString(model)) {
    fail("verifier selection requires --executor-model <model>");
  }
  const wanted = model.trim();
  const seats = [
    config.agents.executor,
    config.agents.executorText,
    config.agents.orchestrator,
    ...config.agents.verifier,
  ];
  const matches = seats.filter((seat) => seat.model === wanted);
  if (matches.length === 0) {
    fail(`unknown executor model "${wanted}": not present in configured agents seats`);
  }
  const families = [...new Set(matches.map((seat) => seat.family))];
  if (families.length !== 1) {
    fail(`executor model "${wanted}" has conflicting families: ${families.join(", ")}`);
  }
  return families[0];
}

function selectSeat({ config, options, failures }) {
  const role = options.role;
  if (!role) fail("--role is required");
  if (role !== "verifier") {
    if (!["executor", "executorText", "orchestrator"].includes(role)) {
      fail(`unknown role "${role}"; expected executor, executorText, orchestrator, or verifier`);
    }
    if (options.executorModel !== undefined) {
      fail("--executor-model is only accepted for --role verifier");
    }
    const seat = config.agents[role];
    const label = seatLabel(seat);
    const failure = failures.active.get(seatKey(label));
    if (failure) {
      fail(`no available ${role} seat: ${label} is marked failed in ${failures.filePath}: ${failure.reason}`);
    }
    return { seat, skipped: [] };
  }
  const executorFamily = lookupExecutorFamily(config, options.executorModel);
  const skipped = [];
  for (const seat of config.agents.verifier) {
    const label = seatLabel(seat);
    const sameFamily = seat.family === executorFamily;
    const failure = failures.active.get(seatKey(label));
    if (sameFamily && failure) {
      skipped.push({ seat: label, reason: "same-family and local-failure" });
      continue;
    }
    if (sameFamily) {
      skipped.push({ seat: label, reason: "same-family" });
      continue;
    }
    if (failure) {
      skipped.push({ seat: label, reason: `local-failure: ${failure.reason}` });
      continue;
    }
    return { seat, skipped };
  }
  const detail = skipped.map((entry) => `${entry.seat} (${entry.reason})`).join("; ");
  fail(`no available verifier seat; skipped: ${detail || "none"}`);
}

function resolveWorktreeDirectory(worktree, repoRoot) {
  if (worktree === "current" || worktree === "active") return process.cwd();
  let candidate = worktree;
  if (candidate.startsWith("path:")) candidate = candidate.slice("path:".length);
  const resolved = path.resolve(process.cwd(), candidate);
  try {
    if (fs.statSync(resolved).isDirectory()) return resolved;
  } catch {
    // selectors other than filesystem paths are passed through in argv
  }
  return repoRoot;
}

function resolveSpec(options, command) {
  if (!options.specFile) {
    if (command === "dispatch") fail("dispatch requires --spec-file <path>");
    return { specFile: "<spec-file>", spec: "<spec>" };
  }
  const specFile = path.resolve(process.cwd(), options.specFile);
  try {
    const stat = fs.statSync(specFile);
    if (!stat.isFile()) fail(`--spec-file is not a regular file: ${specFile}`);
    return { specFile, spec: fs.readFileSync(specFile, "utf8") };
  } catch (error) {
    if (error.isInputError) throw error;
    fail(`cannot read --spec-file ${specFile}: ${error.message}`);
  }
}

function buildLaunch({ command, options, config, repoRoot, seat }) {
  const harnessName = seat.harness;
  const template = config.harnesses[harnessName];
  if (!template) fail(`selected seat references unknown harness "${harnessName}"`);
  if (command === "dispatch") {
    if (!options.worktree) fail("dispatch requires --worktree <selector>");
  }
  const worktree = options.worktree ?? "current";
  const spec = resolveSpec(options, command);
  const title =
    options.title ??
    (options.specFile
      ? path.basename(options.specFile, path.extname(options.specFile))
      : options.role);
  const values = {
    repo: repoRoot,
    role: options.role,
    harness: harnessName,
    host: seat.host,
    model: seat.model,
    thinking: seat.thinking,
    family: seat.family,
    worktree,
    specFile: spec.specFile,
    spec: spec.spec,
    title,
    executorModel: options.executorModel ?? "",
  };
  const argv = template.map((element) =>
    element.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, key) => values[key])
  );
  if (!isNonEmptyString(argv[0])) fail(`harness "${harnessName}" produced an empty executable`);
  return {
    argv,
    cwd: resolveWorktreeDirectory(worktree, repoRoot),
  };
}

function describePreview(selection, launch, options) {
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          command: "preview",
          role: options.role,
          seat: selection.seat,
          seatLabel: seatLabel(selection.seat),
          argv: launch.argv,
          cwd: launch.cwd,
          skipped: selection.skipped,
        },
        null,
        2
      )
    );
    return;
  }
  console.log(`seat: ${seatLabel(selection.seat)}`);
  console.log(`harness: ${selection.seat.harness}`);
  console.log(`argv: ${JSON.stringify(launch.argv)}`);
  console.log(`cwd: ${launch.cwd}`);
  for (const entry of selection.skipped) {
    console.log(`skipped: ${entry.seat} (${entry.reason})`);
  }
}

function runDispatch(selection, launch) {
  const [executable, ...args] = launch.argv;
  console.error(`dispatch-seat: seat ${seatLabel(selection.seat)}`);
  console.error(`dispatch-seat: argv ${JSON.stringify(launch.argv)}`);
  const result = spawnSync(executable, args, {
    cwd: launch.cwd,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`dispatch-seat: failed to start harness ${JSON.stringify(executable)}: ${result.error.message}`);
    return 127;
  }
  if (result.signal) {
    console.error(`dispatch-seat: harness terminated by signal ${result.signal}`);
    return 1;
  }
  if (result.status !== 0) {
    console.error(`dispatch-seat: harness exited with status ${result.status}`);
    return result.status;
  }
  return 0;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  const repoRoot = path.resolve(options.repo ?? process.cwd());
  const config = loadConfig(repoRoot);
  const failures = readLocalFailures(repoRoot, Date.now());
  const selection = selectSeat({ config, options, failures });
  const launch = buildLaunch({ command: options.command, options, config, repoRoot, seat: selection.seat });
  if (options.command === "preview") {
    describePreview(selection, launch, options);
    return;
  }
  const status = runDispatch(selection, launch);
  process.exitCode = status;
}

try {
  main();
} catch (error) {
  console.error(`dispatch-seat: ${error.isInputError ? error.message : error.stack ?? error.message}`);
  process.exitCode = 1;
}
