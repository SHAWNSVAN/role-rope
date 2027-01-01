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

Works with any host that supports skills and subagents (pi, codex, agy, …).
`rope-init` installs a four-role kit (Coordinator, Orchestrator, Executor,
Verifier) driven by `.rope/config.json`; it detects installed dispatch host
presets (currently Orca) or falls back to explicit custom settings.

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
   seams. Before the first dispatch, one independent read-only publication
   review checks package readiness (architecture constraints, Constraint
   Bundle, Constraint ID mappings, Required-evidence IDs, guard coverage)
   together with the task documents, commands, paths, and acceptance steps;
   must-fix findings block dispatch, and the verdict with reviewed document
   hashes is recorded in `<issue>/task-review.md`, reused while unchanged and
   delta-reviewed after changes.
4. **Review (once)** — after all slices, two parallel read-only leaves
   that never watched the build: a cheap scanner fast-scans the diff for
   standards and smells while the behavior reviewer walks the Matrix over
   the assembled diff. Blocking findings route to one fix brief; rounds continue
   while each shrinks the blocking set, and the first no-progress round stops
   and asks you. Then the **E2E acceptance stage**:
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

The installed role kit makes the roles explicit: Coordinator is the default
user-facing seat, Orchestrator is added only when a campaign needs continuous
dependency decisions, rework recovery, repeated checkpoints, or large-context
isolation, and writing tasks run in independent worktrees with a generated
`AGENTS.override.md` (read-only tasks may share a fixed checkout). Main-branch
merge, push, and publish go through `.rope/scripts/delivery-gate.mjs` on the
configured main branch; merge is fast-forward only, and user consent is
required before merging, pushing, or publishing the main branch. The
Coordinator invokes the gate once
per action and consumes only its named PASS/FAIL summary instead of duplicating
checks by hand or polling long waits in its own session. Report collection uses configured
host-native orchestration signals (completion, question, escalation, and stop);
they only trigger one 收稿对账 pass — record identifiers/path and reconcile
Required-evidence with `errors: N | completed: M/T` — or a parent decision,
never acceptance or authorization. Interrupted, signaled, timed-out, or
lost-response actions are recorded as `unknown` and side-effecting work is not
replayed before checking state; a normal nonzero exit without interruption is
`failed`. On non-main-branch internal tasks, an independent Verifier runs only
on trigger (suspicion, high risk, repeated same-class failures, or disputed
evidence); main-branch delivery still requires independent Verifier acceptance
via `delivery-gate.mjs`. Rope does not run a Monitor or polling observer.
Orca's preset uses native orchestration for supervised worker launch, release,
and follow-up; its bundled orchestration skill is not started to replace Rope.

For a child repository without its own `.rope/`, the coordinator can run the
same gate in external mode with explicit target repo, single config file, and
paired child evidence root; evidence stays in the management root, the child
stays free of Rope files, and repository/config identity binds the evidence and
delivery action caches. The dispatch spec/brief carries the one-line
Base/delivery metadata (including the canonical Verifier `Merge evidence:`
path when applicable); `prepare-worktree-brief.mjs` generates rules and Role
contract only. See the role-kit config reference for executable entries,
binding rules, re-preparing old evidence, and manual recovery steps.

Real Orca external management config example (passed with `--config <file>`;
`dispatch-seat.mjs` starts the selected seat through its configured `harnesses`
argv template without a runtime timeout, while the receipt lookup remains
read-only host evidence):

