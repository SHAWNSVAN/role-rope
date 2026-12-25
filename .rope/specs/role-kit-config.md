# Role Kit Config Contract

`.rope/config.json` is the only source of agent seats and dispatch settings for
the installed role kit. Existing fields keep their semantics: `check`,
`checkScripts`, `seats`, `worktreeSetup`.

## Fields

- `agents.executor`, `agents.orchestrator`: `{ host, model, thinking }`, all
  non-empty strings.
- `agents.verifier`: non-empty ordered array of `{ host, model, thinking }`;
  rendering preserves order as the verifier seat fallback sequence.
- `dispatch.command`: dispatch CLI/command used to launch isolated worktrees.
- `dispatch.agent`: dispatch agent/runtime name.
- `dispatch.overrideFile`: per-worktree local brief file path, rendered into
  every role contract and the managed entry block.
- `dispatch.promptPrefix`: fixed first line of every dispatch prompt.
- `dispatch.closeCommand`: command used to close finished independent
  terminals/sessions.
- `dispatch.resumeCommand`: command used to resume a stopped task, or
  `"none"` when the host provides no supported resume command. When rendered
  into role docs, `"none"` appears as `宿主未提供恢复命令，无需执行`, not as an
  executable command.

## Rendering and Validation

`rope-init` runs `skills/rope-init/scripts/detect-harness.mjs` first to list
installed host presets and agent/model/effort candidates. The user chooses
only the dispatch host preset and the executor/orchestrator/verifier seats;
built-in presets auto-fill `command`, `overrideFile`, `promptPrefix`,
`closeCommand`, and `resumeCommand` (`AGENTS.override.md` is fixed for built-in
presets), while `dispatch.agent` is derived from the selected `executor.host`,
and the agent writes them with `agents` into `.rope/config.json`. The user
confirms the auto-filled values; advanced
overrides and the raw custom-field path apply only when no known preset is
detected or the user explicitly chooses custom. Existing config values are
preserved and only missing fields are added. No model, host, thinking, seat
order, or dispatch default is baked into `role-kit` templates. Templates use
`{{path}}` placeholders, rendered by `install-roles.mjs` before writing new
role files and before merging the managed block.

`install-roles.mjs` requires `agents` and `dispatch` and fails with an
upgrade hint when they are missing; `dispatch.resumeCommand: "none"` is valid.
`merge-gate.mjs` keeps legacy configs without `agents`/`dispatch` valid and
validates each block only when present; `resumeCommand: "none"` is valid and
malformed present fields fail with a named reason. During the candidate clean
check the gate ignores an untracked `dispatch.overrideFile` in the candidate
worktree without relying on `.git/info/exclude`.

Missing/invalid agent/dispatch config in the installer writes nothing;
post-write dry-run/check failures still leave already-written files in place.
Existing `.rope/roles/*.md` files and their custom content are preserved on
rerun, and an existing config keeps its old values while `/rope-init` asks
the user to supply missing fields.
