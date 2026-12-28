# Closeout and Pruning

Shared rules for `rope-finish` and `rope-clear`. Keep flow-specific steps in
each skill and link here instead of repeating lookup, failure, and cleanup
rules.

## Reuse recorded evidence

Look up existing records before running or requesting a check again:

- Issue and review records: `prd.md`, `tasks.md`, `map.md`, `e2e.md`,
  `verify.md`, `task-review.md`, fix/review reports, Architecture landing rows.
- Coordinator-side evidence: `manifest.json`, `dispatch.json`,
  `approval-<action>.json` or `approval.json`, `verdict-<candidateSha>.md`,
  `waivers.json`, `check-cache.json`.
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

Use the read-only inventory `closeout` summary instead of retyping artifact
facts in prose:

```text
node skills/rope-go/scripts/inventory.mjs --repo <path> --issue <slug> [--candidate-sha <sha>] --json
```

It lists existing issue artifact pointers (`manifest.json`, `prd.md`,
`tasks.md`, `e2e.md`, reports, dispatch/approval records, `waivers.json`,
`check-cache.json`, `verdict-<sha>.md`) with applicability facts for the given
candidate SHA, plus `repeated-failures.json` records when present. Verdict facts
report the parsed conclusion (`VERDICT: PASS`/`FAIL` or a controlled standalone
pass/fail conclusion such as `验收通过`, ignoring quoted, code, example, or
conflicting lines), header metadata, candidate matching, and whether a headerless
report is bound by `dispatch.json` `verdictSha256`. Missing, conflicting, or
digest-mismatched binding facts stay in `diagnostics` and `nextStep`;
delivery-gate remains the delivery authority. Missing or invalid inputs never
block delivery authorization or closeout, and the summary never mutates files,
waivers, approvals, refs, or worktrees.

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
The inventory summary lists fields and flags a second occurrence that has no
same-class basis, validation, or runnable check/unchanged reason; it does not
compare signatures, decide sameness, run checks, or create tickets.

## Manual judgment scope

Scripts report facts, fields, evidence pointers, and diagnostics only. Manual
judgment owns:

- deciding whether a recorded second failure is the same class as an earlier
  signature;
- whether a waiver still applies after prose, check, command, candidate, or
  input changes, and requesting new user authorization when it does not;
- whether a replacement check covers removed prose and no duplicate active
  re-check instruction remains;
- whether any cleanup candidate or rule removal is approved.

## Cleanup preview (read-only)

Before cleanup or archiving decisions, run from the repository root:

```text
node skills/rope-go/scripts/inventory.mjs --repo <path> --json
node skills/rope-go/scripts/inventory.mjs --repo <path> --issue <slug> [--candidate-sha <sha>] --json
```

The first command previews branches and worktrees; the second adds the
read-only `closeout` summary for reusable evidence, waiver applicability, and
repeated-failure fields. Resolve the same script from the loaded `rope-go`
skill directory when the repository does not contain `skills/`. It lists
branches and worktrees with clean/dirty, merged/unique/diverged,
candidate/keep/unknown status and a cleanup preview. It never deletes,
prunes, or mutates refs or worktrees, so finish and clear only record the
preview; actual removal needs separate explicit user approval.
Missing or unresolvable upstream is never a cleanup candidate, and unknown
entries need
resolution first. If the command reports an invalid path, non-git repository,
indeterminate state, or Git failure, preserve its raw diagnostics and
`nextStep` in the report, continue the normal flow, and state the next action.
Do not add deletion automation, background observers, or polling loops.
