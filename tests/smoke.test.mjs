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
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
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
    executor: {
      harness: "native",
      host: "test-host",
      model: "provider/executor-model",
      thinking: "medium",
      family: "executor-family",
    },
    executorText: {
      harness: "native",
      host: "text-host",
      model: "provider/text-executor-model",
      thinking: "medium",
      family: "text-family",
    },
    orchestrator: {
      harness: "native",
      host: "test-host",
      model: "provider/orchestrator-model",
      thinking: "medium",
      family: "orchestrator-family",
    },
    verifier: [
      {
        harness: "native",
        host: "verify-a",
        model: "provider/verifier-a",
        thinking: "medium",
        family: "verify-a-family",
      },
      {
        harness: "native",
        host: "verify-b",
        model: "provider/verifier-b",
        thinking: "high",
        family: "verify-b-family",
      },
    ],
  },
  harnesses: {
    native: [
      "orca",
      "orchestration",
      "worker-start",
      "--spec-file",
      "{specFile}",
      "--worktree",
      "{worktree}",
      "--agent",
      "{host}",
      "--model",
      "{model}",
      "--effort",
      "{thinking}",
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

const anchor = (name, ...patterns) => ({ name, patterns });
const READ_ONLY_DISPATCH_ANCHORS = [
  anchor("read-only task", /只读|read[- ]only/i),
  anchor("shared checkout", /共享|shared/i),
  anchor("fixed/stable checkout", /固定|稳定|fixed|stable/i),
  anchor("checkout", /检出|checkout/i),
  anchor("absolute paths", /绝对|absolute/i),
  anchor("role-document reference", /角色文档|role[- ]document/i),
  anchor("issue-file reference", /工单路径|工单文件|issue[- ]file/i),
  anchor("target SHA", /\bSHA\b/),
  anchor("read-only scope", /只读范围|read[- ]only scope/i),
];
const READ_ONLY_OVERRIDE_ANCHORS = [
  anchor("override", /override/),
  anchor("no override generation or overwrite", /不生成|不覆盖|no\s+override|without\s+override|do not[\s\S]{0,120}override|不得[\s\S]{0,80}override|禁止[\s\S]{0,80}override/i),
  anchor("no override-reading prompt prefix", /不套用|no\s+override-reading|prompt prefix[\s\S]{0,120}reading|override-reading|prompt prefix[\s\S]{0,80}override/i),
];
const HEAD_FALLBACK_ANCHORS = [
  anchor("invalid or missing material", /invalid|missing|无效|缺失/i),
  anchor("HEAD", /\bHEAD\b/),
  anchor("target SHA", /target SHA|目标 SHA|\bSHA\b/i),
  anchor("stops or reports status", /即停|即报告|stops?|报告\s*`?(?:blocked|failed)`?/i),
  anchor("no silent downgrade", /不静默降级|never\s+downgrade\s+silently|no silent downgrade/i),
];
const WRITE_ISOLATION_ANCHORS = [
  anchor("writing or side-effect task", /写入或可能写入|writing tasks|side-effect/i),
  anchor("independent worktree", /独立.*worktree|independent worktree/i),
  anchor("host isolation", /宿主.*隔离|host.*isolat/i),
  anchor("block when isolation is unavailable", /阻塞|报告\s*`?blocked`?|block when/i),
];
const WRITE_ISOLATION_DETAILS = [
  ...WRITE_ISOLATION_ANCHORS,
  anchor("generated override", /override/i),
  anchor("configured prompt prefix", /promptPrefix|prompt prefix|固定首句/i),
  anchor("commit rules", /提交规则|commit rules/i),
];
const REPORT_FLOW_ANCHORS = [
  anchor("report written or lands first", /报告.*(?:落盘|写入)|reports? land/i),
  anchor("agreed report path", /派工约定.*位置|派工说明收稿位置|约定的位置|agreed path|报告位置|report path/i),
  anchor("native signal", /宿主原生|host-native|native|原生/i),
  anchor("signal", /信号|signal/i),
  anchor("collection", /收稿|collect/i),
];
const REPORT_NON_AUTHORITATIVE_ANCHORS = [
  anchor("not acceptance", /不作验收|不是验收|不构成验收|不.*验收|not\s+(?:be\s+)?(?:acceptance|verification)|neither\s+acceptance|never\s+(?:acceptance|verification)/i),
  anchor("not authorization", /不作授权|不是授权|不构成授权|不.*授权|not\s+(?:be\s+)?(?:authorization|authorisation)|neither\s+authorization|nor\s+(?:authorization|authorisation)|never\s+authorization/i),
];
const COMPLETION_NOT_READY_ANCHORS = [
  anchor("completion signal", /完成信号|completion/i),
  anchor("Rope ready or verdict", /Rope|ready|verdict/i),
  anchor("not equivalent", /不等同|不是.*验收|not\s+automatically|not.*same|never.*verdict/i),
];
const NO_POLLING_ANCHORS = [
  anchor("Monitor or observer", /Monitor|观察脚本|observer/i),
  anchor("polling", /轮询|polling|sleep/i),
  anchor("negated", /不启动|不.*轮询|without|no\s+/i),
];
const NO_WRITE_REPORT_ANCHORS = [
  anchor("task forbids writing files", /禁止写文件|forbids?\s+writing|writing files.*forbidden/i),
  anchor("complete report or verdict in response", /完整报告|完整 verdict|complete (?:report|verdict)/i),
  anchor("response", /响应|response/i),
  anchor("superior records or saves verdict", /记入工单|上级.*记录|保存.*verdict|superior records|saves? the verdict|records? it/i),
];
const LOSS_RECOVERY_ANCHORS = [
  anchor("loss is not failure", /失联不等于失败|不.*失败|loss is not failure/i),
  anchor("verify residual processes/worktree before recovery", /核实.*(?:残留|工作区|进程)|verify.*(?:process|worktree|state)/i),
  anchor("residual processes or worktree", /残留进程|工作区|worktree|process/i),
];

function matchesPattern(text, pattern) {
  if (typeof pattern === "string") return text.includes(pattern);
  pattern.lastIndex = 0;
  return pattern.test(text);
}

function missingAnchors(text, anchors) {
  return anchors
    .filter((item) => !item.patterns.some((pattern) => matchesPattern(text, pattern)))
    .map((item) => item.name);
}

function assertAnchors(text, label, anchors) {
  const missing = missingAnchors(text, anchors);
  assert.deepEqual(missing, [], `${label} is missing named core anchors: ${missing.join(", ")}`);
}

function markdownStatements(text) {
  const statements = [];
  let current = [];
  const flush = () => {
    if (current.length) statements.push(current.join("\n"));
    current = [];
  };
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) flush();
    current.push(line);
  }
  flush();
  return statements;
}

