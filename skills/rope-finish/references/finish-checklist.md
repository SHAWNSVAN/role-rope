# Rope Finish Checklist

## Required Checks

- Issue directory exists.
- `prd.md`, `tasks.md`, and `e2e.md` are present.
- `verify.md` is present with `Verdict: PASS` (written by finish Stage 1 or a prior run), or the user explicitly waived issue-level verify.
- All slices are completed or explicitly waived.
- Review findings are resolved or explicitly waived.
- E2E entries have terminal statuses:
  - `agent_passed`
  - `user_confirmed`
  - `waived`
  - `blocked_on_gate`
  - `blocked_on_user`
  - `not_run_with_reason`
- Terminal statuses are about **recorded outcomes** (with evidence); reuse them per [closeout and pruning](../../rope-clear/references/closeout-and-pruning.md#reuse-recorded-evidence) instead of re-running checks or E2E.
- Run the read-only closeout summary (`inventory.mjs --repo <path> --issue <slug> --json`) and reuse its evidence pointers, diagnostics, and `nextStep`; keep manual judgment for same-class comparison, waiver applicability, prose replacement, and removal approval.
- Evidence, waivers, and repeated-failure records follow [closeout and pruning](../../rope-clear/references/closeout-and-pruning.md#repeated-failures): first, second, and no-repeat dispositions are reviewable from recorded signatures/evidence, waivers stay applicable across prose/check changes, and no duplicate re-check instruction remains.
- If `docs/HANDOFF.md` exists, it passes the handoff refresh check below.

## Handoff Refresh (when `docs/HANDOFF.md` exists)

- Refresh take-over orientation, current baseline, and current todos per [current documents](../../rope-clear/references/current-docs.md#handoff-documents-if-present).
- Delete closed records and verification history instead of archiving; Git keeps them (`git log -p -- docs/HANDOFF.md`).
- Move durable decisions to `.rope/specs/` or `.rope/adr/`; HANDOFF keeps only navigation pointers.
- Verify `wc -c docs/HANDOFF.md` <=4096 bytes, the three required sections, resolving links, and no handoff archive files.

## Architecture Documentation Closure

Read the Architecture Impact and Constraint Bundle from `prd.md`.

- A confirmed `pending-finish` outcome is finish work, not a verify failure.
- Route confirmed changes using the existing homes: ADR for a hard-to-reverse,
  surprising tradeoff; spec for a stable implementation contract/gotcha; glossary
  for a domain term; research for an external fact.
- Write directly when the disposition was already confirmed. Preserve source
  status, scope, invariants, exception bounds, evidence, and invalidating condition.
- Replace every `pending-finish` with one terminal value:
  `updated-existing`, `added-new`, `no-new-decision`, or `exception-recorded`.
- If final behavior reveals an unconfirmed architecture change, pause and request
  disposition. A finish run cannot invent an exception or close with a todo.
- Record the terminal outcome and changed paths in the final report.
- When removing prose superseded by a check or pointer, prove the replacement and its searches per [closeout and pruning](../../rope-clear/references/closeout-and-pruning.md#prose-superseded-by-checks).

## Reusable Lesson Routing

Follow the owner routing in [current documents](../../rope-clear/references/current-docs.md#maintain-one-owner) and record the chosen owner and path in the final report.

## Cleanup Preview

Record the read-only cleanup preview per [closeout and pruning](../../rope-clear/references/closeout-and-pruning.md#cleanup-preview-read-only); failures preserve diagnostics and `nextStep` without blocking closeout, and no removal happens without explicit user approval.

## Final Report Shape

```md
## Final Status

- Issue:
- Verify verdict:
- Slice status:
- E2E status:
- Commits:
- Remaining gates:
- Docs updated:
- Handoff: updated | absent
- Architecture documentation outcome: updated-existing | added-new | no-new-decision | exception-recorded
- Evidence reused: <recorded pointers or none>
- Waivers: <waived checks and applicability across prose/check changes or none>
- Repeat failures: none recorded | first-recorded:<path> | check-ticket:<path> | check:<path> | unchanged:<reason>
- Cleanup preview: <status> (read-only; not run: <reason>)
```
