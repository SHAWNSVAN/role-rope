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
   - likely source/test roots: `src/`, `app/`, `apps/`, `packages/`, `tests/`, `test/`, `spec/`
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
4. Generate `.rope/routes.md` as conservative navigation:
   - repo shape
   - source roots
   - test roots and discovered test commands
   - common entrypoints discovered from files/scripts
   - `Worktree setup:` — ask the user how a fresh worktree becomes
     testable (a setup command such as a dependency-symlink script or an
     install command; `host-managed` when the host prepares worktrees;
     `unknown` is acceptable at init — `rope-shape` re-asks)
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
7. Before writing `.rope/config.json`, run host detection:
   ```bash
   node "<skill-dir>/scripts/detect-harness.mjs"
   ```
   Show detected host presets, their built-in dispatch preset values, and the
   installed agent/model/effort candidates. Ask only:
   - which detected dispatch host preset to use (confirm the single or
     recommended candidate; allow an explicit advanced custom choice)
   - the `executor`, `orchestrator`, and non-empty ordered `verifier` seats:
     each `{host, model, thinking}` chosen from detected candidates
   Do not ask the user to type or memorize `command`, `agent`,
   `promptPrefix`, `closeCommand`, or `resumeCommand`. The selected preset fills
   `command`, `promptPrefix`, `closeCommand`, and `resumeCommand`
   automatically; the worktree override filename is fixed to
   `AGENTS.override.md` and is not a config field.
   `dispatch.agent` is not preset-defaulted: derive it from the
   user's selected `executor.host` (or confirm an installed agent choice from
   the candidates). Show the auto-filled dispatch values on the confirmation
   page with the chosen seats; advanced users may override them explicitly.
   If no known host preset is detected or the user chooses custom, enter the
   advanced custom path and only then ask for the minimum raw dispatch fields
   needed. `resumeCommand: "none"` means the host provides no supported resume
   command.
   Write `.rope/config.json` before installing the role kit, derived from the
   project inspection. Preserve the file if it already exists. Never silently
   choose model, host, effort, or seat order. When an existing config lacks
   `agents` or `dispatch`, keep its current `check`, `checkScripts`, `seats`,
   and `worktreeSetup` values untouched, ask only for the missing preset/seat
   selections, and add the missing fields without replacing user-chosen
   values. Include:
   - `check` — the project's test/check command
   - `checkScripts` — repo-relative paths of scripts the check runs
   - `seats` — default seat counts for the workflow roles
   - `worktreeSetup` — how a fresh worktree becomes testable
   - `agents` — multi-agent seats the user chose:
     - `executor` — `{host, model, thinking}`
     - `orchestrator` — `{host, model, thinking}`
     - `verifier` — non-empty ordered array of `{host, model, thinking}` seats
   - `dispatch` — preset-filled fields `command`,
     `promptPrefix`, `closeCommand`, `resumeCommand` (or entered only in the
     advanced custom path), plus `agent` derived from the selected
     `executor.host`; `resumeCommand: "none"` means no supported resume
     command. The worktree override file is fixed to `AGENTS.override.md`;
     legacy configs with an extra `dispatch.overrideFile` field are accepted
     and ignored.
8. Install the role kit and merge its entry block:
   ```bash
   node "<skill-dir>/scripts/install-roles.mjs" --target <repo-root>
   ```
   The helper is idempotent and runs from the installed skill:
   - renders the role kit from `.rope/config.json` (`agents` and `dispatch`
     placeholders must all resolve); missing or invalid agent/dispatch config
     fails with a clear `初始化未完成: ...` reason and writes nothing;
   - writes `.rope/roles/{coordinator,orchestrator,executor,verifier}.md`
     only when missing; existing role files and custom content are preserved;
   - copies `.rope/scripts/merge-gate.mjs` from the sibling
     `rope-go/scripts/merge-gate.mjs` single source and
     `.rope/scripts/prepare-worktree-brief.mjs` from the installer scripts,
     refreshing both on rerun; the copied gate is generic (only
     `.rope/config.json`, `.rope/issues/` evidence, and git);
   - `prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]` writes
     `<worktree>/AGENTS.override.md` from the worktree root `AGENTS.md` full
     text (preserving text and order), deleting only the complete
     `## 多代理流程` section for executor/verifier/orchestrator and keeping all
     other sections, then appending `## Role contract` (`.rope/roles/<role>.md`
     full text) and `## Task` (issue original, optional `Base: <sha>`); all
     needed content is inlined (no uncommitted `.rope` dependency), no
     credentials, refuses to overwrite a tracked override; Coordinator and
     Orchestrator write it, Executor and Verifier read-only never modify it;
     missing/empty override means `blocked`/`failed`;
   - merges the role kit entry block into `AGENTS.md`, or `CLAUDE.md` when
     only that file exists, inside `<!-- role-rope:start -->` /
     `<!-- role-rope:end -->`; the `## Rope` block, existing project rules,
     and custom text remain intact;
   - repeated runs replace only the managed block, without duplicates;
   - requires `.rope/config.json`, runs the installed
     `.rope/scripts/merge-gate.mjs dry-run --repo <target>`, then runs the
     config's `check` command in the target directory. Only when both exit 0
     does it print `初始化完成` and exit
     0; otherwise it prints `初始化未完成: <reason>` and exits 1, leaving
     already-written files in place.
   Treat an incomplete-init report as a failed setup step: fix the reported
   config or check problem and rerun the helper; do not report initialization
   as done.
   Apply roles by pointer to `.rope/roles/` and keep one dispatch section. If
   existing docs still describe a separate Parent/leaf dispatch flow, fold it
   into the role pointers or retire it instead of keeping two dispatch paths.

## Guardrails

- Do not decide whether `.rope/` should be committed or ignored; leave that to the user.
- Do not add GitHub/GitLab issue tracker defaults. Rope uses local markdown under `.rope/issues/` by default.
- Do not overwrite existing `.rope/` files or role docs without reading and preserving user content.
- Do not create `AGENTS.md` when only `CLAUDE.md` exists; update the existing entrypoint in place.
- Do not duplicate Parent/leaf dispatch rules alongside the installed role section.
- Do not silently choose model, host, effort, seat order, or dispatch presets; show detected preset values for confirmation and ask the user to choose seats.
- Do not run destructive commands, install dependencies, push, deploy, or change root config.
