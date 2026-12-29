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
  node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base] \\
    --tool <delivery-gate.mjs> --repo <target-repo> --config <config-file> --evidence-root <root> \\
    [--issue <slug>] [--candidate-sha <sha>]
  node .rope/scripts/prepare-worktree-brief.mjs <worktree> verifier <issue-file> [base] \\
    --merge-evidence <coordinator-worktree> <issue-slug> <candidate-sha>

Run from the project checkout root that contains .rope/scripts/.
role: executor | verifier | orchestrator
Pass an absolute issue-file path.
Writes <worktree>/${OVERRIDE_FILE} from the worktree entry file (AGENTS.md, or
CLAUDE.md when AGENTS.md is absent) by removing the complete
"## ${REMOVED_SECTION}" section, then appending "## Role contract"
(.rope/roles/<role>.md full text) and "## Task" (issue file full text, plus
optional "Base: <sha>"). Refuses to overwrite a tracked ${OVERRIDE_FILE} and
adds /${OVERRIDE_FILE} to the shared local git exclude.
External delivery mode (--tool/--repo/--config/--evidence-root together)
records the gate tool, target repository, explicit config file and evidence
root in the brief, and gives Verifier the canonical verdict path under
<evidence-root>/.rope/issues/<slug>/verdict-<candidateSha>.md.`);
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

function realGitWorktreeRoot(directoryArg, label) {
  const resolved = path.resolve(directoryArg);
  let real;
  try {
    real = fs.realpathSync(resolved);
    if (!fs.statSync(real).isDirectory()) fail(`${label} is not a directory: ${directoryArg}`);
  } catch {
    fail(`${label} not found: ${directoryArg}`);
  }
  const top = spawnSync("git", ["-C", real, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) fail(`Not a Git worktree root: ${directoryArg}`);
  let realTop;
  try {
    realTop = fs.realpathSync(top.stdout.trim());
  } catch {
    fail(`Not a Git worktree root: ${directoryArg}`);
  }
  if (real !== realTop) fail(`Not a Git worktree root: ${directoryArg}`);
  return real;
}

function parseBriefArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  const positionals = [];
  const options = {};
  const valueFlags = new Set([
    "--tool",
    "--repo",
    "--config",
    "--evidence-root",
    "--issue",
    "--candidate-sha",
    "--base",
  ]);
  let mergeEvidence = null;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--merge-evidence") {
      if (mergeEvidence) fail("duplicate --merge-evidence");
      if (index + 3 >= argv.length) {
        fail("--merge-evidence requires <coordinator-worktree> <issue-slug> <candidate-sha>");
      }
      mergeEvidence = [argv[index + 1], argv[index + 2], argv[index + 3]];
      index += 3;
      continue;
    }
    if (valueFlags.has(token)) {
      if (options[token] !== undefined) fail(`duplicate ${token}`);
      if (index + 1 >= argv.length) fail(`${token} requires a value`);
      options[token] = argv[++index];
      continue;
    }
    if (token.startsWith("--")) fail(`unknown argument: ${token}`);
    positionals.push(token);
  }
  if (positionals.length < 3 || positionals.length > 4) {
    usage();
    fail("expected <worktree> <role> <issue-file> [base]");
  }
  const [worktreeArg, role, issueArg, positionalBase] = positionals;
  if (!ROLES.has(role)) {
    fail(`role must be one of executor, verifier, orchestrator: ${role}`);
  }
  if (positionalBase !== undefined && options["--base"] !== undefined) {
    fail("base given both positionally and with --base");
  }
  const deliveryFlags = ["--tool", "--repo", "--config", "--evidence-root"];
  const presentDelivery = deliveryFlags.filter((flag) => options[flag] !== undefined);
  if (presentDelivery.length > 0 && presentDelivery.length !== deliveryFlags.length) {
    fail("--tool, --repo, --config, and --evidence-root must be passed together in external delivery mode");
  }
  if (mergeEvidence && presentDelivery.length === deliveryFlags.length) {
    fail("use either external delivery flags or --merge-evidence, not both");
  }
  if ((options["--issue"] !== undefined || options["--candidate-sha"] !== undefined) && presentDelivery.length !== deliveryFlags.length) {
    fail("--issue and --candidate-sha require the four external delivery flags");
  }
  return {
    worktreeArg,
    role,
    issueArg,
    baseArg: positionalBase ?? options["--base"],
    options,
    mergeEvidence,
  };
}

function resolveDeliveryContext(parsed, worktree, role, issueFile) {
  if (parsed.mergeEvidence) {
    if (role !== "verifier") fail("--merge-evidence is only valid with the verifier role");
    const [coordinatorArg, slug, candidateArg] = parsed.mergeEvidence;
    if (!coordinatorArg || !coordinatorArg.trim()) {
      fail("--merge-evidence requires <coordinator-worktree> <issue-slug> <candidate-sha>");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) fail(`Unsafe issue slug: ${slug}`);
    const candidateSha = candidateArg.trim().toLowerCase();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidateSha)) {
      fail(`Candidate must be a full 40 or 64 hex commit SHA: ${candidateArg}`);
    }
    const coordinator = realGitWorktreeRoot(coordinatorArg.trim(), "Coordinator worktree");
    return {
      mergeEvidence: {
        coordinator,
        issueSlug: slug,
        candidateSha,
        verdictFile: path.join(coordinator, ".rope", "issues", slug, `verdict-${candidateSha}.md`),
      },
    };
  }
  const { options } = parsed;
  if (options["--tool"] === undefined) return {};
  const toolArg = path.resolve(options["--tool"]);
  if (!fs.existsSync(toolArg) || !fs.statSync(toolArg).isFile()) {
    fail(`delivery tool not found: ${options["--tool"]}`);
  }
  const tool = fs.realpathSync(toolArg);
  const repo = realGitWorktreeRoot(options["--repo"], "Target repo");
  const configArg = path.resolve(options["--config"]);
  if (!fs.existsSync(configArg) || !fs.statSync(configArg).isFile()) {
    fail(`delivery config not found: ${options["--config"]}`);
  }
  const config = fs.realpathSync(configArg);
  const evidenceArg = path.resolve(options["--evidence-root"]);
  if (!fs.existsSync(evidenceArg) || !fs.statSync(evidenceArg).isDirectory()) {
    fail(`evidence root is not a directory: ${options["--evidence-root"]}`);
  }
  const evidenceRoot = fs.realpathSync(evidenceArg);
  let slug = options["--issue"];
  if (slug !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) {
    fail(`Unsafe issue slug: ${slug}`);
  }
  if (!slug) {
    const forward = issueFile.replace(/\\/g, "/");
    const match = /\/\.rope\/issues\/([^/]+)\//.exec(forward);
    if (match) slug = match[1];
  }
  if (!slug) fail("cannot determine issue slug; pass --issue <slug> or an issue file under .rope/issues/<slug>/");
  let candidateSha = options["--candidate-sha"] !== undefined ? options["--candidate-sha"].trim().toLowerCase() : null;
  if (candidateSha !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidateSha)) {
    fail(`Candidate must be a full 40 or 64 hex commit SHA: ${options["--candidate-sha"]}`);
  }
  let verdictFile = null;
  if (role === "verifier") {
    if (!candidateSha) {
      const head = spawnSync("git", ["-C", worktree, "rev-parse", "HEAD"], { encoding: "utf8" });
      candidateSha = head.status === 0 ? head.stdout.trim().toLowerCase() : "";
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidateSha)) {
        fail("cannot resolve Verifier worktree HEAD; pass --candidate-sha <sha>");
      }
    }
    verdictFile = path.join(evidenceRoot, ".rope", "issues", slug, `verdict-${candidateSha}.md`);
  }
  return {
    deliveryContext: {
      tool,
      repo,
      config,
      evidenceRoot,
      slug,
      candidateSha,
      verdictFile,
    },
  };
}

function main() {
  const parsed = parseBriefArgs(process.argv.slice(2));
  if (parsed.help) {
    usage();
    return;
  }
  const { worktreeArg, role, issueArg, baseArg } = parsed;
  const worktree = path.resolve(worktreeArg);
  if (!fs.existsSync(worktree) || !fs.statSync(worktree).isDirectory()) {
    fail(`worktree is not a directory: ${worktree}`);
  }
  const issueFile = path.resolve(issueArg);
  const context = resolveDeliveryContext(parsed, worktree, role, issueFile);
  const agentsFile = entryFile(worktree);
  const roleFile = path.join(projectRoot, ".rope", "roles", `${role}.md`);
  const agentsText = readNonEmpty(agentsFile, `worktree ${path.basename(agentsFile)}`);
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
  if (context.deliveryContext) {
    const delivery = context.deliveryContext;
    const lines = [
      `Delivery tool: \`${delivery.tool}\``,
      `Target repo: \`${delivery.repo}\``,
      `Delivery config: \`${delivery.config}\``,
      `Evidence root: \`${delivery.evidenceRoot}\``,
      `Issue slug: \`${delivery.slug}\``,
    ];
    if (delivery.verdictFile) {
      lines.push(
        `Merge evidence: write the final independent verdict directly to \`${delivery.verdictFile}\` for candidate \`${delivery.candidateSha}\`.`,
      );
    }
    output += `\n${lines.join("\n")}\n`;
  }
  if (context.mergeEvidence) {
    const merge = context.mergeEvidence;
    output += `\nMerge evidence: write the final independent verdict directly to \`${merge.verdictFile}\` for candidate \`${merge.candidateSha}\`.\n`;
  }

  const dest = path.join(worktree, OVERRIDE_FILE);
  fs.writeFileSync(dest, output, "utf8");
  addLocalExclude(worktree, OVERRIDE_FILE);
  console.log(`Wrote ${dest}`);
}

main();
