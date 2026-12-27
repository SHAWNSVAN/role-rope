#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const kitDir = path.resolve(scriptDir, "..", "references", "role-kit");
const rolesSrc = path.join(kitDir, "roles");
const START = "<!-- role-rope:start -->";
const END = "<!-- role-rope:end -->";

function usage() {
  console.log(`rope-init role kit

Usage:
  node install-roles.mjs [--target <repo-root>]

Renders .rope/roles/*.md from .rope/config.json when missing, copies the
project scripts to .rope/scripts/, and merges the rendered role kit entry block
into AGENTS.md, or CLAUDE.md when only that file exists.
`);
}

function parseTarget(argv) {
  const index = argv.indexOf("--target");
  if (index === -1) return process.cwd();
  const value = argv[index + 1];
  if (!value) throw new Error("--target requires a directory");
  return path.resolve(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validateSeat(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return `config.${label} must be an object with host, model, thinking`;
  }
  for (const field of ["host", "model", "thinking"]) {
    if (!isNonEmptyString(value[field])) {
      return `config.${label}.${field} must be a non-empty string`;
    }
  }
  return null;
}

function validateAgentsConfig(value) {
  if (!value.agents || typeof value.agents !== "object" || Array.isArray(value.agents)) {
    return "config.agents is required; run rope-init to ask the user for coding/reasoning executor, text/office executor, orchestrator, and verifier seats while keeping existing config values";
  }
  for (const role of ["executor", "executorText", "orchestrator"]) {
    const failure = validateSeat(value.agents[role], `agents.${role}`);
    if (failure) return failure;
  }
  if (!Array.isArray(value.agents.verifier) || value.agents.verifier.length === 0) {
    return "config.agents.verifier must be a non-empty ordered array of seats";
  }
  for (let index = 0; index < value.agents.verifier.length; index += 1) {
    const failure = validateSeat(value.agents.verifier[index], `agents.verifier[${index}]`);
    if (failure) return failure;
  }
  if (!value.dispatch || typeof value.dispatch !== "object" || Array.isArray(value.dispatch)) {
    return "config.dispatch is required; run rope-init to choose a detected dispatch preset (or the advanced custom path) while keeping existing config values";
  }
  for (const field of ["command", "agent", "promptPrefix", "closeCommand", "resumeCommand"]) {
    if (!isNonEmptyString(value.dispatch[field])) {
      return `config.dispatch.${field} must be a non-empty string`;
    }
  }
  return null;
}

function validateDeliveryConfig(value) {
  const delivery = value.delivery;
  if (delivery === undefined) return null;
  if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)) {
    return "config.delivery must be an object";
  }
  for (const field of ["mainBranch", "remote", "publishCommand", "versionCommand", "tagPrefix"]) {
    if (delivery[field] !== undefined && !isNonEmptyString(delivery[field])) {
      return `config.delivery.${field} must be a non-empty string`;
    }
  }
  return null;
}

function loadConfig(target) {
  const configPath = path.join(target, ".rope", "config.json");
  if (!fs.existsSync(configPath)) {
    return { ok: false, error: "missing .rope/config.json" };
  }
  let value;
  try {
    value = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    return { ok: false, error: `cannot read .rope/config.json: ${error.message}` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "invalid .rope/config.json: config must be a JSON object" };
  }
  const failure = validateAgentsConfig(value) ?? validateDeliveryConfig(value);
  if (failure) return { ok: false, error: `invalid .rope/config.json: ${failure}` };
  return { ok: true, config: value };
}

function renderTemplate(text, config) {
  const seats = config.agents.verifier
    .map((seat) => `\`${seat.host}/${seat.model}\` (thinking: \`${seat.thinking}\`)`)
    .join(" -> ");
  const values = {
    "executor.host": config.agents.executor.host,
    "executor.model": config.agents.executor.model,
    "executor.thinking": config.agents.executor.thinking,
    "executorText.host": config.agents.executorText.host,
    "executorText.model": config.agents.executorText.model,
    "executorText.thinking": config.agents.executorText.thinking,
    "orchestrator.host": config.agents.orchestrator.host,
    "orchestrator.model": config.agents.orchestrator.model,
    "orchestrator.thinking": config.agents.orchestrator.thinking,
    "verifier.seats": seats,
    "dispatch.command": config.dispatch.command,
    "dispatch.agent": config.dispatch.agent,
    "dispatch.promptPrefix": config.dispatch.promptPrefix,
    "dispatch.closeCommand": config.dispatch.closeCommand,
    "dispatch.resumeCommand":
      config.dispatch.resumeCommand === "none"
        ? "宿主未提供恢复命令，无需执行"
        : `\`${config.dispatch.resumeCommand}\``,
  };
  return text.replace(/\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g, (match, key) => {
    if (!Object.hasOwn(values, key)) {
      throw new Error(`unknown template placeholder: ${match}`);
    }
    return values[key];
  });
}

