#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..", "..");
const OVERRIDE_FILE = "AGENTS.override.md";
const ROLES = new Set(["executor", "verifier", "orchestrator"]);
const REMOVED_SECTION = "多代理流程";

function usage() {
  console.log(`prepare-worktree-brief
Usage:
  node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]

role: executor | verifier | orchestrator
Writes <worktree>/${OVERRIDE_FILE} from <worktree>/AGENTS.md by removing the
complete "## ${REMOVED_SECTION}" section, then appending "## Role contract"
(.rope/roles/<role>.md full text) and "## Task" (issue file full text, plus
optional "Base: <sha>"). Refuses to overwrite a tracked ${OVERRIDE_FILE}.`);
}

function fail(message) {
  console.error(`prepare-worktree-brief: ${message}`);
  process.exit(1);
}

function readNonEmpty(filePath, label) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    fail(`cannot read ${label} (${filePath}): ${error.message}`);
  }
  if (!text.trim()) fail(`${label} is empty: ${filePath}`);
  return text;
}

function isTracked(worktree, relPath) {
  const inside = spawnSync("git", ["-C", worktree, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
  });
  if (inside.status !== 0 || inside.stdout.trim() !== "true") return false;
  const result = spawnSync("git", ["-C", worktree, "ls-files", "--error-unmatch", "--", relPath], {
    encoding: "utf8",
  });
  return result.status === 0;
}

function stripSection(text, title) {
  const lines = text.split("\n");
  const kept = [];
  let skipping = false;
  let fence = null;
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      if (!skipping) kept.push(raw);
      continue;
    }
    if (fence === null) {
      const heading = line.match(/^(#{1,6})\s+(.*?)\s*$/);
      if (heading) {
        const level = heading[1].length;
        if (skipping && level <= 2) skipping = false;
        if (!skipping && level === 2 && heading[2] === title) {
          skipping = true;
          continue;
        }
      }
    }
    if (!skipping) kept.push(raw);
  }
  return kept.join("\n");
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    usage();
    return;
  }
  if (argv.length < 3 || argv.length > 4) {
    usage();
    fail("expected <worktree> <role> <issue-file> [base]");
  }
  const [worktreeArg, role, issueArg, baseArg] = argv;
  if (!ROLES.has(role)) {
    fail(`role must be one of executor, verifier, orchestrator: ${role}`);
  }
  const worktree = path.resolve(worktreeArg);
  if (!fs.existsSync(worktree) || !fs.statSync(worktree).isDirectory()) {
    fail(`worktree is not a directory: ${worktree}`);
  }
  const issueFile = path.resolve(issueArg);
  const agentsFile = path.join(worktree, "AGENTS.md");
  const roleFile = path.join(projectRoot, ".rope", "roles", `${role}.md`);
  const agentsText = readNonEmpty(agentsFile, "worktree AGENTS.md");
  const roleText = readNonEmpty(roleFile, `role contract ${path.relative(projectRoot, roleFile)}`);
  const issueText = readNonEmpty(issueFile, "issue file");

  let base = null;
  if (baseArg !== undefined) {
    base = baseArg.trim();
    if (!base || /[\r\n]/.test(base)) {
      fail("base must be a single non-empty token when provided");
    }
  }

  if (isTracked(worktree, OVERRIDE_FILE)) {
    fail(`refusing to overwrite tracked ${OVERRIDE_FILE} in ${worktree}`);
  }

  let output = stripSection(agentsText, REMOVED_SECTION);
  if (!output.endsWith("\n")) output += "\n";
  output += `\n## Role contract\n\n${roleText}`;
  if (!output.endsWith("\n")) output += "\n";
  output += `\n## Task\n\n${issueText}`;
  if (!output.endsWith("\n")) output += "\n";
  if (base) output += `\nBase: ${base}\n`;

  const dest = path.join(worktree, OVERRIDE_FILE);
  fs.writeFileSync(dest, output, "utf8");
  console.log(`Wrote ${dest}`);
}

main();
