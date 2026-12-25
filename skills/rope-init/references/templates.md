# Rope Init Templates

## `.rope/GLOSSARY.md`

```md
# Glossary

Project-specific domain language for this repository.
This is the single Rope vocabulary; keep definitions short and put
implementation contracts in `.rope/specs/`, not here.

## Language

<!-- Add resolved project terms here.

**Term**:
One or two sentence definition.
_Avoid_: ambiguous synonym
-->
```

## `.rope/routes.md`

```md
# Routes

Navigation map for agents working in this repository. Keep this concise and
evidence-based.

## Repo Shape

- Source roots:
- Test roots:
- Build/test commands:

## Common Work Routes

### <Area or workflow>

Read first:
- `<path>`

Verify with:
- `<command>`

Notes:
- <stable navigation note>
```

## `.rope/specs/index.md`

```md
# Rope Specs

Stable implementation contracts and project coding rules.

## Areas

- `guides/` - general thinking and verification guides.
- `<area>/` - area-specific implementation contracts.

## Usage

Before changing code, read the specs relevant to the target area. After fixing a
bug or discovering a reusable contract, update the smallest relevant spec.
```

## `.rope/config.json`

Run `scripts/detect-harness.mjs` from the loaded skill first. Present the
detected host preset with its auto-filled `dispatch` values and the installed
agent/model/effort candidates. The user only chooses the dispatch host preset
and the executor/orchestrator/verifier `{host, model, thinking}` seats; the
preset fills `command`, `promptPrefix`, `closeCommand`, and `resumeCommand`
automatically; the worktree override filename is fixed to `AGENTS.override.md`
(not a config field). `dispatch.agent` is not preset-defaulted: it is
derived from the user's selected `executor.host` (or a user-confirmed
installed agent choice). Never ask the user to type
dispatch commands and never
silently choose a model or thinking level. Enter the advanced custom path only
when no known preset is detected or the user explicitly chooses custom; then
ask only the minimum raw dispatch fields needed. Placeholder values in angle
brackets are prompts, not defaults; `resumeCommand: "none"` means the host
provides no supported resume command. The `dispatch` block below shows the
built-in orca preset's auto-filled shape; built-in presets fill
`command`, `promptPrefix`, `closeCommand`, and `resumeCommand` without asking
the user, while `dispatch.agent`
is derived from the selected `executor.host`. Only the advanced custom path
replaces them with host-specific raw values. Legacy configs that still carry
`dispatch.overrideFile` remain accepted and the field is ignored.

```json
{
  "check": "<test or check command>",
  "checkScripts": [],
  "seats": { "executor": 1, "verifier": 1 },
  "worktreeSetup": "<setup command | host-managed | unknown>",
  "agents": {
    "executor": { "host": "<host>", "model": "<model>", "thinking": "<effort>" },
    "orchestrator": { "host": "<host>", "model": "<model>", "thinking": "<effort>" },
    "verifier": [
      { "host": "<host>", "model": "<model>", "thinking": "<effort>" }
    ]
  },
  "dispatch": {
    "command": "orca",
    "agent": "<selected executor.host>",
    "promptPrefix": "[AGENT-DISPATCH] 先读当前工作区根目录 AGENTS.override.md",
    "closeCommand": "orca terminal close --terminal <handle> --tab",
    "resumeCommand": "none"
  }
}
```

## Worktree override (`AGENTS.override.md`)

The worktree-local override filename is fixed to `AGENTS.override.md` at the
worktree root; it is not committed and is not a `.rope/config.json` field.
Legacy configs that still carry `dispatch.overrideFile` remain accepted and
ignored. Generate the override with the installed project script:

```bash
node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]
```

`<role>` is `executor`, `verifier`, or `orchestrator`. The generator:

- starts from `<worktree>/AGENTS.md` full text, preserving its text and order
  without summarizing or rewriting;
- removes only sections the sub-role does not need — for executor, verifier,
  and orchestrator delete the complete `## 多代理流程` section — and keeps
  every other section;
- appends `## Role contract` with `.rope/roles/<role>.md` full text, then
  `## Task` with the issue file full text plus optional `Base: <sha>`;
- inlines all required content (no dependency on uncommitted `.rope`) and
  writes no credentials;
- refuses to overwrite a tracked `AGENTS.override.md`, otherwise writes
  `<worktree>/AGENTS.override.md`.

Coordinator and Orchestrator write the override; Executor and Verifier are
read-only and must not modify it. Missing or empty override is reported as
`blocked` (Executor) or `failed` (Verifier), and writers must not dispatch on
it.

`install-roles.mjs` also copies the single-source gate script
`rope-go/scripts/merge-gate.mjs` to `.rope/scripts/merge-gate.mjs` and this
generator to `.rope/scripts/prepare-worktree-brief.mjs`. The installed gate is
generic: it uses only generic `.rope/config.json` keys, `.rope/issues/`
evidence conventions, and git, with no host-specific or repository-specific
coupling; it always ignores an untracked worktree-root `AGENTS.override.md`
without relying on git exclude.

## Agent Doc Block

```md
## Rope

This repository uses `.rope/` as a local agent knowledge layer.

Before shaping or implementing work:
- Read `.rope/GLOSSARY.md` for project language (legacy `.rope/CONTEXT.md` until rope-clear migrates it).
- Read `.rope/routes.md` for navigation.
- Read relevant `.rope/specs/` before changing code.
- Read relevant `.rope/adr/` before changing architecture.
- Read referenced `.rope/research/` for external or platform facts.
- 需要代码上下文时，先读相关 `.rope/specs/` / `.rope/adr/` / `.rope/research/`，不要只靠文件名或 grep 结果推断架构。
- 完成代码变更后，若沉淀出可复用架构规则、adapter contract、配置契约、部署约束或踩坑修复，更新最小相关 `.rope/specs/` / `.rope/adr/` / `.rope/research/` 后再收尾。
- Track local work under `.rope/issues/` unless the user says otherwise.
```

## `docs/HANDOFF.md` (optional)

Use only when the project wants a take-over snapshot. Keep three sections
(接手视角、基线与待办), at most 4096 UTF-8 bytes, no closed/verification
history or archive files; delete closed records (Git keeps them) and keep only
pointers to `.rope/specs/` and `.rope/adr/`. Follow the handoff rule in
`rope-clear`'s [current documents](../../rope-clear/references/current-docs.md#handoff-documents-if-present).

```md
# HANDOFF

核验日期：<YYYY-MM-DD>

## 接手先看

- 先读 `<entry docs>`；长期决策见 `.rope/specs/` 与 `.rope/adr/`。

## 当前基线

- <baseline rows>

## 当前待办

- <open items>
```