```json
{
  "check": "npm test",
  "checkScripts": [],
  "worktreeSetup": "host-managed",
  "agents": {
    "executor": {
      "harness": "orca-native",
      "host": "pi",
      "model": "group/executor",
      "thinking": "high",
      "family": "pi-executor"
    },
    "executorText": {
      "harness": "orca-native",
      "host": "codebuddy",
      "model": "hy4.1-flash-paid",
      "thinking": "medium",
      "family": "hy"
    },
    "orchestrator": {
      "harness": "orca-native",
      "host": "pi",
      "model": "group/orchestrator",
      "thinking": "high",
      "family": "pi-orchestrator"
    },
    "verifier": [
      {
        "harness": "orca-native",
        "host": "pi",
        "model": "group/verifier",
        "thinking": "high",
        "family": "pi-verifier"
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
    ]
  },
  "dispatch": {
    "command": "orca orchestration worker-start --environment local",
    "agent": "pi",
    "promptPrefix": "[AGENT-DISPATCH] 先读当前工作区根目录 AGENTS.override.md",
    "closeCommand": "orca orchestration worker-release --dispatch <dispatch_id>",
    "resumeCommand": "orca orchestration send --to dispatch:<dispatch_id> --subject '<follow-up>' --body-file <path>",
    "verifyReceiptCommand": "orca orchestration worker-show --dispatch <dispatch_id> --json --full"
  },
  "delivery": {
    "mainBranch": "main",
    "remote": "origin",
    "versionCommand": "node -p \"require('./package.json').version\"",
    "publishCommand": "npm publish",
    "tagPrefix": "v",
    "docPaths": ["docs/"]
  }
}
```

Brief entry contract for release and total-repo local wiring:

```bash
node <installed-role-kit>/.rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file>
```

`<issue-file>` is kept for compatibility and must be readable; its body is
ignored. The generated `AGENTS.override.md` contains only the worktree rules
(minus `## 多代理流程`) plus `## Role contract`. Task content and Base/delivery
metadata go into the dispatch spec/brief passed to `dispatch-seat --spec-file`
(or an absolute issue path), at least one of the two carrying the task. Copy
this one-line metadata format when needed:

```
Base: <sha> | Delivery tool: `<delivery-gate.mjs>` | Target repo: `<repo>` | Delivery config: `<config>` | Evidence root: `<root>` | Issue slug: `<slug>` | Merge evidence: write the final independent verdict directly to `<root>/.rope/issues/<slug>/verdict-<sha>.md` for candidate `<sha>`.
```

Use the `Merge evidence:` clause for Verifier delivery; omit it otherwise.

## What makes it different

| Idea | What it buys you |
| --- | --- |
| **The graph answers, not vibes** | Serial-vs-parallel is decided *after* slicing, from `Blocked by` edges, with numbers. Zero-dependency "rivers" get offered as splits. |
| **Slice-ready worktrees** | With host isolation, a slice runs the moment its blockers merge — the graph itself is the scheduler, waves never existed. One `worktree-setup:` line makes each fresh copy testable. |
| **Contract Note** | You confirm 3–5 observable bullets instead of reading a PRD. The note *is* the contract's human projection — never a second contract. |
| **Fresh-context iron rule** | Every slice fits one clean context window. Oversized slices are re-cut at shape; a re-cut that bends the requirement goes back to grill. |
| **One review, new eyes** | Per-slice reviews see per-slice problems. The failure classes that kill issues — cross-slice conflicts, spec-observable gaps, fixture-vs-product drift — only show at the assembled diff. The budget goes there. |
| **Real entrypoint walk** | Fixture-green is not product-true. After review passes, dedicated runner leaves start the product — browser, CLI, or API, whatever the project ships — and walk one user journey each. |
| **Investigation map** | One fact per line, path + date; overturned entries keep the superseded old line and gain a dated line naming the reviewer and the old entry. Leaves stop re-finding the same code. |
| **Architecture continuity** | Every issue records a disposition — inherit, extend, supersede — for each ADR it touches, and hands leaves a Constraint Bundle by reference. |
| **Thin verify** | Paperwork only, run as finish's first stage. It never re-judges code; it checks the gate really closed. |
| **Config-driven role kit** | `rope-init` detects host presets, writes chosen seats, dispatch, and delivery settings to `.rope/config.json`, and installs `.rope/roles/` plus project scripts; templates carry no model or host defaults. Optional `dispatch.executorSkill` (e.g. `i-have-adhd`, MIT) is set only through explicit init inquiry for Executor and Orchestrator dispatch and rendered via `{{dispatch.executorSkillPrompt}}`. |
| **Pre-dispatch publication review** | One independent read-only pass checks package readiness fields together with task documents, commands, paths, and acceptance steps before first dispatch; approved hashes are reused or delta-reviewed after changes. |
| **Main-branch delivery gate** | Merge, push, and publish go through one coordinator-side gate for the configured main branch; merge is fast-forward only, and user consent is required before merging, pushing, or publishing the main branch. |
| **Native worker collection** | The configured host starts supervised workers and delivers completion/question/escalation signals; signals trigger one 收稿对账 pass (`errors: N \| completed: M/T`) or a parent decision, never acceptance. Interrupted or lost-response outcomes are `unknown` and are not blindly replayed. |

