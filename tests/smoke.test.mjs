/**
 * smoke.test.mjs — this repository's own quick tier.
 *
 * The Rope repo is a Markdown rules repo with a small CLI, so its tests are a
 * structure check, not a suite: every skill has a readable frontmatter block,
 * every relative reference resolves, and the CLI still installs. Derived and
 * written back to `.rope/routes.md` as the declared quick tier.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

const ROOT = new URL("..", import.meta.url).pathname;
const ROLE_KIT = join(ROOT, "skills", "rope-init", "references", "role-kit");
const ROLE_NAMES = ["coordinator", "orchestrator", "executor", "verifier"];
const LEGACY_DEFAULTS = [
  "magpie",
  "group/executor",
  "codebuddy",
  "hy4flash",
  "MiniMax",
  "mcode/",
  "Orca",
  "orca ",
  "ccsi",
  "/Users/",
  "agent-seat-availability.md",
  "`resume --stopped`",
];
const VALID_CONFIG = {
  check: "true",
  checkScripts: [],
  seats: { executor: 1, verifier: 1 },
  worktreeSetup: "host-managed",
  agents: {
    executor: { host: "test-host", model: "provider/executor-model", thinking: "medium" },
    executorText: { host: "text-host", model: "provider/text-executor-model", thinking: "medium" },
    orchestrator: { host: "test-host", model: "provider/orchestrator-model", thinking: "medium" },
    verifier: [
      { host: "verify-a", model: "provider/verifier-a", thinking: "medium" },
      { host: "verify-b", model: "provider/verifier-b", thinking: "high" },
    ],
  },
  dispatch: {
    command: "test-dispatch --worktree",
    agent: "test-agent",
    promptPrefix: "Read AGENTS.override.md first.",
    closeCommand: "test-close --handle <id>",
    resumeCommand: "test-resume --stopped",
  },
};

async function skills() {
  const dir = join(ROOT, "skills");
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function assertReadable(path) {
  const info = await stat(path);
  assert.ok(info.size > 0, path + " is empty");
  const body = await readFile(path, "utf8");
  assert.ok(!body.includes("\0"), path + " contains a null byte");
  return body;
}

test("every skill declares frontmatter with a name and a description", async () => {
  for (const name of await skills()) {
    const body = await assertReadable(join(ROOT, "skills", name, "SKILL.md"));
    const frontmatter = body.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(frontmatter, name + "/SKILL.md has no frontmatter block");
    assert.match(frontmatter[1], new RegExp("^name: " + name + "$", "m"),
      name + "/SKILL.md must declare its own directory name as `name`");
    const description = frontmatter[1].match(/^description: (.+)$/m);
    assert.ok(description, name + "/SKILL.md has no description");
    assert.ok(description[1].length <= 1024, name + "/SKILL.md description exceeds 1024 characters");
  }
});

test("every relative reference inside a skill resolves from its installed directory", async () => {
  const root = join(ROOT, "skills");
  const missing = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      if (!entry.name.endsWith(".md")) continue;
      const body = await readFile(path, "utf8");
      for (const match of body.matchAll(/\]\(([^)#\s]+\.md)(#[^)\s]*)?\)/g)) {
        const target = match[1];
        if (target.startsWith("http") || target.startsWith("/")) continue;
        const resolved = resolve(dirname(path), target);
        if (!resolved.startsWith(root)) continue;
        try {
          await stat(resolved);
        } catch {
          missing.push(path.replace(ROOT + "/", "") + " → " + target);
        }
      }
    }
  };
  await walk(root);
  assert.deepEqual(missing, [], "references that do not resolve from an installed skill:\n" + missing.join("\n"));
});

test("skill text stays self-contained and has no dangling ADR numbers", async () => {
  const violations = [];
  const JOIN_ROOT = join(ROOT, "skills");
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      if (!entry.name.endsWith(".md")) continue;
      const body = await readFile(path, "utf8");
      const rel = path.slice(JOIN_ROOT.length + 1);
      for (const match of body.matchAll(/ADR[ \t]+\d+/g)) {
        violations.push(`${rel}: dangling ${match[0]}`);
      }
      if (body.includes("/Users/")) violations.push(`${rel}: absolute local path`);
      if (body.includes("templates/rope-roles")) violations.push(`${rel}: repo-local template path`);
    }
  };
  await walk(JOIN_ROOT);
  assert.deepEqual(violations, [], "skill distribution must stay self-contained:\n" + violations.join("\n"));
});

test("retired harness preset generation leaves no active references", async () => {
  const forbidden = [
    "rope-harness-presets",
    "preset_missing",
    "backup_model",
    "backup_thinking",
    "~/.config/rope/harness",
    "explore preset",
    "reviewer preset",
    "preset body",
    "rope-implementer",
    "rope-reviewer",
    "rope-e2e-runner",
    "rope-explore",
  ];
  const violations = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      if (!/\.(md|mjs)$/.test(entry.name)) continue;
      const body = await readFile(path, "utf8");
      for (const needle of forbidden) {
        if (body.includes(needle)) violations.push(`${path.slice(ROOT.length + 1)}: ${needle}`);
      }
    }
  };
  await walk(join(ROOT, "skills"));
  for (const file of ["README.md", "README.zh-CN.md", ".rope/GLOSSARY.md", ".rope/routes.md"]) {
    const body = await readFile(join(ROOT, file), "utf8");
    for (const needle of forbidden) {
      if (body.includes(needle)) violations.push(`${file}: ${needle}`);
    }
  }
  await walk(join(ROOT, ".rope", "specs"));
  assert.deepEqual(violations, [], "retired harness preset references remain:\n" + violations.join("\n"));
});

test("rope-init ships the five role kit templates in references", async () => {
  const files = ["AGENTS.md", ...ROLE_NAMES.map((name) => `roles/${name}.md`)];
  for (const file of files) {
    assert.ok(!file.split("/").some((part) => part.startsWith(".")), file + " must not use a hidden path");
    await assertReadable(join(ROLE_KIT, file));
  }
  const entry = await readFile(join(ROLE_KIT, "AGENTS.md"), "utf8");
  assert.ok(!entry.includes("合并说明"), "role kit entry must not carry template installation notes");
  assert.match(entry, /Coordinator[^\n]*Verifier/);
  assert.match(entry, /AGENTS\.override\.md/);
  assert.match(entry, /\.rope\/scripts\/prepare-worktree-brief\.mjs/);
  assert.match(entry, /## 多代理流程/);
  assert.match(entry, /missing|缺失或为空/);
  assert.match(entry, /blocked/);
  assert.doesNotMatch(entry, /## Role contract|## Task|Base: <sha>/);
  assert.doesNotMatch(entry, /## 报告/);
  assert.doesNotMatch(entry, /\{\{dispatch\.overrideFile\}\}/);
  const verifier = await readFile(join(ROLE_KIT, "roles", "verifier.md"), "utf8");
  assert.match(verifier, /Coordinator 派发验证/);
  assert.match(verifier, /AGENTS\.override\.md/);
  assert.match(verifier, /prepare-worktree-brief\.mjs/);
  assert.match(verifier, /缺失或为空即报告 `failed`/);
  assert.match(verifier, /不得修改|不修改/);
  assert.doesNotMatch(verifier, /\{\{dispatch\.overrideFile\}\}/);
  const executor = await readFile(join(ROLE_KIT, "roles", "executor.md"), "utf8");
  assert.match(executor, /prepare-worktree-brief\.mjs/);
  assert.match(executor, /缺失或为空即报告 `blocked`/);
  assert.match(executor, /不编辑 `AGENTS\.override\.md`/);
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  assert.match(coordinator, /\.rope\/scripts\/prepare-worktree-brief\.mjs/);
  assert.match(coordinator, /安装了 `\.rope\/scripts\/` 的项目检出根目录/);
  assert.match(coordinator, /工单文件传绝对路径/);
  assert.match(coordinator, /\.rope\/scripts\/delivery-gate\.mjs/);
  assert.match(coordinator, /approval\.json/);
  assert.match(coordinator, /\{\{executor\.model\}\}/);
  assert.match(coordinator, /\{\{executorText\.model\}\}/);
  assert.match(coordinator, /\{\{verifier\.seats\}\}/);
  assert.doesNotMatch(coordinator, /merge-gate\.mjs/);
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  assert.match(orchestrator, /\.rope\/scripts\/prepare-worktree-brief\.mjs/);
  assert.match(orchestrator, /安装了 `\.rope\/scripts\/` 的项目检出根目录/);
  assert.match(orchestrator, /工单文件传绝对路径/);
  assert.match(orchestrator, /\.rope\/scripts\/delivery-gate\.mjs/);
  assert.doesNotMatch(orchestrator, /merge-gate\.mjs/);
  assert.match(entry, /按 Coordinator 或 Orchestrator 契约选择工作区/);
  assert.match(entry, /\.rope\/scripts\/delivery-gate\.mjs/);
  assert.doesNotMatch(entry, /merge-gate\.mjs/);
});

test("rope-init ships the canonical role-kit config and override reference", async () => {
  const reference = await assertReadable(join(ROOT, "skills", "rope-init", "references", "role-kit-config.md"));
  assert.match(reference, /\.rope\/scripts\/prepare-worktree-brief\.mjs/);
  assert.match(reference, /<worktree> <role> <issue-file> \[base\]/);
  assert.match(reference, /<worktree>\/AGENTS\.md/);
  assert.match(reference, /## 多代理流程/);
  assert.match(reference, /## Role contract/);
  assert.match(reference, /## Task/);
  assert.match(reference, /Base: <sha>/);
  assert.match(reference, /no\s+credentials/);
  assert.match(reference, /dispatch\.overrideFile/);
  assert.match(reference, /blocked/);
  assert.match(reference, /failed/);
  assert.match(reference, /\.rope\/scripts\/delivery-gate\.mjs/);
  assert.match(reference, /merge-gate\.mjs/);
  assert.match(reference, /approval\.json/);
  assert.match(reference, /One explicit user consent may cover multiple actions/);
  assert.match(reference, /Consent to a task or change does not by itself authorize delivery/);
  assert.doesNotMatch(reference, /fresh explicit user consent for that action/);
  assert.match(reference, /delivery\.mainBranch/);
  assert.match(reference, /approvedBy/);
  assert.match(reference, /quote/);
  assert.match(reference, /approvedAt/);
  assert.match(reference, /publishCommand/);
  assert.match(reference, /versionCommand/);
  assert.match(reference, /promptPrefix` is the fixed first\s+line of worktree dispatch prompts/);
  assert.match(reference, /### Shared Read-Only Dispatch/);
  assert.match(reference, /absolute role-document and\s+issue-file paths, target SHA, and read-only scope/);
  assert.match(reference, /Generic non-role-kit execution modes stay unchanged/);
  assert.match(reference, /## Report Collection/);
  assert.doesNotMatch(reference, /Notifications may be lost|low-frequency fallback|optional observer|agent-monitor\.md/);
  assert.match(reference, /host-native\s+orchestration signals/);
  assert.match(reference, /without a Monitor, observer process, or polling\s+loop/);
  assert.match(reference, /when a task forbids writing files, the recipient\s+returns the complete report in its response and the superior records it in the\s+issue record or saves the verdict verbatim/);
  assert.doesNotMatch(reference, /pi-extensions|\/Users\/|orca\b/i);
});

test("role kit dispatch defaults to direct Coordinator parallelism with bounded Orchestrator use", async () => {
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  const skill = await readFile(join(ROOT, "skills", "rope-go", "SKILL.md"), "utf8");
  const rules = await readFile(join(ROOT, "skills", "rope-go", "references", "execution-rules.md"), "utf8");
  assert.match(coordinator, /默认直接派发 Executor，多个独立任务直接并行/);
  assert.match(coordinator, /只在需要持续依赖决策、返工恢复、反复 checkpoint 或隔离大量中间上下文时增加 Orchestrator/);
  assert.match(coordinator, /`rope-go` 中承担 parent 职能不额外开席/);
  assert.match(coordinator, /通过 `rope-init` skill 的 `references\/role-kit-config\.md` 访问/);
  assert.doesNotMatch(coordinator, /见 `references\/role-kit-config\.md`/);
  assert.match(orchestrator, /把 brief 拆成有明确继续条件的有界任务段/);
  assert.match(skill, /not an extra role-kit Orchestrator seat/);
  assert.match(skill, /Coordinator dispatches through the configured host-native\s+orchestration by default/);
  assert.match(rules, /not an extra role-kit Orchestrator seat/);
  assert.match(rules, /generic worktree\/shared modes below stay unchanged/);
});

test("role kit workspace rule shares fixed checkout only for pure read-only tasks", async () => {
  const reference = await readFile(join(ROOT, "skills", "rope-init", "references", "role-kit-config.md"), "utf8");
  for (const role of ["coordinator", "orchestrator", "executor"]) {
    const body = await readFile(join(ROLE_KIT, "roles", `${role}.md`), "utf8");
    assert.match(body, /纯只读任务.*共享固定.*检出/s, role);
    assert.match(body, /绝对角色文档与工单路径、目标 SHA 和只读范围/, role);
    assert.match(body, /不生成或覆盖共享根 override/, role);
    assert.match(body, /不套用要求先读 override 的固定首句/, role);
    assert.match(body, /写入或可能写入/, role);
    assert.match(body, /宿主无法隔离/, role);
  }
  const verifier = await readFile(join(ROLE_KIT, "roles", "verifier.md"), "utf8");
  assert.match(verifier, /共享固定只读检出/);
  assert.match(verifier, /绝对角色文档与工单路径、目标 SHA 和只读范围/);
  assert.match(verifier, /不生成或覆盖共享根 override/);
  assert.match(verifier, /不套用要求先读 override 的固定首句/);
  assert.match(verifier, /即报告 `failed`，不静默降级/);
  assert.match(reference, /never downgrade silently/);
  assert.match(reference, /independent worktree with the generated\s+override, configured prompt prefix, and existing commit rules; block when the\s+host cannot isolate it/);

  const templates = await readFile(join(ROOT, "skills", "rope-init", "references", "templates.md"), "utf8");
  assert.match(templates, /Pure read-only tasks.*share a fixed stable\s+checkout/s);
  assert.match(templates, /no\s+override generation or\s+shared-root overwrite and no override-reading prompt prefix/);
  assert.match(templates, /HEAD drift from the target SHA/);
  assert.match(templates, /block when the host cannot isolate it/);
  assert.match(templates, /project checkout root that\s+contains `\.rope\/scripts\/`/);
  assert.match(templates, /absolute\s+issue-file path/);
  assert.match(templates, /`<worktree>\/CLAUDE\.md` when only that exists/);
  assert.match(templates, /shared local git exclude/);
  assert.match(templates, /## Report collection/);
  assert.match(templates, /when a task forbids\s+writing files, the recipient returns the complete report in its response and\s+the superior records it in the issue record or saves the verdict verbatim/);
  assert.match(templates, /orca orchestration\s+worker-show --dispatch <dispatch_id> --json/);
  assert.match(templates, /orca\s+orchestration worker-read --dispatch <dispatch_id>/);
  assert.doesNotMatch(templates, /low-frequency fallback|optional observers|agent-monitor/);
});

test("role kit entry keeps dispatch, workspace, report, and handoff pointers aligned with role docs", async () => {
  const entry = await readFile(join(ROLE_KIT, "AGENTS.md"), "utf8");
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  assert.match(entry, /协调任务前先读 `\.rope\/roles\/coordinator\.md`/);
  assert.match(entry, /默认直接派 Executor，独立任务可并行/);
  assert.match(entry, /按 Coordinator 契约派 Orchestrator/);
  assert.match(entry, /派发前按 Coordinator 或 Orchestrator 契约选择工作区/);
  assert.match(entry, /写入或可能写入用独立 worktree/);
  assert.match(entry, /prepare-worktree-brief\.mjs.*AGENTS\.override\.md/);
  assert.match(entry, /接收方按派工消息先读对应角色与工单/);
  assert.match(entry, /原生完成、提问或升级信号只触发收稿或等待决定，不作验收或授权/);
  assert.match(entry, /Coordinator 按角色契约派独立 Verifier/);
  assert.match(entry, /合并、推送、发布主分支前取得用户同意/);
  assert.match(entry, /宿主原生编排派发/);
  assert.match(entry, /不启动轮询进程/);
  assert.doesNotMatch(coordinator, /通知名义可用也可能丢失/);
  assert.match(coordinator, /失联不等于失败，恢复前核实残留进程和工作区/);
  assert.match(entry, /面向用户的交接与报告格式按 `\.rope\/roles\/coordinator\.md`/);
  assert.match(coordinator, /## 交接/);
  assert.match(orchestrator, /报告先落盘，再按宿主原生编排协议发出完成、提问或升级信号/);
});

test("role kit report collection keeps notifications non-authoritative and loss recoverable", async () => {
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  const executor = await readFile(join(ROLE_KIT, "roles", "executor.md"), "utf8");
  const verifier = await readFile(join(ROLE_KIT, "roles", "verifier.md"), "utf8");
  for (const body of [coordinator, orchestrator]) {
    assert.match(body, /报告先落盘，再按宿主原生编排协议发出完成、提问或升级信号/);
    assert.match(body, /消息本身不作验收或授权/);
    assert.match(body, /宿主完成信号不等同于 Rope `ready` 或验收通过/);
    assert.match(body, /不启动 Monitor、观察脚本或 sleep 轮询/);
    assert.match(body, /没有收到信号、状态不明或信号与报告不一致时/);
    assert.match(body, /接收端输入或执行证据/);
    assert.match(body, /记录未确认、不盲重发/);
    assert.doesNotMatch(body, /orca\b|worker-show|worker-read/i);
  }
  assert.match(coordinator, /失联不等于失败，恢复前核实残留进程和工作区/);
  assert.match(orchestrator, /失联不等于失败。恢复或重新派发前先核实残留进程和工作区状态/);
  for (const body of [coordinator, orchestrator]) {
    assert.match(body, /禁止写文件的任务由接收方在响应中交完整报告/);
    assert.match(body, /由上级记入工单或保存原样 verdict/);
    assert.match(body, /派工说明收稿位置/);
  }
  assert.match(executor, /派工禁止写文件时在响应中交完整报告/);
  assert.match(executor, /由上级记入工单/);
  assert.match(verifier, /派工禁止写文件时在响应中交完整 verdict/);
  assert.match(verifier, /由上级保存原样 verdict/);
  for (const body of [executor, verifier]) {
    assert.match(body, /先把.*报告写入派工约定的位置/);
    assert.match(body, /原生信号只触发收稿/);
  }
});

test("task-document publication review and parent-first escalation are wired into role docs", async () => {
  const entry = await readFile(join(ROLE_KIT, "AGENTS.md"), "utf8");
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  const executor = await readFile(join(ROLE_KIT, "roles", "executor.md"), "utf8");
  const verifier = await readFile(join(ROLE_KIT, "roles", "verifier.md"), "utf8");
  const skill = await readFile(join(ROOT, "skills", "rope-go", "SKILL.md"), "utf8");
  const rules = await readFile(join(ROOT, "skills", "rope-go", "references", "execution-rules.md"), "utf8");
  assert.match(entry, /子代理的问题先由派发它的上级主代理解决/);
  assert.match(entry, /Task-document publication review/);
  assert.match(coordinator, /Task-document publication review/);
  assert.match(coordinator, /task-review\.md/);
  assert.match(coordinator, /子代理（Executor、Verifier、Orchestrator）报告的问题、阻塞和疑问由 Coordinator 先处理/);
  assert.match(orchestrator, /Executor.*Orchestrator 先处理/);
  assert.match(orchestrator, /Task-document publication review/);
  assert.match(executor, /交给派发任务的直属上级处理；不直接向用户提问/);
  assert.match(verifier, /报告派发验证的上级/);
  assert.match(skill, /Task-document publication review/);
  assert.match(skill, /task-review\.md/);
  assert.match(skill, /manifest\.json/);
  assert.match(skill, /checkScripts/);
  assert.match(skill, /dry-run/);
  assert.match(rules, /## Task-document publication review/);
  assert.match(rules, /task-review\.md/);
  assert.match(rules, /git hash-object/);
  assert.match(rules, /must-fix/);
  assert.match(rules, /approve/);
  assert.match(rules, /manifest\.json/);
  assert.match(rules, /frozen manifest/);
  assert.match(rules, /baseline commit/);
  assert.match(rules, /verification checkpoint/);
  assert.match(rules, /checkScripts/);
  assert.match(rules, /protected path/i);
  assert.match(rules, /dry-run/);
});

test("rope-go gate docs keep candidate-clean contract in execution-rules with a SKILL pointer", async () => {
  const skill = await readFile(join(ROOT, "skills", "rope-go", "SKILL.md"), "utf8");
  const rules = await readFile(join(ROOT, "skills", "rope-go", "references", "execution-rules.md"), "utf8");
  assert.match(rules, /untracked worktree-root\s+`AGENTS\.override\.md`/);
  assert.match(skill, /references\/execution-rules\.md` Delivery gate/);
  assert.doesNotMatch(skill, /AGENTS\.override\.md/);
  assert.match(skill, /delivery-gate\.mjs/);
  assert.match(rules, /delivery-gate\.mjs/);
  assert.doesNotMatch(skill, /worker-show|worker-read/);
});

test("role kit templates carry no baked-in model, provider, or personal tool defaults", async () => {
  const files = ["AGENTS.md", ...ROLE_NAMES.map((name) => `roles/${name}.md`)];
  const violations = [];
  for (const file of files) {
    const body = await readFile(join(ROLE_KIT, file), "utf8");
    for (const needle of LEGACY_DEFAULTS) {
      if (body.includes(needle)) violations.push(`${file}: ${needle}`);
    }
  }
  assert.deepEqual(violations, [], "role kit templates contain baked-in defaults:\n" + violations.join("\n"));
});

test("the CLI still reports usage and installs the bundled skills", async () => {
  const helper = spawnSync("node", [join(ROOT, "bin/rope.js"), "--help"], { encoding: "utf8" });
  assert.equal(helper.status, 0, helper.stderr);
  assert.match(helper.stdout, /rope add/);

  const target = await mkdtemp(join(tmpdir(), "rope-smoke-"));
  try {
    // stale layout from an older bundle: a retired workflow file, a retired
    // whole skill dir, and a user-local settings.json that must survive.
    await mkdir(join(target, "rope-go", "workflows"), { recursive: true });
    await writeFile(join(target, "rope-go", "workflows", "go-execute.js"), "// retired kernel\n");
    await mkdir(join(target, "rope-retired"), { recursive: true });
    await writeFile(join(target, "rope-retired", "SKILL.md"), "---\nname: rope-retired\n---\n");
    await writeFile(join(target, "rope-go", "settings.json"), "{}\n");
    await mkdir(join(target, "rope-harness-presets"), { recursive: true });
    await writeFile(join(target, "rope-harness-presets", "SKILL.md"), "---\nname: rope-harness-presets\n---\n");

    const install = spawnSync("node", [join(ROOT, "bin/rope.js"), "add", "--target", target], { encoding: "utf8" });
    assert.equal(install.status, 0, install.stderr);
    for (const name of await skills()) {
      await assertReadable(join(target, name, "SKILL.md"));
    }
    await assertRemoved(join(target, "rope-go", "workflows"));
    await assertRemoved(join(target, "rope-retired"));
    await assertRemoved(join(target, "rope-harness-presets"));
    await assertReadable(join(target, "rope-go", "settings.json"));
    await assertReadable(join(target, "rope-init", "references", "role-kit", "AGENTS.md"));
    for (const role of ROLE_NAMES) {
      await assertReadable(join(target, "rope-init", "references", "role-kit", "roles", `${role}.md`));
    }
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("role kit installer merges idempotently and preserves existing content", async () => {
  const target = await mkdtemp(join(tmpdir(), "role-rope-install-"));
  try {
    const originalEntry =
      "# Project Rules\n\n## Rope\n\nThis repository uses `.rope/`.\n\n## Existing rules\n\n- Keep this custom rule.\n";
    await writeFile(join(target, "AGENTS.md"), originalEntry);
    await mkdir(join(target, ".rope", "roles"), { recursive: true });
    await writeFile(join(target, ".rope", "roles", "verifier.md"), "# Custom Verifier\n- keep custom role\n");
    await writeFile(join(target, ".rope", "config.json"), JSON.stringify(VALID_CONFIG));

    const run = () =>
      spawnSync("node", [join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs"), "--target", target], {
        encoding: "utf8",
      });
    const first = run();
    assert.equal(first.status, 0, first.stderr);

    for (const role of ROLE_NAMES) {
      await assertReadable(join(target, ".rope", "roles", `${role}.md`));
    }
    assert.equal(
      await readFile(join(target, ".rope", "roles", "verifier.md"), "utf8"),
      "# Custom Verifier\n- keep custom role\n"
    );
    for (const role of ["coordinator", "orchestrator", "executor"]) {
      const rendered = await readFile(join(target, ".rope", "roles", `${role}.md`), "utf8");
      assert.doesNotMatch(rendered, /\{\{/, `${role}.md has unresolved placeholders`);
    }
    const renderedExecutor = await readFile(join(target, ".rope", "roles", "executor.md"), "utf8");
    assert.match(renderedExecutor, /provider\/executor-model/);
    assert.match(renderedExecutor, /provider\/text-executor-model/);
    assert.match(renderedExecutor, /AGENTS\.override\.md/);
    assert.match(renderedExecutor, /共享固定检出/);
    assert.doesNotMatch(renderedExecutor, /\{\{/);
    const renderedOrchestrator = await readFile(join(target, ".rope", "roles", "orchestrator.md"), "utf8");
    assert.match(renderedOrchestrator, /test-resume --stopped/);
    assert.match(renderedOrchestrator, /\.rope\/scripts\/delivery-gate\.mjs/);
    const renderedCoordinator = await readFile(join(target, ".rope", "roles", "coordinator.md"), "utf8");
    assert.match(renderedCoordinator, /test-close --handle <id>/);
    assert.match(renderedCoordinator, /默认直接派发 Executor/);
    assert.match(renderedCoordinator, /verify-a\/provider\/verifier-a` \(thinking: `medium`\) -> `verify-b\/provider\/verifier-b/);
    assert.match(renderedCoordinator, /\.rope\/scripts\/delivery-gate\.mjs/);
    assert.doesNotMatch(renderedCoordinator, /merge-gate\.mjs/);
    assert.ok(await stat(join(target, ".rope", "scripts", "delivery-gate.mjs")));
    assert.ok(await stat(join(target, ".rope", "scripts", "prepare-worktree-brief.mjs")));

    const entry = await readFile(join(target, "AGENTS.md"), "utf8");
    assert.ok(entry.includes("## Rope\n\nThis repository uses `.rope/`."));
    assert.ok(entry.includes("## Existing rules\n\n- Keep this custom rule."));
    assert.match(entry, /## 多代理流程/);
    assert.match(entry, /test-dispatch --worktree/);
    assert.match(entry, /AGENTS\.override\.md/);
    assert.match(entry, /面向用户的交接与报告格式按 `\.rope\/roles\/coordinator\.md`/);
    assert.doesNotMatch(entry, /LOCAL_BRIEF\.md/);
    assert.doesNotMatch(entry, /\{\{/);
    assert.equal(entry.split("<!-- role-rope:start -->").length - 1, 1);

    const generated = [
      entry,
      ...(await Promise.all(
        ROLE_NAMES.map((role) => readFile(join(target, ".rope", "roles", `${role}.md`), "utf8"))
      )),
    ];
    const violations = [];
    generated.forEach((body, index) => {
      for (const needle of LEGACY_DEFAULTS) {
        if (body.includes(needle)) violations.push(`generated[${index}]: ${needle}`);
      }
    });
    assert.deepEqual(violations, [], "generated role kit contains baked-in defaults:\n" + violations.join("\n"));

    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.equal(await readFile(join(target, "AGENTS.md"), "utf8"), entry);
    assert.equal(
      await readFile(join(target, ".rope", "roles", "verifier.md"), "utf8"),
      "# Custom Verifier\n- keep custom role\n"
    );
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("role kit installer handles fresh repos and CLAUDE-only entrypoints", async () => {
  const fresh = await mkdtemp(join(tmpdir(), "role-rope-fresh-"));
  const claudeOnly = await mkdtemp(join(tmpdir(), "role-rope-claude-"));
  const dualEntry = await mkdtemp(join(tmpdir(), "role-rope-dual-"));
  try {
    await mkdir(join(fresh, ".rope"), { recursive: true });
    await writeFile(join(fresh, ".rope", "config.json"), JSON.stringify(VALID_CONFIG));
    const freshRun = spawnSync(
      "node",
      [join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs"), "--target", fresh],
      { encoding: "utf8" }
    );
    assert.equal(freshRun.status, 0, freshRun.stderr);
    const freshEntry = await assertReadable(join(fresh, "AGENTS.md"));
    assert.match(freshEntry, /^# 项目指令/);
    assert.match(freshEntry, /<!-- role-rope:start -->/);
    for (const role of ROLE_NAMES) {
      const body = await assertReadable(join(fresh, ".rope", "roles", `${role}.md`));
      assert.doesNotMatch(body, /\{\{/, `${role}.md has unresolved placeholders`);
    }

    const claudeBody = "# Claude Rules\n\n## Rope\n\nKeep this section.\n";
    await writeFile(join(claudeOnly, "CLAUDE.md"), claudeBody);
    await mkdir(join(claudeOnly, ".rope"), { recursive: true });
    await writeFile(join(claudeOnly, ".rope", "config.json"), JSON.stringify(VALID_CONFIG));
    const claudeRun = spawnSync(
      "node",
      [join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs"), "--target", claudeOnly],
      { encoding: "utf8" }
    );
    assert.equal(claudeRun.status, 0, claudeRun.stderr);
    const merged = await readFile(join(claudeOnly, "CLAUDE.md"), "utf8");
    assert.ok(merged.includes(claudeBody));
    assert.match(merged, /<!-- role-rope:start -->/);
    await assert.rejects(() => stat(join(claudeOnly, "AGENTS.md")), undefined, "CLAUDE-only repo must not gain AGENTS.md");
    for (const role of ROLE_NAMES) {
      await assertReadable(join(claudeOnly, ".rope", "roles", `${role}.md`));
    }

    const agentsBody = "# Agents Rules\n\nKeep agents.\n";
    const claudeBodyDual = "# Claude Rules\n\nKeep claude.\n";
    await writeFile(join(dualEntry, "AGENTS.md"), agentsBody);
    await writeFile(join(dualEntry, "CLAUDE.md"), claudeBodyDual);
    await mkdir(join(dualEntry, ".rope"), { recursive: true });
    await writeFile(join(dualEntry, ".rope", "config.json"), JSON.stringify(VALID_CONFIG));
    const dualRun = spawnSync(
      "node",
      [join(ROOT, "skills", "rope-init", "scripts", "install-roles.mjs"), "--target", dualEntry],
      { encoding: "utf8" }
    );
    assert.equal(dualRun.status, 0, dualRun.stderr);
    assert.match(await readFile(join(dualEntry, "AGENTS.md"), "utf8"), /<!-- role-rope:start -->/);
    assert.equal(await readFile(join(dualEntry, "CLAUDE.md"), "utf8"), claudeBodyDual);
  } finally {
    await rm(fresh, { recursive: true, force: true });
    await rm(claudeOnly, { recursive: true, force: true });
    await rm(dualEntry, { recursive: true, force: true });
  }
});

test("package metadata marks the private role-rope distribution", async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.name, "role-rope");
  assert.equal(pkg.private, true);
  assert.match(pkg.repository.url, /SHAWNSVAN\/role-rope/);
  assert.equal(pkg.bin.rope, "./bin/rope.js");
});

async function assertRemoved(path) {
  await assert.rejects(() => stat(path), undefined, path + " should have been retired by reinstall");
}
