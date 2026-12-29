# Tasks

## S1 — Exact-SHA local merge

- Status: ready after real baseline succeeds and package review passes.
- Blocked by: real baseline, package review.
- Constraints: C1–C4 from `prd.md`.
- Owns: one role-rope local merge entrypoint, its dedicated regression tests, and active delivery instructions under `skills/rope-go/` and `skills/rope-init/references/`. Amend the smallest existing specification needed. Produce a proposed diff for protected role and mother docs requiring Coordinator review before publication.
- Required reading: the role-rope delivery gate section, `skills/rope-go/scripts/delivery-gate.mjs` action entrypoints, role kit config reference, approved PRD and E2E. Read all active local merge call sites before choosing the executable surface.
- Architecture landing: the existing merge action consumes the exact SHA from the independent handoff and uses Git for inspection and fast-forward. Remove the old normal local merge gates instead of adding a parallel fast path; preserve recovery of existing intent files and external actions. Audit both child-repo and managing-repo callers, link any follow-up migration and identify clearly any remaining explicit legacy diagnostic references.
- Testing Decisions: regression tests use real Git state for the exact-SHA, branch, dirty and final ref invariants, including a path with spaces, an ignored file, and staged, unstaged and untracked files. Keep existing push/publish approval and failure coverage. Review direct action dispatch and hard overwrite behavior for zero weakening. Test the CLI command boundary and show the bounded number of subprocesses, including the final ref check. Full E2E time is measured independently using the actual preexisting production candidate.
- Excludes: touching operator main during measurements, push/publish, rewriting checkout state, replacing verifier or approval policies, synthetic performance acceptance, new broad check abstractions.

## Execution shape

One implementation slice, width 1, longest dependency chain 1 after baseline. CLI and consumer guidance form one integration seam. A separate independent review and real acceptance follows. Parent repo guidance changes use a separately reviewed diff when required by project instructions.