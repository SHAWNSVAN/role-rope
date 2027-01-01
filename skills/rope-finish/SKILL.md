---
name: rope-finish
description: Verifies and closes a .rope issue after go — paperwork gate (review recorded, E2E terminal, tree clean, architecture continuity) plus closeout and documentation routing. Invoke by name when the user wants to close the issue.
disable-model-invocation: true
---

# Rope Finish

Verify and close out a Rope issue package. This skill does not implement new functionality. Product truth and assembled-diff judgment already happened in go's **end-of-issue review**; finish MUST_NOT re-judge code.

Verdict rules and `verify.md` format: [references/verify-rules.md](references/verify-rules.md).
Final status checks and reusable lesson routing: [references/finish-checklist.md](references/finish-checklist.md).
Architecture continuity fields: [../rope-shape/references/architecture-continuity.md](../rope-shape/references/architecture-continuity.md).
Shared evidence reuse, waiver lookup, repeated-failure disposition, and cleanup preview: [../rope-clear/references/closeout-and-pruning.md](../rope-clear/references/closeout-and-pruning.md).

## Preconditions

- `.rope/issues/<issue>/prd.md`, `tasks.md`, and `e2e.md` exist.

## Stage 1 — Verify (paperwork gate, read-only)

Run these five checks, nothing more. WHEN `verify.md` already carries a `Verdict: PASS` round and nothing changed after it THEN skip all five:

1. The end-of-issue review really ran: one verdict line with run/agent identity + fix rounds recorded; `review_degraded` carries its reason.
2. Every E2E item has a terminal status (`agent_passed`, `user_confirmed`, `waived`, `blocked_on_gate`, `blocked_on_user`, `not_run_with_reason`). Hunt drift: `agent_failed` / `pending` items that silently became completed → re-run or block, never absorb. WHEN an item parked on `user` has a mechanism label covered by a probed harness tool THEN it is classification drift → send back to agent execution instead of accepting the parking.
3. Per-slice commits present; no unrelated dirty files.
4. Architecture continuity paperwork: package readiness passes; every slice has Constraint IDs, required source sections, and source-reading/pre-edit Architecture landing evidence (or justified non-applicability; a missed pre-edit step needs an honest omission/corrective-work record and reviewer acceptance, never a retroactive claim). Check declared full architecture guard evidence at the accepted code state, per-entry exception delta reasons + review outcome, and confirmed changed dispositions; integration merges also carry candidate/target/reconciliation records. Check records per [architecture gates](../rope-go/references/architecture-gates.md), not code.
5. Matrix rows point at recorded evidence (spot-check pointers, never re-run). Check recorded waivers and repeated-failure outcomes per [closeout and pruning](../rope-clear/references/closeout-and-pruning.md#repeated-failures): WHEN a read-only closeout summary exists THEN run `inventory.mjs --repo <path> --issue <slug> --json`, reuse its evidence pointers, and keep manual judgment for waiver applicability, same-class comparison, and first/second/no-repeat dispositions.

Verified existing evidence may be linked into missing paperwork fields directly (recorded under Document Fixes Applied). MUST_NOT manufacture a source-reading, guard-pass, exception approval, or review record.

Append a round to `verify.md` per [verify-rules.md](references/verify-rules.md):

- `PASS` → Stage 2.
- `CHANGES_REQUESTED` → fix brief back to go's fix loop; WHEN a round leaves the must-fix set unchanged THEN Human Escalation Stop; missing constraints return to shape.
- `BLOCKED` → stop and report to the user.
- Legacy packages with an existing `Verdict: PASS` round need no new round unless state changed after it.

## Stage 2 — Closeout

1. Read the issue package and referenced `.rope/` docs.
2. Confirm no new development is needed.
3. Check git status and recent commits. WHEN cleanup or worktree decisions are in scope THEN record the read-only preview from [closeout and pruning](../rope-clear/references/closeout-and-pruning.md#cleanup-preview-read-only) with `--issue <slug>`; on failure preserve raw diagnostics and `nextStep` without blocking closeout.
4. Update issue docs only WHEN they are missing final status, E2E outcome, commit summary, or Architecture Impact documentation outcome.
5. WHEN Architecture Impact contains a confirmed `pending-finish` outcome THEN route the change through the existing `.rope/` homes and write the canonical update directly, without asking again; replace `pending-finish` with a terminal documentation outcome (`updated-existing`, `added-new`, `no-new-decision`, `exception-recorded`) and record the path/reason. Legacy packages record the compatibility marker before closeout.
6. WHEN final behavior reveals an architecture change not confirmed by shape or a later parent decision THEN pause for human/parent disposition before writing or closing. MUST_NOT invent an exception.
7. Before durable updates, read [current documents](../rope-clear/references/current-docs.md) and route reusable lessons to their current owner there; revise the owner in place. Apply [prose superseded by checks](../rope-clear/references/closeout-and-pruning.md#prose-superseded-by-checks) when replacing duplicate prose with a check or pointer. WHEN `docs/HANDOFF.md` exists THEN refresh it per the handoff rule in [current documents](../rope-clear/references/current-docs.md#handoff-documents-if-present).
8. Commit final doc updates if any were made.
9. Report final status, terminal documentation outcome, reused evidence, waiver applicability, repeated-failure disposition, cleanup preview, and remaining blocked/user-only validation, if any, using [finish-checklist.md](references/finish-checklist.md#final-report-shape).

## Guardrails

- MUST_NOT read the diff to judge code quality — that was the reviewer's job.
- MUST_NOT invent PASS; a missing verdict line is a finding, not a formality.
- MUST reuse recorded evidence instead of re-running checks or E2E per [closeout and pruning](../rope-clear/references/closeout-and-pruning.md#reuse-recorded-evidence).
- MUST_NOT archive, delete, push, merge, rebase, or clean worktrees unless the user explicitly asks; the inventory preview never authorizes removal. Waiver audit and rule cleanup stay read-only; script output lists fields and evidence pointers, while manual judgment stays explicit.
- MUST_NOT invent successful E2E results.
- MUST_NOT force user validation when all required E2E was agent-executable and passed.
