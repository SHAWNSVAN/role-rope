---
name: rope-init
description: Initializes the .rope coding harness (glossary, routes, specs, research, ADR, issue dirs) in a repo. One-time setup; invoke by name.
disable-model-invocation: true
---

# Rope Init

Set up `.rope/` as a repo-local agent knowledge layer.

For output templates, read [references/templates.md](references/templates.md).
The same reference includes an optional `docs/HANDOFF.md` template; offer it
only when the project wants a take-over handoff.
Role kit templates (rendered from `.rope/config.json`):
[AGENTS.md](references/role-kit/AGENTS.md),
[coordinator.md](references/role-kit/roles/coordinator.md),
[orchestrator.md](references/role-kit/roles/orchestrator.md),
[executor.md](references/role-kit/roles/executor.md),
[verifier.md](references/role-kit/roles/verifier.md).

## Workflow

1. Inspect the repo before writing:
   - root agent docs: `AGENTS.md`, `CLAUDE.md`
   - root docs: `README*`, existing glossaries/context docs, `docs/adr/`
   - existing `.rope/GLOSSARY.md` and legacy `.rope/CONTEXT.md`
   - package/build markers: `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `Makefile`
   - existing CI configs: `.github/workflows/`, `.gitlab-ci.yml`, and other
     conventional CI files
   - likely source/test roots: `src/`, `app/`, `apps/`, `packages/`, `tests/`, `test/`, `spec/`
   Run `node "<skill-dir>/scripts/detect-harness.mjs" --repo <repo-root>` first
   to preview existing static checks, project verification commands, recognizable
   entrypoints, and existing CI entrypoints with source provenance alongside
   the host preset. Never execute CI workflows or detected commands during init;
   the preview reports `not executed`. When only CI is found and no locally
   runnable check can be confirmed, report its provenance and source and
   leave check fields empty; do not derive commands from CI prose. Existing
   `.rope/config.json` and `.rope/routes.md` content is preserved — fill only
   missing fields.
2. Create `.rope/` if missing using the template reference:
   ```text
   .rope/
     GLOSSARY.md
     routes.md
     adr/
     research/
     specs/
       index.md
       guides/
         behavior-matrix.md
         integration-boundary.md
     issues/
   ```
3. For a new knowledge layer, keep `.rope/GLOSSARY.md` as an empty glossary
   template unless the user has already resolved project-specific terms.
   Preserve existing glossaries. If legacy `.rope/CONTEXT.md` exists, leave it
   intact and direct migration/consolidation to `rope-clear`; do not create a
   competing glossary. Init scaffolds; clear migrates existing content.
4. Generate `.rope/routes.md` as conservative navigation, prefilling from the
   detection preview and keeping any existing lines/customizations:
   - repo shape
   - source roots
   - test roots and discovered static checks/project verification commands
   - common entrypoints discovered from files/scripts
   - existing CI entrypoints and their provider/source provenance
   - `Worktree setup:` — ask the user how a fresh worktree becomes
     testable (a setup command such as a dependency-symlink script or an
     install command; `host-managed` when the host prepares worktrees;
     `unknown` is acceptable at init — `rope-shape` re-asks)
   - leave check/command fields empty when the project has no runnable checks
   - mark unknowns as `Unknown`, not guesses
5. Generate `.rope/specs/` as a conservative skeleton:
   - include only stable generic guides during init
   - do not invent code contracts from filenames
   - draft code specs only when the user explicitly asks for deep bootstrap
6. Update the root agent doc in place using the `## Rope` block template:
   - prefer existing `AGENTS.md`; if only `CLAUDE.md` exists, edit that
   - add or update a `## Rope` block
   - tell agents to read `.rope/GLOSSARY.md` (legacy CONTEXT until migrated),
     `.rope/routes.md`, relevant `.rope/specs/`, `.rope/adr/`, and `.rope/research/`
   - apply roles by pointer to `.rope/roles/` and keep one dispatch section;
     fold any separate Parent/leaf dispatch flow into role pointers or retire it
