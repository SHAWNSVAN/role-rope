<div align="center">

# Rope

**Grill. Shape. Go.**

**English** · [简体中文](README.zh-CN.md)

A repo-local skill harness for agentic coding tools — spec-driven,
graph-driven, and honest about what "done" means.

</div>

---

## What is Rope

Rope is a set of small skills + a `.rope/` knowledge layer that turns one
messy feature request into shipped, verified work. It exists because agent
sessions fail in two familiar ways: **long-session drift** (the agent forgets
what it decided three hours ago) and **green-pipeline rot** (every test
passes, the product is still broken — nobody started it for real).

Rope answers both. Durable knowledge lives in files, not chat. Heavy work
runs in fresh-context leaf workers, orchestrated by one lean parent. And
nothing is called done until a reviewer with **new eyes** walks the **real
entrypoint** — starting the product the way a user would.

Works with any host that supports skills and subagents (pi, Claude Code,
codex, agy, …); `rope-harness-presets` discovers the active host's agent
mechanism and model catalog at run time and writes leaf presets in that
host's native format — no hardcoded adapters.

## How it works

One issue, one parent session, five moves:

1. **Grill** — a plain-language interview that settles behavior and
   architecture *before* planning. Decisions land in `.rope/` docs
   immediately; chat is treated as volatile.
2. **Shape** — requirements become an issue package: PRD with a
   **Contract Note** (3–5 observable outcomes), tracer-bullet slices sized
   to a fresh context window (component and prefactor slices legal), and a
   behavior matrix as the issue's BDD spec. Then shape **reads the slice
   graph** — rivers, sizes, numbers — and asks you exactly one execution
   question.
3. **Go** — two modes by host capability. **Worktree mode** (host can
   isolate a spawn): slice-ready scheduling — a slice starts in its own
   worktree the moment its blockers merge, no wave barrier; a serial merge
   queue lands branches one at a time. **Shared mode** (any host): waves
   with disjoint owned files. Leaves orient by a shared investigation
   **map** and commit slice by slice. TDD discipline lives here, at agreed
   seams. Before the first dispatch, an independent read-only reviewer checks
   the task documents and dispatched commands (paths, scripts, flags, cwd,
   acceptance/E2E steps); must-fix findings block publication, an `approve`
   is recorded with document hashes in `task-review.md`, and later
   command/doc changes get a delta review. Sub-agent problems and blockers
   stay with the dispatching parent; only user-only authorization or decisions
   that truly need the user escalate.
4. **Review (once)** — after all slices, two parallel read-only leaves
   that never watched the build: a cheap scanner fast-scans the diff for
   standards and smells while the behavior reviewer walks the Matrix over
   the assembled diff. Blocking findings route to one fix brief; rounds
   continue while the blocking set shrinks, and the first no-progress round
   triggers the Human Escalation Stop. Then the **E2E acceptance stage**:
   runner leaves drive the project's real entrypoint — one user journey
   per leaf on a parent-owned stack — and every required item passes with
   evidence or gets your explicit waiver.
5. **Finish** — finish first runs the thin paperwork gate (review recorded,
   E2E terminal, tree clean), then closes the issue and routes
   architecture-doc updates home.

Small task that fits one fresh context window — fix with the diagnosis done,
or a small feature? Skip all of it: `rope-quick` is
the solo path — red → green at the nearest seam, one page of record, four
stop lines back to the full pipeline.

## What makes it different

| Idea | What it buys you |
| --- | --- |
| **The graph answers, not vibes** | Serial-vs-parallel is decided *after* slicing, from `Blocked by` edges, with numbers. Zero-dependency "rivers" get offered as splits. |
| **Slice-ready worktrees** | With host isolation, a slice runs the moment its blockers merge — the graph itself is the scheduler, waves never existed. One `worktree-setup:` line makes each fresh copy testable. |
| **Contract Note** | You confirm 3–5 observable bullets instead of reading a PRD. The note *is* the contract's human projection — never a second contract. |
| **Fresh-context iron rule** | Every slice fits one clean context window. Oversized slices are re-cut at shape; a re-cut that bends the requirement goes back to grill. |
| **One review, new eyes** | Per-slice reviews see per-slice problems. The failure classes that kill issues — cross-slice conflicts, spec-observable gaps, fixture-vs-product drift — only show at the assembled diff. The budget goes there. |
| **Task-publication review** | Before a package is dispatched, an independent read-only reviewer checks its commands, paths, and acceptance steps; must-fix findings block publication, and approved document hashes let later dispatches skip unchanged docs and delta-review changes. |
| **Real entrypoint walk** | Fixture-green is not product-true. After review passes, dedicated runner leaves start the product — browser, CLI, or API, whatever the project ships — and walk one user journey each. |
| **Investigation map** | One fact per line, path + date. Leaves stop re-finding the same code (in our field data, 56–71% of big-slice tool calls were wayfinding). |
| **Architecture continuity** | Every issue records a disposition — inherit, extend, supersede — for each ADR it touches, and hands leaves a Constraint Bundle by reference. |
| **Thin verify** | Paperwork only, run as finish's first stage. It never re-judges code; it checks the gate really closed. |