function assertStatementAnchors(text, label, anchors) {
  const close = markdownStatements(text)
    .map((statement) => missingAnchors(statement, anchors))
    .sort((left, right) => left.length - right.length)[0] ?? anchors.map((item) => item.name);
  assert.ok(close.length === 0, `${label}: no statement carries named core anchors; closest misses: ${close.join(", ")}`);
}

function frontmatterViolations(name, body) {
  const frontmatter = body.match(/^---\n([\s\S]*?)\n---\n/);
  if (!frontmatter) return [name + "/SKILL.md has no frontmatter block"];
  const violations = [];
  if (!new RegExp("^name: " + name + "$", "m").test(frontmatter[1])) {
    violations.push(name + "/SKILL.md must declare its own directory name as `name`");
  }
  const description = frontmatter[1].match(/^description: (.+)$/m);
  if (!description) violations.push(name + "/SKILL.md has no description");
  else if (description[1].length > 1024) violations.push(name + "/SKILL.md description exceeds 1024 characters");
  return violations;
}

function distributionViolations(rel, body) {
  const violations = [];
  for (const match of body.matchAll(/ADR[ \t]+\d+/g)) {
    violations.push(`${rel}: dangling ${match[0]}`);
  }
  if (body.includes("/Users/")) violations.push(`${rel}: absolute local path`);
  if (body.includes("templates/rope-roles")) violations.push(`${rel}: repo-local template path`);
  return violations;
}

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
    assert.deepEqual(frontmatterViolations(name, body), [], name + "/SKILL.md frontmatter is invalid");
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
      violations.push(...distributionViolations(path.slice(JOIN_ROOT.length + 1), body));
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
  assertStatementAnchors(entry, "role kit entry", [
    anchor("Coordinator", "Coordinator"),
    anchor("Verifier", "Verifier"),
    anchor("independent verification", /独立|independent/i),
  ]);
  assertAnchors(entry, "role kit entry", [
    anchor("override", "AGENTS.override.md"),
    anchor("brief generator", ".rope/scripts/prepare-worktree-brief.mjs"),
    anchor("multi-agent section", "## 多代理流程"),
    anchor("missing or empty guard", /missing|缺失或为空|empty/i),
    anchor("blocked status", "blocked"),
    anchor("delivery gate", ".rope/scripts/delivery-gate.mjs"),
  ]);
  assertStatementAnchors(entry, "role kit workspace selection", [
    anchor("Coordinator", "Coordinator"),
    anchor("Orchestrator", "Orchestrator"),
    anchor("workspace", /工作区|workspace/i),
  ]);
  assert.doesNotMatch(entry, /## Role contract|## Task|Base: <sha>/);
  assert.doesNotMatch(entry, /## 报告/);
  assert.doesNotMatch(entry, /\{\{dispatch\.overrideFile\}\}/);
  assert.doesNotMatch(entry, /merge-gate\.mjs/);

  const verifier = await readFile(join(ROLE_KIT, "roles", "verifier.md"), "utf8");
  assertStatementAnchors(verifier, "verifier dispatch", [
    anchor("Coordinator", "Coordinator"),
    anchor("Verifier", "Verifier"),
    anchor("verification", /验证|verif/i),
  ]);
  assertAnchors(verifier, "verifier role", [
    anchor("override", "AGENTS.override.md"),
    anchor("brief generator", "prepare-worktree-brief.mjs"),
  ]);
  assertStatementAnchors(verifier, "verifier missing override", [
    anchor("missing or empty", /缺失或为空|missing|empty/i),
    anchor("failed status", "failed"),
  ]);
  assertStatementAnchors(verifier, "verifier override ownership", [
    anchor("override", "AGENTS.override.md"),
    anchor("does not modify", /不得修改|不修改|must not modify|not modify/i),
  ]);
  assert.doesNotMatch(verifier, /\{\{dispatch\.overrideFile\}\}/);

  const executor = await readFile(join(ROLE_KIT, "roles", "executor.md"), "utf8");
  assertAnchors(executor, "executor role", [
    anchor("brief generator", "prepare-worktree-brief.mjs"),
    anchor("override", "AGENTS.override.md"),
  ]);
  assertStatementAnchors(executor, "executor missing override", [
    anchor("missing or empty", /缺失或为空|missing|empty/i),
    anchor("blocked status", "blocked"),
  ]);
  assertStatementAnchors(executor, "executor override ownership", [
    anchor("override", "AGENTS.override.md"),
    anchor("does not edit", /不编辑|不得编辑|不修改|must not (?:edit|modify)|never (?:edit|modify)/i),
  ]);

  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  assertAnchors(coordinator, "coordinator role", [
    anchor("brief generator", ".rope/scripts/prepare-worktree-brief.mjs"),
    anchor("delivery gate", ".rope/scripts/delivery-gate.mjs"),
    anchor("approval file", "approval.json"),
    anchor("executor model placeholder", "{{executor.model}}"),
    anchor("text executor model placeholder", "{{executorText.model}}"),
    anchor("verifier seats placeholder", "{{verifier.seats}}"),
  ]);
  assertStatementAnchors(coordinator, "coordinator checkout root", [
    anchor("installed scripts directory", ".rope/scripts/"),
    anchor("checkout root", /根目录|checkout root|项目检出/i),
  ]);
  assertStatementAnchors(coordinator, "coordinator absolute issue path", [
    anchor("issue-file reference", /工单文件|issue[- ]file/i),
    anchor("absolute path", /绝对路径|absolute path/i),
  ]);
  assert.doesNotMatch(coordinator, /merge-gate\.mjs/);

  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  assertAnchors(orchestrator, "orchestrator role", [
    anchor("brief generator", ".rope/scripts/prepare-worktree-brief.mjs"),
    anchor("delivery gate", ".rope/scripts/delivery-gate.mjs"),
  ]);
  assertStatementAnchors(orchestrator, "orchestrator checkout root", [
    anchor("installed scripts directory", ".rope/scripts/"),
    anchor("checkout root", /根目录|checkout root|项目检出/i),
  ]);
  assertStatementAnchors(orchestrator, "orchestrator absolute issue path", [
    anchor("issue-file reference", /工单文件|issue[- ]file/i),
    anchor("absolute path", /绝对路径|absolute path/i),
  ]);
  assert.doesNotMatch(orchestrator, /merge-gate\.mjs/);
});