7. Before writing `.rope/config.json`, run detection from the repo root:
   ```bash
   node "<skill-dir>/scripts/detect-harness.mjs" --repo <repo-root>
   ```
   Show one confirmation page covering:
   - detected host presets, their built-in dispatch preset values, and the
     installed agent/model/effort candidates
   - the project preview: static checks, project verification commands,
     recognizable entrypoints, and CI entrypoints with provenance/source, all
     marked `not executed`
   - the prefilled `.rope/routes.md` fields and `.rope/config.json`
     `check`/`checkScripts` (existing values preserved); if only CI is found
     and no locally runnable check is confirmed, report the CI source and
     leave check fields empty; if nothing is found, leave them empty
   Ask only:
   - which detected dispatch host preset to use (confirm the single or
     recommended candidate; allow an explicit advanced custom path)
   - the two `executor` seats by task type, each `{harness, host, model, thinking, family}` chosen from detected candidates: `executor` for coding/code/strong-reasoning tasks, and `executorText` for text/office/daily tasks
   - the `orchestrator`, and non-empty ordered `verifier` seats: each with the same seat fields chosen from detected candidates
   - one `harnesses.<name>` argv string array per launch method used by those seats. Do not build shell strings; use only documented placeholders (`{host}`, `{model}`, `{thinking}`, `{spec}`, `{specFile}`, `{worktree}`, `{repo}`, `{title}`, standalone `{worktreeArgs}`, `{keepOpenArgs}`, `{launchTarget}`, etc.). Omit turn/step/tool/permission-mode/session restrictions and rely on harness defaults, except the user-approved CodeBuddy `-y` (`--dangerously-skip-permissions`) in the `codebuddy-cli` template for headless read-file/report-write tasks in a trusted or isolated workspace; never add permission-bypass flags to other harnesses. The selector imposes no runtime limit; do not add a timeout field or `{timeoutMs}` placeholder to config or templates, and never pass a runtime cap to a harness.
   - Declare each seat's `family` directly from the user's project knowledge; never infer it from model names. Seats in one model family (for example both HY seats) share a family; Pi executor and verifier routing groups may use different project-declared family values when the user confirms them. The fixed seats, orchestrator, and ordered verifier fallback are preserved; adding or changing seats/harnesses is an explicit user-approved edit.
   - Preserve an existing file and its values; existing config values are preserved and only missing fields added. `dispatch.resumeCommand: "none"` means the host provides no supported resume command. `dispatch.agent` is not preset-defaulted: derive it from the user's selected `executor.host`. Do not ask the user to type or memorize dispatch commands; ask for manual acceptance exceptions only with an explicit reason. Field details, example templates, validation, and conventions:
   [references/templates.md](references/templates.md); [references/role-kit-config.md](references/role-kit-config.md).
7b. Ask about `i-have-adhd` output style for Executor and Orchestrator dispatch
   (source https://github.com/ayghri/i-have-adhd, MIT; shapes output — lead with the
   next action, numbered steps, restate state, suppress tangents; not a
   thinking-budget control). Confirm the target Executor harness's skills
   directory with the user instead of guessing a host path, then check
   `<dir>/i-have-adhd/SKILL.md`:
   - Installed: ask "是否为执行者与编排者启用 `i-have-adhd` 输出风格（首句即下一步、编号步骤、状态复述、抑制发散；来源 https://github.com/ayghri/i-have-adhd，MIT；不含 Verifier）？" On consent, write `dispatch.executorSkill: "i-have-adhd"` into `.rope/config.json` (preserve existing fields).
   - Not installed: ask "目标 harness 技能目录 `<dir>` 未检测到 `i-have-adhd`，是否联网从 https://github.com/ayghri/i-have-adhd 安装到 `<dir>` 并为执行者与编排者启用（不含 Verifier）？" On consent only, fetch that skill into `<dir>`, verify `<dir>/i-have-adhd/SKILL.md` is readable, then write `dispatch.executorSkill: "i-have-adhd"`. On install failure, state that installation was skipped and do not write the config field.
   - Refusal: do not install, do not write the field, leave no trace.
   Network access and writing into a user-level skills directory require
explicit consent each time; do not install dependencies or touch other user
config.

8. Install the role kit and merge its entry block:
   ```bash
   node "<skill-dir>/scripts/install-roles.mjs" --target <repo-root>
   ```
   The helper is idempotent, never executes the configured project check during
   init (it reports it as `not executed`), and prints `初始化完成` with exit 0
   only after roles and scripts (including `.rope/scripts/dispatch-seat.mjs`)
   are installed, the entry block merged, and the installed `delivery-gate.mjs`
   dry-run passes; contract details live in
   [references/role-kit-config.md](references/role-kit-config.md). Existing
   `.rope/roles/*.md`, `.rope/config.json`, and `.rope/routes.md` are
   preserved on rerun while installed scripts are refreshed.
   On `初始化未完成: <reason>` or exit 1, fix the reported config or check
   problem and rerun; already-written files remain in place. Treat that as a
   failed setup step and do not report initialization as done.

## Guardrails

- Do not decide whether `.rope/` should be committed or ignored; leave that to the user.
- Do not add GitHub/GitLab issue tracker defaults. Rope uses local markdown under `.rope/issues/` by default.
- Do not overwrite existing `.rope/` files or role docs without reading and preserving user content.
- Do not create `AGENTS.md` when only `CLAUDE.md` exists; update the existing entrypoint in place.
- Do not duplicate Parent/leaf dispatch rules alongside the installed role section.
- Do not invoke or install the host's bundled orchestration skill to replace
  Rope roles. The host owns transport and worker lifecycle; Rope remains the
  authority for task contracts, evidence, independent verification, and delivery.
- Do not silently choose model, host, effort, seat order, or dispatch presets; show detected preset values for confirmation and ask the user to choose seats.
- Do not run destructive commands, install dependencies, push, deploy, or change root config. The `i-have-adhd` skill install in step 7b is the sole exception and only with explicit user consent.
- Do not execute CI workflows or detected project checks during init; preview them and report `not executed`.