## How our thinking evolved

- **2026-06-27 · ADR 0001** — Verify splits from go as its own gate; parent/leaf roles get names.
- **2026-08-05 · ADR 0002** — Decisions get dispositions; issues inherit, extend, or supersede recorded architecture — never silently.
- **2026-08-11 · ADR 0003** — First parallelism: an opt-in "dynamic mode" with disjoint file ownership. (Later superseded.)
- **2026-08-17 · ADR 0004** — Review goes risk-tiered per-slice/batch; leaf briefs get a hard budget (≤60 lines, allowlist).
- **2026-08-19 · ADR 0005/0006** — Humans confirm a Contract Note, not a PRD; small fixes get a solo quick path.
- **2026-08-22 · ADR 0007** — A 7.5-hour all-green session shipped a broken product. Execution turns graph-driven; review collapses to one new-eyes gate with a real-entrypoint probe; verify goes thin.
- **2026-08-23 · ADR 0008** — Slice-ready worktrees dispatch each slice as soon as its blockers merge; serial merge queue and per-repo `worktree-setup`.
- **2026-08-24 · ADR 0009** — Ticket-TDD / issue-BDD layering, tracer-bullet slices, and matrix-as-behavior-spec.
- **2026-08-24 · ADR 0010** — End-of-issue review split into two parallel leaves: standards scanner + behavior reviewer.
- **2026-08-27 · ADR 0011** — Edge classification and acceptance gates; E2E only for real-environment behaviors.
- **2026-09-01 · ADR 0012** — Worktree capability fully demotes file-overlap edges; setup is an unconditional worktree step.
- **2026-09-02 · ADR 0013** — Test-cost tiering by impact; full suites stay issue-level gates.
- **2026-09-08 · ADR 0014** — Script-driven workflow mode (later superseded).
- **2026-09-23 · ADR 0015** — Dedicated E2E runner leaves after code review approve.
- **2026-09-23 · ADR 0016** — The script-driven "dynamic workflow" experiment is retired; parent agent dispatch is the single execution form, and the skills shrink to one path.
- **2026-09-29 · ADR 0017** — Dispatch becomes a contract: tiered research floor at grill (with shape backstop), brief-as-contract leaf returns with unknowns discipline, must-dispatch + parallel E2E journeys, parent writes no code during go/E2E, per-round crystallize, narrow-first slicing; explore preset thinking rises to medium.

## Install

```bash
# private repository: use an authenticated git/HTTPS session
# into the default agent skills directory
npx git+https://github.com/SHAWNSVAN/role-rope.git add

# or project-local
npx git+https://github.com/SHAWNSVAN/role-rope.git add --target ./.agents/skills
```

