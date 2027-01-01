# Role Kit Config and Worktree Override Reference

Canonical contract for `.rope/config.json`, installed project scripts, main
branch delivery, and the worktree-local override.

## Fields

In `.rope/config.json`, `agents` selects one seat per fixed role and an ordered
verifier list; each seat names its launch template in `harnesses` and carries
its `family` directly.

- `agents.executor`, `agents.executorText`, `agents.orchestrator`: seat objects
  with non-empty strings `harness`, `host`, `model`, `thinking`, and `family`.
  `executor` serves coding/code/strong-reasoning tasks; `executorText` serves
  text/office/daily tasks.
- `agents.verifier`: non-empty ordered array of the same seat objects; rendering
  preserves order as the verifier seat fallback sequence. Selection checks
  candidates in order, skips locally failed seats and seats whose `family`
  equals the executing model's `family`, and chooses the first remaining seat.
- `harnesses`: non-empty object mapping non-empty harness names to non-empty
  argv string arrays. Element 0 is the executable; the script replaces only
  `{repo}`, `{role}`, `{harness}`, `{host}`, `{model}`, `{thinking}`,
  `{family}`, `{worktree}`, `{specFile}`, `{spec}`, `{title}`, and
  `{executorModel}` inside each argv element and spawns directly without a
  shell, preserving task text and path argument boundaries.

  Three placeholders must be standalone argv elements and expand to zero or more items:
  `{worktreeArgs}` is `["--worktree", "<selector>"]` for `new` and empty for an
  existing terminal handle; `{keepOpenArgs}` is `["--keep-open"]` for
  `--keep-open keep` and empty for `close`; `{launchTarget}` is `["--agent",
  host, "--model", model, "--effort", thinking]` for `new` and
  `["--terminal", handle]` for continuation.

  Unknown placeholders, embedded multi-token placeholders, and a seat referencing an unknown harness fail
  validation by name. A handle requires `{launchTarget}` and `{worktreeArgs}`;
  `--keep-open keep` requires `{keepOpenArgs}`. Families
  are project-declared; never infer them from model names. The two HY seats use
  one family; Pi executor and verifier routing groups may use different family
  values when the project declares them.
- The selector imposes no runtime limit: it does not set, pass, or accept a
  timeout through config, harness templates, or child-process options. A
  template containing `{timeoutMs}` fails as an unknown placeholder, and
  `dispatch.timeoutMs` is rejected as unsupported input. Other `dispatch.*`
  settings below are unchanged.
- `transports` and `heterogeneity` are removed from the selection contract and
  rejected by `dispatch-seat.mjs`; legacy `delivery-gate.mjs` config validation
  keeps accepting them for compatibility. Configure `harnesses` and per-seat
  `family` instead.
- `dispatch.command`, `dispatch.agent`, `dispatch.promptPrefix`,
  `dispatch.closeCommand`: non-empty strings; `promptPrefix` is the fixed first
  line of worktree dispatch prompts, `closeCommand` releases a settled native
  worker or closes its finished independent session.
- `dispatch.executorSkill` (optional string): output-style skill name for
  Executor and Orchestrator dispatch, written only by `rope-init` step 7b after
  explicit consent and verified availability in the target Executor harness's
  skills directory
  (`i-have-adhd`, MIT, https://github.com/ayghri/i-have-adhd; shapes output —
  lead with the next action, numbered steps, restate state, suppress tangents,
  not a thinking-budget control). Refusal or install failure leaves the field
  unset. `install-roles.mjs` derives `{{dispatch.executorSkillPrompt}}`:
  empty when unset, otherwise `用 /<skill> skill 输出；Required-evidence 对账表与 errors: N | completed: M/T 优先，不因输出精简省略。`
  Coordinator and Orchestrator role contracts append that value to Executor
  dispatch prompt/spec first line; Coordinator also appends it when dispatching
  Orchestrator. Verifier does not receive it, and `dispatch-seat.mjs` never
  reads it.
- `dispatch.resumeCommand`: command to continue or resume a settled/stopped
  worker, or `"none"` when the host provides no supported resume command; rendered as
  `宿主未提供恢复命令，无需执行`, not as an executable command.
- `dispatch.verifyReceiptCommand` (optional non-empty string): read-only host
  lookup command accepting `<dispatch_id>`, `<task_id>`, and `<handle>`
  placeholders. The gate runs it for `prepare`, `push`, and `publish`
  whenever a verifier receipt is bound, and rejects a missing or failing
  command with a named `VERIFIER_RECEIPT`/`H1` failure. Local merge does not
  bind or verify a receipt.

  Its JSON output
  must have `ok: true` and authoritative dispatch/worker/projection records that
  show `dispatch.status: "completed"`, `failureCount` 0 / no failure or
  termination reason, `worker.state: "succeeded"`, projection stage/outcome
  `succeeded`/`completed`/`succeeded`, matching dispatch id, task id, and handle,
  and a launched effective agent/model/effort matching one configured
  `agents.verifier` seat. Running, failed, stopped, unknown, and `ok: false`
  records never pass.

  Host presets prefill this field; existing configs must add
  it before acceptance-bearing delivery verification.
- `delivery` (optional): `mainBranch` default `main`, `remote` default `origin`,
  `publishCommand`, `versionCommand`, `tagPrefix` default `v`, and optional
  `docPaths` (array of repo-relative file paths or directory paths ending in
  `/`; wildcards, traversal, and absolute paths are rejected). `docPaths`
  defines the documentation paths eligible for single follow-up approval
  inheritance and fails closed when omitted or empty. Present values must be
  non-empty strings; invalid values fail validation. Legacy configs without
  `delivery` still work for `dry-run`, `push` defaults to `origin`, and
  `publish` fails named when a required command is missing. Config is not read
  by local merge.
- `check`: required string containing the runnable project verification
  command. Leave it as `""` only when the project has no runnable check.

  `prepare` executes a non-empty configured check in a temporary detached
  candidate worktree at the exact candidate SHA (never in the coordinator main
  checkout) and records the result as `projectCheck` in `dispatch.json`; a
  non-zero exit, signal termination, or launch failure fails `prepare` (named
  `FAIL CHECK`) and writes no dispatch/approval evidence. Empty `check` records
  `projectCheck.result: "not-configured"` with null exit/signal and preserves
  the old skip semantics without recording a check PASS.

  `push`/`publish`
  acceptance G1 requires `projectCheck` to match the exact candidate SHA,
  current config bytes (`configSha256`), configured `check` command, canonical
  verdict bytes (`verdictSha256`), and stored result/success facts; missing,
  failed, stale, or copied records fail `G1` before intent or action.

  `publish` still also runs the configured check live as before, reports `SKIP
  CHECK: 未配置项目检查` when empty, and never records that absence as a PASS;
  missing or non-string values and failing checks fail `publish` before
  publishing. Local merge never reads or runs config checks and keeps no check
  cache.