## How our thinking evolved

- **2026-06-27 · ADR 0001** — Verify splits from go as its own gate; parent/leaf roles get names.
- **2026-08-05 · ADR 0002** — Decisions get dispositions; issues inherit, extend, or supersede recorded architecture — never silently.
- **2026-08-11 · ADR 0003** — First parallelism: an opt-in "dynamic mode" with disjoint file ownership. (Later superseded.)
- **2026-08-17 · ADR 0004** — Review goes risk-tiered per-slice/batch; leaf briefs get a hard budget (≤60 lines, allowlist).
- **2026-08-19 · ADR 0005/0006** — Humans confirm a Contract Note, not a PRD; small fixes get a solo quick path.
- **2026-08-22 · ADR 0007** — A 7.5-hour all-green session shipped a broken product. Execution turns graph-driven; review collapses to one new-eyes gate with a real-entrypoint probe; verify goes thin.
- **2026-09-23 · ADR 0016** — The script-driven "dynamic workflow" experiment is retired; parent agent dispatch is the single execution form, and the skills shrink to one path.
- **2026-09-29 · ADR 0017** — Dispatch becomes a contract: tiered research floor at grill (with shape backstop), brief-as-contract leaf returns with unknowns discipline, must-dispatch + parallel E2E journeys, parent writes no code during go/E2E, per-round crystallize, narrow-first slicing; explore leaf thinking rises to medium.
- **2026-12-22 · Role kit** — `rope-init` installs the four-role workflow (Coordinator, Orchestrator, Executor, Verifier); configured seats, dispatch rendering, and host-preset detection follow on 2026-12-25.
- **2026-12-23 · Merge gate and license** — A coordinator-side merge-only gate lands for main-branch delivery (fast-forward merge after static checks); the fork adopts the MIT + NO CLAUDE license (MITNC-1.0).
- **2026-12-25 · Delivery gate generalization** — The gate generalizes to merge, push, and publish with per-action approval evidence bound to commit, main branch, and publish version/tag; merge remains fast-forward only.
- **2026-12-26 · Publication review and native orchestration** — Task documents gain an independent publication review recorded in `task-review.md`; sub-agent issues escalate parent-first; Orca worker dispatch uses native orchestration signals and Monitor is retired.
- **2027-01-01 · Lean contract, unknown receipts, and optional assigned style** — New dispatch requires an existing `--worktree` directory and a non-empty `AGENTS.override.md`; `AGENTS.override.md` holds rules and Role contract only; package readiness merges into the single publication review, `preview` becomes on-demand, diagnostics run on triggers, collection and Return Gate become one 收稿对账 pass, and non-main-branch Verifier runs on trigger. Interrupted/lost-response outcomes get one `unknown` receipt definition, `map.md` records superseded recheck lines, reviews report `errors: N | completed: M/T`, and `rope-init` can enable `i-have-adhd` output style for Executor and Orchestrator dispatch with explicit consent.

## Install

```bash
# into the default agent skills directory
npx git+https://github.com/SHAWNSVAN/role-rope.git add

# or project-local
npx git+https://github.com/SHAWNSVAN/role-rope.git add --target ./.agents/skills
```

Both targets receive the full skill set, including shared runtime references
and bundled scripts; cross-skill references resolve relative to the loaded
skill, not the managed repo's `.rope/` directory. Updating the CLI alone does
not refresh already copied skills; explicitly run `add` for the intended
target. If the host finds duplicate skill names, check which path it loaded
before updating.

Then, in the repo you want to manage, invoke the `rope-init` skill to scaffold
`.rope/` (GLOSSARY, routes, adr, specs, …).

