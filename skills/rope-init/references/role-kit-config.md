# Role Kit Config and Worktree Override Reference

Canonical contract for `.rope/config.json`, installed project scripts, and the
worktree-local override.

## Fields

`.rope/config.json` is the only source of agent seats and dispatch settings.
Existing `check`, `checkScripts`, `seats`, `worktreeSetup` keep their semantics.

- `agents.executor`, `agents.orchestrator`: `{ host, model, thinking }`, all
  non-empty strings.
- `agents.verifier`: non-empty ordered array of `{ host, model, thinking }`;
  rendering preserves order as the verifier seat fallback sequence.
- `dispatch.command`, `dispatch.agent`, `dispatch.promptPrefix`,
  `dispatch.closeCommand`: non-empty strings; `promptPrefix` is the fixed first
  line of every dispatch prompt, `closeCommand` closes finished independent
  terminals/sessions.
- `dispatch.resumeCommand`: command to resume a stopped task, or `"none"` when
  the host provides no supported resume command; rendered as
  `宿主未提供恢复命令，无需执行`, not as an executable command.

The worktree override filename is fixed to `AGENTS.override.md` at the worktree
root, not a config field. Legacy extra `dispatch.overrideFile` is accepted and
ignored.

## Installed Scripts

`install-roles.mjs` copies two single-source scripts on each successful
install, refreshing existing copies:

- `.rope/scripts/merge-gate.mjs` from sibling `rope-go/scripts/merge-gate.mjs`;
  the rope-go skill keeps its own copy and role-kit Coordinator/Orchestrator use
  the project path.
- `.rope/scripts/prepare-worktree-brief.mjs` from
  `rope-init/scripts/prepare-worktree-brief.mjs`.

The installed gate is generic: no repository-specific names, personal paths,
or host-specific coupling; it uses only generic `.rope/config.json` keys,
`.rope/issues/` evidence conventions, and git. It always ignores an untracked
worktree-root `AGENTS.override.md` without relying on git exclude.

## Worktree Override

`AGENTS.override.md` stays untracked at the worktree root. Generate it with:

```bash
node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]
```

`<role>` is `executor`, `verifier`, or `orchestrator`. The generator:

- starts from `<worktree>/AGENTS.md` full text and order, without summarizing
  or rewriting;
- deletes only sections the sub-role does not need — for Executor, Verifier,
  and Orchestrator the complete `## 多代理流程` section, subsections included —
  and keeps every other section;
- appends `## Role contract` with `.rope/roles/<role>.md` full text, then
  `## Task` with the issue original plus optional `Base: <sha>`;
- inlines required content (no uncommitted `.rope` dependency) and writes no
  credentials;
- refuses to overwrite a tracked `AGENTS.override.md`, otherwise writes
  `<worktree>/AGENTS.override.md`.

Coordinator and Orchestrator write the override; Executor and Verifier are
read-only and must not modify it. Missing or empty override is reported as
`blocked` (Executor) or `failed` (Verifier); writers do not dispatch on it.

## Rendering and Validation

`rope-init` runs `rope-init/scripts/detect-harness.mjs` first to list installed
host presets and agent/model/effort candidates. The user chooses only the
dispatch host preset and executor/orchestrator/verifier seats; built-in presets
auto-fill `command`, `promptPrefix`, `closeCommand`, and `resumeCommand`, while
`dispatch.agent` derives from selected `executor.host`; the agent writes them
with `agents` to `.rope/config.json`. The user confirms auto-filled values;
advanced overrides and the raw custom path apply only with no known preset or
explicit custom choice. Existing config values are preserved and only missing
fields added. No model, host, thinking, seat order, or dispatch default is
baked into role-kit templates. Templates use `{{path}}` placeholders, rendered
by `install-roles.mjs` before writing new role files and merging the managed
block into `AGENTS.md`, or into `CLAUDE.md` only when `AGENTS.md` is absent and
`CLAUDE.md` exists.

`install-roles.mjs` requires `agents` and `dispatch` and fails with a named
upgrade hint when missing; `dispatch.resumeCommand: "none"` is valid.
`merge-gate.mjs` keeps legacy configs without `agents`/`dispatch` valid and
validates each block only when present; malformed present fields fail with a
named reason. Missing/invalid agent/dispatch config writes nothing; post-write
dry-run/check failures leave already-written files in place. Existing
`.rope/roles/*.md` files and custom content are preserved on rerun; installed
`.rope/scripts/` copies are refreshed; existing config values stay while
`/rope-init` asks only for missing fields.