- `checkScripts`: array of repo-relative paths (default `[]`) whose content
  participates in publish config validation and the protected-path check.
- `seats`: object (default `{ executor: 1, verifier: 1 }`).
- `worktreeSetup`: non-empty string (default `host-managed`), declaring how a
  fresh worktree becomes testable (`repo contract in routes.md`).

The worktree override filename is fixed to `AGENTS.override.md` at the worktree
root, not a config field. Legacy extra `dispatch.overrideFile` is accepted and
ignored.

## Harness Templates

Each harness is a direct argv string array; the script never builds a shell
string. Templates verified against installed Orca 1.4.327 (`orca skills get
orchestration`, `orca orchestration worker-start --help`), CodeBuddy 2.192.0
(`codebuddy --help`), MiniMax Code 0.8.9 (`mcode exec --help`), and Pi 1.12.0
(`pi --help`) on 2026-12-30:

- Native Orca dispatch:
  `["orca", "orchestration", "worker-start", "--environment", "local",
  "--spec-file", "{specFile}", "{worktreeArgs}", "{keepOpenArgs}",
  "{launchTarget}", "--task-title", "{title}", "--json"]`
- CodeBuddy one-shot:
  `["codebuddy", "-p", "-y", "--model", "{model}", "--effort", "{thinking}",
  "{spec}"]`
- MiniMax Code one-shot:
  `["mcode", "exec", "--model", "{model}", "--effort", "{thinking}",
  "{spec}"]`
- Pi one-shot:
  `["pi", "-p", "--model", "{model}", "--thinking", "{thinking}", "{spec}"]`

Templates omit turn, step, tool, permission-mode, and session restrictions
(`--max-turns`, `--max-steps`, `--tools`, other `--permission*` flags,
`--no-session-persistence`, and similar flags) and use harness defaults. The
sole permission exception is the user-approved CodeBuddy `-y`
(`--dangerously-skip-permissions`) in `codebuddy-cli`: a headless CodeBuddy
verifier cannot answer interactive file-read or report-write permission
prompts, so `-y` pre-authorizes tool use inside the authorized workspace. That
pre-authorization skips CodeBuddy's per-action permission checks for the whole
run and is a residual risk: use it only in trusted or isolated worktrees with
reviewed task text, never with untrusted prompts. No other harness template
(`mcode-cli`, `pi-cli`, `orca-native`) may add `-y` or any other
permission-bypass flag, and no template may add hidden equivalent limits
elsewhere. Existing-window reply, follow-up, and request recovery stay native
Orca entries and are not wrapped by `dispatch-seat.mjs`.

## Init Detection Preview

`rope-init` runs `<skill-dir>/scripts/detect-harness.mjs` with `--repo <path>` once
to preview both the host preset/seats and the project's existing static checks,
project verification commands, recognizable entrypoints, and existing CI
entrypoints with determinable provenance from manifests and conventional CI
configs (for example `.github/workflows/*.yml`, `.gitlab-ci.yml`, `.circleci/`,
Travis, Azure, Bitbucket, Buildkite, and Jenkinsfile). The preview comes from
read-only inspection and never executes detected commands or CI workflows; both
JSON and readable output report `"not executed"`.

CI entrypoints are registered as `{ path, provider, evidence }` with the source
path as evidence. `routesPrefill.ciEntrypoints` lists source paths and
`routesPrefill.ciProvenance` carries that metadata so `.rope/routes.md` records
the CI entrypoints and provenance. Locally runnable static checks and
verification commands keep the existing check prefill. When only CI is found
and no locally runnable command can be confirmed, report the provenance/source
and leave check fields empty (`check`/`checkScripts`); do not derive commands
from workflow prose. When nothing is found, those check fields stay empty.
Malformed, empty, or unreadable CI material is skipped conservatively with a
warning.

The preview prefills `.rope/routes.md` navigation fields and `.rope/config.json`
`check`/`checkScripts` so the user confirms once; there is no extra sign-off
point. Existing `.rope/config.json` values, `.rope/routes.md` content, project
config, and manual customizations are preserved: fill only missing fields,
never overwrite user content. Ask for a manual acceptance exception only with an
explicit reason; every non-manual acceptance entry must name a runnable project
check or other runnable evidence. `install-roles.mjs` validates with the canonical
config validator, preserves existing config values, and reports the configured
check as not executed during init.

## Installed Scripts

`install-roles.mjs` copies three single-source scripts on each successful
install, refreshing existing copies while preserving `.rope/roles/*.md` and
`.rope/config.json` content:

- `.rope/scripts/delivery-gate.mjs` from sibling
  `rope-go/scripts/delivery-gate.mjs`; the rope-go skill keeps its own copy and
  role-kit Coordinator/Orchestrator use the project path.
- `.rope/scripts/dispatch-seat.mjs` from sibling
  `rope-go/scripts/dispatch-seat.mjs`; the installer copies the same bytes and
  sets the executable bit.
- `.rope/scripts/prepare-worktree-brief.mjs` from
  `rope-init/scripts/prepare-worktree-brief.mjs`.

The installed gate is generic: no repository-specific names, personal paths,
or host-specific coupling; it uses only generic `.rope/config.json` keys,
`.rope/issues/` evidence conventions, and git. Push/publish keep the existing
untracked allowances for local `.rope/` content and worktree-root
`AGENTS.override.md`; local merge rejects every staged, unstaged, and
non-ignored untracked path (git-ignored files are allowed and never overwritten).

## Delivery Gate

Main-branch delivery uses `.rope/scripts/delivery-gate.mjs`; feature-branch
operations do not use this gate. Pushes and publishes target the configured
main branch (`delivery.mainBranch`, default `main`). Local merge takes an
explicit target worktree, target branch, and independently accepted full commit
SHA, and reads neither config nor evidence. Invoke the gate once per action and
consume only its named PASS/FAIL summary, HINT guidance, and exit status; do not
duplicate dirty-tree or diff checks by hand; see
`rope-go/references/execution-rules.md` Delivery gate.

**Migration from removed `merge --check-only`:** `merge --check-only` no longer
exists. For config/manifest/binding previews use `preflight` (or `dry-run` for
config and manifest shape without git); for acceptance and evidence binding
use `prepare`; for local landing pass the accepted exact commit SHA to
`merge --repo <target-worktree> --target-branch <branch> --candidate-sha
<full-sha>`; push and publish keep their existing gates. Invoking
`--check-only`, `--candidate <path>`, `--waive`/`--reason`, or legacy
merge-only flags fails with `FAIL ARGS` and the migration hint.

### External Child Repository Delivery (M5/C4)

