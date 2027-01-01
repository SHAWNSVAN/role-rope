# Rope Go Execution Rules

## Parent / Leaf Contract

The go session is the **Parent Orchestrator** — a function in this session,
not an extra role-kit Orchestrator seat. With the role kit installed,
Coordinator dispatches directly by default; add an Orchestrator seat only for
continuous dependency decisions, rework recovery, repeated checkpoints, or
isolating large intermediate context. Role-kit seat workspaces follow the
[shared read-only dispatch rules](../../rope-init/references/role-kit-config.md#shared-read-only-dispatch);
the generic worktree/shared modes below stay unchanged. Leaf workers:

| Role | Worker | Job |
| --- | --- | --- |
| implementer | implementer leaf | TDD, implement one slice unit, commit, return summary + paths |
| reviewer | reviewer leaf | End-of-issue behavior acceptance: code-only Matrix walk over the assembled diff + high-risk boundaries; verdict owner |
| scanner | explore leaf + Standards brief | End-of-issue Standards fast-scan: lint/typecheck gate, conventions, smell baseline; never runs the product |
| explore | explore leaf | Investigation and baseline/integration checks per the brief; no product/test edits |

Rules:

- Parent spawns leaves with **self-contained briefs**; leaves return
  **summary + artifact paths/status** only.
- **No nested spawn.** Parent owns all dispatch.
- Investigation and validation follow the shared
  [handoff contract](role-schema.md#exploration-and-validation-handoff).
  A new symptom can be dispatched before its cause is known; the parent
  decides repair scope from findings instead of doing the full diagnosis.
- **Parent writes no product/test code:** during go and E2E,
  every code change rides an implementer brief — including "small" fixes
  mid-E2E. Parent self-editing is a contract violation; the correction
  path is always rewrite brief + re-dispatch. A dispatch that failed or
  returned empty is handled as a dispatch problem (re-brief), never by
  the parent taking over the leaf's job.
- Correction = rewrite brief + re-spawn implementer. Record the first
  failure signature and evidence in the issue record; a same-class repeat
  (reviewable from recorded signatures/evidence rather than a script guess)
  from a fresh leaf → Human Escalation Stop, with a runnable check ticket/check
  (test, guard, script, or ticket with path/command) or a recorded reason it
  remains unchanged per
  [closeout and pruning](../../rope-clear/references/closeout-and-pruning.md#repeated-failures).
  Design/contract defect → immediate stop. A fix round never pauses dispatch
  of other ready slices.
- **Concurrency default**: every ready slice gets a background leaf; a
  single parallel pair still runs in parallel; any serialization needs a
  recorded reason in `tasks.md`.

## Task-document publication review

Applies to issue packages before their first dispatch/publication (`rope-quick`
single-session tasks have no leaf publication and are out of scope). Before
publication the dispatching parent must have an independent read-only reviewer
check the task documents being sent; reuse the reviewer leaf or a generic
read-only worker with explicit instructions — no new role or script.

- **Merged package readiness:** the same reviewer check covers the
  [package readiness gate](../../rope-shape/references/architecture-continuity.md#package-readiness-gate)
  fields (Decision records, Constraint Bundle path, Constraint ID mappings,
  global invariants, Required-evidence IDs, affected guards/exception deltas).
  Shape passes that gate on handoff; rope-go does not run a second full gate
  before dispatch, and per-slice brief completeness still applies.

- **Main-delivery manifest freeze:** for tasks planned to deliver through
  main, the dispatching party writes and freezes `manifest.json` (criteria
  paths plus Git blobs, acceptance, budget) before the first dispatch. The
  frozen manifest must exist when the review runs; record its sha256 in the
  review. A missing manifest is must-fix and blocks publication. `dry-run` may
  check config and manifest shape, but it does not run tests or judge actual
  changes.
- **Reviewed set:** `prd.md`, `tasks.md`, `e2e.md`, `map.md` if present, plus
  the commands/paths in the dispatch brief. Focus on what will actually be
  sent: every shell/test/validation command, referenced script/file/function/
  package script/CLI flag/cwd/config key, and acceptance/E2E step. Verify
  existence and current spelling against the repo or an explicitly earlier
  slice; check command syntax, cwd/interpreter, non-destructive scope, and
  expected outcomes; flag stale/renamed paths, placeholders, and impossible
  steps. Declared acceptance commands and their working directories must be
  usable at the baseline commit; a command that depends on a future slice must
  name that slice/source and the verification checkpoint where it becomes
  runnable. An unavailable command without an explicit verification plan is
  must-fix and blocks publication. Read-only probes (file checks, `--help`,
  no-mutation dry-runs) are allowed; do not edit, build, run product E2E, or
  mutate state. Mark unverifiable items explicitly. Do not re-run shape/grill
  design review or code/architecture review.
- **Protected paths:** compare every path this plan will write (from the task
  docs and dispatch brief) against `.rope/config.json`,
  `.rope/issues/<slug>/manifest.json`, and the paths listed in config
  `checkScripts`. Any planned hit must be recorded in advance with the path,
  reason, and handling plan; a missing plan is must-fix. Protected paths are
  never auto-exempted and their review is not a delivery authorization; final
  G4 and all delivery gates stay unchanged.
- **Verdicts and findings:** `approve`, `changes_requested`, or `blocked`;
  list must-fix findings (document path/quote + evidence + minimal correction)
  separately from nits. Record the conclusion line `errors: N | completed: M/T`
  with denominator T defined in Return Gate reconciliation; zero errors alone
  is not sufficient. Any must-fix blocks publication/dispatch; the author
  fixes the task docs (scope changes return to shape) and the reviewer
  re-checks only the changed parts. The first round that fails to shrink the
  must-fix set is Human Escalation Stop.
- **Record and incremental reuse:** write `<issue>/task-review.md` with date,
  reviewer identity/seat/worker type, verdict, reviewed commit, the frozen
  manifest sha256, and `git hash-object` (or equivalent content hashes) of each
  reviewed task document; record findings and fix/re-review rounds. If the
  published task doc hashes and frozen manifest hash are unchanged since the
  last `approve`, reuse that approval without re-review. If a task document,
  its commands/paths/acceptance steps, or the manifest changes, re-review only
  the changed documents/diffs before the next dispatch and append the delta
  verdict/hashes.

## Modes

- **Worktree mode** — host can isolate a spawn in a git worktree (pi
  subagents: `isolation: "worktree"`; Claude Code: agent `--worktree`; a
  hand-made worktree works too). Slice-ready: ready = seam-required blockers **merged**;
  dispatch into a fresh worktree from the latest merged HEAD. Same-wave
  slices must have disjoint owned files in every mode; overlap is a
  `file-overlap` edge and serial wave. Worktree isolation removes index
  contention, not merge-conflict cost.
- **Shared mode** — waves; same-wave slices also require disjoint owned
  files; parallel leaves must not commit simultaneously (index contention):
  the parent collects commits serially in landing order, or leaves stop at
  green + diff and the parent commits.

## Merge queue (worktree mode)

The parent runs this queue for landing slice branches inside the campaign
candidate. Campaign-level merge into main is Coordinator's `delivery-gate` call
below, not a per-segment merge; the parent never merges into main. Landed
branches merge **serially, one at a time**, in landing order, and the parent
never merges while a leaf is running that could touch the same paths.

1. Merge one branch; conflict → re-dispatch **one** implementer leaf with
   both branch names and conflicting paths, resolving **on the unmerged
   branch** (merge/rebase the landed sibling — the unmerged slice's brief
   and commits carry its intent); its fix rejoins the queue.
   **Land in completion order** (branches ready to merge first land first),
   not slice number or dispatch order; waiting for slice order lengthens the
   queue and increases rebase/re-verify churn. When tasks.md records
   methodology-order preferences, use them as tie-breakers when convenient —
   they never gate dispatch or override completed readiness.
2. After each merge: update `map.md` from leaf summaries, re-check the
   ready set, dispatch newly-ready slices.
3. No per-merge test ritual — leaves ran TDD; downstream worktrees
   exercise upstream changes. Assembled behavior is accepted at the
   end-of-issue review. Long-lived/whole-line integration branches use the
   separate [candidate-merge gate](architecture-gates.md#whole-line--integration-merge),
   not this ordinary slice path. **Flake discipline:** a failure under
   parallel load → rerun only the failing tests to classify the flake; a
   full clean rerun needs a recorded reason.

## Read-only inventory

Use `rope-go/scripts/inventory.mjs --repo <path> [--json]` for a read-only
branch/worktree inventory and cleanup preview; Git structured facts suffice,
so Orca is not queried. Add `--issue <slug>` (optionally with
`--candidate-sha <sha>`) for the same read-only `closeout` summary of existing
issue evidence pointers, historical `waivers.json`/`check-cache.json` cleanup
facts, verdict metadata, and `repeated-failures.json` records; it lists fields and
flags missing runnable-check/unchanged reasons without inferring semantic
sameness. Output separates clean/dirty, merged/unique/diverged
commits, cleanup candidates, kept entries, and unknown state; a missing or
unresolvable upstream is never a cleanup candidate. It prints a preview only
and never deletes or mutates refs, worktrees, historical waiver/cache files, or approvals. `--json` emits one deterministic
record (`schemaVersion`, `worktrees`, `branches`, `cleanupPreview`, `closeout`,
`diagnostics`, `nextStep`) for scripts to store; exit code 2 means an argument
error. Invalid paths, non-git repositories, indeterminate state, or Git failures
preserve raw diagnostics and `nextStep`, continue the normal flow, and state the
next action; invalid closeout inputs stay in diagnostics and never block
delivery authorization or closeout. Unknown entries need resolution before any separate, explicitly
approved cleanup; finish and clear use the same preview per
[closeout and pruning](../../rope-clear/references/closeout-and-pruning.md#cleanup-preview-read-only).

## Delivery gate (coordinator side)

Coordinator runs `rope-go/scripts/delivery-gate.mjs` once per action before
main-branch delivery, not per segment; feature-branch operations do not use this gate.
Config and approval evidence contract: [role-kit config reference](../../rope-init/references/role-kit-config.md). `push` and
`publish` require explicit user consent approval evidence with `action`, `sha`,
`approvedBy`, `quote`, `approvedAt`, `targetBranch` (publish adds
`version`/`tag`); missing/invalid/expired/mismatched evidence fails named
without action. Local `merge` accepts no approval/issue/config/evidence flags
and consumes only the exact full commit SHA passed from upstream independent
acceptance for the explicit target worktree and target branch. One approved
push/publish action may be inherited by exactly one direct documentation
follow-up commit via `inheritsFrom`; the new HEAD SHA is revalidated for push
and publish, and the consumed override plus human semantic-review obligation
are recorded once for push/publish (see role-kit config reference Approval
Inheritance).

**External child repositories:** the same-repo default keeps
`<repo>/.rope/config.json` and `<repo>/.rope/issues/<slug>/`. External mode
requires explicit target repo plus paired `--config <file>` and
`--evidence-root <root>` on every command that reads or writes delivery
evidence (`dry-run`, `preflight`, `prepare`, `push`, `publish`, `record-receipt`,
`release-intent`). Local `merge` is not an external-mode command: it accepts
only `--repo`/`--coordinator`, `--target-branch`, and `--candidate-sha` and
needs no config or evidence. Evidence lives only under
`<root>/.rope/issues/<slug>/`; never inherit a parent/coordinator config and
never create `<target>/.rope`. Git/ref/check/push/publish always run against
the target repo; `dispatch.verifyReceiptCommand` runs from the evidence root.
`prepare` writes `repo-binding.json` (`schema:1`, canonical realpath of
`git rev-parse --git-common-dir` as `repoCommonDir`, sha256 of actual read
config bytes as `configSha256`); evidence-reading/writing delivery commands and
push/publish action intents verify it. Same-repo worktrees share a binding; repo
move/reclone, config byte changes, swapped config/evidence, and same
SHA/slug in another repo fail `BINDING` without side effects. Re-binding
requires archiving old evidence, fresh independent acceptance, and fresh
`prepare`; trust is limited to the local trusted Coordinator and host
interface. Use the release brief's external flags (`--tool`, `--repo`,
`--config`, `--evidence-root`) to write the canonical Verifier verdict path
directly; full executable entries and recovery steps are in the role-kit
config reference.

**Summary-only consumption and migration from removed `merge --check-only`:**
invoke each delivery command once per action and read only its printed
PASS/FAIL/FAIL summary, HINT repair guidance, and exit status. `merge
--check-only` was removed with the local merge gate: use `preflight` (or
`dry-run` for config/manifest shape without git) for previews, `prepare` for
acceptance/evidence binding, and `merge --repo <target-worktree>
--target-branch <branch> --candidate-sha <full-sha>` for local landing. Do not
read the gate source, recompute manifest/approval hashes, or duplicate
dirty-tree/diff checks by hand in the normal flow; open the evidence files only
when writing them or when a named FAIL needs judgment. Local `merge` is one
operator command with at most five underlying `git` subcommands: pre-status
(branch, staged/unstaged/untracked), exact commit verify, fast-forward ancestry,
`merge --ff-only --no-overwrite-ignore`, and final status ref/dirty check. It
rejects mutable refs, branch/tag names, abbreviated or non-commit SHAs, wrong
branch, dirty paths, divergence/already-ahead, and final-HEAD race with named
`FAIL`/`HINT` output while preserving user files, refs, and index. Do not wait
for long-running review or verification by polling the same command with short
waits from the Coordinator session; collect one result through the host-injected
native orchestration protocol or an Orchestrator, and report `blocked` when no
usable host protocol is available instead of inventing identifiers or signals.

**Verify-on-deck scheduling:** serialize final verification with landing.
Start a candidate's final verification only when it is next in the
ready-to-merge queue and merge authorization is in hand; rebase it onto the
current target HEAD first, verify that exact SHA once, and merge immediately on
PASS before starting final verification for another candidate. Do not pre-verify
candidates waiting behind the queue — target movement during the wait makes
them non-fast-forwardable and acceptance is exact-SHA bound, so rebase and
independently re-verify that SHA. Keep one ready queue ordered by completion,
and record queue wait, rebase, and re-verify counts in the issue record while
partial verdict reuse remains unadopted.

- `dry-run --repo <path>` validates `.rope/config.json` (and the issue
  manifest when present) without git or checks. Failure means malformed
  config/manifest, not branch behavior.
- `preflight --coordinator <path> --issue <slug>` validates config and the
  coordinator-side issue manifest without running checks or authorizing
  delivery, prints `PASS PROTECTED` paths (`.rope/config.json`, the issue
  `manifest.json`, config `checkScripts`), freezes `PASS MANIFEST <slug>:
  coordinator-side sha256=<hex>`, and rejects a protected manifest tracked in
  coordinator HEAD/index or committed on the target main branch. Unrelated
  historical branches are never scanned, so deleting the tracked manifest from
  the target while keeping an evidence copy and re-verifying needs no old-ref
  deletion.
- `prepare --coordinator <path> --issue <slug> --candidate-sha <sha>
  --evidence <json>` resolves the candidate commit, validates the frozen
  manifest criteria blobs, evidence including `verifierReceipt`, the
  host-verified completed/succeeded verifier dispatch and configured verifier
  seat, and optional explicit authorization. After those validations pass and
  before writing anything, prepare executes configured `config.check` in a
  temporary detached candidate worktree at the exact candidate SHA (removed in
  cleanup, never the coordinator main checkout), and records `projectCheck` in
  `dispatch.json`; non-zero exit, signal, or launch failure fails `FAIL CHECK`
  and writes no evidence; empty `config.check` records
  `result:"not-configured"` with null exitCode/signal (old skip semantics, no
  check PASS). It writes existing-format dispatch and per-action approval
  evidence without delivering. The Verifier
  writes the canonical verdict and settles with the host first; prepare runs
  afterward. Running, failed, stopped, unknown, and `ok:false` host records
  never pass; missing `verifierReceipt` fields fail by full path
  (`evidence.verifierReceipt.<field>`), and a missing or failing
  `dispatch.verifyReceiptCommand` fails closed as `VERIFIER_RECEIPT`/`H1`
  rather than trusting caller-filled receipt JSON. Any protected
  `.rope/issues/*/manifest.json` committed in coordinator HEAD/index, target
  branch, or candidate tree blocks prepare with a named `MANIFEST` failure. The independent Verifier owns direct creation of the canonical
  acceptance evidence file `.rope/issues/<slug>/verdict-<candidateSha>.md`; the
  path is candidate-bound. Local `merge` does not read it. Historical evidence may continue only when the same
  existing report bytes can be rebound through prepare to the authoritative
  host receipt; an old conclusion or legacy dispatch without `verifierReceipt`
  is never promoted to new acceptance. `prepare` rejects `evidence.verdictFile` when present,
  never accepts coordinator-supplied report paths, never creates, copies,
  wraps, or rewrites the verdict file, and never synthesizes metadata headers.
  It requires the canonical handoff to already exist, validates its conclusion
  and any present metadata against candidate SHA, manifest hash, and verifier
  handle (explicit conflicts fail), and preserves raw bytes verbatim.
  `dispatch.json` records `verdictSha256` computed only from the existing
  canonical file bytes and `projectCheck` bound to that candidate SHA, current
  config byte SHA-256, configured `check` command, verdict digest, and result/
  exit/signal (evidence cannot supply check results; reserved fields fail
  `EVIDENCE`). G1 in push/publish requires that record, rejects missing/stale/
  failed/copied checks, and does not execute `config.check` again. Inputs and existing output targets are validated before
  any write: identical bytes are idempotent, while differing existing
  `dispatch.json` or approval targets reject with no writes and never overwrite
  a changed canonical verdict, except a valid single documentation-follow-up
  rebind that archives `dispatch-<oldSha>.json`, binds the new candidate
  dispatch, and writes `approval-<action>-<newSha>.json` with `inheritsFrom`
  while preserving the prior approval and requiring a fresh verdict. Read-only dispatch where the Verifier cannot
  write the coordinator-side handoff path cannot produce machine-bound
  acceptance evidence; Coordinator reports `blocked` instead of saving on the
  Verifier's behalf or supplying a report file. Input/output contract and a
  compact example are in the role-kit config reference.
- `merge --repo <target-worktree> --target-branch <branch> --candidate-sha
  <full-sha>` (or `--coordinator` for the target worktree) is the only normal
  local merge path and consumes the exact full 40/64-hex commit SHA passed from
  upstream independent acceptance (prepare's configured-check acceptance and
  projectCheck binding are part of that upstream acceptance). Reject branch/tag names, abbreviated SHAs,
  and non-commit/tag/tree/blob/missing objects with `FAIL CANDIDATE`; reject
  wrong branch/detached HEAD with `FAIL BRANCH`; reject staged, unstaged, and
  non-ignored untracked paths with `FAIL WORKTREE` listing readable paths and
  never clearing, stashing, or overwriting them; git-ignored files are allowed
  and never overwritten; reject divergent/already-ahead target with
  `FAIL FAST-FORWARD`; run `git merge --ff-only --no-overwrite-ignore
  <candidate>` and report `FAIL MERGE` without moving refs on failure; then
  recheck final branch/cleanliness and exact HEAD (fail `FAIL HEAD`/`FAIL
  BRANCH`/`FAIL WORKTREE` on race) before printing `MERGED <branch> <old> ->
  <candidate>` and exiting 0. Already at the candidate SHA is idempotent
  success. It accepts no `--issue`, `--approval`, `--candidate <path>`,
  `--waive`/`--reason`, `--check-only`, `--config`, or `--evidence-root`; it
  loads no config, reads no manifest/verdict/approval/evidence, runs no
  project check, has no check cache or waivers, and writes no intent, receipt,
  resolution, or override ledger. At most five underlying git subcommands run
  per invocation (five on success: status, rev-parse, merge-base, merge,
  status). Errors name the target worktree and never follow caller cwd.
  Legacy pending merge intents from earlier gate versions remain recoverable
  through `record-receipt`/`release-intent`; `push` and `publish` keep their
  existing manifest, eligible/untracked allowances, approval, acceptance, and
  recovery gates. Any `.rope/issues/*/manifest.json` committed in coordinator
  HEAD/index or target main branch or candidate tree blocks
  `prepare`/`push`/`publish` with a named `MANIFEST` failure, while unrelated
  historical branches do not participate.
- `push` requires current branch = main branch, clean worktree (only local
  `.rope/` content and untracked `AGENTS.override.md` are allowed untracked),
  no protected manifest committed in HEAD/index or target branch, HEAD =
  approval `sha`, `action:"push"`/matching branch, and fresh independent
  acceptance for HEAD SHA via the shared G1/G2/G3/G4/H1/BINDING evaluation
  (canonical `verdict-<HEAD>.md` PASS, dispatch/evidence, host receipt and
  verifier seat/handle, frozen manifest, repo/config/evidence binding,
  candidate identity, and matching `projectCheck` bound to exact candidate/
  config bytes/command/verdict digest with passed or empty-skip result), then
  runs `git push <delivery.remote|origin> <mainBranch>` without re-running
  `config.check`. Branch, clean-tree, HEAD, approval, and acceptance failures
  aggregate as named `FAIL`/`HINT` lines before any intent, override
  consumption, or push. `publish` requires the same branch/clean/manifest/SHA/
  action/acceptance checks (including the matching `projectCheck` record),
  approval `version`/`tag` matching `delivery.versionCommand` output and a tag
  at HEAD (`tagPrefix` default `v`), non-empty `delivery.publishCommand`, and a
  configured config `check` passing live as before; static failures aggregate
  before any configured command runs, and version/tag/check failures aggregate
  before the publish command. An empty check reports `SKIP CHECK:
  未配置项目检查` and continues without a check PASS, then runs the publish
  command in the main checkout.
- `push` and `publish` persist an immutable exclusive intent
  (`intent-<action>-<sha>.json`, retry after proven release uses
  `-attempt-<n>.json`) before any external side effect, recording accurate old
  ref/branch, remote, or publish version/tag facts. After real completion they
  write `receipt-<action>-<sha>.json` with actual action/SHA/target/time and a
  separate `resolution-<intent-suffix>.json`; the original intent bytes stay
  unchanged. Local exact-SHA `merge` writes none of these files. Any crash,
  exit, receipt write failure, restart, concurrency, or unknown result leaves
  the push/publish intent unresolved and blocks automatic retry, clearing, or
  duplicate execution. Legacy pending/receipt merge records remain recoverable
  with the same rules. Manual recovery is only
  `record-receipt --file <issueDir>/receipt-<action>-<sha>.json --payload-file
  <json>` (register the real result; identical repeat is idempotent, conflicts
  or altered payloads reject) or `release-intent --coordinator <path> --issue
  <slug> --intent <intent-...json> --evidence-file <json>` (structured human
  proof of no external effect; local ref/remote conflicts reject). Legacy
  `merge` release requires target ref still at intent old ref; `push` release
  rejects when the remote branch already equals intent SHA; accepted decisions
  keep original intent status for audit. Evidence schemas and exact rejection
  rules are in the role-kit config reference Action Intent and Recovery.
- `manifest.json`, `dispatch.json`, `approval.json`, and
  `verdict-<candidateSha>.md` live on the coordinator side under
  `.rope/issues/<slug>/`, never in the candidate branch. Coordinator writes
  dispatch and approval; the independent Verifier directly writes the
  canonical handoff verdict file, and `prepare` only reads and binds its
  existing bytes, never writing or wrapping it. Coordinator/prepare never
  supplies, copies, or rewrites verifier evidence. The script checks handle
  consistency and distinct seats, never captures session handles or claims
  authorship authentication or prevention of deliberate bypass.
- `dispatch.json` records `issue`, `candidateSha` (the accepted candidate SHA for prepare/push/publish),
  `manifestSha256` (sha256 of the coordinator-side `manifest.json`),
  `handles.{executor,orchestrator,verifier}`, `verifierReceipt`
  (`dispatchId`, `taskId`, `handle`, optional host/agent/model/effort), plus
  `model`, `seats`, `segment`, `verdictSha256` (sha256 of the existing
  canonical verdict bytes), and `projectCheck` (`schema:1`, `candidateSha`,
  `configSha256`, `command`, `verdictSha256`, `result`, `exitCode`, `signal`).
  `projectCheck` is written only by prepare after actually running configured
  `config.check`; G1 on push/publish rejects missing, failed, or mismatched
  records (stale config bytes, wrong candidate/command/verdict digest, or
  non-null signal/exit on pass), while empty `config.check` accepts only
  `result:"not-configured"` with null exit/signal. The gate reads
  `manifestSha256` as its manifest-hash anchor, requires
  `handles.verifier` to differ from the executor and orchestrator handles, and
  requires `handles.verifier === verifierReceipt.handle`.
- `verdict-<candidateSha>.md` is named after the candidate SHA. When acceptance
  evidence is required, the independent Verifier writes this canonical
  handoff report directly with its raw report bytes; `prepare` never creates
  it or synthesizes metadata headers, and Coordinator never creates, copies,
  wraps, or rewrites it. Historical headed files may still open with
  `Candidate-SHA:`, `Manifest-SHA256:`, and `Verifier-Handle:` lines, followed
  by the verifier's raw output verbatim, and remain readable. The report must
  contain one unambiguous explicit conclusion line in controlled grammar:
  `VERDICT: PASS` or `VERDICT: FAIL` (case, whitespace, full-width colon,
  markdown emphasis, or optional heading variations allowed; optional `--`
  reason), standalone `PASS` or `FAIL`, or standalone `验收通过`, `验收失败`,
  `验收不通过`, or `验收未通过`; extra heading/title or blank lines before it
  are tolerated with a `FORMAT (advisory)` notice, while empty reports,
  ambiguous body prose, quoted or example text, transcriptions,
  fenced/quoted/bulleted/indented blocks, inline body references, and
  duplicated or conflicting conclusions fail G1. G1 parses the same conclusion
  grammar after any metadata header so body references are not conclusions,
  and a recorded FAIL verdict never passes. A headerless verdict passes H1
  only when `dispatch.json` records a `verdictSha256` digest matching its bytes
  and dispatch candidate, manifest, and handle facts are valid; legacy headed
  evidence without a digest remains readable through matching header lines.
  H1 and prepare also require a host-verified `verifierReceipt` whose dispatch
  lookup shows `ok:true`, completed dispatch, succeeded worker/projection,
  matching dispatch/task/handle, and a configured verifier seat; otherwise
  they fail named instead of promoting an old conclusion.
  The gate compares the verdict's `Candidate-SHA`, `Manifest-SHA256`, and
  `Verifier-Handle` header lines against the candidate and dispatch anchor;
  conflicting present metadata lines, headerless reports without a digest,
  replaced reports, old-candidate evidence, and handle conflicts fail H1. Body
  text is never metadata and a verdict-reported hash is never trusted as
  authority. Provenance limitation: these files are coordinator-side local
  files; the gate verifies canonical handoff location, candidate/manifest/
  handle facts, host dispatch completion/seat lookup, and digest integrity,
  including prepare-recorded `projectCheck` bindings; it cannot
  cryptographically authenticate file authors or prevent a deliberate
  Coordinator from writing coordinator-side files, and it claims no host
  attestation. Stronger machine proof
  requires a separately approved host-attestation or signed-artifact contract.
  Cosmetic report-format issues that leave facts, real approval, and
  independent acceptance intact print `FORMAT (advisory)` and do not
  independently block; missing or mismatched approval fields, binding
  metadata, or acceptance remain blocking failures.
### Approval inheritance and action recovery details

Approval inheritance requires same action, same target object (branch;
publish version/tag; remote when recorded), identical consent fields, a direct
single-parent follow-up commit (exactly one commit, non-empty diff), all changed
paths allowed by `delivery.docPaths`, and no protected path
(`.rope/config.json`, any `.rope/issues/*/manifest.json`, `checkScripts`).
Same-SHA, two-commit, empty-diff, non-doc, unlisted, protected, cross-action,
cross-target, altered-consent, multi-hop, and second/reused inheritance all
fail named `FAIL APPROVAL` before side effects. The prior approval and prior
candidate binding remain unchanged (prepare archives
`dispatch-<oldSha>.json`); `approval-override-<action>-<parentSha>.json` is
created exclusively once with `originalApproval`, hashes, old/new SHAs,
target, `usedAt`, and the human semantic-review obligation. The documentation
commit must directly record/correspond to the action's actual result; the gate
verifies structure and one-use consumption, not prose meaning.

Approval inheritance and one-use override consumption apply to push/publish;
local merge accepts no approval and consumes no override (prepare may still
record a merge authorization for audit). Action evidence files under
`.rope/issues/<slug>/`: `intent-<action>-<sha>.json`
(immutable `state:"pending"` with target facts), `receipt-<action>-<sha>.json`
(actual completion facts and `completedAt`), and
`resolution-<intent-suffix>.json` (`completed` or `released`). Push/publish
write these; local merge writes none. Legacy merge receipts record `sha`,
`candidateSha`, `previousSha`, `targetBranch`, `completedAt`;
push records `sha`, `remote`, `targetBranch`, `completedAt`; publish records
`sha`, `targetBranch`, `version`, `tag`, `completedAt`. Intent records those
same target facts at start time. `FAIL RECEIPT` after an executed push/publish action prints
the exact `RECOVERY RECEIPT: <json>` line and no success line; retrying is
blocked. `record-receipt` validates payload action/SHA/target/`completedAt`
(not before intent creation), writes receipt plus manual resolution, never
rewrites intent, is idempotent for identical results, and rejects conflicting
or already-released/completed states. `release-intent` requires
`verifiedBy`/ISO `verifiedAt`/`reason`/`evidence` and matching optional
target fields; it rejects applied merge refs, applied remote push refs, and
differing existing resolutions; it writes `released` without clearing intent
and allows `-attempt-2` later.

## Worktree setup (repo contract, in `routes.md`)

```md
- Worktree setup: `./scripts/worktree-setup.sh`   # or: host-managed | npm ci | uv sync | …
```

- **Declared command** — **check-first and idempotent**: the script begins
  with a cheap testability check (e.g. `test -d node_modules`) and exits
  fast when the worktree is already testable. Prefer cheap strategies over
  reinstalling: read-only symlinks from the main checkout
  (`node_modules`, venvs, `.env*` — the quick-path convention), shared
  package caches (pnpm store). It goes into every worktree leaf's brief as
  **step 0, unconditional** — a precondition, not a repair the leaf decides
  to run after a green failure:
  ```md
  Worktree setup (run first; check-first script, fast no-op when already
  testable): <command>. Environment failure after setup → report blocker;
  never spend fix rounds on environment setup.
  ```
  Running a declared command is mechanics; recognizing an environment
  failure inside test output is judgement — the brief must not depend on
  the latter. A worktree leaf returns one setup line (`setup: ran <cmd>` |
  `setup: no-op (already testable)`); the Return Gate bounces a code-bearing
  slice whose return is missing it.
- **`host-managed`** — a host hook prepares worktrees. State its **scope**:
  hooks firing only for host-created worktrees do not cover rope-spawned
  isolation worktrees — declare the script invoked manually instead
  (usually `bash <host-setup.sh> <path>`). Either way the brief still
  carries step 0 (a no-op check when the hook already ran).
- **Undeclared** — leaf tries green first; environment failure is a
  blocker. Parent falls back to shared mode for remaining slices and
  records the reason. Before accepting any "setup friction" reason to fall
  back, check whether the host setup script applies manually — it usually
  can, keeping worktree mode available.

## Test tiers & baseline ladder (repo contract)

`routes.md` declares:

```md
- Test tiers: quick: `<cmd>` (~Ns, measured)   # guards + entrypoint smoke + pure units
               full:  `<cmd>` (~Ns, measured)   # regression net, not an iteration tool
               report: `<full cmd> 2>&1 | tee <log> | grep -E '<failure|tally>'`
                       # one run prints the failure names plus the tally and
                       # saves everything; see One run, below
```

- **Impact selection:** shape's Testing Decisions names affected modules,
  shared consumers, focused commands, and reasons for included/excluded
  suites. Slice tests stay focused; integration checks exercise affected
  seams; final review walks the Matrix/E2E and checks assembled impact.
  Expand to broader suites for shared infrastructure, uncertain impact,
  evidence of cross-module coupling, or an explicit repository requirement.
  A local failure is diagnosed before using it to justify a global rerun.
  - **Contract sweep.** The affected set follows what the change *breaks*,
    not what it *touches*. When a slice retires, reverses, renames, or
    re-keys a contract — prompt text, enum or status value, field or
    parameter name, error string, menu entry, response shape — the
    assertions that pin it usually live in files the slice never opens:
    tests exercise public interfaces and rarely import the symbol being
    deleted, so grepping for that symbol returns near zero. Grep the test
    tree for the contract's own vocabulary instead (the literal string, the
    old value, the removed field). Every hit is migrated in this slice or
    named out of scope with a reason. A hand-picked file list is not a
    sweep.
- **Baseline ladder** (go startup): reuse same-HEAD green evidence (CI or
  recorded run ≤24h) that covers the selected scope and relevant environment;
  otherwise delegate the declared quick tier or affected tests to an existing
  leaf under the handoff contract above. Broader suites
  are an issue-level fallback only with one of the impact reasons above.
  Record the selected scope, command, reason, and reused/run evidence in
  existing Testing Decisions/work records.
- **One run shows the failures.** Every command used as evidence writes its
  full output to a file and prints the failing item names plus the tally in
  that same invocation. Three projections of one command means running it
  once and reading the file three ways — never three runs. Keep the exit
  status intact through the capture: a bare `cmd | tee log | grep …`
  pipeline reports the grep's status and silently turns a red suite green,
  so `set -o pipefail` first. Recover a stack trace by grepping the saved
  file, never by rerunning the command.
- **Validation return:** require the shared handoff's commit/environment,
  command/exit status, counts/failing items and full-log path in the check
  brief. Parent reviews coverage and disposition, not the full log; needed
  failure investigation returns to explore. This applies to baseline and
  assembled checks, not just implementer self-tests.
- **Full is a scope, not a frequency.** Baseline and final review are
  decision points, not two mandatory full-suite executions. Scope-green
  proves only that scope. Backend-only local changes do not automatically
  run frontend suites; changes to a shared API consumed by the UI include
  affected UI tests, expanding further when coupling is broad or unknown.
- **Undeclared is legal**: the ladder skips the rung. When shape finds
  the line missing, shape derives it (explore leaf or in-session scan —
  never a human step, never mid-flight invention at go): guards +
  entrypoint smoke mandatory, pure unit tests optional, fixture-heavy
  integration / benchmark / network tests excluded; time the candidate
  and write it back **only if ≤60s**, with date, criteria, and measured
  time. These criteria live here only — shape references, never
  duplicates.

## Leaf Brief Contract (hard budget)

**Minimal brief** — allowlist + ≤60-line cap (paths and
command blocks excluded). The parent checks the budget before dispatch.

**Content payload (allowed inline):**

1. Issue path + slice id/title
2. **Public behavior:** one user-visible sentence — or, for a component
   slice, the user-story row it serves + its own completion criteria
   (interface signature / tests green)
3. **Behavior Contract:** the 6 fields cut to their thinnest form
4. **Architecture constraints (mandatory, by reference):** Constraint Bundle
   **path** + explicit `Constraint IDs:` + short global invariant list.
   Required source paths/sections go in the operational contract; blank or
   placeholder IDs block dispatch. Justified `none` follows the
   [package readiness gate](../../rope-shape/references/architecture-continuity.md#package-readiness-gate).
5. **Test seam + prior art:** the seam from PRD Testing Decisions + one
   prior-art path

**Operational contract (required, not counted as content):**

- TDD mode: `required` (default for behavior-bearing code) | `waived (<kind>)`
  with a playbook-supported kind + reason;
  when required — red command(s) + what counts as red, green command(s)
  after minimal implementation — focused seam commands by default; a
  full-suite run is issue-level evidence, never a brief
  requirement. Resolve the [TDD playbook](tdd.md) relative to this loaded
  skill reference, verify that the file exists, and pass its **absolute path**
  in Required reading: read before product/test edits. This applies to correction
  briefs and generic fallback workers too. Keep
  task-specific acceptance/seams/commands in the brief; keep policy in the
  playbook. The parent locates the file rather than loading and retransmitting its body.
  An inaccessible path is a blocker to resolve, not permission to skip reading.
- Required reading: effective spec/ADR paths + sections; read before editing,
  then record the ≤3-line Architecture landing (responsibility reused / public seam /
  ownership direction preserved). Return actual source-reading and landing record
  references; unresolved conflicts stop the slice. See [architecture gates](architecture-gates.md).
- Expected return shape: summary, paths changed, delivery branch + commit
  hash (`git rev-parse HEAD`), acceptance text exercised, red evidence (command +
  failure) unless waived, green evidence, constraint IDs checked + landing record +
  disposition conflicts, affected guard/exception delta evidence, falsified/needed
  map lines (worktree mode), blockers with class, setup line (`setup: ran <cmd>` |
  `setup: no-op`) — **plus Return Gate payload:** every Required-evidence item
  mapped to pasted command output or artifact path, keyed by evidence id
- Worktree mode: state delivery steps in brief — commit everything, leave
  `git status --porcelain` empty, then `git branch -f <delivery branch> HEAD`;
  the host's cleanup branch is not a name the merge queue routes on.
- Relevant artifact paths (prd/tasks/e2e, bundle, map, specs, files)
- Map path — orient by it; update falsified lines before commit (shared
  mode) or report them in the summary (worktree mode)
- Worktree mode: the worktree-setup step-0 command when the repo declares
  one (unconditional; check-first script)
- No nested spawn; commit rules; Blocked by / Scope

End-of-issue briefs (two): **scanner** — diff + commit list +
standards-source paths + required architecture block + guard commands/evidence
+ inline global invariants + pasted smell baseline
(below); **reviewer** — diff + commit list + Matrix behavior rows + e2e
path (high-risk reading only; the E2E stage owns running them) + inline
global invariants + required architecture block + exception delta paths
(read applicable bundle/source sections upfront; no map). Axes
and high-risk list live in the reviewer role contract, not the brief. Same
allowlist and line cap.

## Return Gate reconciliation & Defense Budget

On each landing, do one 收稿对账 pass together with report collection:
reconcile mechanically — a table check, not a review:

Report both counts in one fixed line: `errors: N | completed: M/T`, where `N`
is the bounce/error count, `M` the completed items, and `T` the total number of
Required-evidence/acceptance-step items; reporting zero errors alone is not
sufficient. Publication review and end-of-issue review reuse this format and
its denominator T rather than redefining it.

```md
| Evidence item (id) | Required by (matrix row / Constraint ID) | Returned output/path | verdict |
| --- | --- | --- | --- |
| S2-E1 crash-after-rename | B4 | pasted pytest output | ok |
| S2-E2 concurrent get-or-create | B5 | (missing) | bounce |
| S2-A1 source reading + pre-edit landing | D1 | work log path | ok |
```

- Any `bounce` row → re-dispatch leaf with missing item IDs; nothing else reopens.
- Architecture evidence is declared at shape: source sections read, pre-edit landing
  record, applicable IDs checked, affected guards/exception deltas. Missing items bounce;
  conflicts hold the affected landing for resolution. See architecture-gates.
- The gate never re-reads implementations, reruns tests, or issues verdicts — the
  end-of-issue review is the only review gate. Parent never tests to backfill evidence.
- **Defense Budget:** correction briefs contain **zero** new acceptance requirements absent
  from the shaped Behavior Matrix/Constraint Bundle. Architecture obligations are declared
  at shape, not invented in fixes. Mid-execution gaps return to shape as re-cuts or become
  non-blocking notes in tasks.md. Drift across rounds is a Defense Budget violation — re-cut instead.

## Dispatch diagnostics

Run the advisory mechanical check only on trigger — before a retry after a
dispatch failure, when collection/Return Gate evidence does not reconcile, or
when a brief is suspected empty, incomplete, or write-scope conflicting. Do
not run it on routine dispatch or routine collection:

```text
node rope-go/scripts/dispatch-diagnostics.mjs \
  --repo <project-root> --issue <slug-or-package-path> \
  [--brief <path>]... [--map <path>]... [--slice <slice-id>]... \
  [--return <path>]... [--json]
```

- `--repo` is the project root; `--issue` accepts an issue slug under
  `.rope/issues/` or a package path inside the repository.
- `--brief` accepts one or more dispatch brief files. Brief/return paths are
  command paths relative to the current directory or absolute; package/map
  paths resolve against the repository root (bare `map.md` may resolve inside
  the issue directory).
- `--map` adds an expected map path; the issue package requires `prd.md`,
  `tasks.md`, and `e2e.md`, and any brief-declared issue or map path is checked.
- `--slice` limits required-evidence reconciliation to matching slice IDs;
  scope overlap and missing slice fields are still checked across the package.
- `--return` accepts leaf return files with a markdown Return Gate table
  (`id`, returned output/path columns) or `id: output/path` lines. The script
  compares required-evidence IDs mechanically to returned non-empty outputs or
  existing artifact paths; it never decides semantic verdicts or reads intent
  from a verdict column.
- `--json` emits the structured result; text output lists findings and next
  steps.

Findings are mechanical observations only: empty brief, missing required
brief/slice fields, overlapping write scopes or owned files, missing/invalid
package/map/brief/return paths, missing returned evidence IDs, and missing
returned artifact paths. The command prints a concise next-step summary, exits
0 for advisory results (findings never block normal flow), schedules or
dispatches no workers, emits no pass/fail verdict or acceptance claim, and
never mutates git refs, package files, briefs, returns, or fixtures. The
parent still owns dispatch, serialization, and judgment; the script is not a
scheduler or workflow state.

## Human Gate Panel

Multiple pending gates render once, batched:

```md
## Human Gate Panel (2 pending)
1. [S5] authorize fail-open → fail-closed switch — blast radius: summary
   gate path; lanes S2/S3 continue, S4 holds.
2. [S8] approve destructive worktree cleanup — blast radius: none unmerged;
   all lanes continue.
```

Each entry: affected slices / exact authorization requested / blast radius /
other lanes' continue-or-hold status. Never present gates one-at-a-time while
other lanes sit idle without an explicit hold statement.

## End-of-Issue Review Execution

After all slices and before verify. The parent runs this gate: spawns
**two read-only leaves in one message**,
both new eyes, never watched the build, then does bookkeeping from the
structured return and renders a non-progressing fix loop as the Human
Escalation Stop:

1. **Scanner leaf** — an explore leaf with the Standards brief below
   (generic read-only worker otherwise; record the type used).
   Runs declared full architecture guard coverage and impact-selected
   lint/typecheck/build first (or checks reusable evidence) and skips what tooling enforces;
   never runs the product.
2. **Reviewer leaf** — a reviewer leaf from the configured seats (generic
   worker with explicit review instructions otherwise; record the type used). Read-only on code;
   code-only: reads the assembled diff,
   reads applicable architecture sources upfront, then walks the Behavior
   Matrix, ownership/seam invariants, exception deltas, and high-risk boundaries. Product running,
   entrypoint walking, and e2e execution belong to the E2E acceptance
   stage below — never to the reviewer.
3. **Aggregate mechanically**: verdict = worst of axis verdicts
   (`approve` < `changes_requested` < `blocked`); blocking findings from
   either leaf → one fix brief. No rerank, no merge, no re-judgment —
   the parent is not a second reviewer. Record verdict + both leaf
   identities + fix rounds in `tasks.md`.
4. **Fix protocol**: the fix brief transcribes blocking findings verbatim
   — `{severity, path:line, issue, fix}` — nothing left to explore.
   Rounds continue while each shrinks the blocking set; the first
   no-progress round (same finding returns, new findings offset fixed
   ones, or a fix reverts a prior fix) is the Human Escalation Stop.
   `note` findings are recorded in `tasks.md`, never fixed by a round.
5. **Delta re-review**: after a fix round, the scanner re-scans the fix
   commit diff only; the reviewer re-probes only affected paths. A full
   re-review never repeats. (E2E-stage fixes add their own re-run rules
   in the acceptance stage below.)

### Diff hygiene (both leaves)

```md
git diff <base>...HEAD -- . ':(exclude)*lock*' ':(exclude)*.snap' ':(exclude)dist/'
```

Extend the excludes per repo (vendor/, build output, generated files) —
lockfile/snapshot noise is 20–50 % of a web project's assembled diff, and
both leaves pay for every included line.

### Scanner brief (paste, ~35 lines)

- diff command (with excludes) + commit list; preserve guard/exception changes
- standards-source paths (CODING_STANDARDS / CONTRIBUTING / lint config)
- Constraint IDs + bundle path + required source sections; declared architecture
  guard commands or reusable evidence paths (full architecture scope)
- inline global invariants (short list from the bundle)
- the smell baseline below, pasted verbatim
- return contract: "Report `clean` or findings, ≤200 words, each
  `{severity blocking|note, path:line, issue, fix}`. Every hit is a
  judgement call, never a violation; documented repo standards override
  the baseline; skip what tooling enforces. Return guard command/coverage/exit
  status/output/commit pointers separately from the findings summary."

**Smell baseline** (Fowler, _Refactoring_ ch.3, one line each; plus rope's
TDD anti-patterns: implementation-coupled, tautological, bulk-horizontal):

- Mysterious Name — the name doesn't say what it does → rename; no honest name means murky design
- Duplicated Code — same logic shape in >1 hunk → extract the shared shape
- Feature Envy — method reaches into another's data more than its own → move it there
- Data Clumps — same fields/params travel together → bundle into one type
- Primitive Obsession — a primitive stands in for a domain concept → give the concept a type
- Repeated Switches — same switch/if-cascade recurs → polymorphism or one shared map
- Shotgun Surgery — one change scattered across many files → gather into one module
- Divergent Change — one module edited for unrelated reasons → split by reason
- Speculative Generality — hooks the spec doesn't need → delete, inline back
- Message Chains — long `a.b().c().d()` walks → hide behind one method
- Middle Man — mostly delegates onward → cut it, call the target
- Refused Bequest — implementer ignores most of what it inherits → compose instead

### Reviewer brief

- diff command (same excludes) + commit list
- Matrix behavior rows + e2e path (for high-risk reading only — the E2E
  acceptance stage below owns running them)
- Judge whether test inputs and observable assertions at the agreed seams
  prove each slice's promised behavior / Matrix rows, not merely that a new
  function works in isolation. Where the promise includes caller wiring,
  check that the tests exercise that wiring; a component-only promise may
  be proved at its own public interface. This is code/test review judgment,
  not a requirement to run mutation testing.
- inline global invariants + mandatory Constraint IDs + bundle path + required
  effective source sections (read applicable records/sections upfront)
- architecture guard evidence paths + per-entry exception delta/reasons and
  confirmed disposition records; review guard weakening as well as additions
- no map; axes and high-risk focus live in the
  reviewer role contract
- return source-reading record references + per-entry exception coverage/outcome
  alongside the verdict/findings; do not dump the bundle or source prose

## High-risk boundaries (the reviewer's deepest look)

- public interface or user-visible behavior
- external system or adapter behavior
- auth, permission, secret, or data leak risk
- persistence, schema, migration, stored format
- routing, app entrypoint, runtime wiring, background worker
- multi-layer behavior; E2E critical path
- architecture responsibility/lifecycle ownership, public seam/dependency
  direction, guard coverage changes, whitelist/exception deltas

## E2E Acceptance Stage (after review approve)

Runs only after the end-of-issue review returns `approve`. Preconditions:
clean tree, review verdict recorded, HEAD recorded — every evidence line
cites the commit it ran on.

**Shared stack, parent-owned.** Start command and entrypoints come from the
project's declaration (`routes.md` `E2E entrypoints:` / issue Testing
Decisions). Never invent an entrypoint; no declaration → `blocked_on_user`,
ask. The parent starts **one** stack, probes readiness before any dispatch,
saves the boot log + ports under `<issue>/evidence/`, and tears it down after
the last journey. Readiness failure → `blocked_on_*`, report — no dispatch,
no fix rounds spent on environment.

**Journeys.** Group e2e items into journeys: one user-visible walk per leaf;
one journey may prove several items of one mechanism. Resource-disjoint
journeys run as parallel runner leaves with isolated browser sessions;
journeys sharing an account or mutable state serialize. Host without
session isolation → serial journeys with a recorded reason.

**Runner leaf** — a configured read-only runner worker (generic read-only
worker with explicit instructions otherwise; record the type used). One
journey brief per leaf; collect every structured return; a
journey that returned nothing is a blocker, never a pass. Every journey
**must** run as a runner-leaf dispatch — the parent never drives a
journey itself to substitute for a failed or empty dispatch.

Journey brief (~40 lines, same budget discipline as slice briefs):

```md
# E2E Journey <id> — <issue slug>
Issue/base commit; stack already running (entrypoints given) — never
restart/rebuild services; readiness problems are blocker reports.
Items: <E#> <mechanism> — pass criteria each.
Entrypoint (project-declared): <URL / CLI / real channel>.
Browser session name: <journey-id> (isolated; never touch other sessions).
Steps: Given/When/Then as the user would walk them.
Evidence: save under <issue>/evidence/e2e/ — per item the tool/command
used + artifact path; failed step: what you did / observed / which
criterion broke.
Bounds: read-only on code; no spawning agents; real entrypoint only —
internal seams (injection, fixtures) are not substitutes.
Return: journey id; items [{id, verdict pass|fail|blocked, evidence}];
steps executed; blockers [{class, detail}]; notes ≤5 lines.
```

**Fix loop.** `agent_failed` → one fix brief to an implementer leaf:
transcribe the runner's failure verbatim; zero new acceptance requirements.
For a code defect, require a failing regression test at an appropriate agreed
public seam, then minimal green per [TDD](tdd.md); seam gaps follow its existing
plan-adjustment rule. For an environment/deployment defect, retain the
corresponding real-environment validation rather than forcing it into ordinary
TDD. Stack operation and E2E remain with the parent and runner, not the implementer.
Rounds continue while each shrinks the failing set; the first that doesn't
is the Human Escalation Stop. After a fix merges: delta-only code
re-review (protocol above), re-deploy the stack onto the new HEAD, re-run
affected journeys plus a shared-entry smoke, and annotate every reused
evidence line with its commit — a green from a superseded HEAD is void.

**Delivery gate.** Every required `e2e.md` item carries success evidence —
`agent_passed` (runner evidence) or `user_confirmed` (the user ran it) —
or an explicit **per-item user waiver** recorded as a waiver, never as a
pass; silence is not a waiver. Anything else blocks the run and escalates
with the exact unproven items. Green: teardown the stack (record), write
the E2E stage verdict line in `tasks.md`, hand off to `rope-finish`.

## E2E Execution Statuses

e2e.md carries **real-environment behaviors only** (real APIs, real
entrypoints, real external systems). Ticket-level units live in TDD
evidence, never in e2e.md.

Executor resolution is capability-relative (gates-and-vocab): read each
item's mechanism label, probe the harness tool surface, and run every
covered mechanism as agent. A user handing an item over mid-go
(“你自己跑吧”) is the probe firing late — run it and record it as agent
execution with evidence, never as an exception.

**The resolution is recorded in `e2e.md` before dispatch.** Each item
carries `executor` (`agent` | `agent-with-gate` | `user` | `not-run`) plus
its `decision`; a gated action cannot start without a recorded `approved`.
An item that runs must name the worker type used. An item that does not run must
carry the `reason` it does not, and is recorded with its terminal status
rather than dropped: a skipped item and a missing item must not look the
same in the record.

Only success evidence gates the delivery decision: an item the agent ran and
passed (`agent_passed`), or the user ran and confirmed (`user_confirmed`).
A required item kept out of the run (`user`, `not-run`, a declined gate) is
an honest terminal record — but it delivers only with an explicit per-item
user waiver (acceptance stage above); otherwise the run is blocked. A leaf
that *ran* and reported `blocked` has not passed.

- `agent_passed`: agent ran it; record command + evidence.
- `agent_failed`: ran and failed; fix or record blocker.
- `blocked_on_gate` / `blocked_on_user`: missing approval / human-only
  (judgment, credentialed, unreachable).
- `skipped_by_user_at_shape` / `not_run_with_reason`: intentional skips.

## Commit Rules

- Commit each completed slice independently; commit review fixes
  independently; do not combine unrelated slices; never push/merge/rebase
  unless asked.

## Handoff Checklist

- Per-slice commits present; task-document publication review
  `task-review.md` present (approve + reviewed doc hashes, later dispatches
  reused or delta-reviewed); end-of-issue review verdict (+ fix rounds) and identity
  recorded; E2E stage verdict recorded; e2e statuses terminal; tree clean.
- Architecture source/landing evidence, declared guard coverage, per-entry
  exception delta review, and resolved dispositions recorded in tasks.md.

---

## Fault manual (read on failure, not upfront)

**Cannot background-spawn**: run waves foreground, one leaf at a time;
record reason in parallelism declaration.

**Worktree requested but result carries no branch name / copy toplevel**:
downgraded to shared checkout — record downgrade and hold shared discipline.

**Cannot spawn any reviewer worker at all**: self-review and record
`review_degraded: no_subagent_tool_available` + what was attempted + why.
Never silently skip review when worker can be spawned; never instruct implementer to review.

**Leaf truncated / aborted mid-work**: probe git status + test state before
re-dispatch; recover uncommitted work or reset, then re-brief.

**Implementer quota exhausted (429 / Insufficient Quota / Terminal API error)**:
Record `implementer_degraded: quota exhausted` in `tasks.md` and stop for a
human decision (Human Escalation Stop). Do not auto-switch models.
