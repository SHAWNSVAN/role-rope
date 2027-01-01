---
name: rope-go
description: Executes a .rope issue package — TDD slices, architecture inheritance, one end-of-issue review, then E2E. Use after rope-shape, or when landing a long-lived feature/integration branch with architecture reconciliation.
---

# Rope Go

Parent Orchestrator for one `.rope/issues/<slug>/` package: dispatch ready
slices to leaf workers, land branches serially, then run one two-axis
review and one E2E acceptance stage. Parent Orchestrator is a function in the
executing session, not an extra role-kit Orchestrator seat; when the role kit
is installed, Coordinator dispatches through the configured host-native
orchestration by default and read-only tasks may share a fixed checkout per the
[role-kit config reference](../rope-init/references/role-kit-config.md#shared-read-only-dispatch).

Execution rules, briefs, test scope, and fault manual: [references/execution-rules.md](references/execution-rules.md).
Implementer reading, not parent startup reading: [references/tdd.md](references/tdd.md).
Pass its resolved absolute path per the brief contract; do not copy its body.
Architecture constraints, guard/exception evidence, and merge gates: [references/architecture-gates.md](references/architecture-gates.md).

## Startup

1. Load Behavior Contract, slice statuses, E2E plan, and Constraint Bundle.
   Check git status; resolve unrelated dirty work. Shape's package readiness
   gate is the handoff condition; do not re-run the full gate here — the
   single publication review in step 3 covers architecture readiness plus
   publication commands/paths, and each slice still checks brief completeness
   before dispatch. Integration merges use candidate-merge branches per
   architecture-gates.
2. Baseline: reuse same-HEAD green evidence ≤24h covering selected scope;
   otherwise delegate declared quick-tier or affected checks per the
   [handoff contract](references/role-schema.md#exploration-and-validation-handoff).
   Record scope, command, reason, and returned evidence in Testing Decisions
   (never a blanket suite). The parent decides scope and failure disposition.
3. Single pre-dispatch publication review: before the first dispatch, have an
   independent read-only reviewer check in one pass both package readiness
   (architecture constraints, Constraint Bundle, Constraint ID mappings,
   Required-evidence IDs, guard coverage) and publication commands, paths,
   cwd, and acceptance steps against the repo; must-fix findings block
   publication, and an approved review is recorded with document hashes in
   `<issue>/task-review.md`. Record the fixed conclusion line
   `errors: N | completed: M/T` (denominator T defined in
   [execution-rules](references/execution-rules.md#return-gate-reconciliation-and-defense-budget));
   zero errors alone is not sufficient. For main-delivery tasks, freeze `manifest.json`
   before first dispatch and record its sha256; acceptance commands and cwd
   must work at baseline unless future-slice commands name their source and
   verification checkpoint; planned writes to protected paths
   (`.rope/config.json`, issue `manifest.json`, config `checkScripts`) need a
   recorded reason and handling plan (`dry-run` checks only config/manifest
   shape). Later dispatch reuses an unchanged approval and delta-reviews changed
   commands/acceptance (contract:
   [execution-rules](references/execution-rules.md) Task-document publication review).
4. Consume shape's `Execution mode:` (worktree | shared); recheck host
   isolation. Mismatch degrades to shared with a recorded reason. Commit
   package before worktree dispatch.
5. Report initial ready count, maximum graph width, planned parallelism,
   and serialization reasons.

## Delivery gate

Coordinator runs `rope-go/scripts/delivery-gate.mjs` for main-branch delivery,
once per action/candidate rather than per segment; feature-branch work does not
use this gate. Obtain user consent before pushing or publishing the main branch,
and obtain independent Verifier acceptance for the exact local candidate commit.
Approval evidence, `delivery.*` config keys, and push/publish contracts are in
[role-kit config reference](../rope-init/references/role-kit-config.md).
**External child repositories:** default same-repo calls keep using
`<repo>/.rope/config.json` and `<repo>/.rope/issues/<slug>/`. For a target repo
without `.rope`, pass `--repo <target-repo> --config <config-file>
--evidence-root <root>` together on every evidence-touching command
(`dry-run`, `preflight`, `prepare`, `push`, `publish`, `record-receipt`,
`release-intent`); `--config` and `--evidence-root` are paired and never inherit
parent/coordinator config. Local `merge` is not an external-mode command: it
accepts only `--repo`/`--coordinator`, `--target-branch`, and `--candidate-sha`
and works on a `.rope`-less child repo without config/evidence. Evidence lives
only under `<root>/.rope/issues/<slug>/`; do not create `<target>/.rope`.
Git/ref/check/push/publish always use the target repo. `prepare` writes
`repo-binding.json` with `repoCommonDir` (canonical realpath of local Git
common-dir) and `configSha256` (sha256 of actual config bytes); external
evidence commands and push/publish intents verify that binding. Same-repo
worktrees share the binding; moving/recloning the target, changing config bytes,
or swapping config/evidence across repos fails named `BINDING`. To rebind,
archive old issue evidence, re-accept with an independent Verifier, and
re-prepare fresh evidence; never copy old evidence across repos/config. Trust
boundary is the local trusted Coordinator and host interface, not cryptographic
attestation. Consume only the gate's named PASS/FAIL summary and exit status; do
not read the gate source or duplicate its manifest/approval/diff checks by hand
in the normal flow. Collect long-running review or verification through the
host-injected native orchestration protocol or an Orchestrator instead of
polling from the Coordinator session; report `blocked` when no usable host
protocol exists instead of inventing identifiers or signals. `merge --check-only`
was removed: previews use `preflight`/`dry-run`, evidence binding uses
`prepare`, and local landing uses exact-SHA `merge`; legacy merge flags fail
`FAIL ARGS` with the migration hint.

- `dry-run --repo <path>` validates `.rope/config.json` (and manifest if
  present) without git or checks; failure means malformed configuration or
  manifest, not branch content.
- `preflight --coordinator <path> --issue <slug>` validates config and the
  coordinator-side manifest without checks or authorization, rejects
  protected manifests tracked in HEAD/index or target main branch, prints
  protected paths and freezes the manifest sha256; unrelated historical
  branches do not block. Any `.rope/issues/*/manifest.json` committed in
  HEAD/index, target branch, or candidate blocks the corresponding
  `preflight`/`prepare`/`push`/`publish` entrypoint with `FAIL MANIFEST`;
  local `merge` reads no manifest.
- `prepare --coordinator <path> --issue <slug> --candidate-sha <sha>
  --evidence <json>` validates config, manifest, candidate commit, host-verified
  verifier receipt/seat, canonical verdict, and optional authorization. After
  those validations pass and before writing anything, it executes configured
  `config.check` in a temporary detached worktree at the exact candidate SHA
  (removed afterward, never in the coordinator main checkout) and records
  `projectCheck` (candidate SHA, config byte SHA-256, command, verdict digest,
  result/exit/signal) in `dispatch.json`; non-zero exit, signal, or launch
  failure fails `CHECK` and writes nothing, while empty `config.check` records
  `result:"not-configured"` with null exit/signal and old skip semantics. It
  rejects evidence fields supplying check claims (`projectCheck`/`check` etc.),
  then writes dispatch and per-action approval evidence without delivering. The
  independent Verifier writes and settles the canonical
  `.rope/issues/<slug>/verdict-<candidateSha>.md` directly; `prepare` validates
  and binds its existing raw bytes, rejects `evidence.verdictFile`, never
  creates/copies/rewrites the verdict, and records `verdictSha256`. A FAIL
  verdict never passes G1.
- `merge --repo <target-worktree> --target-branch <branch> --candidate-sha
  <full-sha>` (or `--coordinator`) is the only normal local merge path. It
  consumes the exact full 40/64-hex commit SHA passed from upstream independent
  acceptance (already-verified evidence and execution SHA match by explicit
  handoff, never by mutable ref), rejects branch/tag names, abbreviated SHAs,
  annotated tags/trees/blobs/missing objects with `FAIL CANDIDATE`, rejects
  wrong branch/detached HEAD with `FAIL BRANCH`, rejects staged, unstaged, and
  non-ignored untracked paths with `FAIL WORKTREE` listing readable paths and
  never clearing/overwriting user files, allows git-ignored files and never
  overwrites them, rejects divergence/already-ahead with `FAIL FAST-FORWARD`,
  fast-forwards only with `git merge --ff-only --no-overwrite-ignore`, and
  rechecks final branch/cleanliness/exact HEAD (`FAIL HEAD`/`FAIL BRANCH`/`FAIL
  WORKTREE` on race) before printing `MERGED <branch> <old> -> <candidate>` and
  exiting 0. Already at the candidate is idempotent success. It accepts no
  `--issue`, `--approval`, `--candidate <path>`, `--waive`/`--reason`,
  `--check-only`, `--config`, or `--evidence-root`; reads no config, manifest,
  verdict, approval, or evidence; runs no project check; keeps no check cache,
  waivers, or merge intent/receipt/resolution/override ledger; and executes one
  operator command with at most five underlying git subcommands (five on
  success: pre-status, exact commit verify, fast-forward check, merge, final
  status). Errors name the target worktree and never follow caller cwd.
- Acceptance evaluation for `prepare`/`push`/`publish`: G1 also requires the
  prepared `projectCheck` record to match the exact candidate SHA, current
  config bytes (`configSha256`), configured `check` command, and canonical
  verdict bytes (`verdictSha256`), with `passed`/exit 0/signal null for a
  configured check or `not-configured`/null exit/signal for an empty check;
  missing, failed, stale, forged, or copied records fail G1 before any intent,
  override, receipt, or action. G1 accepts controlled
  explicit conclusion lines (`VERDICT: PASS`/`FAIL` formatting variants,
  standalone `PASS`/`FAIL`, or controlled Chinese pass/fail tokens such as
  `验收通过`) and rejects quoted, example, transcribed, indented, conflicting,
  ambiguous, or empty reports. Historical headed evidence without a digest
  remains readable through matching metadata headers only with a host-verified
  `verifierReceipt` matching `handles.verifier`; historical evidence continues
  only when the same report bytes can be rebound via prepare to the host
  receipt, never by promoting an old conclusion. Host lookup requires `ok:true`
  and completed/succeeded dispatch, worker, projection, dispatch/task/handle
  match, and a configured verifier seat, rejecting running/failed/stopped/
  unknown records and missing `dispatch.verifyReceiptCommand` by name.
  Provenance is limited to coordinator-side file location, candidate/manifest/
  handle facts, host dispatch lookup, and digest integrity; the gate does not
  authenticate authorship and claims no host attestation. Independently
  evaluable failures aggregate with named `FAIL <id>` and `HINT <id>`, and no
  ref/remote side effect occurs while any blocking failure remains.
  Git-state invariants and blocking facts are reported before
  `FORMAT (advisory)` formatting advice. Local merge performs no acceptance
  evaluation; legacy pending merge intents remain recoverable via
  `record-receipt`/`release-intent`.
- `push` and `publish` require current branch = main branch, clean worktree,
  no committed protected manifest in HEAD/index or target branch, HEAD =
  approval `sha`, matching approval action, and fresh independent acceptance
  for the current HEAD SHA through the shared G1/G2/G3/G4/H1/BINDING path used
  by prepare/push/publish; the verdict must be `verdict-<HEAD>.md` with matching dispatch (including `projectCheck`), host
  receipt, verifier seat/handle, frozen manifest, and repo/config/evidence
  binding, so an old parent verdict or other-SHA verdict never passes. Any
  missing/tampered/mismatched acceptance fails by name before intent, override
  consumption, receipt, or side effect. `push` does not run `config.check`;
  `publish` still checks version/tag and config `check` live against
  `delivery.versionCommand` and runs `delivery.publishCommand` only on all-pass;
  an empty config `check` reports `SKIP CHECK: 未配置项目检查` and continues
  without a check PASS. Push/publish
  keep their existing untracked allowances; local merge applies the strict
  worktree cleanliness contract above.
- Approval inheritance: an approved push/publish action may be inherited by
  exactly one direct documentation follow-up commit named via `inheritsFrom`.
  It requires same action/target, identical consent fields, exactly one
  non-empty commit diff limited to `delivery.docPaths` with no protected path;
  push and publish require fresh independent acceptance for the new HEAD SHA;
  old parent or earlier acceptance never passes the new SHA. Local merge
  accepts no approval and consumes no override. The prior approval
  and candidate binding stay unchanged; action execution records one-use
  `approval-override-<action>-<parentSha>.json` and the human semantic-review
  obligation. Two commits, empty diff, cross-action/target, altered consent,
  protected/unlisted paths, same SHA, multi-hop, and reused/repeated inheritance
  fail before side effects.
- Action safety: push/publish persist immutable exclusive
  `intent-<action>-<sha>.json` (old ref/branch, remote, version/tag) before any
  external side effect, then write `receipt-<action>-<sha>.json` with real
  action/object/time facts and a separate `resolution-<intent-suffix>.json` only
  after real completion. Local exact-SHA merge writes none of these files.
  Crash, exit, receipt-write failure, restart, concurrency, or unknown result
  blocks automatic retry/clear/repeat. `FAIL RECEIPT` prints `RECOVERY RECEIPT:
  <json>` without a success line. Manual recovery: `record-receipt --file
  <issueDir>/receipt-...json --payload-file <json>` registers only real matching
  results (identical repeat idempotent, conflicts reject); `release-intent
  --coordinator <path> --issue <slug> --intent <intent-...json> --evidence-file
  <json>` releases only after structured human proof of no effect (legacy merge
  or push applied-ref conflicts reject). Original intent status stays unchanged
  for audit; legacy pending merge intents remain recoverable with the same
  commands.
- Evidence (`manifest.json`, `dispatch.json`, `approval.json` or per-action
  `approval-<action>.json`, `verdict-<candidateSha>.md`, immutable push/publish
  intents/receipts/resolutions, approval override records) lives on the
  coordinator side under `.rope/issues/<slug>/`. When acceptance evidence is
  required for prepare/push/publish, the independent Verifier writes the canonical
  `verdict-<candidateSha>.md` directly; `prepare` validates and binds that
  existing file, runs configured `config.check` in an isolated exact-candidate
  worktree to record `projectCheck`, and can generate existing-format dispatch
  and approval evidence from explicit coordinator JSON, never creating or
  rewriting the verdict.
  File formats and write ownership are in `references/execution-rules.md`
  Delivery gate and the role-kit config reference; the script checks
  consistency and distinct seats, not handle authenticity or file authorship.

## Read-only inventory

List branches/worktrees, their clean/dirty and merged/unique/unknown state, and
a cleanup preview without deleting or mutating anything:
`node rope-go/scripts/inventory.mjs --repo <path> --json`. Missing or
unresolvable upstream is never a cleanup candidate. Details:
[execution-rules](references/execution-rules.md#read-only-inventory).

## Dispatch diagnostics

Run the advisory mechanical check only on trigger — before a retry after a
dispatch failure, when collection/Return Gate evidence does not reconcile, or
when a brief is suspected empty, incomplete, or write-scope conflicting:
`node rope-go/scripts/dispatch-diagnostics.mjs --repo <project-root> --issue <slug-or-package-path> [--brief <path>]... [--map <path>]... [--slice <slice-id>]... [--return <path>]... [--json]`.
Do not run it on routine dispatch or routine collection.
It reports empty briefs, missing brief/slice fields, overlapping write scopes,
missing or invalid package/map paths, and required-evidence IDs without a
returned output or artifact path in a Return Gate table, with a concise
next-step summary. It is advisory and does not block the worker-native flow:
it never schedules or dispatches workers, emits no verdict or acceptance
claim, does not auto-fix, and leaves package files, briefs, returns, and git
refs unchanged. Details:
[execution-rules](references/execution-rules.md#dispatch-diagnostics).

## Native worker collection

Configured host-native orchestration starts supervised workers and delivers
completion, question, escalation, and stop signals. Native signals only trigger
report collection or a parent decision; they are never verification or
authorization. Before waiting after an initial or resumed dispatch, the
dispatching parent confirms that round's delivery once from receiver input or
execution evidence; record delivery as `unknown` without blind resend. The
dispatching parent records task/dispatch identifiers and the report path, then
waits for native signals without a Monitor, observer process, or polling loop. Use one bounded blocking wait where the host supports it; a
timeout is not failure and not a reason for short polling loops. When a signal
is missing, ambiguous, or disagrees with the report, query compact host worker
state, task summaries, and pending-question inbox views first; expand one
worker's raw output only when the summary is insufficient, and treat a worker
parked on a human-only prompt as healthy waiting rather than failed. Treat
interrupted or lost-response outcomes as `unknown` per the single three-tier
definition in
[role-kit-config.md](../rope-init/references/role-kit-config.md#report-collection);
check status before any replay. If the host auto-releases settled workers, check the
scheduled release/terminal state before calling release; release only to do it
sooner or clear a keep-open. Continue a settled worker through the configured
resume command, or redispatch while preserving its record when the host
provides no resume route.
After a completion signal, do one 收稿对账 pass: read the report, record
task/dispatch identifiers and path, and reconcile every Required-evidence item
in the same pass, bouncing missing items without a second wait/read round.
Report `errors: N | completed: M/T` with the same denominator T as Return Gate.
For non-main-branch internal tasks, dispatch an independent Verifier only on
trigger (suspicion, high risk, repeated same-class failures, or disputed
evidence); main-branch delivery still requires independent Verifier acceptance
via delivery-gate.
Contract:
[role-kit-config.md](../rope-init/references/role-kit-config.md#report-collection).

## Slice loop

- Worktree mode: ready when `seam-required` blockers merge; dispatch
  immediately from latest merged HEAD; `file-overlap` orders merges, never
  dispatch; no wave barrier.
- Shared mode: waves with disjoint owned files; file-overlap blocks dispatch.
  Collect commits serially — one index, one checkout.
- Brief implementer per the ≤60-line budget in execution-rules: contract,
  mandatory Constraint IDs + source sections, map path, focused TDD commands,
  resolved TDD playbook path, architecture evidence, and step 0 worktree setup.
  Leaf reads the playbook and sources and
  records its Architecture landing before editing; conflicts stop the slice.
- 收稿对账: on the completion signal, reconcile every Required-evidence item
  mechanically to returned output or artifact path in the same pass as report
  collection, and report `errors: N | completed: M/T` (denominator defined in
  [execution-rules](references/execution-rules.md#return-gate-reconciliation-and-defense-budget)).
  Missing evidence bounces the leaf to missing items;
  missing tests need brief correction; changed acceptance returns to shape.
- Fix rounds: re-brief fresh leaf per problem; identical failure signature
  from fresh leaf or design defect stops for human. Independent ready slices
  keep running.
- New symptoms/unknown failures: brief explore with observations, expected
  behavior, reproduction entrypoint and relevant contracts before a long
  diagnosis. The parent decides the fix boundary from findings; already
  diagnosed, bounded defects go directly to implementers. See the handoff
  contract above.
- Merge landed branches serially in landing order. Conflicts get one
  re-dispatch on unmerged branch using both intents; unresolved merges stay
  blocked. Update map evidence and refill ready set after each merge.

## Investigation map

`<issue>/map.md`: one current fact per line, path + date, seeded at shape.
Shared mode: leaves update falsified lines in disjoint scope.
Worktree mode: leaves return corrections; parent writes after merging.
For a rechecked or overturned entry, keep the old line marked `superseded` and
append `date | 复查者(角色/handle) | supersedes <旧行> | 事实 + path`; other
current facts remain one line per fact.

## End-of-issue review

Freeze clean tree with no active leaf. Require declared full architecture guard
coverage and per-entry exception delta evidence per architecture-gates.
Spawn two fresh read-only leaves in one message: **Standards scanner**
(explore leaf; affected lint/typecheck/build; never runs product) and
**Behavior reviewer** (reviewer leaf; walks Matrix, architecture sources,
and high-risk boundaries — code-only). Aggregate mechanically, worst verdict
wins; report `errors: N | completed: M/T` with the same denominator T as Return
Gate; transcribe blocking findings into one fix brief; delta-only re-review;
first round that fails to shrink blocking set is Human Escalation Stop.

## E2E acceptance stage

Review approved, then real environment: bring up project-declared shared
stack, then dispatch read-only runner leaves (one journey per leaf;
parallel when resource-disjoint). Parent never substitutes itself for runner
dispatch. Delivery gates on all required e2e items passing with evidence or
explicit user waiver. Failures run bounded fix loop; re-run affected journeys
on new HEAD. Full contract: execution-rules.

## Stop / report

Missing evidence, failed gates, missing environment, unresolved contracts,
and human gates remain explicit blockers. Report slices, commits,
parallelism, red/green evidence or waivers, review/fix history, E2E statuses,
held vs continuing work. Review + E2E green → hand off to `rope-finish`.
