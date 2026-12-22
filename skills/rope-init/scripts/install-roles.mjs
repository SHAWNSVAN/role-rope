#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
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

Installs .rope/roles/*.md when missing and merges the role kit entry block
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

function templateBody() {
  const text = fs.readFileSync(path.join(kitDir, "AGENTS.md"), "utf8");
  return text.replace(/^# .*\n+/, "").trimEnd();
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

function installRoles(target) {
  const rolesDest = path.join(target, ".rope", "roles");
  fs.mkdirSync(rolesDest, { recursive: true });
  const files = fs
    .readdirSync(rolesSrc, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
  let created = 0;
  let preserved = 0;
  for (const name of files) {
    const dest = path.join(rolesDest, name);
    if (fs.existsSync(dest)) {
      preserved += 1;
      continue;
    }
    fs.copyFileSync(path.join(rolesSrc, name), dest);
    created += 1;
  }
  return { rolesDest, created, preserved };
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

const { rolesDest, created, preserved } = installRoles(target);
const { entry, status } = mergeEntry(target, renderBlock(templateBody()));
console.log(
  `Installed role kit to ${target}: ${path.relative(target, rolesDest)} (${created} created, ${preserved} preserved); ${path.relative(target, entry)} ${status}.`
);
