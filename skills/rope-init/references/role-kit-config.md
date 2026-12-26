# Role Kit Config and Worktree Override Reference

Canonical contract for `.rope/config.json`, installed project scripts, main
branch delivery, and the worktree-local override.

## Fields

`.rope/config.json` is the only source of agent seats and dispatch settings.
Existing `check`, `checkScripts`, `seats`, `worktreeSetup` keep their semantics.

- `agents.executor`, `agents.orchestrator`: `{ host, model, thinking }`, all
  non-empty strings.
- `agents.verifier`: non-empty ordered array of `{ host, model, thinking }`;
  rendering preserves order as the verifier seat fallback sequence.
- `dispatch.command`, `dispatch.agent`, `dispatch.promptPrefix`,
  `dispatch.closeCommand`: non-empty strings; `promptPrefix` is the fixed first
  line of worktree dispatch prompts, `closeCommand` closes finished independent
  terminals/sessions.
- `dispatch.resumeCommand`: command to resume a stopped task, or `"none"` when
  the host provides no supported resume command; rendered as
  `宿主未提供恢复命令，无需执行`, not as an executable command.
- `delivery` (optional): `mainBranch` default `main`, `remote` default `origin`,
  `publishCommand`, `versionCommand`, `tagPrefix` default `v`. Present values
  must be non-empty strings; invalid values fail validation. Legacy configs
  without `delivery` still work for `dry-run`/`merge`, `push` defaults to
  `origin`, and `publish` fails named when a required command is missing.

The worktree override filename is fixed to `AGENTS.override.md` at the worktree
root, not a config field. Legacy extra `dispatch.overrideFile` is accepted and
ignored.

## Installed Scripts

`install-roles.mjs` copies three single-source scripts on each successful
install, refreshing existing copies:

- `.rope/scripts/delivery-gate.mjs` from sibling
  `rope-go/scripts/delivery-gate.mjs`; the rope-go skill keeps its own copy and
  role-kit Coordinator/Orchestrator use the project path. The installer removes
  any stale `.rope/scripts/merge-gate.mjs` copy.
- `.rope/scripts/agent-monitor.mjs` from sibling
  `rope-go/scripts/agent-monitor.mjs`; spec and behavior are in the rope-go
  skill's Agent monitor reference.
- `.rope/scripts/prepare-worktree-brief.mjs` from
  `rope-init/scripts/prepare-worktree-brief.mjs`.

The installed gate is generic: no repository-specific names, personal paths,
or host-specific coupling; it uses only generic `.rope/config.json` keys,
`.rope/issues/` evidence conventions, and git. It always ignores an untracked
worktree-root `AGENTS.override.md` without relying on git exclude.

## Delivery Gate

Main-branch delivery uses `.rope/scripts/delivery-gate.mjs`; feature-branch
operations do not use this gate. Only the configured main branch
(`delivery.mainBranch`, default `main`) may be merged, pushed, or published.

- `dry-run --repo <path>`: validate config and issue manifests without git or
  checks.
- `merge --coordinator <path> --issue <slug> (--candidate <path> |
  --candidate-sha <sha>) [--target-branch <branch>] [--approval <file>]
  [--waive <id> --reason <text>] [--check-only]`: target must equal the
  configured main branch; rejects non-main targets. Preserves candidate
  HEAD/clean/temp-worktree checks, G1-G5, H1, F1, waivers, manifest handling,
  and fast-forward-only merge (no merge commit). `--check-only` stops after
  checks without requiring approval or merging. Otherwise `--approval` must be
  a valid approval with `action:"merge"`, `sha` equal to the candidate SHA, and
  `targetBranch` matching the main branch; only then ff-merge.
- `push --coordinator <path> --approval <file>`: requires current branch =
  configured main branch, clean worktree (no tracked changes or untracked files
  besides local `.rope/` content and untracked `AGENTS.override.md`), HEAD equal
  to approval `sha`, approval `action:"push"` and matching `targetBranch`; runs
  `git push <delivery.remote|origin> <mainBranch>`.
- `publish --coordinator <path> --approval <file>`: requires current branch =
  main branch, clean worktree, HEAD equal to approval `sha`, approval
  `action:"publish"` and matching `targetBranch`. Requires non-empty
  `delivery.versionCommand` and `delivery.publishCommand`; approval `version`
  must equal `versionCommand` output, approval `tag` must equal
  `${delivery.tagPrefix}${version}` and point to HEAD, and config `check` must
  exit 0. Then runs `delivery.publishCommand` in the main checkout. Commands
  are configured, never hard-coded to npm or a repository.

## Approval Evidence

Coordinator writes `.rope/issues/<slug>/approval.json` only after explicit user
consent; the gate reads it with `--approval <path>`.