`rope-init` detects installed host presets and agent/model/effort candidates,
previews existing project static checks, verification commands, and entrypoints
(without executing them), asks for the dispatch host preset plus coding/reasoning executor,
text/office executor, orchestrator, and ordered verifier seats, each with a
`harness` reference and project-declared `family` (with per-harness argv
templates; showing preset-filled dispatch values and deriving `dispatch.agent`
from the selected coding/reasoning executor host; absent presets use explicit
custom fields), then asks whether to enable `i-have-adhd` output style for
Executor dispatch (`dispatch.executorSkill`; detection or consented network
install into the confirmed target harness skills directory, skipped without
writing config on refusal or install failure),
preserves existing config values and manual customizations, prefills
`.rope/routes.md` and `.rope/config.json` check fields (empty when the project
has no runnable check), installs `.rope/roles/<role>.md` and `.rope/scripts/`
(`delivery-gate.mjs`, `dispatch-seat.mjs`, `prepare-worktree-brief.mjs`), and merges the `## Rope`
entry block into `AGENTS.md`, or into `CLAUDE.md` when `AGENTS.md` is absent and
`CLAUDE.md` exists. Initialization finishes only after the installed
`delivery-gate.mjs` dry-run passes; the configured `check` is reported as not
executed during init. Full contract:
[role-kit-config.md](skills/rope-init/references/role-kit-config.md).


## Skills

| Skill | Job |
| --- | --- |
| `rope-init` | Scaffold `.rope/`, detect host presets, ask about optional `i-have-adhd` Executor/Orchestrator style, write `.rope/config.json`, install the four-role kit and project scripts |
| `rope-grill` | Plain-language requirement interview; decisions land in durable docs |
| `rope-shape` | Issue package: PRD + Contract Note, slices, matrix, E2E, graph read |
| `rope-go` | Slice dispatch + serial merge queue, investigation map, TDD at seams, single pre-dispatch publication review, one two-axis review, E2E acceptance stage, delivery gate, 收稿对账 with `unknown` receipts |
| `rope-finish` | Verify paperwork gate, then close the issue and route architecture-doc updates |
| `rope-summary` | Preserve reusable contracts/learnings into `.rope/` after the fact |
| `rope-clear` | Organize docs and migrate legacy `.rope` layouts in approved batches; retain decision history |
| `rope-quick` | Solo single-window path (fixes + small features): grill-lite, stop lines back to the pipeline |

## `.rope/` layout

```text
.rope/
  GLOSSARY.md       # glossary / project language
  routes.md         # navigation map
  config.json       # seats, dispatch (optional executorSkill), delivery settings (role kit)
  roles/            # Coordinator, Orchestrator, Executor, Verifier contracts
  scripts/          # delivery-gate, dispatch-seat, prepare-worktree-brief
  adr/              # architecture decision records
  research/         # verified external/internal facts
  specs/            # architecture contracts
  issues/<slug>/
    prd.md          # contract, matrix source, constraint bundle
    tasks.md        # slices + statuses + review verdict
    e2e.md          # classified end-to-end plan
    manifest.json   # frozen judgment basis (criteria blobs, acceptance, budget); rope-quick exempt
    map.md          # investigation facts, one per line
    verify.md       # paperwork rounds
    task-review.md  # task-document publication review verdict + hashes
    quick.md        # solo-path record (rope-quick)
```

Existing `.rope/CONTEXT.md` remains readable until `rope-clear` migrates it
to `.rope/GLOSSARY.md` and repairs active references. `rope-init` preserves
existing knowledge rather than creating a second vocabulary.

## Development

```bash
node bin/rope.js --help          # CLI usage
npm run test:all                 # full Node test suite
python3 /path/to/skill-creator/scripts/quick_validate.py skills/rope-init
```

## Fork and license

This repository is a fork of [WufeiHalf/rope](https://github.com/WufeiHalf/rope).
This fork is distributed under the MIT + NO CLAUDE License (MITNC-1.0),
which excludes Anthropic and its affiliates from using the Work; see
[LICENSE](LICENSE).

---

<div align="center">

**Agents forget. Rope remembers — and checks.**

</div>
