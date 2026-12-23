# Rope Go Execution Rules

## Parent / Leaf Contract

The go session is **Parent Orchestrator**. Leaf workers:

| Role | Preset | Job |
| --- | --- | --- |
| implementer | `rope-implementer` | TDD one slice unit, commit, return summary + paths |
| reviewer | `rope-reviewer` | Code-only Matrix + high-risk review; verdict owner |
| scanner | `rope-explore` + Standards brief | Lint/typecheck, conventions, smells; never runs product |
| explore | `rope-explore` | Investigation/checks per brief; no product/test edits |

- Parent spawns leaves with **self-contained briefs**; leaves return **summary + artifact paths/status**
  only. **No nested spawn.**
- Investigation/validation follow the [handoff
  contract](../../rope-harness-presets/references/role-schema.md#exploration-and-validation-handoff). New
  symptoms may dispatch before cause is known; parent sets repair scope from findings.
- **Parent writes no product/test code:** every go/E2E change rides an implementer brief, including small
  mid-E2E fixes. Failed/empty dispatch is a dispatch problem (re-brief), never parent takeover.
- Correction = rewrite brief + re-spawn implementer. No progress (same failure signature from fresh leaf) →
  Human Escalation Stop; design/contract defect → immediate stop. Fix rounds never pause other ready slices.
- **Concurrency default**: every ready slice gets a background leaf; a single pair still runs parallel;
  serialization records its reason in `tasks.md`.

## Modes

- **Worktree mode** — host isolates spawn in git worktree (pi `isolation: "worktree"`; Claude Code
  `--worktree`; hand-made works). Slice-ready = seam-required blockers **merged**; dispatch from latest
  merged HEAD into fresh worktree. Overlap runs concurrently and surfaces in merge queue.
- **Shared mode** — waves; same-wave parallelism needs disjoint owned files; parallel leaves never commit
  simultaneously (index contention): parent collects commits serially in landing order, or leaves stop at
  green + diff and parent commits.

## Merge queue (worktree mode)

Parent lands slice branches inside campaign candidate; campaign merge into main is Coordinator's merge-gate
call, never per segment; parent never merges main. Landed branches merge **serially, in landing order**;
never merge while a leaf may touch same paths.

1. Conflict → re-dispatch **one** implementer with both branches + conflict paths, resolving **on the
   unmerged branch** (merge/rebase landed sibling); fix rejoins queue. Methodology order orders queue when
   convenient — never gates dispatch, only landing.
2. After each merge: update `map.md` from summaries, re-check ready set, dispatch newly-ready slices.
3. No per-merge test ritual — leaves ran TDD; downstream worktrees exercise upstream changes; assembled
   behavior accepted at end-of-issue review. Long-lived/whole-line branches use [candidate-merge
   gate](architecture-gates.md#whole-line--integration-merge). **Flake discipline:** parallel-load failure →
   rerun only failing tests; full clean rerun needs recorded reason.

## Merge gate (coordinator side)

Coordinator runs `rope-go/scripts/merge-gate.mjs` once before merging campaign candidate into main (not per
segment). Script + tests own config/manifest/dispatch/verdict/waiver formats and gate rules; failures name
the check.

- `dry-run --repo <path>` validates `.rope/config.json` (+ manifest when present) without git/checks;
  failure = malformed config/manifest, not branch behavior.
- `check`/`merge` accept `--candidate <path>` or `--candidate-sha <sha>` (≥1; both require worktree HEAD
  match). Reject dirty worktree/index (untracked incl.; locally excluded `AGENTS.override.md` ignored), HEAD
  mismatch, or main worktree before checks. SHA-only → temp detached worktree removed even on failure.
- Pass = five checks + handle + F1 (target HEAD is candidate ancestor; coordinator checkout has no
  staged/unstaged tracked changes), then ff only. Failure names check; advanced/dirty main fails F1 → rebase
  + re-verify. Check command from coordinator `.rope/config.json`, every run, never cached; G3 compares
  criterion `blob` to `<candidateSha>:<path>` git blob, not workspace bytes/diff. Missing wiring or changed
  config/manifest/check scripts are named.
- Evidence lives coordinator-side `.rope/issues/<slug>/` (never candidate branch): `manifest.json`,
  `dispatch.json`, `verdict-<candidateSha>.md`, `waivers.json`; exact fields/format are validated by the
  script (see errors/tests). Verdict embeds raw verifier output incl standalone `VERDICT: PASS|FAIL`;
  metadata is compared to dispatch anchor and verdict-reported hash never trusted. `--waive <check-id>
  --reason <text>` records waiver; waived check still prints/counts passed. Verifier handle differs from
  executor/orchestrator; handles opaque — script checks consistency/distinct seats only, never captures
  handles or prevents deliberate bypass.

## Worktree setup (repo contract, in `routes.md`)

`routes.md` declares `- Worktree setup: <cmd>` (`host-managed` | `npm ci` | `uv sync` | …).

- **Declared command** — **check-first, idempotent**: cheap testability probe (e.g. `test -d node_modules`),
  fast no-op when testable; prefer read-only symlinks from main checkout (`node_modules`, venvs, `.env*`) +
  shared caches over reinstall. **Step 0, unconditional** in every worktree leaf brief: `Worktree setup (run
  first; check-first script, fast no-op when already testable): <command>. Environment failure after setup →
  report blocker; never spend fix rounds on environment setup.` Recognizing env failure in test output is
  judgement; brief must not rely on it. Leaf returns `setup: ran <cmd>` | `setup: no-op (already testable)`;
  Return Gate bounces code-bearing slice missing it.
- **`host-managed`** — hook prepares worktrees; state scope: host-created hooks don't cover rope-spawned
  isolation worktrees — declare manual `bash <host-setup.sh> <path>` instead; brief still carries step 0
  no-op check.
- **Undeclared** — leaf tries green first; env failure = blocker. Parent falls back to shared mode for
  remaining slices + records reason; first check whether host setup script applies manually (usually can).

## Test tiers & baseline ladder (repo contract)

`routes.md` declares quick `<cmd>` (~Ns, measured; guards + entrypoint smoke + pure units), full `<cmd>`
(~Ns, measured; regression net, not iteration tool), and report `<full cmd> 2>&1 | tee <log> | grep -E
'<failure|tally>'` (failure names + tally + full save in one run).

- **Impact selection:** shape's Testing Decisions names affected modules, shared consumers, focused
  commands, included/excluded suite reasons. Slice tests stay focused; integration checks exercise affected
  seams; final review walks Matrix/E2E + assembled impact. Expand to broader suites for shared
  infrastructure, uncertain impact, cross-module coupling evidence, or explicit repo requirement. Diagnose
  local failure before global rerun.
  - **Contract sweep.** Affected set follows what the change *breaks*, not *touches*. When a slice retires,
    reverses, renames, or re-keys a contract — prompt text, enum/status, field/parameter name, error string,
    menu entry, response shape — assertions pinning it usually live in files the slice never opens: tests
    rarely import deleted symbols, so grepping the symbol returns near zero. Grep test tree for the
    contract's own vocabulary (literal string, old value, removed field). Every hit migrates in this slice
    or is named out of scope with reason. Hand-picked file list is not a sweep.
- **Baseline ladder** (go startup): reuse same-HEAD green evidence (CI or recorded run ≤24h) covering
  selected scope/environment; else delegate declared quick tier or affected tests to existing leaf under
  handoff contract. Broader suites are issue-level fallback only with an impact reason above. Record scope,
  command, reason, reused/run evidence in Testing Decisions/work records.
- **One run shows failures.** Every evidence command writes full output to file and prints failing item
  names + tally in same invocation. Three projections = one run read three ways, never three runs. Keep exit
  status intact: bare `cmd | tee log | grep …` reports grep status and silently turns red green, so `set -o
  pipefail` first. Recover stack traces by grepping saved file, never rerunning.
- **Validation return:** require shared handoff's commit/environment, command/exit status, counts/failing
  items, full-log path in check brief. Parent reviews coverage/disposition, not full log; failure
  investigation returns to explore. Applies to baseline and assembled checks, not only self-tests.
- **Full is a scope, not a frequency.** Baseline/final review are decision points, not two mandatory
  full-suite runs. Scope-green proves only that scope. Backend-only changes don't auto-run frontend suites;
  shared API consumed by UI includes affected UI tests, expanding when coupling is broad/unknown.
- **Undeclared is legal**: ladder skips rung. When shape finds line missing, shape derives it (explore leaf
  or in-session scan — never human step, never mid-flight invention at go): guards + entrypoint smoke
  mandatory, pure units optional, fixture-heavy integration / benchmark / network excluded; time candidate,
  write back **only if ≤60s** with date, criteria, measured time. Criteria live here only — shape
  references, never duplicates.

## Leaf Brief Contract (hard budget)

**Minimal brief** — allowlist + ≤60-line cap (paths and command blocks excluded); parent checks budget
before dispatch.

**Content payload (inline):** (1) issue path + slice id/title; (2) **Public behavior:** one user-visible
sentence — or component slice's user-story row + completion criteria (interface signature / tests green);
(3) **Behavior Contract:** 6 fields thinnest form; (4) **Architecture constraints (mandatory, by
reference):** bundle **path** + explicit `Constraint IDs:` + short global invariants — required source
paths/sections in operational contract; blank/placeholder IDs block dispatch; justified `none` per [package
readiness gate](../../rope-shape/references/architecture-continuity.md#package-readiness-gate); (5) **Test
seam + prior art:** PRD Testing Decisions seam + one prior-art path.

**Operational contract (required, not counted as content):**

- TDD mode: `required` (default behavior-bearing) | `waived (<kind>)` with playbook-supported kind + reason.
  Required → red command(s) + what counts as red, green command(s) after minimal implementation; focused
  seam commands by default — full suite is issue-level evidence, never brief requirement. Resolve [TDD
  playbook](tdd.md) relative to loaded skill reference, verify existence, pass **absolute path** in Required
  reading: read before product/test edits. Applies to correction briefs and generic fallback workers without
  preset refresh. Acceptance/seams/commands stay in brief; policy in playbook; parent locates file without
  loading body. Inaccessible path = blocker, not permission to skip reading.
- Required reading: effective spec/ADR paths + sections; read before editing, then record ≤3-line
  Architecture landing (responsibility reused / public seam / ownership direction preserved). Return actual
  source-reading + landing record references; unresolved conflicts stop slice. See [architecture
  gates](architecture-gates.md).
- Expected return: summary, paths changed, delivery branch + commit hash (`git rev-parse HEAD`), acceptance
  text exercised, red evidence (command + failure) unless waived, green evidence, constraint IDs + landing
  record + disposition conflicts, guard/exception delta evidence, falsified/needed map lines (worktree
  mode), blockers with class, setup line (`setup: ran <cmd>` | `setup: no-op`) — **plus Return Gate
  payload:** every Required-evidence item mapped to pasted output/artifact path by evidence id.
- Worktree mode delivery: commit everything, leave `git status --porcelain` empty, then `git branch -f
  <delivery branch> HEAD`; host cleanup branch is not a queue-routing name.
- Relevant artifact paths (prd/tasks/e2e, bundle, map, specs, files). Map path — orient by it; update
  falsified lines before commit (shared) or report in summary (worktree).
- Worktree mode: worktree-setup step-0 command when repo declares one (unconditional; check-first). No
  nested spawn; commit rules; Blocked by / Scope.

End-of-issue briefs (same allowlist + cap): **scanner** — diff + commits + standards-source paths + required
architecture block + guard commands/evidence + inline invariants + pasted smell baseline; **reviewer** —
diff + commits + Matrix behavior rows + e2e path (high-risk reading only; E2E owns running) + inline
invariants + required architecture block + exception delta paths (read applicable bundle/source sections
upfront; no map). Axes/high-risk live in reviewer preset body, not brief.

## Return Gate reconciliation & Defense Budget

On each landing reconcile mechanically — a table check, not review (`Evidence item (id) | Required by
(matrix row / Constraint ID) | Returned output/path | verdict`).

- Any `bounce` row → re-dispatch leaf with missing item IDs; nothing else reopens.
- Architecture evidence declared at shape: source sections read, pre-edit landing record, applicable IDs
  checked, affected guards/exception deltas. Missing items bounce; conflicts hold landing for resolution.
  See architecture-gates.
- Gate never re-reads implementations, reruns tests, or issues verdicts — end-of-issue review is the only
  review gate. Parent never tests to backfill evidence.
- **Defense Budget:** correction briefs contain **zero** new acceptance requirements absent from shaped
  Behavior Matrix/Constraint Bundle. Architecture obligations declared at shape, not invented in fixes.
  Mid-execution gaps return to shape as re-cuts or non-blocking notes in tasks.md. Drift = Defense Budget
  violation — re-cut.

## Human Gate Panel

Multiple pending gates render once, batched. Each entry: affected slices / exact authorization / blast
radius / other lanes' continue-or-hold. Never present gates one-at-a-time while other lanes sit idle without
explicit hold statement.

## End-of-Issue Review Execution

After all slices, before verify. Parent spawns **two read-only leaves in one message**, both new eyes, never
watched build; bookkeeping from structured return; non-progressing fix loop = Human Escalation Stop.

1. **Scanner leaf** — `rope-explore` preset with Standards brief below (generic read-only worker otherwise;
   record type). Runs declared full architecture guard coverage + impact-selected lint/typecheck/build first
   (or reusable evidence), skips tooling-enforced, never runs product.
2. **Reviewer leaf** — `rope-reviewer` from manifest (generic worker with explicit instructions otherwise).
   Read-only on code; code-only: reads assembled diff + applicable architecture sources upfront, walks
   Behavior Matrix, ownership/seam invariants, exception deltas, high-risk boundaries.
   Product/entrypoint/e2e belong to E2E stage.
3. **Aggregate mechanically**: verdict = worst axis (`approve` < `changes_requested` < `blocked`); blocking
   finding either leaf → one fix brief. No rerank/merge/re-judgment — parent is not second reviewer. Record
   verdict + both leaf identities + fix rounds in `tasks.md`.
4. **Fix protocol**: fix brief transcribes blocking findings verbatim — `{severity, path:line, issue, fix}`
   — nothing to explore. Rounds continue while blocking set shrinks; first no-progress round (same finding
   returns, new findings offset fixed, or fix reverts prior) = Human Escalation Stop. `note` findings
   recorded in `tasks.md`, never fixed by round.
5. **Delta re-review**: scanner re-scans fix commit diff only; reviewer re-probes affected paths only. Full
   re-review never repeats. (E2E fixes add re-run rules below.)

### Diff hygiene (both leaves)

```md
git diff <base>...HEAD -- . ':(exclude)*lock*' ':(exclude)*.snap' ':(exclude)dist/'
```

Extend excludes per repo (vendor/, build output, generated) — lockfile/snapshot noise is 20–50 % of
assembled diff; both leaves pay per line.

### Scanner brief (paste, ~35 lines)

- diff command (excludes) + commits; preserve guard/exception changes
- standards-source paths (CODING_STANDARDS / CONTRIBUTING / lint config)
- Constraint IDs + bundle path + required source sections; declared architecture guard commands or reusable
  evidence paths (full scope)
- inline global invariants (short list from bundle)
- smell baseline below, pasted verbatim
- return contract: "Report `clean` or findings, ≤200 words, each `{severity blocking|note, path:line, issue,
  fix}`. Every hit is a judgement call, never violation; documented repo standards override baseline; skip
  tooling-enforced. Return guard command/coverage/exit status/output/commit pointers separately."

**Smell baseline** (Fowler, _Refactoring_ ch.3, one line each; plus rope TDD anti-patterns:
implementation-coupled, tautological, bulk-horizontal):

- Mysterious Name — name doesn't say what it does → rename; no honest name means murky design
- Duplicated Code — same logic shape in >1 hunk → extract shared shape
- Feature Envy — method reaches into another's data more than its own → move it there
- Data Clumps — same fields/params travel together → bundle into one type
- Primitive Obsession — primitive stands in for domain concept → give concept a type
- Repeated Switches — same switch/if-cascade recurs → polymorphism or one shared map
- Shotgun Surgery — one change scattered across many files → gather into one module
- Divergent Change — one module edited for unrelated reasons → split by reason
- Speculative Generality — hooks spec doesn't need → delete, inline back
- Message Chains — long `a.b().c().d()` walks → hide behind one method
- Middle Man — mostly delegates onward → cut it, call target
- Refused Bequest — implementer ignores most inherited interface → compose instead

### Reviewer brief

- diff command (same excludes) + commits
- Matrix behavior rows + e2e path (high-risk reading only — E2E owns running)
- Judge whether test inputs + observable assertions at agreed seams prove each slice's promised
  behavior/Matrix rows, not merely a new function in isolation. Where promise includes caller wiring, check
  tests exercise it; component-only promise may be proved at own public interface. Code/test review
  judgment, not mutation testing.
- inline global invariants + mandatory Constraint IDs + bundle path + required effective source sections
  (read applicable upfront)
- architecture guard evidence paths + per-entry exception delta/reasons + confirmed disposition records;
  review guard weakening as well as additions
- no map; axes/high-risk live in reviewer preset body
- return source-reading record references + per-entry exception coverage/outcome alongside verdict/findings;
  do not dump bundle/source prose

## High-risk boundaries (the reviewer's deepest look)

- public interface or user-visible behavior
- external system or adapter behavior
- auth, permission, secret, or data leak risk
- persistence, schema, migration, stored format
- routing, app entrypoint, runtime wiring, background worker
- multi-layer behavior; E2E critical path
- architecture responsibility/lifecycle ownership, public seam/dependency direction, guard coverage changes,
  whitelist/exception deltas

## E2E Acceptance Stage (after review approve)

Only after review `approve`. Preconditions: clean tree, review verdict recorded, HEAD recorded — every
evidence line cites its commit.

**Shared stack, parent-owned.** Start command/entrypoints from project declaration (`routes.md` `E2E
entrypoints:` / issue Testing Decisions). Never invent entrypoint; none → `blocked_on_user`, ask. Parent
starts **one** stack, probes readiness before dispatch, saves boot log + ports under `<issue>/evidence/`,
tears down after last journey. Readiness failure → `blocked_on_*` — no dispatch, no environment fix rounds.

**Journeys.** One user-visible walk per leaf; one journey may prove several items of one mechanism.
Resource-disjoint journeys run parallel with isolated browser sessions; shared account/mutable state
serialize. No session isolation → serial + recorded reason.

**Runner leaf** — `rope-e2e-runner` from manifest (generic read-only worker with explicit instructions
otherwise; record type). One journey brief per leaf; collect every structured return; empty return =
blocker, never pass. Every journey **must** run as runner-leaf dispatch — parent never drives a journey.

Journey brief (~40 lines, same budget):

```md
# E2E Journey <id> — <issue slug>
Issue/base commit; stack already running (entrypoints given) — never restart/rebuild; readiness problems are blocker reports.
Items: <E#> <mechanism> — pass criteria each.
Entrypoint (project-declared): <URL / CLI / real channel>.
Browser session: <journey-id> (isolated; never touch other sessions).
Steps: Given/When/Then as user would walk them.
Evidence: under <issue>/evidence/e2e/ — per item tool/command + artifact path; failed step: what you did / observed / criterion broke.
Bounds: read-only on code; no spawning agents; real entrypoint only — internal seams (injection, fixtures) not substitutes.
Return: journey id; items [{id, verdict pass|fail|blocked, evidence}]; steps executed; blockers [{class, detail}]; notes ≤5 lines.
```

**Fix loop.** `agent_failed` → one fix brief to implementer: transcribe runner failure verbatim; zero new
acceptance requirements. Code defect → failing regression test at agreed public seam + minimal green per
[TDD](tdd.md); seam gaps follow plan-adjustment. Env/deployment defect → keep real-environment validation,
don't force TDD. Stack operation/E2E stay with parent+runner, not implementer. Rounds continue while failing
set shrinks; first that doesn't = Human Escalation Stop. After fix merges: delta-only re-review (above),
re-deploy on new HEAD, re-run affected journeys + shared-entry smoke, annotate reused evidence with commit —
green from superseded HEAD is void.

**Delivery gate.** Every required `e2e.md` item has success evidence — `agent_passed` (runner) or
`user_confirmed` (user ran it) — or explicit **per-item user waiver** recorded as waiver, never pass;
silence is not waiver. Else block + escalate exact unproven items. Green: teardown stack (record), write E2E
verdict line in `tasks.md`, hand off to `rope-finish`.

## E2E Execution Statuses

e2e.md carries **real-environment behaviors only** (real APIs, entrypoints, external systems). Ticket-level
units live in TDD evidence, never e2e.md.

Executor resolution is capability-relative (gates-and-vocab): read mechanism label, probe harness tool
surface, run every covered mechanism as agent. User handover mid-go ("你自己跑吧") is probe firing late — run +
record as agent execution with evidence, never exception.

**Resolution recorded in `e2e.md` before dispatch.** Item carries `executor` (`agent` | `agent-with-gate` |
`user` | `not-run`) + `decision`; gated action needs recorded `approved` to start. Run item names `preset`.
Non-run item carries `reason` + terminal status, never dropped: skipped and missing must look different.

Only `agent_passed` or `user_confirmed` gates delivery. A required item kept out (`user`, `not-run`,
declined gate) is an honest terminal record, delivering only with explicit per-item user waiver (above);
else blocked. A leaf that *ran* and reported `blocked` has not passed.

- `agent_passed`: agent ran it; record command + evidence.
- `agent_failed`: ran and failed; fix or blocker.
- `blocked_on_gate` / `blocked_on_user`: missing approval / human-only (judgment, credentialed,
  unreachable).
- `skipped_by_user_at_shape` / `not_run_with_reason`: intentional skips.

## Commit Rules

Commit each completed slice independently; commit review fixes independently; no unrelated combination;
never push/merge/rebase unless asked.

## Handoff Checklist

- Per-slice commits; end-of-issue verdict (+ fix rounds) + identity recorded; E2E verdict recorded; e2e
  statuses terminal; tree clean.
- Architecture source/landing evidence, declared guard coverage, per-entry exception delta review, resolved
  dispositions recorded in tasks.md.

---

## Fault manual (read on failure, not upfront)

**No harness presets** (`~/.config/rope/harness/<host>.json` or `rope-*` agents missing): use generic host
worker without model pin; record `preset_missing` in `tasks.md`; continue. Never auto-run
`rope-harness-presets`; never hard-block.

**Cannot background-spawn**: run waves foreground, one leaf at a time; record reason in parallelism
declaration.

**Worktree requested but result carries no branch name / copy toplevel**: downgraded to shared checkout —
record downgrade, hold shared discipline.

**Cannot spawn any reviewer worker at all**: self-review + record `review_degraded:
no_subagent_tool_available` + attempted + why. Never silently skip review when worker can spawn; never
instruct implementer to review.

**Leaf truncated / aborted mid-work**: probe git status + test state before re-dispatch; recover uncommitted
work or reset, then re-brief.

**Implementer quota exhausted (429 / Insufficient Quota / Terminal API error)**: switch to backup model in
`~/.config/rope/harness/<host>.json` (`roles.implementer.backup_model` + `backup_thinking`). Re-dispatch
affected slice with `Agent({ subagent_type: "rope-implementer", model: backup_model, thinking:
backup_thinking, ... })`. Record `implementer_degraded: switched to <backup_model> (quota)` in `tasks.md`;
sticky for remaining slices. No `backup_model` → stop for human decision (Human Escalation Stop).
