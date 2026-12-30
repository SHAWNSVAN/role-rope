#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ORCA_DISPATCH = {
  command: "orca orchestration worker-start --environment local",
  promptPrefix: "[AGENT-DISPATCH] 先读当前工作区根目录 AGENTS.override.md",
  closeCommand: "orca orchestration worker-release --dispatch <dispatch_id>",
  resumeCommand:
    "orca orchestration send --to dispatch:<dispatch_id> --subject '<follow-up>' --body-file <path>",
  verifyReceiptCommand:
    "orca orchestration worker-show --dispatch <dispatch_id> --json --full",
};

function runProcess(command, args, env, timeout = 15000) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env,
    timeout,
  });
  return {
    ok: !result.error && result.status === 0,
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

function processFailure(result) {
  if (result.error) return result.error.message;
  const output = `${result.stdout}${result.stderr}`.trim();
  return `exit ${result.status}${output ? `: ${output}` : ""}`;
}

function parseJson(result) {
  if (!result.ok) return { ok: false, error: processFailure(result) };
  try {
    return { ok: true, value: JSON.parse(result.stdout) };
  } catch (error) {
    return { ok: false, error: `invalid JSON: ${error.message}` };
  }
}

function normalizeEffortList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((effort) => (typeof effort === "string" ? effort : effort?.value))
    .filter((effort) => typeof effort === "string" && effort.trim());
}

function normalizeModels(models) {
  if (!Array.isArray(models)) return [];
  return models
    .filter((model) => model && typeof model.id === "string" && model.id.trim())
    .map((model) => {
      const efforts = [...normalizeEffortList(model.efforts)];
      const chatEfforts = normalizeEffortList(model.chatEfforts);
      for (const effort of chatEfforts) {
        if (!efforts.includes(effort)) efforts.push(effort);
      }
      const normalized = {
        id: model.id,
        label: typeof model.label === "string" && model.label.trim() ? model.label : model.id,
        isDefault: Boolean(model.isDefault),
        defaultEffort:
          typeof model.defaultEffort === "string" && model.defaultEffort.trim()
            ? model.defaultEffort
            : null,
        efforts,
      };
      if (chatEfforts.length > 0) normalized.chatEfforts = chatEfforts;
      if (typeof model.effortsKnown === "boolean") normalized.effortsKnown = model.effortsKnown;
      return normalized;
    });
}

function detectOrca(env) {
  const located = runProcess("/bin/sh", ["-c", "command -v orca"], env, 5000);
  if (!located.ok || !located.stdout.trim()) return null;
  const binary = located.stdout.trim().split(/\r?\n/)[0];
  const warnings = [];

  const installed = parseJson(runProcess(binary, ["agent", "installed", "--json"], env));
  let rawAgents = [];
  if (!installed.ok) {
    warnings.push(`orca agent installed --json failed: ${installed.error}`);
  } else if (!installed.value || !installed.value.result || !Array.isArray(installed.value.result.agents)) {
    warnings.push("orca agent installed --json did not return result.agents");
  } else {
    rawAgents = installed.value.result.agents;
  }

  const agents = [];
  for (const raw of rawAgents) {
    if (!raw || typeof raw.id !== "string" || !raw.id.trim()) continue;
    const agent = {
      id: raw.id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name : raw.id,
      default: Boolean(raw.default),
      models: [],
      modelError: null,
    };
    const models = parseJson(
      runProcess(binary, ["agent", "models", "--agent", raw.id, "--json"], env, 30000)
    );
    if (!models.ok) {
      agent.modelError = models.error;
    } else if (!models.value || !models.value.result || !Array.isArray(models.value.result.models)) {
      agent.modelError = "orca agent models --json did not return result.models";
    } else {
      agent.models = normalizeModels(models.value.result.models);
    }
    agents.push(agent);
  }

  if (installed.ok && agents.length === 0) {
    warnings.push("orca agent installed --json returned no usable agents");
  }

  return {
    id: "orca",
    binary,
    values: {
      ...ORCA_DISPATCH,
      agent: null,
    },
    agentSource: "selected executor.host",
    agents,
    warnings,
  };
}