This private fork is derived from [WufeiHalf/rope](https://github.com/WufeiHalf/rope)
and packages the four-role template kit into `rope-init`.

Both targets receive the full skill set, including shared runtime references;
cross-skill references resolve relative to the loaded skill, not the managed
repo's `.rope/` directory. Updating the CLI alone does not refresh
already copied skills; explicitly run `add` for the intended target. If the
host finds duplicate skill names, check which path it loaded before updating.

Then, in the repo you want to manage:

```bash
rope-init        # scaffold .rope/, detect host presets, choose seats/models, render the role kit
```

`rope-init` detects installed host presets first and lists installed
agent/model/effort candidates. You only choose the dispatch host preset and
the executor/orchestrator/verifier seats (host, model, thinking); the selected
preset auto-fills `command`, `promptPrefix`, `closeCommand`, and
`resumeCommand` while `dispatch.agent` follows `executor.host`. Values are
confirmed with the seats and written with `agents` to `.rope/config.json`,
preserving existing values and filling only missing fields. Without a known
preset or under custom, the advanced path asks only the needed raw dispatch
fields; `resumeCommand: "none"` means no supported resume command. `rope-init`
renders `.rope/roles/{coordinator,orchestrator,executor,verifier}.md`, installs
`.rope/scripts/delivery-gate.mjs` and `.rope/scripts/agent-monitor.mjs`
(rope-go sources) plus `.rope/scripts/prepare-worktree-brief.mjs`, then merges the role block into
`AGENTS.md`, or into `CLAUDE.md` only when `AGENTS.md` is absent and
`CLAUDE.md` exists, preserving `## Rope`, project rules, and custom content;
reruns are idempotent and no model/host/effort/seat/dispatch default is baked
into the role kit.

The worktree override filename is fixed to `AGENTS.override.md` at the
worktree root:

```bash
node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]
```

Coordinator dispatches Executors directly by default, independent tasks in
parallel; an Orchestrator seat is added only for continuous dependency
decisions, rework recovery, repeated checkpoints, or isolating large
intermediate context. Pure read-only tasks, including read-only review, may
share a fixed stable checkout with a self-contained dispatch message instead of
a generated override; writing or side-effect-uncertain tasks stay in isolated
worktrees and block when the host cannot isolate them.

Generation rules, role ownership, read-only shared dispatch, missing/empty
handling, and legacy config compatibility:
[role-kit config reference](skills/rope-init/references/role-kit-config.md).

Before the first dispatch of an issue package, `rope-go` requires an
independent read-only task-document review of commands, paths, and acceptance
steps; must-fix findings block publication, approved hashes are recorded in
`.rope/issues/<slug>/task-review.md`, and later changes get a delta review.
Contract: [execution rules](skills/rope-go/references/execution-rules.md).

Main-branch delivery uses `.rope/scripts/delivery-gate.mjs` (`merge`, `push`,
`publish`, `dry-run`) with Coordinator-written user approval evidence; feature
branches do not use this gate. Config keys, approval schema, and command
contracts: [role-kit config reference](skills/rope-init/references/role-kit-config.md).

Optional, once per machine or model-catalog change:

```bash
rope-harness-presets   # write rope-* leaf presets for your host
```

Missing presets never block — go/verify soft-degrade and record it.

Optional observer for a registered executor batch:

```bash
node .rope/scripts/agent-monitor.mjs --spec <file>
```

It polls report paths and registered sessions, coalesces results in one
notification window, reports missing sessions separately, and never treats a
notification as acceptance. Spec and behavior:
[agent-monitor reference](skills/rope-go/references/agent-monitor.md).

## Skills

| Skill | Job |
| --- | --- |
| `rope-init` | Scaffold `.rope/`, detect host presets, choose seats/models, render and merge the four-role kit |
| `rope-grill` | Plain-language requirement interview; decisions land in durable docs |
| `rope-shape` | Issue package: PRD + Contract Note, slices, matrix, E2E, graph read |
| `rope-go` | Task-document publication review, slice dispatch + serial merge queue, investigation map, TDD at seams, one two-axis review, E2E acceptance stage, optional agent monitor |
| `rope-finish` | Verify paperwork gate, then close the issue and route architecture-doc updates |
| `rope-summary` | Preserve reusable contracts/learnings into `.rope/` after the fact |
| `rope-clear` | Organize docs and migrate legacy `.rope` layouts in approved batches; retain decision history |
| `rope-quick` | Solo single-window path (fixes + small features): grill-lite, stop lines back to the pipeline |
| `rope-harness-presets` | Bind leaf roles to harness-native presets for your host |

## `.rope/` layout

```text
.rope/
  GLOSSARY.md       # glossary / project language
  routes.md         # navigation map
  adr/              # architecture decision records
  research/         # verified external/internal facts
  specs/            # architecture contracts
  roles/            # installed role contracts
  scripts/          # installed delivery-gate.mjs, agent-monitor.mjs, prepare-worktree-brief.mjs
  issues/<slug>/
    prd.md          # contract, matrix source, constraint bundle
    tasks.md        # slices + statuses + review verdict
    manifest.json   # frozen config/acceptance manifest
    e2e.md          # classified end-to-end plan
    map.md          # investigation facts, one per line
    task-review.md  # task-document publication review verdict + reviewed doc hashes
    verify.md       # paperwork rounds
    quick.md        # solo-path record (rope-quick)
    evidence/       # E2E boot logs and verification artifacts when used
    dispatch.json / approval.json / verdict-<candidateSha>.md / waivers.json  # delivery-gate evidence
```

Existing `.rope/CONTEXT.md` remains readable until `rope-clear` migrates it
to `.rope/GLOSSARY.md` and repairs active references. `rope-init` preserves
existing knowledge rather than creating a second vocabulary.

## Development

```bash
npm run test:all                 # full suite
npm run test:gate                # delivery-gate tests
node bin/rope.js --help          # CLI usage
python3 /path/to/skill-creator/scripts/quick_validate.py skills/rope-init
```

---

<div align="center">

**Agents forget. Rope remembers — and checks.**

</div>
