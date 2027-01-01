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
  node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file>
Run from the project checkout root that contains .rope/scripts/.
role: executor | verifier | orchestrator
<issue-file> is kept for compatibility and must be a readable regular file;
its body is ignored. Task content and Base/delivery metadata belong in the
dispatch spec/brief passed to dispatch-seat --spec-file.
Writes <worktree>/${OVERRIDE_FILE} from the worktree entry file (AGENTS.md, or
CLAUDE.md when AGENTS.md is absent) by removing the complete
"## ${REMOVED_SECTION}" section, then appending "## Role contract"
(.rope/roles/<role>.md full text). Refuses to overwrite a tracked
${OVERRIDE_FILE} and adds /${OVERRIDE_FILE} to the shared local git exclude.`);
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

function entryFile(worktree) {
  const agents = path.join(worktree, "AGENTS.md");
  if (fs.existsSync(agents)) return agents;
  const claude = path.join(worktree, "CLAUDE.md");
  if (fs.existsSync(claude)) return claude;
  fail(`cannot read worktree AGENTS.md or CLAUDE.md in ${worktree}`);
}

function addLocalExclude(worktree, relPath) {
  const common = spawnSync("git", ["-C", worktree, "rev-parse", "--git-common-dir"], {
    encoding: "utf8",
  });
  if (common.status !== 0) return null;
  const excludePath = path.join(path.resolve(worktree, common.stdout.trim()), "info", "exclude");
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  let text = "";
  try {
    text = fs.readFileSync(excludePath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const pattern = `/${relPath}`;
  if (text.split(/\r?\n/).some((line) => line.trim() === pattern)) return excludePath;
  const separator = text && !text.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(excludePath, `${text}${separator}${pattern}\n`, "utf8");
  return excludePath;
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

function parseArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  if (argv.some((token) => token.startsWith("--"))) {
    fail(`unknown argument: ${argv.find((token) => token.startsWith("--"))}`);
  }
  if (argv.length !== 3) {
    usage();
    fail("expected <worktree> <role> <issue-file>");
  }
  const [worktreeArg, role, issueArg] = argv;
  if (!ROLES.has(role)) {
    fail(`role must be one of executor, verifier, orchestrator: ${role}`);
  }
  return { worktreeArg, role, issueArg };
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    usage();
    return;
  }
  const { worktreeArg, role, issueArg } = parsed;
  const worktree = path.resolve(worktreeArg);
  if (!fs.existsSync(worktree) || !fs.statSync(worktree).isDirectory()) {
    fail(`worktree is not a directory: ${worktree}`);
  }
  const issueFile = path.resolve(issueArg);
  readNonEmpty(issueFile, "issue file");
  const agentsFile = entryFile(worktree);
  const roleFile = path.join(projectRoot, ".rope", "roles", `${role}.md`);
  const agentsText = readNonEmpty(agentsFile, `worktree ${path.basename(agentsFile)}`);
  const roleText = readNonEmpty(roleFile, `role contract ${path.relative(projectRoot, roleFile)}`);

  if (isTracked(worktree, OVERRIDE_FILE)) {
    fail(`refusing to overwrite tracked ${OVERRIDE_FILE} in ${worktree}`);
  }

  let output = stripSection(agentsText, REMOVED_SECTION);
  if (!output.endsWith("\n")) output += "\n";
  output += `\n## Role contract\n\n${roleText}`;
  if (!output.endsWith("\n")) output += "\n";
  const dest = path.join(worktree, OVERRIDE_FILE);
  fs.writeFileSync(dest, output, "utf8");
  addLocalExclude(worktree, OVERRIDE_FILE);
  console.log(`Wrote ${dest}`);
}

main();