Default same-repo calls keep using `<repo>/.rope/config.json` and evidence under
`<repo>/.rope/issues/<slug>/`. External child mode is explicit: pass target
repository `--repo <target-repo>` plus paired `--config <config-file>` and
`--evidence-root <root>` on every command that reads or writes delivery
evidence (`dry-run`, `preflight`, `prepare`, `push`, `publish`, `record-receipt`,
`release-intent`). Passing only one of `--config`/`--evidence-root` fails; a
child repo without `.rope` never inherits the parent/coordinator config and the
gate never creates `<target>/.rope`. Evidence is written and read only under
`<root>/.rope/issues/<slug>/`. Git refs/checks, push, version and publish
commands always use the target repository; `dispatch.verifyReceiptCommand` runs
from the evidence root `<root>` so management scripts can use
evidence-root-relative paths or absolute paths. Config `check`/`checkScripts`
remain target-repository-relative. Local `merge` is not an external-mode
command: it accepts only `--repo`/`--coordinator`, `--target-branch`, and
`--candidate-sha <full-sha>`, uses no config or evidence, and works directly on
a child repository that has no `.rope`.

Executable same-repo entry (ordinary project with `.rope/`):

```bash
node .rope/scripts/delivery-gate.mjs preflight --coordinator <repo> --issue <slug>
node .rope/scripts/delivery-gate.mjs prepare --coordinator <repo> --issue <slug> \
  --candidate-sha <sha> --evidence <evidence.json>
node .rope/scripts/delivery-gate.mjs merge --repo <repo> --target-branch <branch> \
  --candidate-sha <full-sha>
node .rope/scripts/delivery-gate.mjs push --coordinator <repo> --issue <slug> \
  --approval .rope/issues/<slug>/approval-push.json
node .rope/scripts/delivery-gate.mjs publish --coordinator <repo> --issue <slug> \
  --approval .rope/issues/<slug>/approval-publish.json
```

Executable external entry for a `.rope`-less child repository (management
directory stores config and evidence; target repository has no `.rope`):

```bash
GATE=<installed-role-kit>/.rope/scripts/delivery-gate.mjs
MGMT=<management-root>
CHILD=<target-child-repo>
SLUG=<issue-slug>
node "$GATE" preflight --repo "$CHILD" --config "$MGMT/config.json" \
  --evidence-root "$MGMT" --issue "$SLUG"
node "$GATE" prepare --repo "$CHILD" --config "$MGMT/config.json" \
  --evidence-root "$MGMT" --issue "$SLUG" \
  --candidate-sha <sha> --evidence "$MGMT/evidence.json"
node "$GATE" merge --repo "$CHILD" --target-branch <branch> \
  --candidate-sha <full-sha>
node "$GATE" push --repo "$CHILD" --config "$MGMT/config.json" \
  --evidence-root "$MGMT" --issue "$SLUG" \
  --approval "$MGMT/.rope/issues/$SLUG/approval-push.json"
node "$GATE" publish --repo "$CHILD" --config "$MGMT/config.json" \
  --evidence-root "$MGMT" --issue "$SLUG" \
  --approval "$MGMT/.rope/issues/$SLUG/approval-publish.json"
```

Binding and isolation: `prepare` writes
`<root>/.rope/issues/<slug>/repo-binding.json` with `schema: 1`,
`repoCommonDir` = canonical realpath of `git -C <target> rev-parse
--git-common-dir` (shared by all worktrees of the same clone), and
`configSha256` = sha256 of the actual bytes read from the configured file.
Every external command that reads or writes evidence verifies this binding;
push/publish action intents (`repoBinding`) carry the same identity. Swapping configs or evidence between repos, changing config bytes,
moving or re-cloning the target, or reusing the same SHA/slug in another repo
fails named (`FAIL BINDING` / `BINDING`) without side effects. Same-repo
worktrees keep the same common-dir binding. This identity does not prove
authorship cryptographically; the trust boundary is the local trusted
Coordinator and host interface.

Re-binding and re-preparing old evidence: old evidence bound to another
common-dir/config digest is rejected, not auto-rebound. Preserve/archive the
old `<root>/.rope/issues/<slug>/` directory outside the active evidence tree,
create a fresh issue directory with the same or new manifest and canonical
Verifier verdict, obtain fresh host-verified acceptance evidence, then run
`prepare` to write the new `repo-binding.json`. Historical same-repo evidence
without `repo-binding.json` may continue only when the same report bytes can be
rebound by re-running `prepare` in external mode against the authoritative
host receipt and existing output bytes agree; a legacy dispatch lacking
`verifierReceipt` still fails by name. Never copy old approvals, dispatch,
verdict, binding, intents, receipts, or resolutions between repos/configs.

When an action result is unknown, the manual recovery rules remain
`record-receipt` and `release-intent`; in external mode add the same explicit
`--repo <target> --config <file> --evidence-root <root>` context (plus
`--issue <slug>` for ambiguous paths). Recovery rejects `FAIL BINDING` if the
target/config/evidence binding changed; restore the exact target/config identity
or re-accept and re-prepare fresh evidence before recording any receipt or
release. Never edit or move old intent files.

For a real host configuration example (including the host-preset dispatch
commands and read-only receipt lookup), see the package README. Keep
`dispatch.verifyReceiptCommand` as the host's read-only authoritative lookup
configured by `detect-harness.mjs`; it must require `ok:true` plus a completed/
succeeded dispatch, worker, and projection record matching the task/dispatch/
handle and configured verifier seat. Project `check`, `versionCommand`, and
`publishCommand` remain project- and management-defined and non-destructive
until explicit approval.

- `dry-run --repo <path>`: validate config and issue manifests without git or
  checks, aggregating independent config and manifest failures.
- `preflight --coordinator <path> --issue <slug>`: validate config and the
  coordinator-side issue manifest without running checks or authorizing
  delivery, reject a protected manifest tracked in coordinator HEAD/index or
  committed on the target main branch, print `PASS PROTECTED` paths
  (`.rope/config.json`, the issue `manifest.json`, config `checkScripts`), and
  freeze `PASS MANIFEST <slug>: coordinator-side sha256=<hex>`. It reads no
  unrelated branch refs, so old branches keep historical manifest copies while
  the cleaned target continues.
