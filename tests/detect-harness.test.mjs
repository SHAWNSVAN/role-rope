import test from "node:test";
import assert from "node:assert/strict";
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DETECT = join(ROOT, "skills", "rope-init", "scripts", "detect-harness.mjs");

async function withMockOrca(scriptBody, fn) {
  const binDir = await mkdtemp(join(tmpdir(), "rope-detect-bin-"));
  try {
    const orcaPath = join(binDir, "orca");
    await writeFile(orcaPath, `#!/bin/sh\n${scriptBody}\n`);
    await chmod(orcaPath, 0o755);
    return await fn({ PATH: binDir });
  } finally {
    await rm(binDir, { recursive: true, force: true });
  }
}

async function withoutOrca(fn) {
  const emptyDir = await mkdtemp(join(tmpdir(), "rope-detect-empty-"));
  try {
    return await fn({ PATH: emptyDir });
  } finally {
    await rm(emptyDir, { recursive: true, force: true });
  }
}

async function withProject(files, fn) {
  const root = await mkdtemp(join(tmpdir(), "rope-detect-project-"));
  try {
    for (const [rel, body] of Object.entries(files)) {
      const full = join(root, rel);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, typeof body === "string" ? body : JSON.stringify(body));
    }
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function runDetect(env, args = []) {
  const result = spawnSync(process.execPath, [DETECT, ...args], { encoding: "utf8", env });
  return { ...result, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

const MOCK_ORCA = `
case "$1 $2" in
  "agent installed")
    if [ "$3" = "--json" ]; then
      printf '%s\n' '{"ok":true,"result":{"agents":[{"id":"codex","name":"Codex","default":false},{"id":"pi","name":"Pi","default":true}]}}'
    fi
    ;;
  "agent models")
    id="$4"
    case "$id" in
      pi)
        printf '%s\n' '{"ok":true,"result":{"agent":"pi","models":[{"id":"provider/model-a","label":"Model A","isDefault":true,"defaultEffort":"low","efforts":[{"value":"low"},{"value":"high"}]},{"id":"provider/model-b","label":"Model B","isDefault":false,"efforts":["minimal","max"]}]}}'
        ;;
      codex)
        printf '%s\n' '{"ok":true,"result":{"agent":"codex","models":[{"id":"codex/model-c","label":"Model C","isDefault":false,"efforts":[{"value":"medium"}]}]}}'
        ;;
      *)
        exit 2
        ;;
    esac
    ;;
  *)
    exit 1
    ;;
esac
`;

test("detect-harness fills the orca preset from mock PATH and JSON output", async () => {
  await withMockOrca(MOCK_ORCA, async (env) => {
    const result = runDetect(env, ["--json"]);
    assert.equal(result.status, 0, result.output);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.customOnly, false);
    assert.equal(payload.presets.length, 1);
    const preset = payload.presets[0];
    assert.equal(preset.id, "orca");
    assert.equal(preset.binary, join(env.PATH, "orca"));
    assert.equal(preset.agentSource, "selected executor.host");
    assert.deepEqual(preset.values, {
      command: "orca orchestration worker-start --environment local",
      agent: null,
      promptPrefix: "[AGENT-DISPATCH] 先读当前工作区根目录 AGENTS.override.md",
      closeCommand: "orca orchestration worker-release --dispatch <dispatch_id>",
      resumeCommand:
        "orca orchestration send --to dispatch:<dispatch_id> --subject '<follow-up>' --body-file <path>",
      verifyReceiptCommand:
        "orca orchestration worker-show --dispatch <dispatch_id> --json --full",
    });
    assert.deepEqual(
      preset.agents.map((agent) => agent.id),
      ["codex", "pi"]
    );
    const pi = preset.agents.find((agent) => agent.id === "pi");
    assert.equal(pi.default, true);
    assert.deepEqual(pi.models, [
      {
        id: "provider/model-a",
        label: "Model A",
        isDefault: true,
        defaultEffort: "low",
        efforts: ["low", "high"],
      },
      {
        id: "provider/model-b",
        label: "Model B",
        isDefault: false,
        defaultEffort: null,
        efforts: ["minimal", "max"],
      },
    ]);
    assert.deepEqual(preset.warnings, []);
  });
});

test("detect-harness prints readable candidates without choosing model or effort", async () => {
  await withMockOrca(MOCK_ORCA, async (env) => {
    const result = runDetect(env);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /Detected host preset: orca/);
    assert.match(result.output, /agent: <from selected executor\.host>/);
    assert.match(result.output, /- pi \(default\)/);
    assert.match(result.output, /promptPrefix: \[AGENT-DISPATCH\] 先读当前工作区根目录 AGENTS\.override\.md/);
    assert.doesNotMatch(result.output, /overrideFile:/);
    assert.match(result.output, /command: orca orchestration worker-start --environment local/);
    assert.match(result.output, /closeCommand: orca orchestration worker-release --dispatch <dispatch_id>/);
    assert.match(result.output, /resumeCommand: orca orchestration send --to dispatch:<dispatch_id>/);
    assert.match(result.output, /verifyReceiptCommand: orca orchestration worker-show --dispatch <dispatch_id> --json --full/);
    assert.doesNotMatch(result.output, /host provides no supported resume command/);
    assert.match(result.output, /provider\/model-a/);
    assert.match(result.output, /efforts: low, high/);
    assert.match(result.output, /Candidates only: no agent, model, or effort is selected automatically/);
    assert.doesNotMatch(result.output, /selected model/i);
  });
});

test("detect-harness reports custom-only fallback when no known host is installed", async () => {
  await withoutOrca(async (env) => {
    const json = runDetect(env, ["--json"]);
    assert.equal(json.status, 0, json.output);
    const payload = JSON.parse(json.stdout);
    assert.equal(payload.customOnly, true);
    assert.deepEqual(payload.presets, []);
    assert.equal(payload.project.executed, false);
    assert.equal(payload.project.status, "not executed");

    const readable = runDetect(env);
    assert.equal(readable.status, 0, readable.output);
    assert.match(readable.output, /No known host preset detected/);
    assert.match(readable.output, /advanced custom path/);
  });
});

test("detect-harness surfaces malformed host JSON as warnings without inventing an agent", async () => {
  const brokenInstalled = `
case "$1 $2" in
  "agent installed") printf 'not json\\n' ;;
  *) exit 1 ;;
esac
`;
  await withMockOrca(brokenInstalled, async (env) => {
    const result = runDetect(env, ["--json"]);
    assert.equal(result.status, 0, result.output);
    const preset = JSON.parse(result.stdout).presets[0];
    assert.equal(preset.values.agent, null);
    assert.equal(preset.values.promptPrefix, "[AGENT-DISPATCH] 先读当前工作区根目录 AGENTS.override.md");
    assert.equal(
      preset.values.resumeCommand,
      "orca orchestration send --to dispatch:<dispatch_id> --subject '<follow-up>' --body-file <path>"
    );
    assert.deepEqual(preset.agents, []);
    assert.match(preset.warnings.join("\n"), /invalid JSON/);
  });
});

test("detect-harness records model catalog failures per agent", async () => {
  const brokenModels = `
case "$1 $2" in
  "agent installed")
    printf '%s\n' '{"ok":true,"result":{"agents":[{"id":"codex","name":"Codex","default":true}]}}'
    ;;
  "agent models") printf '{broken\\n'; exit 1 ;;
  *) exit 1 ;;
esac
`;
  await withMockOrca(brokenModels, async (env) => {
    const result = runDetect(env, ["--json"]);
    assert.equal(result.status, 0, result.output);
    const preset = JSON.parse(result.stdout).presets[0];
    assert.equal(preset.values.agent, null);
    assert.equal(preset.agents.length, 1);
    assert.equal(preset.agents[0].id, "codex");
    assert.deepEqual(preset.agents[0].models, []);
    assert.match(preset.agents[0].modelError, /exit 1/);
  });
});

test("detect-harness previews project checks and entrypoints without executing them", async () => {
  await withProject(
    {
      "package.json": JSON.stringify({
        scripts: {
          test: `node -e "require('fs').writeFileSync('ran-test.txt','1')"`,
          lint: `node -e "require('fs').writeFileSync('ran-lint.txt','1')"`,
        },
        bin: { demo: "./bin/demo.js" },
      }),
      "bin/demo.js": "#!/usr/bin/env node\n",
      "src/index.js": "export {};\n",
      "tests/app.test.js": "\n",
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: node -e \"require('fs').writeFileSync('ran-ci.txt','1')\"",
        "",
      ].join("\n"),
    },
    async (root) => {
      await withoutOrca(async (env) => {
        const result = runDetect(env, ["--json", "--repo", root]);
        assert.equal(result.status, 0, result.output);
        const project = JSON.parse(result.stdout).project;
        assert.deepEqual(project.staticChecks.map((item) => item.command), ["npm run lint"]);
        assert.deepEqual(project.verificationCommands.map((item) => item.command), ["npm test"]);
        assert.ok(project.entrypoints.some((item) => item.path === "bin/demo.js"));
        assert.ok(project.entrypoints.some((item) => item.path === "src/index.js"));
        assert.deepEqual(project.ciEntrypoints, [
          {
            path: ".github/workflows/ci.yml",
            provider: "github-actions",
            evidence: ".github/workflows/ci.yml",
          },
        ]);
        assert.equal(project.executed, false);
        assert.equal(project.status, "not executed");
        assert.equal(project.configPrefill.check, "npm test");
        assert.deepEqual(project.configPrefill.checkScripts, ["package.json"]);
        assert.deepEqual(project.routesPrefill.staticChecks, ["npm run lint"]);
        assert.ok(project.routesPrefill.entrypoints.includes("src/index.js"));
        assert.deepEqual(project.routesPrefill.ciEntrypoints, [".github/workflows/ci.yml"]);
        assert.deepEqual(project.routesPrefill.ciProvenance, [
          {
            path: ".github/workflows/ci.yml",
            provider: "github-actions",
            evidence: ".github/workflows/ci.yml",
          },
        ]);
        await assert.rejects(() => access(join(root, "ran-test.txt")));
        await assert.rejects(() => access(join(root, "ran-lint.txt")));
        await assert.rejects(() => access(join(root, "ran-ci.txt")));

        const readable = runDetect(env, ["--repo", root]);
        assert.equal(readable.status, 0, readable.output);
        assert.match(readable.output, /not executed/);
        assert.match(readable.output, /npm test/);
        assert.match(readable.output, /npm run lint/);
        assert.match(readable.output, /src\/index\.js/);
      });
    }
  );
});

