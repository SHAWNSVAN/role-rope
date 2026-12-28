#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const SCHEMA_VERSION = 1;
const REQUIRED_PACKAGE_FILES = ["prd.md", "tasks.md", "e2e.md"];
const REQUIRED_BRIEF_FIELDS = [
  { name: "Issue/slice", labels: ["issue path", "issue", "slice id", "slice"], fallback: /\.rope\/issues\/[A-Za-z0-9_.-]+/ },
  { name: "Public behavior", labels: ["public behavior"], fallback: /\bpublic behavior\b/i },
  { name: "Behavior Contract", labels: ["behavior contract"], fallback: /\bbehavior contract\b/i },
  { name: "Constraint IDs", labels: ["constraint ids", "constraint id"], fallback: /\bconstraint ids?\b/i },
  { name: "Required reading", labels: ["required reading"], fallback: /\brequired reading\b/i },
  { name: "TDD mode", labels: ["tdd mode", "tdd"], fallback: /\btdd\b/i },
  {
    name: "Expected return shape",
    labels: ["expected return shape", "expected return", "return shape"],
    fallback: /\b(expected return|return shape)\b/i,
  },
  { name: "Required evidence", labels: ["required evidence", "required-evidence"], fallback: /\brequired[- ]evidence\b/i },
  { name: "Map path", labels: ["map path", "map"], fallback: /map\.md/i },
  { name: "Scope/owned files", labels: ["scope", "owned files"], fallback: /\b(scope|owned files)\b/i },
];
const REQUIRED_SLICE_FIELDS = [
  ["scope", "Scope"],
  ["owned files", "Owned files"],
  ["constraint ids", "Constraint IDs"],
  ["required reading", "Required reading"],
  ["required evidence", "Required evidence"],
  ["public behavior", "Public behavior"],
];