function isDirectory(filePath) {
  try {
    return fs.statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function detectPackageManager(root) {
  if (fs.existsSync(path.join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(root, "yarn.lock"))) return "yarn";
  if (fs.existsSync(path.join(root, "bun.lockb")) || fs.existsSync(path.join(root, "bun.lock"))) return "bun";
  return "npm";
}

function packageScriptCommand(manager, name) {
  if (manager === "npm") return name === "test" ? "npm test" : `npm run ${name}`;
  if (manager === "pnpm") return name === "test" ? "pnpm test" : `pnpm run ${name}`;
  if (manager === "yarn") return name === "test" ? "yarn test" : `yarn ${name}`;
  return `bun run ${name}`;
}

const STATIC_SCRIPT_PRIORITY = ["lint", "typecheck", "type-check", "check", "format:check"];
const VERIFICATION_SCRIPT_PRIORITY = ["test", "test:unit", "test:integration", "test:e2e", "e2e", "verify"];

function scriptOrder(names, priority) {
  const rank = (name) => {
    const index = priority.indexOf(name);
    return index === -1 ? priority.length : index;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function collectExportPaths(value, out) {
  if (typeof value === "string") {
    if (value.startsWith("./")) out.push(value);
    return;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const nested of Object.values(value)) collectExportPaths(nested, out);
  }
}

function normalizedRepoFile(root, value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const rel = value.trim().replace(/^\.\//, "").replace(/\\/g, "/");
  if (rel.startsWith("/") || rel.split("/").includes("..")) return null;
  return isFile(path.join(root, rel)) ? rel : null;
}

function detectPackageChecks(root, project) {
  const pkgPath = path.join(root, "package.json");
  if (!isFile(pkgPath)) return;
  project.markers.push("package.json");
  let pkg;
  try {
    pkg = JSON.parse(readText(pkgPath));
  } catch (error) {
    project.warnings.push(`cannot parse package.json: ${error.message}`);
    return;
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return;
  const manager = detectPackageManager(root);
  const scripts = pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts)
    ? pkg.scripts
    : {};
  const staticNames = scriptOrder(
    Object.keys(scripts).filter((name) =>
      STATIC_SCRIPT_PRIORITY.includes(name) || /^(lint|typecheck|type-check):/.test(name)
    ),
    STATIC_SCRIPT_PRIORITY
  );
  const verificationNames = scriptOrder(
    Object.keys(scripts).filter((name) =>
      VERIFICATION_SCRIPT_PRIORITY.includes(name) || name.startsWith("test:")
    ),
    VERIFICATION_SCRIPT_PRIORITY
  );
  for (const name of staticNames) {
    project.staticChecks.push({
      command: packageScriptCommand(manager, name),
      script: name,
      evidence: `package.json#scripts.${name}`,
    });
  }
  for (const name of verificationNames) {
    project.verificationCommands.push({
      command: packageScriptCommand(manager, name),
      script: name,
      evidence: `package.json#scripts.${name}`,
    });
  }
  if (staticNames.length > 0 || verificationNames.length > 0) {
    project.checkScriptFiles.push("package.json");
  }

  const entrySources = [];
  for (const field of ["main", "module", "browser"]) {
    const rel = normalizedRepoFile(root, pkg[field]);
    if (rel) entrySources.push({ path: rel, evidence: `package.json#${field}` });
  }
  if (typeof pkg.bin === "string") {
    const rel = normalizedRepoFile(root, pkg.bin);
    if (rel) entrySources.push({ path: rel, evidence: "package.json#bin" });
  } else if (pkg.bin && typeof pkg.bin === "object" && !Array.isArray(pkg.bin)) {
    for (const value of Object.values(pkg.bin)) {
      const rel = normalizedRepoFile(root, value);
      if (rel) entrySources.push({ path: rel, evidence: "package.json#bin" });
    }
  }
  const exportsPaths = [];
  collectExportPaths(pkg.exports, exportsPaths);
  for (const value of exportsPaths) {
    const rel = normalizedRepoFile(root, value);
    if (rel) entrySources.push({ path: rel, evidence: "package.json#exports" });
  }
  for (const entry of entrySources) project.entrypoints.push(entry);
}

function detectPythonChecks(root, project) {
  const pyprojectPath = path.join(root, "pyproject.toml");
  const pyproject = isFile(pyprojectPath) ? readText(pyprojectPath) : null;
  if (pyproject !== null) project.markers.push("pyproject.toml");
  if (pyproject && /\[tool\.pytest/.test(pyproject)) {
    project.verificationCommands.push({ command: "pytest", evidence: "pyproject.toml#tool.pytest" });
    project.checkScriptFiles.push("pyproject.toml");
  }
  if (isFile(path.join(root, "pytest.ini"))) {
    project.markers.push("pytest.ini");
    if (!project.verificationCommands.some((item) => item.command === "pytest")) {
      project.verificationCommands.push({ command: "pytest", evidence: "pytest.ini" });
    }
    project.checkScriptFiles.push("pytest.ini");
  }
  if (pyproject && /\[tool\.ruff/.test(pyproject)) {
    project.staticChecks.push({ command: "ruff check .", evidence: "pyproject.toml#tool.ruff" });
    project.checkScriptFiles.push("pyproject.toml");
  }
  if (pyproject && /\[tool\.mypy/.test(pyproject)) {
    project.staticChecks.push({ command: "mypy .", evidence: "pyproject.toml#tool.mypy" });
    project.checkScriptFiles.push("pyproject.toml");
  }
  if (pyproject && /\[tool\.pyright/.test(pyproject)) {
    project.staticChecks.push({ command: "pyright", evidence: "pyproject.toml#tool.pyright" });
    project.checkScriptFiles.push("pyproject.toml");
  }
}

function detectMakeChecks(root, project) {
  const makefilePath = path.join(root, "Makefile");
  const text = isFile(makefilePath) ? readText(makefilePath) : null;
  if (text === null) return;
  project.markers.push("Makefile");
  const targets = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_.-]+)\s*:(?!=)/.exec(line);
    if (match) targets.push(match[1]);
  }
  for (const target of [...new Set(targets)].sort()) {
    if (target === "test" || target.startsWith("test-") || target === "verify") {
      project.verificationCommands.push({ command: `make ${target}`, evidence: `Makefile#${target}` });
      project.checkScriptFiles.push("Makefile");
    } else if (["lint", "check", "typecheck", "type-check"].includes(target)) {
      project.staticChecks.push({ command: `make ${target}`, evidence: `Makefile#${target}` });
      project.checkScriptFiles.push("Makefile");
    }
  }
}

function detectGoChecks(root, project) {
  if (!isFile(path.join(root, "go.mod"))) return;
  project.markers.push("go.mod");
  project.verificationCommands.push({ command: "go test ./...", evidence: "go.mod" });
  project.staticChecks.push({ command: "go vet ./...", evidence: "go.mod" });
  project.checkScriptFiles.push("go.mod");
}

function detectRustChecks(root, project) {
  if (!isFile(path.join(root, "Cargo.toml"))) return;
  project.markers.push("Cargo.toml");
  project.verificationCommands.push({ command: "cargo test", evidence: "Cargo.toml" });
  project.staticChecks.push({ command: "cargo check", evidence: "Cargo.toml" });
  project.checkScriptFiles.push("Cargo.toml");
}

const CI_FILE_CONFIGS = [
  { path: ".gitlab-ci.yml", provider: "gitlab-ci", kind: "yaml" },
  { path: ".gitlab-ci.yaml", provider: "gitlab-ci", kind: "yaml" },
  { path: ".circleci/config.yml", provider: "circleci", kind: "yaml" },
  { path: ".travis.yml", provider: "travis-ci", kind: "yaml" },
  { path: "azure-pipelines.yml", provider: "azure-pipelines", kind: "yaml" },
  { path: "azure-pipelines.yaml", provider: "azure-pipelines", kind: "yaml" },
  { path: "bitbucket-pipelines.yml", provider: "bitbucket-pipelines", kind: "yaml" },
  { path: ".buildkite/pipeline.yml", provider: "buildkite", kind: "yaml" },
  { path: "Jenkinsfile", provider: "jenkins", kind: "jenkins" },
];

function ciContentProblem(kind, text) {
  if (!text.trim()) return "empty file";
  if (text.includes("\0")) return "binary content";
  if (kind === "jenkins") {
    return /\b(?:pipeline|node)\s*[\{\(]/.test(text) ? null : "no pipeline or node block";
  }
  if (!/^[^\s#][^:\r\n]*\s*:/m.test(text)) return "no top-level YAML mapping keys";
  if (kind === "github-actions") {
    if (!/^(?:on|'on'|"on")\s*:/m.test(text)) return "missing top-level on key";
    if (!/^jobs\s*:/m.test(text)) return "missing top-level jobs key";
  }
  return null;
}

function readCiConfig(root, rel, project) {
  const fullPath = path.join(root, rel);
  if (!fs.existsSync(fullPath)) return null;
  try {
    return fs.readFileSync(fullPath, "utf8");
  } catch (error) {
    project.warnings.push(`cannot read CI config ${rel}: ${error.message}`);
    return null;
  }
}

function registerCiConfig(root, rel, provider, kind, project) {
  const text = readCiConfig(root, rel, project);
  if (text === null) return;
  const problem = ciContentProblem(kind, text);
  if (problem) {
    project.warnings.push(`malformed CI config ${rel}: ${problem}`);
    return;
  }
  project.ciEntrypoints.push({ path: rel, provider, evidence: rel });
}

function detectCiConfigs(root, project) {
  const workflowsDir = path.join(root, ".github", "workflows");
  if (fs.existsSync(workflowsDir)) {
    if (!isDirectory(workflowsDir)) {
      project.warnings.push("cannot inspect .github/workflows: not a directory");
    } else {
      let names = [];
      try {
        names = fs.readdirSync(workflowsDir).filter((name) => /\.ya?ml$/i.test(name)).sort();
      } catch (error) {
        project.warnings.push(`cannot inspect .github/workflows: ${error.message}`);
      }
      for (const name of names) {
        registerCiConfig(root, `.github/workflows/${name}`, "github-actions", "github-actions", project);
      }
    }
  }
  for (const config of CI_FILE_CONFIGS) {
    registerCiConfig(root, config.path, config.provider, config.kind, project);
  }
}

function detectConventionPaths(root, project) {
  const sourceCandidates = ["src", "app", "apps", "lib", "packages", "cmd", "skills"];
  const testCandidates = ["tests", "test", "spec", "__tests__"];
  for (const dir of sourceCandidates) {
    if (isDirectory(path.join(root, dir))) project.sourceRoots.push(dir);
  }
  for (const dir of testCandidates) {
    if (isDirectory(path.join(root, dir))) project.testRoots.push(dir);
  }
  const entryCandidates = [
    "index.js", "index.mjs", "index.ts", "index.tsx",
    "src/index.js", "src/index.mjs", "src/index.ts", "src/index.tsx",
    "src/main.js", "src/main.ts", "src/app.js", "src/app.ts",
    "app/page.js", "app/page.tsx", "app/page.jsx", "app/page.ts",
    "server.js", "server.ts", "main.py", "app.py", "main.go",
    "src/main.rs", "src/lib.rs",
  ];
  for (const rel of entryCandidates) {
    if (isFile(path.join(root, rel))) project.entrypoints.push({ path: rel, evidence: "convention" });
  }
  const binDir = path.join(root, "bin");
  if (isDirectory(binDir)) {
    try {
      for (const name of fs.readdirSync(binDir).sort()) {
        if (isFile(path.join(binDir, name))) {
          project.entrypoints.push({ path: `bin/${name}`, evidence: "bin/*" });
        }
      }
    } catch {
      // Unreadable directory: leave entrypoints conservative.
    }
  }
  const cmdDir = path.join(root, "cmd");
  if (isDirectory(cmdDir)) {
    try {
      for (const name of fs.readdirSync(cmdDir).sort()) {
        if (isFile(path.join(cmdDir, name, "main.go"))) {
          project.entrypoints.push({ path: `cmd/${name}/main.go`, evidence: "cmd/*/main.go" });
        }
      }
    } catch {
      // Unreadable directory: leave entrypoints conservative.
    }
  }
}

function uniqueBy(values, key) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const id = key(value);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(value);
  }
  return out;
}

function detectProject(root) {
  const project = {
    root,
    markers: [],
    sourceRoots: [],
    testRoots: [],
    staticChecks: [],
    verificationCommands: [],
    entrypoints: [],
    ciEntrypoints: [],
    checkScriptFiles: [],
    warnings: [],
  };
  detectPackageChecks(root, project);
  detectPythonChecks(root, project);
  detectMakeChecks(root, project);
  detectGoChecks(root, project);
  detectRustChecks(root, project);
  detectConventionPaths(root, project);
  detectCiConfigs(root, project);
  project.markers = uniqueStrings(project.markers).sort();
  project.sourceRoots = uniqueStrings(project.sourceRoots);
  project.testRoots = uniqueStrings(project.testRoots);
  project.staticChecks = uniqueBy(project.staticChecks, (item) => item.command);
  project.verificationCommands = uniqueBy(project.verificationCommands, (item) => item.command);
  project.entrypoints = uniqueBy(project.entrypoints, (item) => item.path).sort((a, b) =>
    a.path.localeCompare(b.path)
  );
  project.ciEntrypoints = uniqueBy(project.ciEntrypoints, (item) => item.path).sort((a, b) =>
    a.path.localeCompare(b.path)
  );
  project.checkScriptFiles = uniqueStrings(project.checkScriptFiles).sort();

  const detectedCheck =
    project.verificationCommands.find((item) => item.script === "test")?.command ??
    project.verificationCommands[0]?.command ??
    project.staticChecks[0]?.command ??
    "";
  const existingConfig = { present: false };
  const configText = readText(path.join(root, ".rope", "config.json"));
  if (configText !== null) {
    existingConfig.present = true;
    try {
      const parsed = JSON.parse(configText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.check === "string") existingConfig.check = parsed.check;
        if (Array.isArray(parsed.checkScripts)) existingConfig.checkScripts = parsed.checkScripts;
        if (typeof parsed.worktreeSetup === "string") existingConfig.worktreeSetup = parsed.worktreeSetup;
      }
    } catch (error) {
      existingConfig.error = error.message;
    }
  }
  const configPrefill = {
    check: Object.hasOwn(existingConfig, "check") ? existingConfig.check : detectedCheck,
    checkScripts: Object.hasOwn(existingConfig, "checkScripts")
      ? existingConfig.checkScripts
      : project.checkScriptFiles,
  };
  const routesPrefill = {
    sourceRoots: project.sourceRoots,
    testRoots: project.testRoots,
    staticChecks: project.staticChecks.map((item) => item.command),
    verificationCommands: project.verificationCommands.map((item) => item.command),
    buildTestCommands: uniqueStrings([
      ...project.verificationCommands.map((item) => item.command),
      ...project.staticChecks.map((item) => item.command),
    ]),
    entrypoints: project.entrypoints.map((item) => item.path),
    ciEntrypoints: project.ciEntrypoints.map((item) => item.path),
    ciProvenance: project.ciEntrypoints.map((item) => ({ ...item })),
  };
  return {
    root,
    markers: project.markers,
    sourceRoots: project.sourceRoots,
    testRoots: project.testRoots,
    staticChecks: project.staticChecks,
    verificationCommands: project.verificationCommands,
    entrypoints: project.entrypoints,
    ciEntrypoints: project.ciEntrypoints,
    checkScriptFiles: project.checkScriptFiles,
    existingConfig,
    existingRoutes: { present: isFile(path.join(root, ".rope", "routes.md")) },
    configPrefill,
    routesPrefill,
    warnings: project.warnings,
    executed: false,
    status: "not executed",
  };
}

function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.trim()))];
}


function printProjectPreview(project) {
  if (!project) return;
  console.log(`Project preview (not executed): ${project.root}`);
  console.log(`  markers: ${project.markers.length ? project.markers.join(", ") : "none detected"}`);
  console.log(`  source roots: ${project.sourceRoots.length ? project.sourceRoots.join(", ") : "none detected"}`);
  console.log(`  test roots: ${project.testRoots.length ? project.testRoots.join(", ") : "none detected"}`);
  if (project.staticChecks.length === 0) {
    console.log("  static checks: none detected");
  } else {
    console.log("  static checks (not executed):");
    for (const check of project.staticChecks) {
      console.log(`    - ${check.command} (${check.evidence})`);
    }
  }
  if (project.verificationCommands.length === 0) {
    console.log("  project verification commands: none detected");
  } else {
    console.log("  project verification commands (not executed):");
    for (const check of project.verificationCommands) {
      console.log(`    - ${check.command} (${check.evidence})`);
    }
  }
  if (project.entrypoints.length === 0) {
    console.log("  entrypoints: none detected");
  } else {
    console.log("  entrypoints:");
    for (const entry of project.entrypoints) {
      console.log(`    - ${entry.path} (${entry.evidence})`);
    }
  }
  if (project.ciEntrypoints.length === 0) {
    console.log("  CI entrypoints: none detected");
  } else {
    console.log("  CI entrypoints (not executed):");
    for (const entry of project.ciEntrypoints) {
      console.log(`    - ${entry.path} (${entry.provider}; source ${entry.evidence})`);
    }
  }
  const hasChecks = project.staticChecks.length > 0 || project.verificationCommands.length > 0;
  if (!hasChecks) {
    const ciOnly = project.ciEntrypoints.length > 0 ? "CI-only: " : "";
    console.log(`  ${ciOnly}no project checks detected: leave check fields empty (not executed)`);
  }
  console.log(
    `  config prefill (preserves existing values): check=${JSON.stringify(project.configPrefill.check)}, checkScripts=${JSON.stringify(project.configPrefill.checkScripts)}`
  );
  if (project.existingConfig.present) {
    console.log("  existing .rope/config.json detected: existing values preserved in prefill");
  }
  if (project.existingRoutes.present) {
    console.log("  existing .rope/routes.md detected: keep existing lines and fill only missing fields");
  }
  for (const warning of project.warnings) {
    console.log(`  warning: ${warning}`);
  }
  console.log("  No detected command was executed during detection (not executed).");
}

function printReadable(result) {
  if (result.presets.length === 0) {
    console.log("No known host preset detected.");
    console.log("Use the advanced custom path to ask the user for raw dispatch commands.");
  } else {
    for (const preset of result.presets) {
    console.log(`Detected host preset: ${preset.id}`);
    console.log(`  binary: ${preset.binary}`);
    console.log("  dispatch preset values (confirm with the user before writing):");
    for (const field of ["command", "agent", "promptPrefix", "closeCommand", "resumeCommand", "verifyReceiptCommand"]) {
      const value = preset.values[field];
      if (field === "agent" && value === null) {
        console.log("    agent: <from selected executor.host>");
        continue;
      }
      const suffix = field === "resumeCommand" && value === "none"
        ? " (host provides no supported resume command)"
        : "";
      console.log(`    ${field}: ${value === null ? "<unset>" : value}${suffix}`);
    }
    if (preset.agents.length === 0) {
      console.log("  installed agents: none detected");
    } else {
      console.log("  installed agents and model/effort candidates:");
      for (const agent of preset.agents) {
        console.log(`    - ${agent.id}${agent.default ? " (default)" : ""}`);
        if (agent.modelError) {
          console.log(`      model catalog unavailable: ${agent.modelError}`);
          continue;
        }
        if (agent.models.length === 0) {
          console.log("      no models returned");
          continue;
        }
        for (const model of agent.models) {
          const efforts = uniqueStrings(model.efforts);
          const markers = [
            model.isDefault ? "default model" : null,
            model.defaultEffort ? `default effort: ${model.defaultEffort}` : null,
          ].filter(Boolean);
          console.log(
            `      - ${model.id}${markers.length ? ` (${markers.join("; ")})` : ""}`
          );
          console.log(`        efforts: ${efforts.length ? efforts.join(", ") : "none listed"}`);
        }
      }
    }
    for (const warning of preset.warnings) {
      console.log(`  warning: ${warning}`);
    }
    }
  }
  console.log("Candidates only: no agent, model, or effort is selected automatically.");
  printProjectPreview(result.project);
}

const argv = process.argv.slice(2);
const repoIndex = argv.indexOf("--repo");
const repoArg = repoIndex !== -1 ? argv[repoIndex + 1] : undefined;
if (repoIndex !== -1 && (!repoArg || repoArg.startsWith("--"))) {
  console.error("detect-harness: --repo requires a directory path");
  process.exit(1);
}
const repoRoot = path.resolve(repoArg ?? process.cwd());
const result = {
  presets: [],
  customOnly: true,
};

if (!argv.includes("--help") && !argv.includes("-h")) {
  if (!isDirectory(repoRoot)) {
    console.error(`detect-harness: repo path is not a directory: ${repoRoot}`);
    process.exit(1);
  }
  const orca = detectOrca(process.env);
  if (orca) result.presets.push(orca);
  result.customOnly = result.presets.length === 0;
  result.project = detectProject(repoRoot);
}

if (argv.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Usage:
  node detect-harness.mjs [--json] [--repo <path>]

Detects installed host CLIs (currently orca), reports built-in dispatch preset
values and installed agent/model/effort candidates. Orca uses native
orchestration commands for worker launch, release, and follow-up. The preset
does not choose "dispatch.agent"; derive it from the user's selected
"executor.host" (or a user-confirmed installed agent). Never selects an agent,
model, or effort automatically. When no known host preset is found, use the
advanced custom path and ask the user for raw dispatch commands.

Also previews project static checks, verification commands, recognizable
entrypoints, and existing CI entrypoints with source provenance from files and
manifests (default cwd, or --repo <path>) for init confirmation. Never executes
CI workflows or detected commands; reports them as not executed.
When the project has no checks, check prefill stays empty. Existing
.rope/config.json values are preserved in the prefill.

resumeCommand "none" means the host provides no supported resume command.
The worktree override filename is fixed to AGENTS.override.md, not a config field.`);
} else {
  printReadable(result);
}