- `prepare --coordinator <path> --issue <slug> --candidate-sha <sha>
  --evidence <json>`: validate config, issue manifest, candidate commit,
  frozen criterion blobs, evidence including `verifierReceipt`, host-verified
  completed/succeeded verifier dispatch and seat identity, the canonical
  Verifier handoff conclusion, and optional explicit authorization. After
  those validations pass and before writing anything, `prepare` executes the
  configured `config.check` in a temporary detached worktree at the exact
  candidate SHA, removes that worktree, and records `projectCheck` (schema,
  candidate SHA, config bytes SHA-256, command, verdict SHA-256, result,
  exitCode, signal) in `dispatch.json`; empty `config.check` records
  `result:"not-configured"` with null exitCode/signal. Non-zero exit, signal,
  or launch failure fails `FAIL CHECK` and writes no evidence.

  The Verifier writes the canonical verdict and settles with
  the host first; `prepare` runs after that settlement and never writes,
  fabricates, or promotes a verdict by itself. The independent
  Verifier owns direct creation of the canonical merge evidence file
  `.rope/issues/<slug>/verdict-<candidateSha>.md`; the path itself is
  candidate-bound.

  `prepare` rejects `evidence.verdictFile` whenever present
  (with a hint that the Verifier must write the canonical handoff directly),
  never creates, copies, wraps, or rewrites that file, never synthesizes
  metadata headers, and requires the canonical file to already exist. It
  reads the existing bytes and the report must carry one unambiguous explicit
  conclusion line in controlled grammar: `VERDICT: PASS` or `VERDICT: FAIL`
  (case, whitespace, full-width colon, markdown emphasis, or optional heading
  variations allowed; optional `--` reason), standalone `PASS` or `FAIL`, or
  standalone `验收通过`, `验收失败`, `验收不通过`, or `验收未通过`; extra
  heading/title or blank lines before it are tolerated with a `FORMAT
  (advisory)` notice. Empty reports, ambiguous body prose, missing or
  non-formal conclusions, quotes/examples/transcriptions, fenced, quoted,
  bulleted, or indented blocks, and duplicated or conflicting conclusions fail
  before any write.

  Any metadata lines already present in the canonical file
  must agree with this candidate SHA, manifest hash, and verifier handle;
  explicit conflicts reject instead of rewriting the file. `prepare`
  preserves the canonical file's raw bytes verbatim, writes existing-format
  `dispatch.json` with `verdictSha256` computed only from those existing bytes,
  and writes per-action `approval-<action>.json` when authorized. A FAIL
  verdict cannot pass G1, and binding metadata plus independent seat identity
  remain required. G1 parses the same conclusion grammar after any metadata
  header, so body references never count as a conclusion. G1/H1 (used by
  prepare/push/publish acceptance) accept
  headerless canonical evidence only when `dispatch.json` records a matching
  `verdictSha256` and dispatch candidate, manifest, and handle facts are valid;
  legacy headed evidence without a digest remains readable through matching
  metadata header lines only when `dispatch.json` carries a host-verified
  `verifierReceipt` matching `handles.verifier`. Historical evidence may
  continue only when the same existing report bytes can be rebound through
  `prepare` to the authoritative host receipt; an old verdict conclusion or
  legacy dispatch without `verifierReceipt` is never promoted to new
  acceptance and fails `H1`/`prepare` by name.

  Provenance limitation: these files are coordinator-
  side local files; the gate verifies canonical handoff location,
  candidate/manifest/handle facts, digest integrity, and prepare-recorded
  `projectCheck` bindings (actual configured-check execution in an isolated
  exact-candidate worktree; stale/copied/missing records fail G1), but it cannot
  cryptographically authenticate the file author or prevent a deliberate
  Coordinator from writing coordinator-side files, and it claims no host
  attestation.
  Stronger machine proof requires a separately approved host-attestation or
  signed-artifact contract.

  It never runs delivery, changes the main branch,
  or rewrites the manifest/criteria. Validation aggregates independently
  evaluable failures across config, evidence, candidate, manifest, verdict,
  authorization, and existing-output conflicts; any failure writes no file
  and prints an actionable `HINT <label>:` line. Existing identical evidence
  is left unchanged; differing existing `dispatch.json` or approval targets
  are rejected without writing any file and never overwrite a changed
  canonical verdict.
- `merge --repo <target-worktree> --target-branch <branch> --candidate-sha
  <full-40-or-64-hex-sha>` (or `--coordinator <target-worktree>`): local
  landing consumes the exact full commit SHA passed by upstream independent
  acceptance; it rejects branch names, tags, abbreviated SHAs, and full SHAs
  that do not resolve to an exact commit object (annotated tags, trees, blobs,
  missing objects) with `FAIL CANDIDATE`. It accepts no `--issue`, `--approval`,
  `--candidate <path>`, `--waive`/`--reason`, `--check-only`, `--config`, or
  `--evidence-root`; no config, manifest, verdict, approval, evidence, ledger,
  waiver, or configured project check is read or written, and no merge
  intent/receipt/resolution/check-cache/override file is created. Errors name
  the actual target worktree path and never fall back to the caller cwd.
  It performs one operator command with at most five underlying `git`
  subcommands on success:
  1. `git status --porcelain=v2 --branch --untracked-files=all --ignored=no -z`
     snapshots the checked-out branch and cleanliness; wrong branch/detached HEAD
     fails `FAIL BRANCH`, and staged, unstaged, or non-ignored untracked paths
     fail `FAIL WORKTREE` with readable path names. Git-ignored files are
     allowed and left intact; merge never clears, stashes, or overwrites user
     files.
  2. `git rev-parse --verify --end-of-options <sha>^{commit}` verifies the exact
     commit object and rejects anything that peels to a different SHA.
  3. `git merge-base --is-ancestor <current-HEAD> <candidate>` enforces
     fast-forward only; divergent or already-ahead targets fail
     `FAIL FAST-FORWARD` without moving refs.
  4. `git merge --ff-only --no-overwrite-ignore <candidate>` fast-forwards the
     checked-out target branch without creating a merge commit; a merge failure
     (including an ignored-file collision) fails `FAIL MERGE` and preserves user
     files and refs.
  5. Final `git status --porcelain=v2 --branch --untracked-files=all
     --ignored=no -z` rechecks branch, dirty paths, and exact HEAD; mismatch
     fails `FAIL HEAD`/`FAIL BRANCH`/`FAIL WORKTREE` instead of success. Only
     exact final HEAD equal to the candidate SHA on the requested branch prints
     `MERGED <branch> <old-sha> -> <candidate-sha>` and exits 0; already at the
     candidate SHA is idempotent success. Failures exit 1 with a named
     `FAIL <label>` and `HINT <label>` where actionable.
  Legacy pending `intent-merge-*.json` records from earlier gate versions remain
  recoverable through `record-receipt` and `release-intent` even though new
  merge runs no longer create merge ledgers. Any `.rope/issues/*/manifest.json`
  committed in coordinator HEAD/index or target branch still blocks
  `preflight`/`prepare`/`push`/`publish` (not local merge, which reads no
  manifest); unrelated historical branches do not participate. `push`/`publish`
  retain all their existing approval, acceptance, manifest, protected-path,
  config, binding, intent/receipt/override, and recovery gates.
