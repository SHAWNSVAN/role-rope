#!/usr/bin/env node

import { spawnSync } from "node:child_process";

const ORCA_DISPATCH = {
  command: "orca orchestration worker-start --environment local",
  promptPrefix: "[AGENT-DISPATCH] 先读当前工作区根目录 AGENTS.override.md",
  closeCommand: "orca orchestration worker-release --dispatch <dispatch_id>",
  resumeCommand:
    "orca orchestration send --to dispatch:<dispatch_id> --subject '<follow-up>' --body-file <path>",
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

function normalizeModels(models) {
  if (!Array.isArray(models)) return [];
  return models
    .filter((model) => model && typeof model.id === "string" && model.id.trim())
    .map((model) => ({
      id: model.id,
      label: typeof model.label === "string" && model.label.trim() ? model.label : model.id,
      isDefault: Boolean(model.isDefault),
      defaultEffort:
        typeof model.defaultEffort === "string" && model.defaultEffort.trim()
          ? model.defaultEffort
          : null,
      efforts: Array.isArray(model.efforts)
        ? model.efforts
            .map((effort) => (typeof effort === "string" ? effort : effort?.value))
            .filter((effort) => typeof effort === "string" && effort.trim())
        : [],
    }));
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

function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.trim()))];
}

function printReadable(result) {
  if (result.presets.length === 0) {
    console.log("No known host preset detected.");
    console.log("Use the advanced custom path to ask the user for raw dispatch commands.");
    return;
  }
  for (const preset of result.presets) {
    console.log(`Detected host preset: ${preset.id}`);
    console.log(`  binary: ${preset.binary}`);
    console.log("  dispatch preset values (confirm with the user before writing):");
    for (const field of ["command", "agent", "promptPrefix", "closeCommand", "resumeCommand"]) {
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
  console.log("Candidates only: no agent, model, or effort is selected automatically.");
}

const argv = process.argv.slice(2);
const result = {
  presets: [],
  customOnly: true,
};

const orca = detectOrca(process.env);
if (orca) result.presets.push(orca);
result.customOnly = result.presets.length === 0;

if (argv.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Usage:
  node detect-harness.mjs [--json]

Detects installed host CLIs (currently orca), reports built-in dispatch preset
values and installed agent/model/effort candidates. Orca uses native
orchestration commands for worker launch, release, and follow-up. The preset
does not choose "dispatch.agent"; derive it from the user's selected
"executor.host" (or a user-confirmed installed agent). Never selects an agent,
model, or effort automatically. When no known host preset is found, use the
advanced custom path and ask the user for raw dispatch commands.

resumeCommand "none" means the host provides no supported resume command.
The worktree override filename is fixed to AGENTS.override.md, not a config field.`);
} else {
  printReadable(result);
}
