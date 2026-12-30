---
name: rope-shape
description: Shapes clarified requirements into a .rope issue package with PRD, slices, matrix, and E2E. Use after rope-grill, or when the user wants shape / 出 PRD / 拆切片 under .rope/issues.
---

# Rope Shape

Parent Orchestrator: turn a clarified requirement into an **issue package**
(`.rope/issues/<slug>/{prd,tasks,e2e}.md`). Not a `.rope/specs/` architecture
doc — keep **issue / PRD / slice** vocabulary.

Templates: [references/issue-package.md](references/issue-package.md).
Seam placement vocabulary: [references/seam-design.md](references/seam-design.md).
Architecture impact and Constraint Bundle: [references/architecture-continuity.md](references/architecture-continuity.md).
E2E classes, gates, graph vocabulary: [references/gates-and-vocab.md](references/gates-and-vocab.md).

Default handoff: same-session `rope-go`.

## Workflow

1. Read `.rope/GLOSSARY.md` (legacy lookup per
   [current documents](../rope-clear/references/current-docs.md#project-language)),
   routes, architecture continuity, and relevant adr/research/specs.
2. Inspect only enough for public interfaces and verification **seams**
   using explore per the
   [handoff contract](../rope-go/references/role-schema.md#exploration-and-validation-handoff).
   Request source locations, consumers, existing test seams, file ownership,
   and dependency facts. The parent decides the contract, dispositions,
   slices/edges, and writes the complete PRD/tasks/E2E package; facts are
   delegated, not design judgment or package drafting.
   Seed `<issue>/map.md` from what exploration
   learned — one fact per line, each with a file path and a date; later
   leaves orient by it and update the lines they falsify.
3. Fill missing `routes.md` repo contracts (existing repos join here without
   re-running rope-init):
   - `Worktree setup:` — ask the user how a fresh worktree becomes testable;
     prefer a check-first idempotent script, or `host-managed`.
   - `Test tiers:` — derive per go's execution-rules criteria (zero-human;
     timing budget and derivation note there, never duplicated here).
   - `Test policy:` — `fast-iteration` | `full-at-freeze`; missing is legal
     and means the ladder decides.
   - Acceptance entries default to the project's runnable checks from
     `.rope/config.json` and `routes.md`; mark only genuinely manual judgment as
     `manual: <reason>`. Every non-manual entry must name runnable evidence.
     There is no extra sign-off point.
4. Probe whether this harness can spawn an isolated (worktree) subagent;
   record `Execution mode: worktree | shared` in the tasks.md header (one
   line on how verified). Go consumes it; a capability mismatch at go
   degrades to shared with a recorded reason.
5. Architecture Impact trigger check (architecture-continuity.md): record
   `required`, or `not-applicable` with the lightweight check. For
   `required`, read effective source sections **before slicing** and record
   every source status, disposition, invariant, forbidden shortcut, evidence,
   scope, and conflict; no source found ⇒ risk-reviewed New decision candidate.
   Confirm high-risk candidates, supersedes, exceptions, and conflicts with user.
6. **Slice outline quiz:** for a grill handoff, reuse grill's `<slug>` and use
   `<issue>/mechanism-audit.md` to plan slices. If a slice adds an item or
   changes a decision, return to
   grill for those items. Quiz title, user-visible delivery, `Blocked by`,
   matrix rows, constraint IDs, evidence → iterate until approved → then
   write full files. Under `Solution` in `prd.md`, copy the table and decisions
   (or the skip line and reason). Keep the **Approved inference** label when
   restating any such item.
7. **Research record gate:** PRD cites `.rope/research/` findings or records
   `research: not-needed` + reason — neither present ⇒ return to grill.
   Write `prd.md`, `tasks.md`, `e2e.md`, and `manifest.json` per templates.
   `manifest.json` records the judgment basis (`criteria` paths + git blob
   hashes (`blob`), `acceptance`, `budget`) and is separate from the repo-level
   `.rope/config.json` (check command, check scripts, seats, worktree setup).
   Link each `acceptance` entry to a runnable project check, or mark genuine
   manual judgment with its reason (`manual: <reason>`).
   Each slice carries
   mandatory Constraint IDs, required source paths/sections, and Architecture
   landing evidence; Testing Decisions declares architecture guards and
   exception paths. Apply package readiness gate before handoff. Slicing hard
   rules and evidence projection live in [gates-and-vocab.md](references/gates-and-vocab.md)
   and [architecture-continuity.md](references/architecture-continuity.md).
8. **Graph, granularity quiz, and execution choice:** derive waves (levels)
   and rivers (clusters) from `Blocked by` edges; show ready count, level
   widths, longest gating chain, and per-wave slice weight (owned files +
   estimated diff/test scope). **Narrow is default:** window is a ceiling,
   not sizing target; goal is **even granularity** — split large slices
   further until same-wave slices have similar execution weight, so one
   oversized slice does not dominate parallel makespan. **Same-wave owned
   files must be disjoint in every mode:** list each slice's owned files;
   overlaps become a `file-overlap` edge and serial wave. Quiz granularity in
   same message (coarse/fine, edge labels real). Then ask execution choice:
   ≥2 rivers ⇒ offer split or parallel; 1 chain ⇒ confirm wave order and go.
   Requirements-bending re-cuts return to grill.
9. `e2e.md` carries **real-environment behaviors only** — real external
   systems, real entrypoints, real data mocks cannot prove; never ticket-level
   reruns. Label each item's **mechanism** (gates-and-vocab); resolve non-agent
   gates at shape; go re-resolves against live capability probe.
10. **Contract Note gate:** output `## Contract Note` from prd.md (3–5
    one-sentence observable bullets + failure visibility). User confirms note
    **instead of reading full PRD**. Then confirm architecture decisions +
    gates → freeze manifest → commit package. Grill confirmation freezes the
    manifest; any later change to the manifest or its criteria blobs requires
    re-running shape (new manifest hash), which invalidates old verdicts and
    needs a new dispatch record.
11. **Done when** package is committed, package readiness gate passes, every
    applicable impact entry has resolved disposition, and gates are decided.
    Recorded blockers are not ready for execution. Handoff go in-session
    (issue path + commit).

## Guardrails

- No feature code; no package ready while Contract, seams, dispositions,
  conflicts, or research records are open.
- High-risk New decision candidates block shape; not-applicable requires
  its trigger-check record.
- Fresh-context fit is iron: never merge rivers to dodge the split question.
  No stale file-by-file plans — public interfaces and seams only.
- Contract Note gate (step 10) replaces default full-PRD review.
- Seam-migration slices require a consumer-sweep evidence entry (gates-and-vocab).