- `push --coordinator <path> --approval <file>`: requires current branch =
  configured main branch, clean worktree (no tracked changes or untracked files
  besides local `.rope/` content and untracked `AGENTS.override.md`), HEAD equal
  to approval `sha`, approval `action:"push"` and matching `targetBranch`, and
  fresh independent acceptance for the current HEAD SHA through the same
  G1/G2/G3/G4/H1/BINDING evaluation used by prepare/push/publish (including canonical
  `verdict-<HEAD>.md` PASS, dispatch/evidence binding, host receipt and verifier
  seat/handle, frozen manifest, repo/config/evidence binding, and candidate
  identity, including `projectCheck` bound to the same candidate/config/command/
  verdict digest and passed or legacy empty-skip result); then runs `git push
  <delivery.remote|origin> <mainBranch>`. Push does not execute `config.check`
  again. Missing, boolean, or wildcard approval evidence refuses before any
  external action.
  Independently evaluable branch, clean-tree, HEAD, approval, and acceptance
  failures aggregate as `FAIL <id>` plus `HINT <id>` before intent creation,
  override consumption, receipt writes, or any push.
- `publish --coordinator <path> --approval <file>`: requires current branch =
  main branch, clean worktree, HEAD equal to approval `sha`, approval
  `action:"publish"` and matching `targetBranch`, and the same fresh
  independent acceptance for the current HEAD SHA (including the matching
  `projectCheck` record) before any intent, override consumption, receipt, or
  publish side effect. Requires non-empty
  `delivery.versionCommand` and `delivery.publishCommand`; approval `version`
  must equal `versionCommand` output, approval `tag` must equal
  `${delivery.tagPrefix}${version}` and point to HEAD, and a configured config
  `check` must exit 0. An empty config `check` reports `SKIP CHECK:
  未配置项目检查` and continues without recording a check PASS. Then runs
  `delivery.publishCommand` in the main checkout. Commands are configured,
  never hard-coded to npm or a repository. Static branch, clean-tree, HEAD,
  approval, acceptance, and configured-command failures aggregate before any
  configured command runs; version, tag, and check failures aggregate before
  `delivery.publishCommand` runs.

## Approval Evidence

Coordinator writes approval evidence only after explicit user consent:
handwritten `.rope/issues/<slug>/approval.json`, or per-action
`approval-<action>.json` generated by `prepare`. Push and publish read the
chosen file with `--approval <path>`; local merge accepts no approval flag,
does not read approval files, and consumes only the explicit accepted SHA.
`prepare` may still record scoped authorizations for historical/audit evidence,
but those files do not gate local merge.

One explicit user consent may cover multiple actions when its scope names
them. Each action records its own approval evidence with the matching `action`
and may cite the same authorization; within that authorized scope, do not ask
again. Consent to a task or change does not by itself authorize delivery. Old
approvals, and approvals for a different action or outside the consent's scope,
cannot be reused.

Required fields: `action` (`push` or `publish` for gate-consumed approvals;
`prepare` can still record historical `merge` approvals for audit, but local
merge never reads them), `sha` (full 40/64 hex commit SHA bound exactly to
candidate or current HEAD), `approvedBy` (non-empty
user identifier), `quote` (non-empty user authorization words; wildcard `*` and
boolean placeholders are rejected), `approvedAt`
(strict ISO 8601 time, rejecting calendar/time overflow), and `targetBranch`
(default `delivery.mainBranch`, `main` by default, and must match the
configured main branch). `publish` additionally requires non-empty `version`
and `tag`. Optional `expiresAt` must be a valid strict ISO time and not in the
past. Missing, invalid, expired, or mismatched action/SHA/branch/version/tag
fails by name and performs no action.

### Approval Inheritance (one documentation follow-up)

An approved action may be inherited by exactly one direct documentation
follow-up commit. The new approval file names the prior approval in
`inheritsFrom` (issue-relative path, not a wildcard or self-reference). The gate
revalidates the lineage and rejects unless all of these hold:

- same action; prior approval has no `inheritsFrom` (multi-hop chains reject);
- same target object: target branch, plus identical publish `version`/`tag` and
  identical `remote` when either approval records one;
- identical consent fields: `approvedBy`, `quote`, `approvedAt`, and `expiresAt`
  when present;
- the new SHA differs from the parent SHA and is a direct single-parent child
  with exactly one commit between parent and child;
- the commit diff is non-empty, every changed path is allowed by
  `delivery.docPaths`, and no changed path is protected (`.rope/config.json`,
  any `.rope/issues/*/manifest.json`, or `checkScripts`).

The prior approval file and candidate relationship stay unchanged. Push and
publish re-verify the new target SHA (HEAD SHA) through the shared
G1/G2/G3/G4/H1/BINDING acceptance path with a fresh independent verdict; old
parent or other-SHA acceptance never passes a new SHA, and any failure blocks
before intent creation, override consumption, receipt writes, or side effects.
`prepare` writes `approval-<action>-<newSha>.json` when rebinding a valid
follow-up; it never consumes the override. When push/publish executes, the gate
reserves `approval-override-<action>-<parentSha>.json` exclusively once and
records `originalApproval`, `originalApprovalSha256`, `originalSha`, `newSha`,
action and target, `usedAt`, and the required human semantic-review note. A
second inheritance from the same parent, or any attempt to reuse the consumed
override, fails before side effects. Local merge accepts no approval and
consumes no override; `prepare` may still record a merge authorization for
audit/history, but it does not gate local merge. The gate cannot judge prose
semantics; Coordinator/audit must manually confirm the documentation commit
directly corresponds to the action's actual object/result before relying on the
override. Approval results are recorded only when the action completes (see
Action Intent and Recovery).

### Action Intent and Recovery

`push` and `publish` persist an exclusive intent before any external side
effect and never auto-retry, auto-clear, or repeat an action whose result is
unknown. Local exact-SHA `merge` writes no intent/receipt/resolution, check
cache, waiver, or approval-override file; legacy pending/receipt merge records
created by earlier gate versions remain recoverable with the same rules and
schemas. Per-issue evidence files under `.rope/issues/<slug>/`:

- Immutable initial intent: `intent-<action>-<sha>.json` (retry after a proven
  release uses `intent-<action>-<sha>-attempt-<n>.json`), with `schema`, `action`,
  `sha`, `state:"pending"`, `createdAt`, approval binding, and action target
  facts: push records `remote`/`targetBranch`/`previousSha`; publish records
  `targetBranch`/`previousSha`/`version`/`tag`; legacy merge intents record
  `previousSha`/`targetBranch`/`targetRef`. Existing unresolved intent blocks
  retry of that action; existing receipt or completed intent blocks repeating
  that action.