test("detect-harness leaves check fields empty for a project without checks", async () => {
  await withProject({ "README.md": "# Empty project\n" }, async (root) => {
    await withoutOrca(async (env) => {
      const result = runDetect(env, ["--json", "--repo", root]);
      assert.equal(result.status, 0, result.output);
      const project = JSON.parse(result.stdout).project;
      assert.deepEqual(project.staticChecks, []);
      assert.deepEqual(project.verificationCommands, []);
      assert.deepEqual(project.ciEntrypoints, []);
      assert.deepEqual(project.configPrefill, { check: "", checkScripts: [] });
      assert.deepEqual(project.routesPrefill.buildTestCommands, []);
      assert.deepEqual(project.routesPrefill.ciEntrypoints, []);
      assert.deepEqual(project.routesPrefill.ciProvenance, []);
      assert.equal(project.executed, false);
      assert.equal(project.status, "not executed");

      const readable = runDetect(env, ["--repo", root]);
      assert.equal(readable.status, 0, readable.output);
      assert.match(readable.output, /leave check fields empty/);
      assert.match(readable.output, /not executed/);
    });
  });
});

test("detect-harness preserves existing custom project config in prefill without writing", async () => {
  const customConfig = {
    check: "npm run custom-check",
    checkScripts: ["ci/custom.mjs"],
    worktreeSetup: "./scripts/worktree-setup.sh",
  };
  await withProject(
    {
      "package.json": JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }),
      ".github/workflows/ci.yml": "on: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
      ".rope/config.json": JSON.stringify(customConfig),
      ".rope/routes.md": "# Routes\n\n- Custom navigation: keep me\n",
    },
    async (root) => {
      const configPath = join(root, ".rope", "config.json");
      const routesPath = join(root, ".rope", "routes.md");
      const configBefore = await readFile(configPath, "utf8");
      const routesBefore = await readFile(routesPath, "utf8");
      await withoutOrca(async (env) => {
        const result = runDetect(env, ["--json", "--repo", root]);
        assert.equal(result.status, 0, result.output);
        const project = JSON.parse(result.stdout).project;
        assert.equal(project.existingConfig.present, true);
        assert.equal(project.existingConfig.check, customConfig.check);
        assert.deepEqual(project.existingConfig.checkScripts, customConfig.checkScripts);
        assert.equal(project.configPrefill.check, customConfig.check);
        assert.deepEqual(project.configPrefill.checkScripts, customConfig.checkScripts);
        assert.deepEqual(project.routesPrefill.ciEntrypoints, [".github/workflows/ci.yml"]);
        assert.equal(project.existingRoutes.present, true);
        assert.equal(await readFile(configPath, "utf8"), configBefore);
        assert.equal(await readFile(routesPath, "utf8"), routesBefore);
      });
    }
  );
});

