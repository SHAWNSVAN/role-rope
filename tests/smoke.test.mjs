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
  for (const role of ["roles/coordinator.md", "roles/orchestrator.md"]) {
    const body = await readFile(join(ROLE_KIT, role), "utf8");
    assert.equal(body.includes("i-have-adhd"), false, `${role} hardcodes skill name`);
    assert.match(body, /\{\{dispatch\.executorSkillPrompt\}\}/);
  }
  const coordinatorBody = await readFile(join(ROLE_KIT, "roles/coordinator.md"), "utf8");
  assert.match(coordinatorBody, /派 Executor 或 Orchestrator 时若 `\{\{dispatch\.executorSkillPrompt\}\}`/);
  const verifierBody = await readFile(join(ROLE_KIT, "roles/verifier.md"), "utf8");
  assert.equal(verifierBody.includes("executorSkillPrompt"), false);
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
    assert.doesNotMatch(renderedExecutor, /\{\{/);
    const renderedOrchestrator = await readFile(join(target, ".rope", "roles", "orchestrator.md"), "utf8");
    assert.match(renderedOrchestrator, /test-resume --stopped/);
    assert.match(renderedOrchestrator, /\.rope\/scripts\/delivery-gate\.mjs/);
    const renderedCoordinator = await readFile(join(target, ".rope", "roles", "coordinator.md"), "utf8");
    assert.match(renderedCoordinator, /test-close --handle <id>/);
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

test("structural validators reject representative regressions", () => {
  assert.deepEqual(frontmatterViolations("demo", "---\nname: demo\ndescription: ok\n---\n"), []);
  assert.deepEqual(frontmatterViolations("demo", "no frontmatter"), ["demo/SKILL.md has no frontmatter block"]);
  assert.ok(frontmatterViolations("demo", "---\nname: demo\n---\n").length === 1);
  assert.ok(frontmatterViolations("demo", "---\nname: wrong\ndescription: ok\n---\n").length === 1);

  assert.deepEqual(distributionViolations("demo.md", "clean skill text"), []);
  assert.deepEqual(
    distributionViolations("demo.md", "See ADR 0017, /Users/me, and templates/rope-roles"),
    ["demo.md: dangling ADR 0017", "demo.md: absolute local path", "demo.md: repo-local template path"]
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