`merge`, `push`, and `publish` are three independent actions. Each requires
fresh explicit user consent for that action before execution and its own
approval evidence with the matching `action`; old approvals, approvals for a
different action, and blanket/batch consent cannot be reused. Even when
`push` or `publish` follows a task or change already approved for `merge`, the
Coordinator must ask the user again and write a matching approval before
executing that action.

Required fields: `action` (`merge`, `push`, or `publish`), `sha` (full 40/64 hex
commit SHA bound exactly to candidate or current HEAD), `approvedBy` (non-empty
user identifier), `quote` (non-empty user authorization words), `approvedAt`
(strict ISO 8601 time, rejecting calendar/time overflow), and `targetBranch`
(default `delivery.mainBranch`, `main` by default, and must match the
configured main branch). `publish` additionally requires non-empty `version`
and `tag`. Optional `expiresAt` must be a valid strict ISO time and not in the
past. Missing, invalid, expired, or mismatched action/SHA/branch/version/tag
fails by name and performs no action.

## Worktree Override

`AGENTS.override.md` stays untracked at the worktree root. Generate it with:

```bash
node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]
```

Run it from the project checkout root that contains the installed
`.rope/scripts/`; pass the destination worktree and an absolute issue-file
path. The destination worktree may lack uncommitted `.rope/` files.

`<role>` is `executor`, `verifier`, or `orchestrator`. The generator:

- starts from the worktree entry file full text and order, without summarizing
  or rewriting: `<worktree>/AGENTS.md` when present, otherwise
  `<worktree>/CLAUDE.md`;
- deletes only sections the sub-role does not need — for Executor, Verifier,
  and Orchestrator the complete `## 多代理流程` section, subsections included —
  and keeps every other section;
- appends `## Role contract` with `.rope/roles/<role>.md` full text, then
  `## Task` with the issue original plus optional `Base: <sha>`;
- inlines required content (no uncommitted `.rope` dependency) and writes no
  credentials;
- refuses to overwrite a tracked `AGENTS.override.md`, otherwise writes
  `<worktree>/AGENTS.override.md` and adds `/AGENTS.override.md` to the shared
  local git exclude (`.git/info/exclude`) without changing existing entries,
  tracked files, or repeating the entry on rerun.

Coordinator and Orchestrator write the override; Executor and Verifier are
read-only and must not modify it. Missing or empty override is reported as
`blocked` (Executor) or `failed` (Verifier); writers do not dispatch on it.

### Shared Read-Only Dispatch

Explicitly read-only tasks, including read-only review, may share a fixed,
stable checkout. The dispatch message carries the absolute role-document and
issue-file paths, target SHA, and read-only scope. Do not run the override
generator, create or overwrite a shared-root override, or use a prompt prefix
that requires reading one. Invalid or missing material, or a checkout HEAD that
differs from the target SHA, stops the task; never downgrade silently.

Writing tasks and uncertain-side-effect tasks (tests that may write caches,
build artifacts, or indexes) use an independent worktree with the generated
override, configured prompt prefix, and existing commit rules; block when the
host cannot isolate it. Generic non-role-kit execution modes stay unchanged.

## Report Collection

Reports land first at the agreed path the dispatch states (an issue record or
dispatch-specified path); when a task forbids writing files, the recipient
returns the complete report in its response and the superior records it in the
issue record or saves the verdict verbatim. Available notifications only trigger
collection by the direct superior, and a notification message is neither
acceptance nor authorization. Notifications may be lost even when nominally available.
Collection therefore always keeps a low-frequency fallback and deadline:
periodically inspect report
locations and git records, and at the deadline verify residual processes and
worktrees. This fallback never depends on an optional observer. Optional
external observer: the superior registers the batch spec and runs
`.rope/scripts/agent-monitor.mjs --spec <file>`; it dedupes per task and
attempt, aggregates same-window results, preserves late reports, and reports
missing sessions separately; blocked or lost tasks never wait for a batch.
Loss is not failure: verify residual processes and worktrees before recovery or
redispatch. The observer is a finite-lived process per batch: no daemon, no
automatic installation, and no delivery guarantee. Spec format and messages:
[agent-monitor.md](../../rope-go/references/agent-monitor.md).

## Rendering and Validation

`rope-init` runs `<skill-dir>/scripts/detect-harness.mjs` first to list installed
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
`delivery-gate.mjs` keeps legacy configs without `agents`/`dispatch`/`delivery`
valid and validates each block only when present; malformed present fields fail
with a named reason. Missing/invalid agent/dispatch/delivery config writes
nothing; post-write dry-run/check failures leave already-written files in
place. Existing `.rope/roles/*.md` files and custom content are preserved on
rerun; installed `.rope/scripts/` copies are refreshed; existing config values
stay while `/rope-init` asks only for missing fields.