test("detect-harness registers CI-only workflow provenance and leaves check fields empty", async () => {
  await withProject(
    {
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - name: Run tests without a local manifest",
        "        run: echo 'npm test && node -e \"require(\\\"fs\\\").writeFileSync(\\\"ran-ci.txt\\\",\\\"1\\\")\"' >/dev/null",
        "",
      ].join("\n"),
      "README.md": "# CI-only project\n",
    },
    async (root) => {
      await withoutOrca(async (env) => {
        const result = runDetect(env, ["--json", "--repo", root]);
        assert.equal(result.status, 0, result.output);
        const project = JSON.parse(result.stdout).project;
        assert.deepEqual(project.ciEntrypoints, [
          {
            path: ".github/workflows/ci.yml",
            provider: "github-actions",
            evidence: ".github/workflows/ci.yml",
          },
        ]);
        assert.deepEqual(project.staticChecks, []);
        assert.deepEqual(project.verificationCommands, []);
        assert.deepEqual(project.checkScriptFiles, []);
        assert.deepEqual(project.configPrefill, { check: "", checkScripts: [] });
        assert.deepEqual(project.routesPrefill.staticChecks, []);
        assert.deepEqual(project.routesPrefill.verificationCommands, []);
        assert.deepEqual(project.routesPrefill.buildTestCommands, []);
        assert.deepEqual(project.routesPrefill.ciEntrypoints, [".github/workflows/ci.yml"]);
        assert.deepEqual(project.routesPrefill.ciProvenance, [
          {
            path: ".github/workflows/ci.yml",
            provider: "github-actions",
            evidence: ".github/workflows/ci.yml",
          },
        ]);
        assert.equal(project.executed, false);
        assert.equal(project.status, "not executed");
        await assert.rejects(() => access(join(root, "ran-ci.txt")));

        const readable = runDetect(env, ["--repo", root]);
        assert.equal(readable.status, 0, readable.output);
        assert.match(readable.output, /CI entrypoints \(not executed\)/);
        assert.match(readable.output, /\.github\/workflows\/ci\.yml \(github-actions; source/);
        assert.match(readable.output, /leave check fields empty/);
        assert.match(readable.output, /not executed/);
      });
    }
  );
});