- Completion result is recorded only after the real action succeeds:
  `receipt-<action>-<sha>.json` contains real action/SHA/target facts and
  `completedAt` (`push` also `remote`/`targetBranch`; `publish` also
  `targetBranch`/`version`/`tag`; legacy merge also
  `candidateSha`/`previousSha`/`targetBranch`). The audit decision is
  `resolution-<intent-suffix>.json` with `resolution:"completed"` or
  `"released"`. The original intent file bytes always remain unchanged.
- If a receipt write fails after the action happened, the gate exits nonzero,
  does not print the success line, and prints `RECOVERY RECEIPT: <json>` plus
  instructions. Retrying the action is blocked by the unresolved intent.
- Manual recovery after crash, exit, receipt failure, restart, or unknown
  outcome: run `record-receipt --file <issueDir>/receipt-<action>-<sha>.json
  --payload-file <json>` (`--coordinator/--issue` optional when the file path
  supplies the issue location; in external mode pass `--repo <target-repo>
  --config <file> --evidence-root <root>` together, plus `--issue <slug>` when
  the path is ambiguous, and the gate verifies the evidence and intent
  `repoBinding`). The payload must match the persisted intent's
  action, SHA, target object, and a valid `completedAt` not earlier than intent
  creation. Registration writes the receipt and completed audit resolution,
  leaves the original intent untouched, and is idempotent when repeated with
  the same result. Any altered receipt/payload, already released intent,
  missing intent, or conflicting resolution is rejected (`FAIL RECOVERY`).
- Only with evidence proving no effect may a human release an unresolved
  intent: `release-intent --coordinator <path> --issue <slug> --intent
  <intent-...json> --evidence-file <json>` (external mode uses `--repo
  <target-repo> --config <file> --evidence-root <root> --issue <slug>` and
  enforces the same binding). Evidence requires `verifiedBy`
  (non-wildcard), valid ISO `verifiedAt`, `reason`, and concrete `evidence`;
  optional `action`/`sha`/target fields must match the intent. Merge release
  rejects when the target ref equals the intent SHA or moved away from the old
  ref; push release rejects when the remote branch already points at the
  intent SHA. Success writes a `released` resolution without clearing the
  intent and permits a fresh attempt (`attempt-2`). Conflicting or repeated
  different evidence is rejected; repeating the identical evidence is
  idempotent. The gate trusts the recorded human evidence for publish state it
  cannot query itself; it verifies structured fields and local git/remote
  conflicts.

### Prepare Evidence Input

`prepare --evidence <json>` reads an object explicitly supplied by the
Coordinator:

- `handles`: `{ executor, verifier, orchestrator? }` non-empty role handles;
  `verifier` must differ from `executor` and from any `orchestrator` handle
  (`orchestrator` may be `null` when absent).
- `verifierReceipt`: `{ dispatchId, taskId, handle, host?, agent?, model?,
  effort? }` copied from the authoritative host verifier dispatch receipt;
  `handle` must equal `handles.verifier` and the host lookup must prove a
  completed, succeeded dispatch and a configured verifier seat. Missing fields
  fail by their full path (`evidence.verifierReceipt.<field>`); caller-filled
  receipt data without host lookup or `dispatch.verifyReceiptCommand` fails
  closed.
- `seats`: object recorded in `dispatch.json` (for example
  `{ "executor": 1, "verifier": 1 }`).
- `model`, `segment`: non-empty strings recorded in `dispatch.json`.
- `projectCheck`, `check`, `checkResult`, `checkPassed`, and `configCheck` are
  not accepted in the evidence object: when present, `prepare` fails with an
  explicit hint. Only `prepare` records project check results after executing
  `config.check` itself against the exact candidate SHA; caller-supplied check
  claims never pass.
- `verdictFile` is not accepted: when present, `prepare` fails with an
  explicit hint. The independent Verifier writes the canonical handoff report
  directly to `.rope/issues/<slug>/verdict-<candidateSha>.md` (candidate-bound
  path); Coordinator/prepare never supplies, copies, wraps, or rewrites
  verifier evidence. `prepare` requires that file to already exist and never
  creates it. It validates the report's conclusion with the same controlled
  grammar as G1: one unambiguous explicit conclusion line `VERDICT:
  PASS`/`VERDICT: FAIL` (with formatting variants and optional `--` reason),
  standalone `PASS`/`FAIL`, or standalone `验收通过`/`验收失败`/`验收不通过`/
  `验收未通过`; optionally preceded only by format-only heading/title or blank
  lines. Quoted text, examples, transcriptions, inline body references,
  fenced/quoted/bulleted/indented blocks, empty files, and multiple or
  conflicting conclusions are rejected. Any metadata lines already present
  are validated against this candidate SHA, manifest hash, and verifier
  handle; explicit conflicts reject the run. `prepare` preserves the canonical
  file's raw bytes verbatim and computes `verdictSha256` only from those
  existing bytes. Read-only dispatch where the Verifier cannot write that
  coordinator-side path cannot produce machine-bound acceptance evidence;
  Coordinator reports `blocked` instead of saving on the Verifier's behalf or
  supplying a report file. Historical headed evidence without a digest remains
  readable through metadata header consistency rules.
- `authorization` (optional): explicit user consent. When present it requires
  non-empty `actions` (unique subset of `merge`, `push`, `publish`),
  `approvedBy`, `quote`, and strict ISO `approvedAt`; optional `expiresAt`
  must be strict ISO and not in the past. Any action list including `publish`
  also requires non-empty `version` and `tag`. Only listed actions produce
  `approval-<action>.json`; `merge` never expands to `push`. Push/publish
  consume their own approvals; local merge reads no approval file. Without
  `authorization`, no approval file is written.

All inputs and output bytes are validated before any write. Existing target
files with identical bytes stay unchanged (idempotent rerun); a differing
existing `dispatch.json` or approval target rejects the run before writing any
file, except one valid documentation-follow-up rebind: when the prior prepared
candidate has a single non-empty follow-up commit that touches only
`delivery.docPaths` with no protected path, preserving prior consent fields and
action/target binding, `prepare` archives the prior binding as
`dispatch-<oldSha>.json`, writes the new `dispatch.json` for the new candidate,
and writes `approval-<action>-<newSha>.json` with `inheritsFrom` naming the
unchanged prior approval. It still requires a fresh independent verdict for
the new SHA; an old verdict or old verdict bytes copied to the new path never
pass. `prepare` never overwrites a changed canonical verdict file.

```json
{
  "handles": { "executor": "exec-1", "orchestrator": "orch-1", "verifier": "ver-1" },
  "verifierReceipt": {
    "dispatchId": "ctx-host-dispatch",
    "taskId": "task-host-verifier",
    "handle": "ver-1"
  },
  "seats": { "executor": 1, "verifier": 1 },
  "model": "provider/model",
  "segment": "slice-1",
  "authorization": {
    "actions": ["merge"],
    "approvedBy": "user:alice",
    "quote": "Merge the verified candidate into main.",
    "approvedAt": "2026-12-28T10:00:00+08:00",
    "expiresAt": "2026-12-29T10:00:00+08:00"
  }
}
```