function templateBody(config) {
  const text = fs.readFileSync(path.join(kitDir, "AGENTS.md"), "utf8");
  return renderTemplate(text, config).replace(/^# .*\n+/, "").trimEnd();
}

function renderBlock(body) {
  return `${START}\n${body}\n${END}`;
}

function mergeEntry(target, block) {
  const agents = path.join(target, "AGENTS.md");
  const claude = path.join(target, "CLAUDE.md");
  const entry = fs.existsSync(agents)
    ? agents
    : fs.existsSync(claude)
      ? claude
      : agents;

  if (!fs.existsSync(entry)) {
    fs.writeFileSync(entry, `# 项目指令\n\n${block}\n`);
    return { entry, status: "created" };
  }

  const original = fs.readFileSync(entry, "utf8");
  const start = original.indexOf(START);
  const end = original.indexOf(END);
  let updated;
  if (start === -1 && end === -1) {
    const separator =
      original.length === 0
        ? ""
        : original.endsWith("\n\n")
          ? ""
          : original.endsWith("\n")
            ? "\n"
            : "\n\n";
    updated = original + separator + block + "\n";
  } else if (start !== -1 && end > start) {
    updated = original.slice(0, start) + block + original.slice(end + END.length);
  } else {
    throw new Error(`malformed role-rope block in ${entry}`);
  }

  if (updated === original) return { entry, status: "unchanged" };
  fs.writeFileSync(entry, updated);
  return { entry, status: "updated" };
}

function installRoles(target, config) {
  const rolesDest = path.join(target, ".rope", "roles");
  const files = fs
    .readdirSync(rolesSrc, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
  const rendered = files.map((name) => ({
    name,
    body: renderTemplate(fs.readFileSync(path.join(rolesSrc, name), "utf8"), config),
  }));
  fs.mkdirSync(rolesDest, { recursive: true });
  let created = 0;
  let preserved = 0;
  for (const { name, body } of rendered) {
    const dest = path.join(rolesDest, name);
    if (fs.existsSync(dest)) {
      preserved += 1;
      continue;
    }
    fs.writeFileSync(dest, body);
    created += 1;
  }
  return { rolesDest, created, preserved };
}

function installScripts(target) {
  const scriptsDest = path.join(target, ".rope", "scripts");
  const ropeGoScripts = path.resolve(scriptDir, "..", "..", "rope-go", "scripts");
  const sources = [
    { src: path.join(ropeGoScripts, "delivery-gate.mjs"), name: "delivery-gate.mjs" },
    { src: path.join(scriptDir, "prepare-worktree-brief.mjs"), name: "prepare-worktree-brief.mjs" },
  ];
  const bodies = sources.map(({ src, name }) => {
    if (!fs.existsSync(src)) throw new Error(`missing script source: ${src}`);
    return { name, body: fs.readFileSync(src) };
  });
  fs.mkdirSync(scriptsDest, { recursive: true });
  for (const { name, body } of bodies) {
    const dest = path.join(scriptsDest, name);
    fs.writeFileSync(dest, body);
    fs.chmodSync(dest, 0o755);
  }
  fs.rmSync(path.join(scriptsDest, "merge-gate.mjs"), { force: true });
  fs.rmSync(path.join(scriptsDest, "agent-monitor.mjs"), { force: true });
  return scriptsDest;
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  usage();
  process.exit(0);
}

const target = parseTarget(argv);
if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
  console.error(`Target is not a directory: ${target}`);
  process.exit(1);
}

function failureDetail(result, output) {
  const tail = output.length > 800 ? output.slice(-800) : output;
  const status =
    result.status === null ? `signal ${result.signal}` : `exit ${result.status}`;
  const error = result.error ? ` (${result.error.message})` : "";
  return `(${status})${error}${tail ? `: ${tail}` : ""}`;
}

function verifyInit(target) {
  const configPath = path.join(target, ".rope", "config.json");
  if (!fs.existsSync(configPath)) {
    return "missing .rope/config.json";
  }

  const gateScript = path.join(target, ".rope", "scripts", "delivery-gate.mjs");
  const dryRun = spawnSync(process.execPath, [gateScript, "dry-run", "--repo", target], {
    cwd: target,
    encoding: "utf8",
  });
  if (dryRun.status !== 0) {
    const output = `${dryRun.stdout ?? ""}${dryRun.stderr ?? ""}`.trim();
    return `dry-run failed ${failureDetail(dryRun, output)}`;
  }

  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    return `cannot read .rope/config.json: ${error.message}`;
  }
  const check = spawnSync(config.check, {
    cwd: target,
    shell: true,
    encoding: "utf8",
  });
  if (check.status !== 0) {
    const output = `${check.stdout ?? ""}${check.stderr ?? ""}`.trim();
    return `check command failed ${failureDetail(check, output)}`;
  }
  return null;
}

const loaded = loadConfig(target);
if (!loaded.ok) {
  console.log(`初始化未完成: ${loaded.error}`);
  process.exit(1);
}

let rendered;
try {
  rendered = {
    block: renderBlock(templateBody(loaded.config)),
    roles: installRoles(target, loaded.config),
    scriptsDest: installScripts(target),
  };
} catch (error) {
  console.log(`初始化未完成: ${error.message}`);
  process.exit(1);
}
const { rolesDest, created, preserved } = rendered.roles;
const { entry, status } = mergeEntry(target, rendered.block);
console.log(
  `Installed role kit to ${target}: ${path.relative(target, rolesDest)} (${created} created, ${preserved} preserved); ${path.relative(target, rendered.scriptsDest)} copied; ${path.relative(target, entry)} ${status}.`
);

const failure = verifyInit(target);
if (failure) {
  console.log(`初始化未完成: ${failure}`);
  process.exitCode = 1;
} else {
  console.log("初始化完成");
}
