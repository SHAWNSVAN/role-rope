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
     recommended candidate; allow an explicit advanced custom choice)
   - the two `executor` seats by task type, each `{host, model, thinking}`
     chosen from detected candidates: `executor` for coding/code/strong-reasoning
     tasks, and `executorText` for text/office/daily tasks
   - the `orchestrator`, and non-empty ordered `verifier` seats: each
     `{host, model, thinking}` chosen from detected candidates
   - `heterogeneity.families` (optional): map each family name to a non-empty
     list of `{host, model}` seat identities; a seat identity may belong to at
     most one family, and family names/seat fields are non-empty
   - `heterogeneity.pairs` (optional): explicit `{a: {host, model}, b:
     {host, model}}` pairs of different seat identities allowed to verify each
     other; the same pair cannot also be in one family. Explicit pairs such as
     different routing groups on one host are a project-configured permission,
     not a verified underlying model family, and selection output labels them
     accordingly.
   - `transports` (optional top-level) and per-seat `transport` references
     (optional): collect only when the user chooses configured one-shot CLI
     verifier candidates. A transport declares `kind: "one-shot-cli"`,
     `command`, `args` templated with `{host} {model} {thinking} {spec}
     {specFile} {worktree} {repo}` (must include `{model}`, `{thinking}`, and
     `{spec}` or `{specFile}`), optional `timeoutMs`, a read-only `capability`
     probe (`command`, `args`, non-empty `contains` tokens using only
     `{host}`/`{model}`/`{thinking}`), and a structured JSON `receipt`
     (`format`, explicit `effectiveSeat`, `resultSelector`, `successSelector`,
     optional `failureSelector`/`seatUnavailableSelector`, optional
     `sessionIdPath`/`resultPath`). Capability evidence must be proven by an
     actual boundary-matched probe before launch; effective seat evidence is
     aggregated from all structured receipt records, and `effective` contains
     only observed verified fields. One-shot dispatch is verifier-only and
     starts a fresh independent process and session per call; fixed roles may
     declare a valid transport reference but dispatch blocks them as
     `transport-unsupported-for-role`. Never bake provider, model, or local path
     defaults into templates or examples, and preserve existing config values.
   - any manual acceptance exception, only with an explicit reason; every
     non-manual entry must name a runnable check/evidence command
   Seats, ordered verifier fallback, family membership, and explicit pairs are
   all project-configured: never infer family relationships from model names,
   never bake provider/model defaults into role templates, and confirm the
   configured verifier order and heterogeneity rules with the user. Keep the
   two executor identities (`executor` for coding/strong reasoning and
   `executorText` for text/office/daily tasks) distinct in the rendered role
   contracts and use the matching executor identity when selecting a verifier.
   Do not ask the user to type or memorize dispatch commands. The selected
   preset fills preset-controlled dispatch values automatically.
   The detected Orca preset uses native orchestration commands for supervised
   worker launch, post-completion release, and follow-up; it fills those values
   without choosing an agent or model.
   `dispatch.agent` is not preset-defaulted: derive it from the
   user's selected `executor.host` (or confirm an installed agent choice from
   the candidates); dispatch each Executor task with the chosen seat's
   host/model/thinking. Show auto-filled dispatch values on the confirmation
   page with the chosen seats; advanced users may override them explicitly.
   If no known host preset is detected or the user chooses custom, enter the
   advanced custom path and ask only the minimum raw dispatch fields needed;
   `resumeCommand: "none"` means the host provides no supported resume command.
   Write `.rope/config.json` before installing the role kit, derived from the
   detection preview. Preserve an existing file and its values, including
   manual customizations; only add missing fields. Never silently choose model,
   host, effort, seat order, family membership, or pairs. When an existing
   config lacks `agents`, `dispatch`, or optional `heterogeneity`/`transports`,
   keep its existing values untouched and add only the missing selections
   without replacing user-chosen values; legacy configs without
   `heterogeneity` or `transports` remain valid, and adding them later is an
   explicit user-approved edit. An existing
   dispatch preset is not rewritten silently, so adopting a new native preset
   requires an explicit user-approved config edit. Field details and config
   example:
   [references/templates.md](references/templates.md); validation, legacy
   compatibility, and conventions:
   [references/role-kit-config.md](references/role-kit-config.md).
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
- Do not run destructive commands, install dependencies, push, deploy, or change root config.
- Do not execute CI workflows or detected project checks during init; preview them and report `not executed`.