## Dispatch Seat Selection Tool

`rope-init` installs `.rope/scripts/dispatch-seat.mjs` byte-for-byte from the
sibling `skills/rope-go/scripts/dispatch-seat.mjs` and keeps it executable. The
public commands are only `preview`, `dispatch`, and `--help`; `record`,
`history`, `unfreeze`, shared state, locks, migrations, capability probes,
receipt parsing, result classification, and automatic seat fallback are removed.
`--repo <root>` defaults to the current directory and identifies the initiating
worktree; `--json` emits machine-readable results.

- `preview --repo <root> --role <executor|executorText|orchestrator|verifier> --terminal <new|handle> --keep-open <keep|close>`
  is an on-demand lookup, not a mandatory pre-dispatch round: run it when the
  coordinator needs the `idle-subagents:` list to choose a handle or wants to
  inspect seat/argv before a risky dispatch; `dispatch` performs the same
  selection and validation itself. preview prints the selected seat
  (`host/model`), harness, complete harness argv, cwd, and skipped seats
  without starting anything or mutating files; `family` and `thinking` are shown
  in the `seat` object of `--json` output. `--worktree`, `--spec-file`, and
  `--title` are accepted; preview without them shows `current`,
  `<spec-file>`/`<spec>`, and the inferred title so the shape matches a real
  dispatch. For templates with `{launchTarget}`, preview queries the host tables
  and prints one `idle-subagents:` line listing each idle handle and its last
  title (JSON: `idleSubagents`); `(none)` means no resumable subagent. preview
  never checks `AGENTS.override.md`.
- `--terminal` and `--keep-open` are required on both commands with no default.
  `--terminal new` launches a fresh subagent; `--keep-open keep` adds the host
  keep-open flag and `close` omits it. Coordinator decides continuation and
  keep-open; the script never picks a handle or reuses automatically, and it
  never releases terminals. Coordinator releases kept terminals when the task
  line ends. For a handle, the script only checks two host tables: the terminal
  must exist as live, connected, and writable, and its agent record must exist
  with state `done`. Missing, exited, unlinked, working, blocked, or waiting
  handles fail explicitly before launch.
- Fixed roles use their configured `agents.<role>` seat. If that seat is marked
  failed in the initiating worktree's local failure file, selection fails with
  an explicit no-available-seat error.
- `verifier` requires `--executor-model <model>`. The script looks up that model
  in the configured `agents` seats and reads its `family` field; unknown models
  and missing or conflicting families are input errors. It scans
  `agents.verifier` in configured order and selects the first seat whose
  `family` differs from the executing model's family and which is not marked
  failed in the local failure file. Same-family seats and active local failures
  are skipped; no candidate is an explicit nonzero error.
- `dispatch --repo <root> --role <role> --terminal <new|handle> --keep-open
  <keep|close> [--executor-model <model>] --worktree <dir> --spec-file
  <path> [--title <text>]` uses the same selection and
  argv as `preview` and starts the harness directly with an argv array, no shell.
  `--worktree` must be an existing directory path, not a `current`/`active`/
  `path:` selector; the child runs with inherited stdout/stderr in that
  directory. For `--terminal new`, dispatch requires a readable non-empty
  `<dir>/AGENTS.override.md` and fails before starting the harness when it is
  missing or empty; `--terminal <handle>` skips that check. `--spec-file` must be
  a readable regular file; `{spec}` is its UTF-8 content as
  one argument and `{specFile}` is its absolute path. `--title` defaults to the
  spec-file basename or role. The script imposes no runtime limit on
  the child, propagates its exit status, and reports start failures, signal
  termination, or nonzero exits clearly. It never modifies the failure file,
  never infers seat failure from output, and never starts another seat after a
  failure. CLI output, exit status, and acceptance reports belong to the caller.
- Local failure state is the initiating worktree's
  `.rope/seat-failures.local.tsv`, independent of the target `--worktree` and of
  the Git common directory. Each non-empty line is exactly three tab-separated
  fields: seat `host/model`, reason, and optional timezone-bearing ISO 8601
  recovery time. Comparison uses the current process clock: a future recovery
  time applies until then and expires naturally; an empty recovery time stays
  failed until the line is deleted. A missing file means no failures. Invalid
  columns, seats, reasons, or times are explicit input errors. Humans add and
  delete lines; the script only reads the file (no writes, locks, event store,
  automatic recording, or output-based inference). Keep the file untracked, for
  example in `.git/info/exclude` or `.gitignore`.

## Worktree Override

`AGENTS.override.md` stays untracked at the worktree root. Generate it with:

```bash
node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file>
```

Run it from the project checkout root that contains the installed
`.rope/scripts/`; pass the destination worktree and an absolute issue-file
path. `<issue-file>` is kept for compatibility and must be a readable regular
file, but its body is ignored: task content and Base/delivery metadata belong
in the dispatch spec/brief passed to `dispatch-seat --spec-file` (or an absolute
issue path in the dispatch message), with at least one of the two carrying the
task. Copy this one-line metadata format into the spec/brief when needed:

```
Base: <sha> | Delivery tool: `<delivery-gate.mjs>` | Target repo: `<repo>` | Delivery config: `<config>` | Evidence root: `<root>` | Issue slug: `<slug>` | Merge evidence: write the final independent verdict directly to `<root>/.rope/issues/<slug>/verdict-<sha>.md` for candidate `<sha>`.
```

Use the `Merge evidence:` clause for Verifier delivery; omit it otherwise.
Resolve the current shell's worktree selector with the host's selector query
instead of parsing paths or listing all worktrees. The destination worktree may
lack uncommitted `.rope/` files.

`<role>` is `executor`, `verifier`, or `orchestrator`. The generator:

- starts from the worktree entry file full text and order, without summarizing
  or rewriting: `<worktree>/AGENTS.md` when present, otherwise
  `<worktree>/CLAUDE.md`;
- deletes only sections the sub-role does not need — for Executor, Verifier,
  and Orchestrator the complete `## 多代理流程` section, subsections included —
  and keeps every other section;
- appends `## Role contract` with `.rope/roles/<role>.md` full text only; it
  writes no `## Task`, issue body, `Base:`, or delivery metadata and no
  credentials;
- refuses to overwrite a tracked `AGENTS.override.md`, otherwise writes
  `<worktree>/AGENTS.override.md` and adds `/AGENTS.override.md` to the shared
  local git exclude (`.git/info/exclude`) without changing existing entries,
  tracked files, or repeating the entry on rerun.