function usage() {
  return [
    "Usage: node rope-go/scripts/dispatch-diagnostics.mjs --repo <project-root> --issue <slug-or-package-path>",
    "  [--brief <path>]... [--map <path>]... [--slice <slice-id>]... [--return <path>]... [--json]",
    "",
    "Advisory, read-only mechanical dispatch diagnostics with a next-step summary.",
    "It never schedules workers, mutates files or git refs, or decides semantic judgment.",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = { repo: null, issue: null, briefs: [], maps: [], slices: [], returns: [], json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (["--repo", "--issue", "--brief", "--map", "--slice", "--return"].includes(arg)) {
      if (index + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      const value = argv[++index];
      if (arg === "--repo") opts.repo = value;
      else if (arg === "--issue") opts.issue = value;
      else if (arg === "--brief") opts.briefs.push(value);
      else if (arg === "--map") opts.maps.push(value);
      else if (arg === "--slice") opts.slices.push(value);
      else if (arg === "--return") opts.returns.push(value);
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (!opts.help && !opts.repo) throw new Error("missing required --repo <project-root>");
  if (!opts.help && !opts.issue) throw new Error("missing required --issue <slug-or-package-path>");
  return opts;
}

function isInside(repo, candidate) {
  const rel = path.relative(repo, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function displayPath(repo, target) {
  if (isInside(repo, target)) return path.relative(repo, target) || ".";
  return target;
}

function readTextIfFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { exists: false, kind: "missing", text: "" };
    const info = fs.statSync(filePath);
    if (!info.isFile()) return { exists: true, kind: "not-file", text: "" };
    return { exists: true, kind: "file", text: fs.readFileSync(filePath, "utf8") };
  } catch (error) {
    return { exists: true, kind: "unreadable", text: "", error: error.message };
  }
}

function looksLikePath(token) {
  if (!token || token.length > 200) return false;
  if (/^[-+]/.test(token) || token.includes("://") || /^<.*>$/.test(token)) return false;
  if (/^(none|n\/a|tbd|todo)$/i.test(token)) return false;
  if (token.includes("/")) return true;
  return /^[A-Za-z0-9_@.-]+\.(?:md|mjs|cjs|js|jsx|ts|tsx|json|txt|yml|yaml|sh|py|rs|go|css|html|log)$/i.test(token);
}

function cleanToken(raw) {
  return raw.replace(/^[\s"'`([{<]+/, "").replace(/[\s"'`)\]}>,.;:]+$/, "");
}

function extractPathTokens(text) {
  const tokens = text.replace(/`/g, " ").split(/[\s,;()]+/);
  const result = [];
  for (const raw of tokens) {
    const token = cleanToken(raw);
    if (looksLikePath(token) && !result.includes(token)) result.push(token);
  }
  return result;
}

function normalizeOwnedPath(raw) {
  let value = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const wildcard = value.indexOf("*");
  if (wildcard !== -1) value = value.slice(0, wildcard);
  value = value.replace(/\/+$/, "");
  if (!value || value === ".") return null;
  return value;
}

function extractOwnedPaths(text) {
  const result = [];
  for (const token of extractPathTokens(text)) {
    const normalized = normalizeOwnedPath(token);
    if (normalized && !result.includes(normalized)) result.push(normalized);
  }
  return result;
}

function extractEvidenceIds(text) {
  if (!text) return [];
  const ids = [];
  for (const raw of text.replace(/`/g, " ").split(/[\s,;]+/)) {
    const token = cleanToken(raw);
    if (!/\d/.test(token)) continue;
    if (!/^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*$/.test(token)) continue;
    if (!ids.includes(token)) ids.push(token);
  }
  return ids;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findLabelledField(text, labels) {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const stripped = line.replace(/^\s*(?:[-*]+|\d+[.)])?\s*(?:#+\s*)?/, "");
    for (const label of labels) {
      const match = stripped.match(new RegExp(`^${escapeRegExp(label)}\\s*[:：]\\s*(.*)$`, "i"));
      if (match) return { line, value: match[1].trim() };
    }
  }
  return null;
}

function isMissingValue(value) {
  const cleaned = value.replace(/[*`]/g, "").trim();
  if (!cleaned) return true;
  return /^<[^>]*>$/.test(cleaned) || /^\(missing\)$/i.test(cleaned) || /^(tbd|todo)$/i.test(cleaned);
}

function fieldPresent(text, spec) {
  const labelled = findLabelledField(text, spec.labels);
  if (labelled) return !isMissingValue(labelled.value);
  return spec.fallback.test(text);
}

function fieldPath(text, labels) {
  const labelled = findLabelledField(text, labels);
  if (!labelled || isMissingValue(labelled.value)) return null;
  const tokens = extractPathTokens(labelled.value);
  return tokens[0] ?? null;
}

function parseSlices(tasksText) {
  const slices = [];
  let current = null;
  const finish = () => {
    if (!current) return;
    slices.push(current);
    current = null;
  };
  for (const line of tasksText.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.*\S)\s*$/);
    if (heading) {
      if (/^Slice\b/i.test(heading[1]) || /^Slice\s+/i.test(heading[1])) {
        finish();
        const title = heading[1].trim();
        const idMatch = title.match(/^Slice\s+([^:—-]+)/i);
        current = { title, id: idMatch ? idMatch[1].trim() : title, fields: {} };
        continue;
      }
      finish();
      continue;
    }
    if (!current) continue;
    const match = line.match(/^\s*[-*]\s*([^:：]+?)\s*[:：]\s*(.*)$/);
    if (match) {
      const key = match[1].trim().toLowerCase().replace(/\s+/g, " ");
      current.fields[key] = match[2].trim();
    }
  }
  finish();
  return slices;
}

function sliceMatchesQuery(slice, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  const id = slice.id.toLowerCase();
  const title = slice.title.toLowerCase();
  return id === needle || title.startsWith(`slice ${needle}`) || title.includes(needle);
}

function parseReturnText(text) {
  const rows = [];
  const lines = text.split(/\r?\n/);
  let header = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const cells = line.includes("|") ? splitTableRow(line) : null;
    if (
      cells &&
      index + 1 < lines.length &&
      lines[index + 1].includes("-") &&
      /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[index + 1])
    ) {
      const idIndex = cells.findIndex((cell) => /\bid\b|evidence item/i.test(cell));
      const outputIndex = cells.findIndex((cell) => /returned|output|artifact|path/i.test(cell));
      header = {
        id: idIndex === -1 ? 0 : idIndex,
        output: outputIndex === -1 ? Math.min(2, cells.length - 1) : outputIndex,
      };
      index += 1;
      continue;
    }
    if (header) {
      if (!cells) {
        if (line.trim() !== "") header = null;
        continue;
      }
      const rawId = (cells[header.id] ?? "").replace(/[*`]/g, "").trim();
      const idMatch = rawId.match(/^[A-Za-z0-9][A-Za-z0-9_-]*/);
      if (!idMatch || !/\d/.test(idMatch[0])) continue;
      const output = (cells[header.output] ?? "").replace(/`/g, "").trim();
      rows.push({ id: idMatch[0], output });
      continue;
    }
    const pair = line.match(/^\s*(?:[-*]\s*)?`?([A-Za-z][A-Za-z0-9_-]*)`?\s*[:：]\s*(.+)$/);
    if (pair && /\d/.test(pair[1])) rows.push({ id: pair[1], output: pair[2].trim() });
  }
  return rows;
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function outputMissing(output) {
  const cleaned = output.replace(/[*`]/g, "").trim();
  if (!cleaned) return true;
  return /^\(?missing\)?$/i.test(cleaned) || /^(none|n\/a|-|pending)$/i.test(cleaned);
}

function buildDiagnostics(opts) {
  const cwd = process.cwd();
  const repo = path.resolve(cwd, opts.repo);
  const findings = [];
  const findingKeys = new Set();
  const addFinding = (finding) => {
    const key = `${finding.code}\u0000${finding.scope}\u0000${finding.message}`;
    if (findingKeys.has(key)) return;
    findingKeys.add(key);
    findings.push(finding);
  };

  let issueDir;
  if (path.isAbsolute(opts.issue)) issueDir = opts.issue;
  else {
    const direct = path.resolve(repo, opts.issue);
    const slugPath = path.resolve(repo, ".rope", "issues", opts.issue);
    issueDir = fs.existsSync(direct) ? direct : fs.existsSync(slugPath) ? slugPath : slugPath;
  }
  const issueInside = isInside(repo, issueDir);
  const issueExists = issueInside && fs.existsSync(issueDir);
  const issueIsDir = issueExists && fs.statSync(issueDir).isDirectory();

  if (!issueInside) {
    addFinding({
      code: "invalid-path",
      scope: "package",
      message: `Package path resolves outside the repository root: ${opts.issue}`,
      details: { path: opts.issue },
    });
  } else if (!issueExists) {
    addFinding({
      code: "missing-path",
      scope: "package",
      message: `Package path does not exist: ${displayPath(repo, issueDir)}`,
      details: { path: displayPath(repo, issueDir) },
    });
  } else if (!issueIsDir) {
    addFinding({
      code: "invalid-path",
      scope: "package",
      message: `Package path is not a directory: ${displayPath(repo, issueDir)}`,
      details: { path: displayPath(repo, issueDir) },
    });
  }

  const packageFiles = {};
  let tasksText = "";
  if (issueIsDir) {
    for (const file of REQUIRED_PACKAGE_FILES) {
      const filePath = path.join(issueDir, file);
      const loaded = readTextIfFile(filePath);
      packageFiles[file] = { exists: loaded.exists, kind: loaded.kind };
      if (!loaded.exists) {
        addFinding({
          code: "missing-path",
          scope: `package:${file}`,
          message: `Required package file is missing: ${displayPath(repo, filePath)}`,
          details: { path: displayPath(repo, filePath) },
        });
      } else if (loaded.kind !== "file") {
        addFinding({
          code: "invalid-path",
          scope: `package:${file}`,
          message: `Required package file is not a readable file: ${displayPath(repo, filePath)}`,
          details: { path: displayPath(repo, filePath) },
        });
      } else if (!loaded.text.trim()) {
        addFinding({
          code: "missing-required-field",
          scope: `package:${file}`,
          message: `Required package file is empty: ${displayPath(repo, filePath)}`,
          details: { path: displayPath(repo, filePath), field: file },
        });
      }
      if (file === "tasks.md" && loaded.kind === "file") tasksText = loaded.text;
    }
  }

  const checkRepoPath = (raw, scope, label, kind) => {
    if (path.isAbsolute(raw)) return checkAbsolute(raw, scope, label, kind);
    const repoRelative = path.resolve(repo, raw);
    if (!isInside(repo, repoRelative)) {
      addFinding({
        code: "invalid-path",
        scope,
        message: `${label} resolves outside the repository root: ${raw}`,
        details: { path: raw },
      });
      return;
    }
    let target = repoRelative;
    if (!fs.existsSync(target) && !raw.includes("/")) {
      const issueRelative = path.resolve(issueDir, raw);
      if (isInside(repo, issueRelative)) target = issueRelative;
    }
    if (fs.existsSync(target)) {
      const info = fs.statSync(target);
      if (kind === "file" && !info.isFile()) {
        addFinding({
          code: "invalid-path",
          scope,
          message: `${label} is not a file: ${displayPath(repo, target)}`,
          details: { path: displayPath(repo, target) },
        });
      }
      return;
    }
    addFinding({
      code: "missing-path",
      scope,
      message: `${label} does not exist: ${displayPath(repo, target)}`,
      details: { path: displayPath(repo, target) },
    });
  };

  const checkAbsolute = (raw, scope, label, kind) => {
    const resolved = path.resolve(raw);
    if (!isInside(repo, resolved)) {
      addFinding({
        code: "invalid-path",
        scope,
        message: `${label} resolves outside the repository root: ${raw}`,
        details: { path: raw },
      });
      return;
    }
    if (!fs.existsSync(resolved)) {
      addFinding({
        code: "missing-path",
        scope,
        message: `${label} does not exist: ${displayPath(repo, resolved)}`,
        details: { path: displayPath(repo, resolved) },
      });
      return;
    }
    if (kind === "file" && !fs.statSync(resolved).isFile()) {
      addFinding({
        code: "invalid-path",
        scope,
        message: `${label} is not a file: ${displayPath(repo, resolved)}`,
        details: { path: displayPath(repo, resolved) },
      });
    }
  };

  for (const mapPath of opts.maps) {
    checkRepoPath(mapPath, `map:${mapPath}`, "Map path", "file");
  }

  const briefs = [];
  for (const rawBrief of opts.briefs) {
    const briefPath = path.isAbsolute(rawBrief) ? rawBrief : path.resolve(cwd, rawBrief);
    const display = displayPath(repo, briefPath);
    const loaded = readTextIfFile(briefPath);
    if (!loaded.exists) {
      briefs.push({ path: display, exists: false });
      addFinding({
        code: "missing-path",
        scope: `brief:${display}`,
        message: `Dispatch brief path does not exist: ${rawBrief}`,
        details: { path: rawBrief },
      });
      continue;
    }
    if (loaded.kind !== "file") {
      briefs.push({ path: display, exists: true });
      addFinding({
        code: "invalid-path",
        scope: `brief:${display}`,
        message: `Dispatch brief path is not a readable file: ${rawBrief}`,
        details: { path: rawBrief },
      });
      continue;
    }
    const text = loaded.text;
    const empty = !text.trim();
    briefs.push({ path: display, exists: true, empty });
    if (empty) {
      addFinding({
        code: "empty-brief",
        scope: `brief:${display}`,
        message: `Dispatch brief is empty: ${display}`,
        details: { path: display },
      });
      continue;
    }
    for (const spec of REQUIRED_BRIEF_FIELDS) {
      if (!fieldPresent(text, spec)) {
        addFinding({
          code: "missing-required-field",
          scope: `brief:${display}`,
          message: `Dispatch brief is missing required field "${spec.name}": ${display}`,
          details: { path: display, field: spec.name },
        });
      }
    }
    const issuePath = fieldPath(text, ["issue path", "issue"]);
    if (issuePath) checkRepoPath(issuePath, `brief:${display}`, "Brief issue path", "any");
    const mapPath = fieldPath(text, ["map path", "map"]);
    if (mapPath) checkRepoPath(mapPath, `brief:${display}`, "Brief map path", "file");
  }

  const slices = parseSlices(tasksText);
  let selectedSlices = slices;
  if (opts.slices.length > 0 && slices.length > 0) {
    selectedSlices = slices.filter((slice) => opts.slices.some((query) => sliceMatchesQuery(slice, query)));
    for (const query of opts.slices) {
      if (!slices.some((slice) => sliceMatchesQuery(slice, query))) {
        addFinding({
          code: "missing-slice",
          scope: "tasks",
          message: `Requested slice was not found in tasks.md: ${query}`,
          details: { slice: query },
        });
      }
    }
  }

  for (const slice of slices) {
    for (const [key, label] of REQUIRED_SLICE_FIELDS) {
      if (!slice.fields[key] || !slice.fields[key].trim() || isMissingValue(slice.fields[key])) {
        addFinding({
          code: "missing-required-field",
          scope: `slice:${slice.id}`,
          message: `Slice "${slice.id}" is missing required field "${label}"`,
          details: { slice: slice.id, field: label },
        });
      }
    }
  }

  const slicePaths = new Map();
  for (const slice of slices) {
    const fromScope = extractOwnedPaths(slice.fields["scope"] ?? "");
    const fromOwned = extractOwnedPaths(slice.fields["owned files"] ?? "");
    const all = [...fromScope];
    for (const owned of fromOwned) if (!all.includes(owned)) all.push(owned);
    slicePaths.set(slice, all);
  }
  for (let left = 0; left < slices.length; left += 1) {
    for (let right = left + 1; right < slices.length; right += 1) {
      const a = slices[left];
      const b = slices[right];
      const aPaths = slicePaths.get(a) ?? [];
      const bPaths = slicePaths.get(b) ?? [];
      const pairs = [];
      for (const pathA of aPaths) {
        for (const pathB of bPaths) {
          if (pathA === pathB || pathA.startsWith(`${pathB}/`) || pathB.startsWith(`${pathA}/`)) {
            pairs.push([pathA, pathB]);
          }
        }
      }
      if (pairs.length === 0) continue;
      const shown = pairs.map(([pathA, pathB]) => `${pathA} <-> ${pathB}`).join("; ");
      addFinding({
        code: "overlapping-write-scope",
        scope: `slices:${a.id},${b.id}`,
        message: `Slices "${a.id}" and "${b.id}" declare overlapping write paths: ${shown}`,
        details: { slices: [a.id, b.id], overlaps: pairs },
      });
    }
  }

  let requiredEvidence = [];
  for (const slice of selectedSlices) {
    for (const id of extractEvidenceIds(slice.fields["required evidence"] ?? "")) {
      if (!requiredEvidence.includes(id)) requiredEvidence.push(id);
    }
  }
  if (requiredEvidence.length === 0) {
    for (const rawBrief of opts.briefs) {
      const briefPath = path.isAbsolute(rawBrief) ? rawBrief : path.resolve(cwd, rawBrief);
      const loaded = readTextIfFile(briefPath);
      if (loaded.kind !== "file") continue;
      const labelled = findLabelledField(loaded.text, ["required evidence", "required-evidence"]);
      if (!labelled) continue;
      for (const id of extractEvidenceIds(labelled.value)) {
        if (!requiredEvidence.includes(id)) requiredEvidence.push(id);
      }
    }
  }

  const returnInputs = [];
  const returnedEvidence = [];
  const missingEvidence = [];
  const missingArtifacts = [];
  if (opts.returns.length > 0) {
    const returnedById = new Map();
    for (const rawReturn of opts.returns) {
      const returnPath = path.isAbsolute(rawReturn) ? rawReturn : path.resolve(cwd, rawReturn);
      const display = displayPath(repo, returnPath);
      const loaded = readTextIfFile(returnPath);
      returnInputs.push({ path: display, exists: loaded.exists });
      if (!loaded.exists) {
        addFinding({
          code: "missing-path",
          scope: `return:${display}`,
          message: `Return file path does not exist: ${rawReturn}`,
          details: { path: rawReturn },
        });
        continue;
      }
      if (loaded.kind !== "file") {
        addFinding({
          code: "invalid-path",
          scope: `return:${display}`,
          message: `Return file path is not a readable file: ${rawReturn}`,
          details: { path: rawReturn },
        });
        continue;
      }
      for (const row of parseReturnText(loaded.text)) {
        returnedEvidence.push({ id: row.id, output: row.output, hasOutput: !outputMissing(row.output), source: display });
        if (!returnedById.has(row.id)) returnedById.set(row.id, []);
        returnedById.get(row.id).push({ output: row.output, source: display });
      }
    }
    for (const id of requiredEvidence) {
      const rows = returnedById.get(id) ?? [];
      const presentRows = rows.filter((row) => !outputMissing(row.output));
      if (presentRows.length === 0) {
        missingEvidence.push(id);
        addFinding({
          code: "missing-return-evidence",
          scope: "return-gate",
          message: `Required evidence "${id}" has no returned output or artifact path`,
          details: { id },
        });
        continue;
      }
      for (const row of presentRows) {
        const cleaned = row.output.replace(/[*`]/g, "").trim();
        if (/\s/.test(cleaned) || !looksLikePath(cleaned)) continue;
        const resolved = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(repo, cleaned);
        if (!isInside(repo, resolved) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          missingArtifacts.push({ id, path: cleaned });
          addFinding({
            code: "missing-return-artifact",
            scope: "return-gate",
            message: `Returned artifact path for evidence "${id}" does not exist: ${cleaned}`,
            details: { id, path: cleaned },
          });
        }
      }
    }
  }

  const codes = new Set(findings.map((finding) => finding.code));
  const nextSteps = [];
  if (codes.has("empty-brief") || codes.has("missing-required-field")) {
    nextSteps.push("Fill the missing brief or slice payload items listed above before dispatch.");
  }
  if (codes.has("overlapping-write-scope")) {
    nextSteps.push("Serialize overlapping slices with file-overlap ordering or re-cut their owned files.");
  }
  if (codes.has("missing-path") || codes.has("invalid-path") || codes.has("missing-slice")) {
    nextSteps.push("Correct the missing or invalid package, map, brief, return, or slice references listed above.");
  }
  if (codes.has("missing-return-evidence") || codes.has("missing-return-artifact")) {
    nextSteps.push("Collect the missing returned evidence IDs or artifact paths and re-brief only those IDs.");
  }
  if (nextSteps.length === 0) {
    nextSteps.push("No mechanical findings; continue the existing worker-native flow.");
  }
  nextSteps.push("Advisory only: no worker was scheduled and no files or refs were changed.");

  const summary = findings.length === 0
    ? "No mechanical findings; advisory only; no worker scheduled and no files or refs changed."
    : `${findings.length} mechanical finding(s); advisory only; no worker scheduled and no files or refs changed.`;

  return {
    schemaVersion: SCHEMA_VERSION,
    advisory: true,
    mechanical: true,
    mutates: false,
    schedules: false,
    repo,
    issue: {
      input: opts.issue,
      path: displayPath(repo, issueDir),
      exists: issueExists,
      files: packageFiles,
    },
    briefs,
    findings,
    returnGate: {
      reconciled: opts.returns.length > 0,
      inputs: returnInputs,
      requiredEvidence,
      returnedEvidence,
      missing: missingEvidence,
      missingArtifacts,
    },
    nextSteps,
    summary,
  };
}

function renderText(result) {
  const lines = [];
  lines.push(`Dispatch diagnostics (advisory, read-only) for ${result.issue.path} in ${result.repo}`);
  if (result.findings.length === 0) {
    lines.push("findings: none");
  } else {
    lines.push(`findings (${result.findings.length}):`);
    for (const finding of result.findings) {
      lines.push(`  [${finding.code}] ${finding.scope}: ${finding.message}`);
    }
  }
  if (result.returnGate.reconciled) {
    lines.push(`return gate required items: ${result.returnGate.requiredEvidence.length}`);
    lines.push(`return gate missing items: ${result.returnGate.missing.join(", ") || "none"}`);
  }
  for (const step of result.nextSteps) lines.push(`next step: ${step}`);
  lines.push(result.summary);
  return lines.join("\n");
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`dispatch-diagnostics: ${error.message}\n${usage()}`);
    return 2;
  }
  if (opts.help) {
    console.log(usage());
    return 0;
  }
  const result = buildDiagnostics(opts);
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else console.log(renderText(result));
  return 0;
}

process.exitCode = main();
