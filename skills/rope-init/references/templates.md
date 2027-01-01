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
- Static checks:
- Build/test commands:
- Entrypoints:
- CI entrypoints:
- CI provenance:

## Manual Acceptance Exceptions

- <only genuinely manual judgment entries, each with an explicit reason; non-manual entries name a runnable project check/evidence>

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

Run `<skill-dir>/scripts/detect-harness.mjs` with `--repo <repo-root>` first to show the detected host
preset, installed agent/model/effort candidates, and a preview of project
static checks, verification commands, entrypoints, and CI entrypoints with
provider/source provenance marked `not executed`; the user confirms preset,
seats, and prefills once. `executor` is the
coding/code/strong-reasoning seat; `executorText` is the text/office/daily seat.
Each fixed seat and each ordered verifier fallback seat carries
`{ harness, host, model, thinking, family }` directly. `family` is
project-declared, never inferred from model names; seats in one family (for
example both HY seats) share a family, while Pi executor and verifier routing
groups may be different declared family values when confirmed. Fill
`.rope/routes.md` and `check`/`checkScripts` from the preview, preserving
existing values and manual customizations. If only CI is detected and no
locally runnable check is confirmed, record its provenance/source and leave
check fields empty; do not invent commands from CI prose. If nothing is found,
leave check fields empty too. Never execute CI workflows or detected commands
during init; ask for manual acceptance exceptions only with an explicit reason.
Never ask the user to type dispatch commands. Field definitions, validation,
rendering, and verification of templates are in [role-kit-config.md](role-kit-config.md).

