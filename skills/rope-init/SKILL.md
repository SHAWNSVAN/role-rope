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
7. Write `.rope/config.json` before installing the role kit, derived from
   the project inspection. Preserve the file if it already exists. Ask the
   user to specify every agent and dispatch value; never silently fill model,
   host, effort, or seat defaults. When an existing config lacks `agents` or
   `dispatch`, keep its current `check`, `checkScripts`, `seats`, and
   `worktreeSetup` values untouched, ask the user for the missing fields, and
   add them without replacing user-chosen values. Include:
   - `check` — the project's test/check command
   - `checkScripts` — repo-relative paths of scripts the check runs
   - `seats` — default seat counts for the workflow roles
   - `worktreeSetup` — how a fresh worktree becomes testable
   - `agents` — multi-agent seats the user chose:
     - `executor` — `{host, model, thinking}`
     - `orchestrator` — `{host, model, thinking}`
     - `verifier` — non-empty ordered array of `{host, model, thinking}` seats
   - `dispatch` — how work is dispatched and isolated:
     - `command` — CLI/command used to launch isolated worktree tasks
     - `agent` — dispatch agent/runtime name
     - `overrideFile` — per-worktree local brief file name chosen by the user
       (repo-relative path or filename)
     - `promptPrefix` — fixed first line of every dispatch prompt
     - `closeCommand` — command that closes finished independent
       terminals/sessions
     - `resumeCommand` — command that resumes a stopped task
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
   - merges the role kit entry block into `AGENTS.md`, or `CLAUDE.md` when
     only that file exists, inside `<!-- role-rope:start -->` /
     `<!-- role-rope:end -->`; the `## Rope` block, existing project rules,
     and custom text remain intact;
   - repeated runs replace only the managed block, without duplicates;
   - requires `.rope/config.json`, runs the sibling merge gate's
     `dry-run --repo <target>`, then runs the config's `check` command in the
     target directory. Only when both exit 0 does it print `初始化完成` and exit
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
- Do not write model, host, effort, seat-order, dispatch, or override-file defaults without asking the user.
- Do not run destructive commands, install dependencies, push, deploy, or change root config.
