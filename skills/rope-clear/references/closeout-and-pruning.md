# Closeout and Pruning

Shared rules for `rope-finish` and `rope-clear`. Keep flow-specific steps in
each skill and link here instead of repeating lookup, failure, and cleanup
rules.

## Reuse recorded evidence

Look up existing records before running or requesting a check again:

- Issue and review records: `prd.md`, `tasks.md`, `map.md`, `e2e.md`,
  `verify.md`, `task-review.md`, fix/review reports, Architecture landing rows.
- Coordinator-side evidence: `manifest.json`, `dispatch.json`,
  `approval-merge.json`, `verdict-<candidateSha>.md`, `waivers.json`.
- Prose/check changes: current file content plus Git history
  (`git log -p -- <path>`, `git show <commit> -- <path>`) for removed prose
  and replacement checks or pointers.
- Waivers: `waivers.json` records (`checkId`, `reason`, candidate SHA) and E2E
  `waived` / `blocked_*` statuses are recorded outcomes. Reuse them without
  re-running the waived check. When prose, check, command, candidate, or input
  state changes, re-check applicability from the record and state whether the
  waiver still applies or needs new user authorization; never inherit a stale
  waiver silently. Waiver audit is read-only: summarize recorded waivers and
  evidence pointers, never rewrite `waivers.json` or approvals.

Reuse recorded commands, results, and pointers; do not re-run project checks,
E2E items, or verify stages already recorded as passed or terminal. If a
pointer is missing, stale, or its inputs changed (candidate SHA, resolved
command, execution directory or config, worktree state), report the gap and
next step instead of silently re-running or assuming PASS.

## Prose superseded by checks

When a rule moves from prose into a check or pointer, the cleanup record lists:
removed location, replacement check command/path or pointer target, evidence
(command output, test result, or commit), and the searches that show no
duplicate active re-check instruction remains. Keep still-valid core
constraints, safety boundaries, and structural checks; a check does not replace
manual judgment that cannot be mechanized. Read the resulting reading path to
confirm the replacement covers the old rule.

## Repeated failures

Closeout and cleanup records and final reports state one of three observable
paths:

- First occurrence: record the failure signature (normalized command/exit and
  key failure line), evidence (log/artifact path, commit, date), and scope.
- Second occurrence: compare the recorded signature and current evidence. A
  reviewer must be able to decide "same class" from those recorded facts;
  scripts may list records or fields but never infer semantic sameness. If the
  same class, record the comparison basis and either land on a runnable
  check ticket/check (a test, guard, script, or check ticket with path/command
  and validation) or record why it remains unchanged (for example a one-off
  external failure or judgment that cannot be mechanized), with the second
  occurrence evidence. A different class starts a new first occurrence.
- No repeat failure: record `none recorded` or that no recorded signature
  matched; create no check ticket.

Finish and clear reuse recorded failure evidence; they do not re-run the
failing check or re-judge product truth. An unresolved failure stays an
explicit blocker or next step.

Record entries in the existing work record or final report with these fields:
`signature`, `occurrence` (`1`, `2`, or `no-repeat`), `evidence`,
`same_class_basis` (for occurrence 2), `disposition` (`recorded`,
`check-ticket:<path>`, `check:<path or command>`, or `unchanged:<reason>`), and
`validation` (how the check ticket/check proves recurrence or why unchanged).
For mechanical summaries, keep the same entries in
`.rope/issues/<slug>/repeated-failures.json` (an array or `{ failures: [] }`).
## Manual judgment scope

Read-only checks report facts, fields, evidence pointers, and diagnostics only. Manual
judgment owns:

- deciding whether a recorded second failure is the same class as an earlier
  signature;
- whether a waiver still applies after prose, check, command, candidate, or
  input changes, and requesting new user authorization when it does not;
- whether a replacement check covers removed prose and no duplicate active
  re-check instruction remains;
- whether any cleanup candidate or rule removal is approved.

## Cleanup preview (read-only)

Before cleanup or archiving decisions, use read-only Git commands such as
`git worktree list --porcelain` and `git branch -vv` to list branches and
worktrees with clean/dirty and upstream state. Missing or unresolvable upstream
is never a cleanup candidate, and unknown entries need resolution first. Never
delete, prune, or mutate refs or worktrees during closeout or finish; actual
removal needs separate explicit user approval. Do not add deletion automation,
background observers, or polling loops.