Coordinator and Orchestrator write the override; Executor and Verifier are
read-only and must not modify it. Missing or empty override is reported as
`blocked` (Executor) or `failed` (Verifier); writers do not dispatch a new
subagent on it, and `dispatch-seat dispatch --terminal new` checks it before
starting the harness.

### Shared Read-Only Dispatch

Explicitly read-only tasks, including read-only review, may share a fixed,
stable checkout. The dispatch message carries the absolute role-document and
issue-file paths, target SHA, and read-only scope. Do not run the override
generator, create or overwrite a shared-root override, or use a prompt prefix
that requires reading one. Invalid or missing material, or a checkout HEAD that
differs from the target SHA, stops the task; never downgrade silently.

Writing tasks and uncertain-side-effect tasks (tests that may write caches,
build artifacts, or indexes) use an independent worktree with the generated
override, configured prompt prefix, and existing commit rules; block when the
host cannot isolate it. Generic non-role-kit execution modes stay unchanged.

## Report Collection

Reports land first at the agreed path the dispatch states (an issue record or
dispatch-specified path); when a task forbids writing files, the recipient
returns the complete report in its response and the superior records it in the
issue record or saves the verdict verbatim. A `worker_done` completion notice
is only a notification and normally carries that report path; when writing
files is forbidden, return the complete report verbatim in the response.

Configured host-native
orchestration signals (completion, question, escalation, and stop) only trigger
collection by the direct superior or a parent decision; they are neither
acceptance nor authorization, and a native completion is not automatically a
Rope `ready` or verdict.

A manually launched Coordinator has no worker preamble; it reads its Coordinator
role document (`.rope/roles/coordinator.md`) for host orchestration using the
rendered `dispatch.command`, `dispatch.closeCommand`, and `dispatch.resumeCommand`.
Host-dispatched roles use only the host-injected native orchestration protocol
as the communication entry for dispatch follow-up, delivery confirmation,
questions, escalation, completion, waiting, and recovery; it owns the exact
commands, flags, identifiers, and wait semantics, so project role documents do
not copy or hardcode host CLI commands or flags. `.rope/config.json` `harnesses`
templates are the sole new-dispatch launch configuration; existing-window reply,
follow-up, and recovery remain native host entries. When a host-dispatched role has no usable host-injected protocol, or a manually launched
Coordinator lacks a host capability required by the rendered configuration commands,
stop and report `blocked`; never invent task/dispatch identifiers or signals.

Action receipts use one three-tier vocabulary, defined here and referenced by
role and rope-go documents (do not redefine elsewhere): `confirmed` means the
result is positively verified from host records or execution evidence;
`failed` means a decisive failure returned (normal nonzero exit or explicit
error) with no interruption; `unknown` means interrupted, signaled, timed out,
or host response lost, so the effect may or may not have occurred. For
`unknown`, never rerun a side-effecting action before checking state: use the
host's read-only status/request-status query or receipt file first, replay only
with an idempotent request id when the host provides one, otherwise leave the
result `unknown` for the coordinator to hand-fill the verified conclusion.
Host records marked `unknown`, `failed`, or `stopped` never pass gates.

After an initial or resumed dispatch, confirm delivery once for that round
from receiver input or execution evidence before waiting; if uncertain, record
`unknown` without blind resend.
The superior records task/dispatch identifiers and the report path, then waits
for native signals without a Monitor, observer process, or polling loop. Loss
is not failure; verify residual processes and worktree state before recovery.

On a completion signal, do one 收稿对账 pass: read the report, record
identifiers/path, and mechanically reconcile every Required-evidence item in
the same pass, returning `ok` or bouncing with the exact missing item. Do not
add a separate wait/read round for Return Gate.

For non-main-branch internal tasks, dispatch an independent Verifier only on
trigger: suspicion, high risk, repeated same-class failures, or disputed
evidence. Main-branch delivery still follows `delivery-gate.mjs` and requires
independent Verifier acceptance of the exact candidate commit; do not bypass it.
Continue through `dispatch.resumeCommand`, or redispatch while preserving the
prior record when the host provides no resume command.

## Rendering and Validation

`rope-init` runs `<skill-dir>/scripts/detect-harness.mjs` first to list installed
host presets and agent/model/effort candidates, and preview project static
checks, verification commands, and entrypoints (not executed).

The user chooses only the
dispatch host preset and the coding/reasoning executor, text/office executor,
orchestrator, ordered verifier seats with harness and family, and per-harness
argv templates; automatic family or name inference is not performed; built-in presets auto-fill `command`,
`promptPrefix`, `closeCommand`, and `resumeCommand`, while `dispatch.agent`
derives from selected coding/reasoning `executor.host` and each task uses its
chosen executor seat's host/model/thinking; the agent writes them with `agents`
to `.rope/config.json`.

The user confirms auto-filled values;
advanced overrides and the raw custom path apply only with no known preset or
explicit custom choice. Existing config values are preserved and only missing
fields added; existing custom fields, roles, and config bytes survive installer
reruns. No model, host, thinking, seat order, family, harness template, or
dispatch default is baked into role-kit templates.

Templates use `{{path}}` placeholders, rendered
by `install-roles.mjs` before writing new role files and merging the managed
block into `AGENTS.md`, or into `CLAUDE.md` only when `AGENTS.md` is absent and
`CLAUDE.md` exists.

Native orchestration splits responsibility: the host owns transport, supervised
worker lifecycle, native completion/question/stop signals, release, and
follow-up delivery; Rope owns role contracts, task-document publication review,
report-on-disk evidence, independent verification, and the delivery gate. Do
not start or install a host-bundled orchestration skill to replace these roles.

`install-roles.mjs` requires `agents` and `dispatch` and fails with a named
upgrade hint when missing; `dispatch.resumeCommand: "none"` is valid.
`delivery-gate.mjs` keeps legacy configs without `agents`/`dispatch`/`delivery`
valid and validates each block only when present, including optional
`heterogeneity` and optional `transports`/seat `transport` references;
malformed present fields fail with a named reason. `dispatch-seat.mjs` validates
the selection config separately: it requires `harnesses`, non-empty seat
`harness` references, and direct seat `family` values, and rejects removed
`transports`/`heterogeneity` fields and `dispatch.timeoutMs` with named errors.

Missing/invalid agent/dispatch/delivery/heterogeneity/transports config writes
nothing; post-write dry-run failures leave already-written files in place; the
installer never executes the configured project check during init and reports it
as not executed. Existing `.rope/roles/*.md` files and custom content are
preserved on rerun; installed `.rope/scripts/` copies are refreshed; existing
config values stay while `/rope-init` asks only for missing fields.

`check: ""`
means the project has no runnable check: check fields stay empty, publish
reports `SKIP CHECK: 未配置项目检查`, and no PASS is recorded.