Each harness is one argv string array with no shell string. Native and
one-shot CLI examples verified against the installed host tools are listed in
[role-kit-config.md](role-kit-config.md#harness-templates). Omit turn, step,
tool, permission-mode, and session restrictions; the only permission exception
is the user-approved CodeBuddy `-y` (`--dangerously-skip-permissions`) in
`codebuddy-cli`, which pre-authorizes headless file-read and report-write in a
trusted or isolated workspace and skips CodeBuddy's per-action permission
checks for that run (never copy it to other harnesses). The selector imposes no
runtime limit: do not add a timeout to config or templates, and never use the
`{timeoutMs}` placeholder.

```json
{
  "check": "<detected project check command; empty when none exists>",
  "checkScripts": [],
  "worktreeSetup": "<setup command | host-managed | unknown>",
  "agents": {
    "executor": {
      "harness": "orca-native",
      "host": "<executor-host>",
      "model": "<provider>/<executor-model>",
      "thinking": "high",
      "family": "<executor-family>"
    },
    "executorText": {
      "harness": "orca-native",
      "host": "<text-host>",
      "model": "<provider>/<text-model>",
      "thinking": "medium",
      "family": "<text-family>"
    },
    "orchestrator": {
      "harness": "orca-native",
      "host": "<orchestrator-host>",
      "model": "<provider>/<orchestrator-model>",
      "thinking": "high",
      "family": "<orchestrator-family>"
    },
    "verifier": [
      {
        "harness": "codebuddy-cli",
        "host": "<host-a>",
        "model": "<model-a>",
        "thinking": "medium",
        "family": "<family-a>"
      },
      {
        "harness": "mcode-cli",
        "host": "<host-b>",
        "model": "<model-b>",
        "thinking": "high",
        "family": "<family-b>"
      }
    ]
  },
  "harnesses": {
    "orca-native": [
      "orca",
      "orchestration",
      "worker-start",
      "--environment",
      "local",
      "--spec-file",
      "{specFile}",
      "{worktreeArgs}",
      "{keepOpenArgs}",
      "{launchTarget}",
      "--task-title",
      "{title}",
      "--json"
    ],
    "codebuddy-cli": [
      "codebuddy",
      "-p",
      "-y",
      "--model",
      "{model}",
      "--effort",
      "{thinking}",
      "{spec}"
    ],
    "mcode-cli": [
      "mcode",
      "exec",
      "--model",
      "{model}",
      "--effort",
      "{thinking}",
      "{spec}"
    ],
    "pi-cli": [
      "pi",
      "-p",
      "--model",
      "{model}",
      "--thinking",
      "{thinking}",
      "{spec}"
    ]
  },
  "dispatch": {
    "command": "<host preset dispatch command>",
    "agent": "<selected executor.host>",
    "promptPrefix": "[AGENT-DISPATCH] 先读当前工作区根目录 AGENTS.override.md",
    "closeCommand": "<host preset close/release command>",
    "resumeCommand": "<host preset resume/follow-up command>",
    "verifyReceiptCommand": "<read-only host lookup command; <dispatch_id>, <task_id>, <handle> placeholders; requires ok===true and completed/succeeded dispatch, worker, and projection records>"
  },
  "delivery": {
    "mainBranch": "main",
    "remote": "origin",
    "versionCommand": "<version command>",
    "publishCommand": "<publish command>",
    "tagPrefix": "v"
  }
}
```

External child delivery executable entries, binding rules, old-evidence
re-preparation, and the spec/brief metadata example are in
[role-kit-config.md](role-kit-config.md).

## Worktree override

The override is fixed at `<worktree>/AGENTS.override.md` and generated by
`.rope/scripts/prepare-worktree-brief.mjs` from the project checkout root that
contains `.rope/scripts/`, with the destination worktree and an absolute
issue-file path (body ignored). It contains only the worktree rules (minus
`## 多代理流程`) plus `## Role contract`; task content and Base/delivery
metadata belong in the dispatch spec/brief passed to `dispatch-seat --spec-file`
(or an absolute issue path), at least one carrying the task. The worktree may
lack uncommitted `.rope/` files. Generation uses `<worktree>/AGENTS.md`, or
`<worktree>/CLAUDE.md` when only that exists, and adds `/AGENTS.override.md` to
the shared local git exclude so it stays untracked. Configured
`dispatch.promptPrefix` is the fixed first line of worktree dispatch prompts.
Optional `dispatch.executorSkill` is written only by `rope-init` inquiry; role
templates reference the derived `{{dispatch.executorSkillPrompt}}` instead of
hardcoding a skill name (applies to Executor and Orchestrator dispatch, not
Verifier).
Coordinator and Orchestrator write it; Executor and Verifier read it and must
not modify it. Missing or empty override is reported as `blocked` (Executor) or
`failed` (Verifier), and `dispatch-seat dispatch --terminal new` refuses to
start the harness on it.

Pure read-only tasks, including read-only review, may share a fixed stable
checkout: the dispatch message carries absolute role-document and issue-file
paths, target SHA, and read-only scope, with no override generation or
shared-root overwrite and no override-reading prompt prefix. Invalid or missing
material, or checkout HEAD drift from the target SHA, stops the task; never
downgrade silently. Writing tasks and side-effect-uncertain tasks (tests that
may write caches, build artifacts, or indexes) use an independent worktree with
the generated override, configured prompt prefix, and existing commit rules;
block when the host cannot isolate it. Generic non-role-kit execution modes
stay unchanged. Generation rules, role ownership, installed scripts, and legacy
compatibility: [role-kit-config.md](role-kit-config.md).

## Report collection

Reports land first at the agreed path the dispatch states; when a task forbids
writing files, the recipient returns the complete report in its response and
the superior records it in the issue record or saves the verdict verbatim.
Host-native orchestration signals (completion, question, escalation, and stop)
only trigger collection or a parent decision; they are neither acceptance nor
authorization, and a native completion is not automatically a Rope `ready` or
verdict. A manually launched Coordinator has no worker preamble; it reads its
Coordinator role document for host orchestration using the rendered
`dispatch.command`, `dispatch.closeCommand`, `dispatch.resumeCommand`, and
`dispatch.verifyReceiptCommand`.
Host-dispatched roles use only the host-injected native orchestration protocol
as the communication entry for dispatch follow-up, delivery confirmation,
questions, escalation, completion, waiting, and recovery; it owns the exact
commands, flags, identifiers, and wait semantics. Do not copy or hardcode host
CLI commands or flags into project role documents. When a host-dispatched role has no usable host-injected protocol, or a manually launched
Coordinator lacks a host capability required by the rendered configuration commands,
report `blocked`; never invent task/dispatch identifiers or signals. Before waiting after an initial or
resumed dispatch, confirm that round's delivery once from receiver input or
execution evidence; if uncertain, record unconfirmed without blind resend. The
superior records task/dispatch identifiers and the report path, then waits for
native signals without a Monitor, observer process, or polling loop. Loss is
not failure; verify residual processes and worktree state before recovery.
Continue through `dispatch.resumeCommand`, or redispatch with the prior record
when the host provides no resume command. Contract:
[role-kit-config.md](role-kit-config.md#report-collection).

## Main-branch delivery

Obtain user consent before merging, pushing, or publishing the main branch.
Main merge/push/publish runs through `.rope/scripts/delivery-gate.mjs` with Coordinator-written approval evidence
`.rope/issues/<slug>/approval.json`; feature branches do not use this gate.
Config, approval, and command contract: [role-kit-config.md](role-kit-config.md).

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