test("detect-harness registers partial CI configs and warns on malformed or unreadable CI material", async () => {
  await withProject(
    {
      ".github/workflows/broken.yml": "name: Broken\n",
      ".github/workflows/valid.yaml": "on: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
      ".gitlab-ci.yml": "test:\n  script:\n    - echo ok\n",
      ".circleci/config.yml": "   \n",
      "azure-pipelines.yml": "trigger:\n  - main\npool:\n  vmImage: ubuntu-latest\n",
    },
    async (root) => {
      await withoutOrca(async (env) => {
        const result = runDetect(env, ["--json", "--repo", root]);
        assert.equal(result.status, 0, result.output);
        const project = JSON.parse(result.stdout).project;
        assert.deepEqual(project.ciEntrypoints, [
          {
            path: ".github/workflows/valid.yaml",
            provider: "github-actions",
            evidence: ".github/workflows/valid.yaml",
          },
          {
            path: ".gitlab-ci.yml",
            provider: "gitlab-ci",
            evidence: ".gitlab-ci.yml",
          },
          {
            path: "azure-pipelines.yml",
            provider: "azure-pipelines",
            evidence: "azure-pipelines.yml",
          },
        ]);
        assert.deepEqual(project.routesPrefill.ciEntrypoints, [
          ".github/workflows/valid.yaml",
          ".gitlab-ci.yml",
          "azure-pipelines.yml",
        ]);
        assert.match(project.warnings.join("\n"), /malformed CI config \.github\/workflows\/broken\.yml/);
        assert.match(project.warnings.join("\n"), /malformed CI config \.circleci\/config\.yml/);
        assert.deepEqual(project.staticChecks, []);
        assert.deepEqual(project.verificationCommands, []);
        assert.deepEqual(project.configPrefill, { check: "", checkScripts: [] });
      });
    }
  );
});

test("detect-harness warns when a CI config path exists but is not a readable file", async () => {
  await withProject(
    {
      ".gitlab-ci.yml/placeholder": "",
      ".github/workflows/ci.yml": "on: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
    },
    async (root) => {
      await withoutOrca(async (env) => {
        const result = runDetect(env, ["--json", "--repo", root]);
        assert.equal(result.status, 0, result.output);
        const project = JSON.parse(result.stdout).project;
        assert.deepEqual(
          project.ciEntrypoints.map((item) => item.path),
          [".github/workflows/ci.yml"]
        );
        assert.match(project.warnings.join("\n"), /cannot read CI config \.gitlab-ci\.yml/);
      });
    }
  );
});
