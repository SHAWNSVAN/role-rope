import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;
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
    assert.deepEqual(JSON.parse(json.stdout), { presets: [], customOnly: true });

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