test("rope-init ships the canonical role-kit config and override reference", async () => {
  const reference = await assertReadable(join(ROOT, "skills", "rope-init", "references", "role-kit-config.md"));
  assertAnchors(reference, "role-kit config reference", [
    anchor("brief generator", ".rope/scripts/prepare-worktree-brief.mjs"),
    anchor("brief generator usage", "<worktree> <role> <issue-file> [base]"),
    anchor("entry source", "<worktree>/AGENTS.md"),
    anchor("multi-agent section", "## 多代理流程"),
    anchor("role contract section", "## Role contract"),
    anchor("task section", "## Task"),
    anchor("base line", "Base: <sha>"),
    anchor("legacy override config key", "dispatch.overrideFile"),
    anchor("blocked status", "blocked"),
    anchor("failed status", "failed"),
    anchor("delivery gate", ".rope/scripts/delivery-gate.mjs"),
    anchor("legacy merge gate cleanup", "merge-gate.mjs"),
    anchor("approval file", "approval.json"),
    anchor("main branch key", "delivery.mainBranch"),
    anchor("approvedBy", "approvedBy"),
    anchor("quote", "quote"),
    anchor("approvedAt", "approvedAt"),
    anchor("publishCommand", "publishCommand"),
    anchor("versionCommand", "versionCommand"),
    anchor("shared read-only heading", "### Shared Read-Only Dispatch"),
    anchor("report collection heading", "## Report Collection"),
  ]);
  assertStatementAnchors(reference, "role-kit config self-containment", [
    anchor("credentials", /credentials/i),
    anchor("no credentials", /no\s+credentials|without\s+credentials|不写凭据|无凭据/i),
  ]);
  assertStatementAnchors(reference, "role-kit config consent scope", [
    anchor("consent", /consent/i),
    anchor("multiple actions", /multiple actions|several actions|多个动作/i),
    anchor("scope", /scope|范围/i),
  ]);
  assertStatementAnchors(reference, "role-kit config consent boundary", [
    anchor("consent", /consent/i),
    anchor("delivery", /delivery|交付/i),
    anchor("not by itself", /by itself|does not.*authorize|not.*authorize|不.*授权/i),
  ]);
  assert.doesNotMatch(reference, /fresh explicit user consent for that action/);
  assertStatementAnchors(reference, "role-kit config prompt prefix", [
    anchor("promptPrefix", "promptPrefix"),
    anchor("first line", /first\s+line|首行/i),
    anchor("fixed", /fixed|固定/i),
    anchor("worktree dispatch", /worktree dispatch|派工/i),
  ]);
  assertStatementAnchors(reference, "role-kit config read-only dispatch", READ_ONLY_DISPATCH_ANCHORS);
  assertStatementAnchors(reference, "role-kit config override prohibition", READ_ONLY_OVERRIDE_ANCHORS);
  assertStatementAnchors(reference, "role-kit config HEAD fallback", HEAD_FALLBACK_ANCHORS);
  assertStatementAnchors(reference, "role-kit config write isolation", WRITE_ISOLATION_DETAILS);
  assertStatementAnchors(reference, "role-kit config generic execution modes", [
    anchor("generic modes", /non-role-kit|generic/i),
    anchor("unchanged", /unchanged|保持不变|不变/i),
  ]);
  assert.doesNotMatch(reference, /Notifications may be lost|low-frequency fallback|optional observer|agent-monitor\.md/);
  assertStatementAnchors(reference, "role-kit config report flow", REPORT_FLOW_ANCHORS);
  assertStatementAnchors(reference, "role-kit config report authority", REPORT_NON_AUTHORITATIVE_ANCHORS);
  assertStatementAnchors(reference, "role-kit config report writing fallback", NO_WRITE_REPORT_ANCHORS);
  assertStatementAnchors(reference, "role-kit config polling", NO_POLLING_ANCHORS);
  assert.doesNotMatch(reference, /pi-extensions|\/Users\//i);
  assert.match(reference, /## Harness Templates/);
  assert.match(reference, /The selector imposes no runtime limit/);
  assert.doesNotMatch(reference, /900000|15 minutes/);
});

test("role kit dispatch defaults to direct Coordinator parallelism with bounded Orchestrator use", async () => {
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  const skill = await readFile(join(ROOT, "skills", "rope-go", "SKILL.md"), "utf8");
  const rules = await readFile(join(ROOT, "skills", "rope-go", "references", "execution-rules.md"), "utf8");
  assertStatementAnchors(coordinator, "coordinator dispatch defaults", [
    anchor("Executor", "Executor"),
    anchor("Orchestrator", "Orchestrator"),
    anchor("default", /默认|by default|default/i),
    anchor("parallel", /并行|parallel/i),
    anchor("checkpoint", "checkpoint"),
    anchor("bounded Orchestrator triggers", /依赖决策|返工恢复|隔离.*上下文|dependency|rework|isolat.*context/i),
  ]);
  assertStatementAnchors(coordinator, "rope-go parent function", [
    anchor("rope-go", "rope-go"),
    anchor("parent function", /parent/i),
    anchor("no extra seat", /不额外开席|not an extra|no extra|不是额外/i),
  ]);
  assertStatementAnchors(coordinator, "role kit config pointer", [
    anchor("rope-init skill", "rope-init"),
    anchor("role-kit config reference", "references/role-kit-config.md"),
  ]);
  assert.doesNotMatch(coordinator, /见 `references\/role-kit-config\.md`/);
  assertStatementAnchors(orchestrator, "orchestrator bounded segments", [
    anchor("brief", /brief/i),
    anchor("bounded task segment", /有界|bounded/i),
    anchor("continuation condition", /继续条件|continuation/i),
  ]);
  for (const [label, body] of [["rope-go skill", skill], ["execution-rules", rules]]) {
    assertStatementAnchors(body, label + " role-kit Orchestrator boundary", [
      anchor("role-kit Orchestrator seat", /role-kit Orchestrator seat/i),
      anchor("not an extra seat", /not an extra|not a separate|no extra/i),
    ]);
  }
  assertStatementAnchors(skill, "rope-go Coordinator dispatch", [
    anchor("Coordinator", "Coordinator"),
    anchor("host-native", /host-native/i),
    anchor("orchestration", /orchestration/i),
    anchor("default", /by default|default/i),
  ]);
  assertStatementAnchors(rules, "execution-rules generic modes", [
    anchor("generic or non-role-kit modes", /generic|non-role-kit/i),
    anchor("worktree", /worktree/i),
    anchor("shared", /shared/i),
    anchor("unchanged", /unchanged|不变/i),
  ]);
});

test("role kit workspace rule shares fixed checkout only for pure read-only tasks", async () => {
  const reference = await readFile(join(ROOT, "skills", "rope-init", "references", "role-kit-config.md"), "utf8");
  for (const role of ["coordinator", "orchestrator", "executor"]) {
    const body = await readFile(join(ROLE_KIT, "roles", `${role}.md`), "utf8");
    assertStatementAnchors(body, role + " read-only dispatch", READ_ONLY_DISPATCH_ANCHORS);
    assertStatementAnchors(body, role + " read-only override boundary", READ_ONLY_OVERRIDE_ANCHORS);
    assertStatementAnchors(body, role + " HEAD fallback", HEAD_FALLBACK_ANCHORS);
    assertStatementAnchors(body, role + " write isolation", WRITE_ISOLATION_ANCHORS);
  }
  const verifier = await readFile(join(ROLE_KIT, "roles", "verifier.md"), "utf8");
  assertStatementAnchors(verifier, "verifier read-only dispatch", READ_ONLY_DISPATCH_ANCHORS);
  assertStatementAnchors(verifier, "verifier read-only override boundary", READ_ONLY_OVERRIDE_ANCHORS);
  assertStatementAnchors(verifier, "verifier HEAD failure", [
    ...HEAD_FALLBACK_ANCHORS,
    anchor("failed status", /报告\s*`?failed`?|failed status/i),
  ]);
  assertStatementAnchors(reference, "role-kit config read-only dispatch", READ_ONLY_DISPATCH_ANCHORS);
  assertStatementAnchors(reference, "role-kit config override prohibition", READ_ONLY_OVERRIDE_ANCHORS);
  assertStatementAnchors(reference, "role-kit config HEAD fallback", HEAD_FALLBACK_ANCHORS);
  assertStatementAnchors(reference, "role-kit config write isolation details", WRITE_ISOLATION_DETAILS);

  const templates = await readFile(join(ROOT, "skills", "rope-init", "references", "templates.md"), "utf8");
  assertStatementAnchors(templates, "templates read-only dispatch", READ_ONLY_DISPATCH_ANCHORS);
  assertStatementAnchors(templates, "templates read-only override boundary", READ_ONLY_OVERRIDE_ANCHORS);
  assertStatementAnchors(templates, "templates HEAD fallback", HEAD_FALLBACK_ANCHORS);
  assertStatementAnchors(templates, "templates write isolation details", WRITE_ISOLATION_DETAILS);
  assertStatementAnchors(templates, "templates worktree override setup", [
    anchor("project checkout root", /project checkout root|项目检出根目录/i),
    anchor("installed scripts directory", ".rope/scripts/"),
    anchor("absolute path", /absolute|绝对/i),
    anchor("issue-file path", /issue[- ]file|工单/i),
    anchor("entry source", "<worktree>/CLAUDE.md"),
    anchor("entry fallback when only it exists", /only that exists|when only|只有.*存在|不存在.*CLAUDE/i),
    anchor("git exclude", /git exclude|\.git\/info\/exclude/i),
  ]);
  assertAnchors(templates, "templates report and CLI anchors", [
    anchor("report collection heading", "## Report collection"),
    anchor("host-injected native protocol", /host-injected native orchestration protocol/),
    anchor("manual Coordinator role-document pointer", /manually launched Coordinator[^.]*role document/i),
    anchor("dispatched roles use injected protocol", /host-dispatched roles use only the host-injected/i),
    anchor("no copied host CLI", /Do not copy or hardcode host\s+CLI commands or flags/i),
  ]);
  assertStatementAnchors(templates, "templates report writing fallback", NO_WRITE_REPORT_ANCHORS);
  assertStatementAnchors(templates, "templates report flow", REPORT_FLOW_ANCHORS);
  assertStatementAnchors(templates, "templates report authority", REPORT_NON_AUTHORITATIVE_ANCHORS);
  assertStatementAnchors(templates, "templates polling", NO_POLLING_ANCHORS);
  assert.doesNotMatch(templates, /low-frequency fallback|optional observers|agent-monitor/);
});

test("role kit entry keeps dispatch, workspace, report, and handoff pointers aligned with role docs", async () => {
  const entry = await readFile(join(ROLE_KIT, "AGENTS.md"), "utf8");
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  assertStatementAnchors(entry, "entry coordinator pointer", [
    anchor("coordinator role document", ".rope/roles/coordinator.md"),
    anchor("role reading prerequisite", /先读|read.*first|before.*task/i),
  ]);
  assertStatementAnchors(entry, "entry handoff pointer", [
    anchor("coordinator role document", ".rope/roles/coordinator.md"),
    anchor("handoff", /交接|handoff/i),
    anchor("report format", /报告|report/i),
  ]);
  assertStatementAnchors(entry, "entry dispatch roles", [
    anchor("Executor", "Executor"),
    anchor("Orchestrator", "Orchestrator"),
    anchor("Coordinator", "Coordinator"),
    anchor("default", /默认|default/i),
    anchor("parallel", /并行|parallel/i),
    anchor("contract", /契约|contract/i),
  ]);
  assertStatementAnchors(entry, "entry workspace selection", [
    anchor("Coordinator", "Coordinator"),
    anchor("Orchestrator", "Orchestrator"),
    anchor("contract", /契约|contract/i),
    anchor("workspace", /工作区|workspace/i),
  ]);
  assertStatementAnchors(entry, "entry write isolation", [
    anchor("writing or side-effect task", /写入或可能写入|writing/i),
    anchor("independent worktree", /独立.*worktree|independent worktree/i),
    anchor("brief generator", "prepare-worktree-brief.mjs"),
    anchor("override", "AGENTS.override.md"),
  ]);
  assertStatementAnchors(entry, "entry receiver reads role and issue", [
    anchor("role", /角色|role/i),
    anchor("issue", /工单|issue[- ]file/i),
    anchor("dispatch message", /派工消息|dispatch message/i),
  ]);
  assertStatementAnchors(entry, "entry native signal collection", [
    anchor("native signal", /宿主原生|host-native|native/i),
    anchor("signal", /信号|signal/i),
    anchor("collection", /收稿|collect/i),
    ...REPORT_NON_AUTHORITATIVE_ANCHORS,
  ]);
  assertStatementAnchors(entry, "entry independent verifier dispatch", [
    anchor("Coordinator", "Coordinator"),
    anchor("Verifier", "Verifier"),
    anchor("independent", /独立|independent/i),
    anchor("contract", /契约|contract/i),
  ]);
  assertStatementAnchors(entry, "entry main-branch consent", [
    anchor("merge", /合并|merge/i),
    anchor("push", /推送|push/i),
    anchor("publish", /发布|publish/i),
    anchor("main branch", /主分支|main branch/i),
    anchor("user consent", /用户同意|user consent|consent/i),
  ]);
  assertStatementAnchors(entry, "entry host-native dispatch", [
    anchor("host-native", /宿主原生|host-native/i),
    anchor("orchestration", /编排|orchestration/i),
    anchor("dispatch", /派发|dispatch/i),
  ]);
  assertAnchors(entry, "entry no polling", [
    anchor("no polling process", /不启动轮询|no polling|without.*poll|不.*轮询/i),
  ]);
  assert.doesNotMatch(coordinator, /通知名义可用也可能丢失/);
  assertStatementAnchors(coordinator, "coordinator loss recovery", LOSS_RECOVERY_ANCHORS);
  assertAnchors(coordinator, "coordinator handoff section", [
    anchor("handoff heading", "## 交接"),
  ]);
  assertStatementAnchors(orchestrator, "orchestrator report-first collection", REPORT_FLOW_ANCHORS);
});

test("role kit report collection keeps notifications non-authoritative and loss recoverable", async () => {
  const coordinator = await readFile(join(ROLE_KIT, "roles", "coordinator.md"), "utf8");
  const orchestrator = await readFile(join(ROLE_KIT, "roles", "orchestrator.md"), "utf8");
  const executor = await readFile(join(ROLE_KIT, "roles", "executor.md"), "utf8");
  const verifier = await readFile(join(ROLE_KIT, "roles", "verifier.md"), "utf8");
  for (const [label, body] of [["coordinator", coordinator], ["orchestrator", orchestrator]]) {
    assertStatementAnchors(body, label + " report flow", REPORT_FLOW_ANCHORS);
    assertStatementAnchors(body, label + " report authority", REPORT_NON_AUTHORITATIVE_ANCHORS);
    assertStatementAnchors(body, label + " completion boundary", COMPLETION_NOT_READY_ANCHORS);
    assertStatementAnchors(body, label + " polling prohibition", NO_POLLING_ANCHORS);
    assertStatementAnchors(body, label + " receiver evidence", [
      anchor("receiver input", /接收端输入|receiver input/i),
      anchor("execution evidence", /执行证据|execution evidence/i),
    ]);
    assertStatementAnchors(body, label + " delivery confirmation", [
      anchor("unconfirmed", /未确认|unconfirmed|uncertain/i),
      anchor("no blind resend", /不盲重发|without blind resend|do not resend|no blind resend/i),
    ]);
    assertStatementAnchors(body, label + " missing signal recovery query", [
      anchor("signal", /信号|signal/i),
      anchor("missing or ambiguous", /没有收到|缺失|missing|状态不明|ambiguous|unclear/i),
      anchor("disagrees with report", /不一致|disagrees|mismatch/i),
    ]);
    assertStatementAnchors(body, label + " no-write report", NO_WRITE_REPORT_ANCHORS);
    assert.doesNotMatch(body, /orca\b|worker-show|worker-read/i);
  }
  assertStatementAnchors(coordinator, "coordinator loss recovery", LOSS_RECOVERY_ANCHORS);
  assertStatementAnchors(orchestrator, "orchestrator loss recovery", LOSS_RECOVERY_ANCHORS);
  assertStatementAnchors(executor, "executor no-write report", NO_WRITE_REPORT_ANCHORS);
  assertStatementAnchors(verifier, "verifier no-write verdict", NO_WRITE_REPORT_ANCHORS);
  for (const [label, body] of [["executor", executor], ["verifier", verifier]]) {
    assertStatementAnchors(body, label + " report-first collection", REPORT_FLOW_ANCHORS);
    assertStatementAnchors(body, label + " native signal boundary", [
      anchor("native signal", /原生信号|host-native|native signal/i),
      anchor("only triggers collection", /只触发收稿|only trigger.*collect/i),
    ]);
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
  assertStatementAnchors(entry, "role kit entry parent-first escalation", [
    anchor("subagent issue", /子代理|subagent|leaf/i),
    anchor("parent or superior", /上级|parent|superior/i),
    anchor("resolve", /解决|处理|resolve|handle/i),
    anchor("not direct to user", /不直接.*用户|不推给用户|not.*direct.*user/i),
  ]);
  assertAnchors(entry, "role kit entry publication review", [
    anchor("Task-document publication review", "Task-document publication review"),
    anchor("must-fix", "must-fix"),
  ]);
  assertAnchors(coordinator, "coordinator publication review", [
    anchor("Task-document publication review", "Task-document publication review"),
    anchor("task review record", "task-review.md"),
  ]);
  assertStatementAnchors(coordinator, "coordinator parent-first escalation", [
    anchor("Coordinator", "Coordinator"),
    anchor("Executor", "Executor"),
    anchor("Verifier", "Verifier"),
    anchor("Orchestrator", "Orchestrator"),
    anchor("problem, block, or question", /问题|阻塞|疑问|problem|block|question/i),
    anchor("first-handled parent", /先处理|first|直接上级|before.*user/i),
  ]);
  assertStatementAnchors(orchestrator, "orchestrator parent-first escalation", [
    anchor("Executor", "Executor"),
    anchor("Orchestrator", "Orchestrator"),
    anchor("first-handled parent", /先处理|first|直接上级/i),
  ]);
  assertAnchors(orchestrator, "orchestrator publication review", [
    anchor("Task-document publication review", "Task-document publication review"),
  ]);
  assertStatementAnchors(executor, "executor parent-first escalation", [
    anchor("direct superior", /直属上级|派发任务的上级|direct superior|superior/i),
    anchor("not direct to user", /不直接.*用户|不向用户|not.*direct.*user/i),
    anchor("problem escalation", /问题|阻塞|疑问|question|escalat|report/i),
  ]);
  assertStatementAnchors(verifier, "verifier escalation", [
    anchor("report to superior", /报告|上报|report|escalat/i),
    anchor("dispatch verification superior", /派发验证的上级|验证的上级|superior/i),
  ]);
  assertAnchors(skill, "rope-go skill publication review", [
    anchor("Task-document publication review", "Task-document publication review"),
    anchor("task review record", "task-review.md"),
    anchor("manifest", "manifest.json"),
    anchor("checkScripts", "checkScripts"),
    anchor("dry-run", "dry-run"),
  ]);
  assertAnchors(rules, "execution-rules publication review", [
    anchor("Task-document publication review heading", "## Task-document publication review"),
    anchor("task review record", "task-review.md"),
    anchor("git hash-object", "git hash-object"),
    anchor("must-fix", "must-fix"),
    anchor("approve", "approve"),
    anchor("manifest", "manifest.json"),
    anchor("checkScripts", "checkScripts"),
    anchor("dry-run", "dry-run"),
    anchor("verification checkpoint", /verification checkpoint|验证检查点/i),
    anchor("protected path", /protected path|受保护路径/i),
  ]);
  assertStatementAnchors(rules, "execution-rules frozen manifest", [
    anchor("frozen or freeze", /frozen|freeze|冻结/i),
    anchor("manifest", /manifest/i),
  ]);
  assertStatementAnchors(rules, "execution-rules baseline commit", [
    anchor("baseline", /baseline|基线/i),
    anchor("commit", /commit|提交/i),
  ]);
});

test("rope-go gate docs keep candidate-clean contract in execution-rules with a SKILL pointer", async () => {
  const skill = await readFile(join(ROOT, "skills", "rope-go", "SKILL.md"), "utf8");
  const rules = await readFile(join(ROOT, "skills", "rope-go", "references", "execution-rules.md"), "utf8");
  assertStatementAnchors(rules, "execution-rules untracked override", [
    anchor("untracked", /untracked|未跟踪|未追踪/i),
    anchor("override", "AGENTS.override.md"),
  ]);
  assertStatementAnchors(skill, "rope-go delivery gate pointer", [
    anchor("execution rules reference", "references/execution-rules.md"),
    anchor("Delivery gate", /Delivery gate/i),
  ]);
  assert.doesNotMatch(skill, /AGENTS\.override\.md/);
  assertAnchors(skill, "rope-go skill delivery gate", [
    anchor("delivery-gate script", "delivery-gate.mjs"),
  ]);
  assertAnchors(rules, "execution-rules delivery gate", [
    anchor("delivery-gate script", "delivery-gate.mjs"),
  ]);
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
    assertAnchors(renderedExecutor, "rendered executor role", [
      anchor("override", "AGENTS.override.md"),
    ]);
    assertStatementAnchors(renderedExecutor, "rendered executor read-only boundary", READ_ONLY_DISPATCH_ANCHORS);
    assert.doesNotMatch(renderedExecutor, /\{\{/);
    const renderedOrchestrator = await readFile(join(target, ".rope", "roles", "orchestrator.md"), "utf8");
    assert.match(renderedOrchestrator, /test-resume --stopped/);
    assert.match(renderedOrchestrator, /\.rope\/scripts\/delivery-gate\.mjs/);
    const renderedCoordinator = await readFile(join(target, ".rope", "roles", "coordinator.md"), "utf8");
    assert.match(renderedCoordinator, /test-close --handle <id>/);
    assertStatementAnchors(renderedCoordinator, "rendered coordinator dispatch defaults", [
      anchor("Executor", "Executor"),
      anchor("Orchestrator", "Orchestrator"),
      anchor("default", /默认|default/i),
      anchor("parallel", /并行|parallel/i),
    ]);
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
    assertStatementAnchors(entry, "rendered entry handoff pointer", [
      anchor("coordinator role document", ".rope/roles/coordinator.md"),
      anchor("handoff", /交接|handoff/i),
      anchor("report format", /报告|report/i),
    ]);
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

test("named core anchors and structural validators reject representative regressions", () => {
  assert.deepEqual(frontmatterViolations("demo", "---\nname: demo\ndescription: ok\n---\n"), []);
  assert.deepEqual(frontmatterViolations("demo", "no frontmatter"), ["demo/SKILL.md has no frontmatter block"]);
  assert.ok(frontmatterViolations("demo", "---\nname: demo\n---\n").length === 1);
  assert.ok(frontmatterViolations("demo", "---\nname: wrong\ndescription: ok\n---\n").length === 1);

  assert.deepEqual(distributionViolations("demo.md", "clean skill text"), []);
  assert.deepEqual(
    distributionViolations("demo.md", "See ADR 0017, /Users/me, and templates/rope-roles"),
    ["demo.md: dangling ADR 0017", "demo.md: absolute local path", "demo.md: repo-local template path"]
  );

  const readOnlyParaphrase =
    "只读任务可以共享固定检出，派工时给出绝对角色文档与工单路径、目标 SHA 和只读范围。";
  assertStatementAnchors(readOnlyParaphrase, "paraphrased read-only boundary", READ_ONLY_DISPATCH_ANCHORS);
  assert.ok(missingAnchors("只读任务共享检出。", READ_ONLY_DISPATCH_ANCHORS).length >= 3);
  assert.ok(missingAnchors("只读任务共享固定检出。", READ_ONLY_OVERRIDE_ANCHORS).length === 3);
  assert.throws(
    () => assertStatementAnchors("只读任务共享检出。", "regressed read-only boundary", READ_ONLY_DISPATCH_ANCHORS),
    /named core anchors/
  );
  assert.throws(
    () => assertStatementAnchors(
      "只读任务共享固定检出。\n\n绝对角色文档与工单路径、目标 SHA 和只读范围。",
      "split read-only boundary statements",
      READ_ONLY_DISPATCH_ANCHORS
    ),
    /named core anchors/
  );

  const reportParaphrase = "完成的信号只触发收稿，消息本身不作验收或授权。";
  assert.deepEqual(missingAnchors(reportParaphrase, REPORT_NON_AUTHORITATIVE_ANCHORS), []);
  assert.ok(missingAnchors("完成的信号可直接作为验收与授权。", REPORT_NON_AUTHORITATIVE_ANCHORS).length === 2);
  assert.deepEqual(
    missingAnchors("Coordinator runs the gate", [anchor("delivery gate", ".rope/scripts/delivery-gate.mjs")]),
    ["delivery gate"]
  );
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
