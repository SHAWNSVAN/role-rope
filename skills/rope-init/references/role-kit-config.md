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
- `dispatch.command`, `dispatch.agent`, `dispatch.promptPrefix`,
  `dispatch.closeCommand`: non-empty strings; `promptPrefix` is the fixed first
  line of worktree dispatch prompts, `closeCommand` releases a settled native
  worker or closes its finished independent session.
- `dispatch.executorSkill` (optional string): Executor/Orchestrator output-style
  skill name, written only by `rope-init` step 7b after explicit consent
  (`i-have-adhd`, MIT, https://github.com/ayghri/i-have-adhd). `install-roles.mjs`
  derives `{{dispatch.executorSkillPrompt}}`: empty when unset, otherwise
  `用 /<skill> skill 输出；Required-evidence 对账表与 errors: N | completed: M/T 优先，不因输出精简省略。`
  Coordinator and Orchestrator role contracts append it to Executor and
  Orchestrator dispatch prompts; Verifier does not receive it, and
  `dispatch-seat.mjs` never reads it.
- `dispatch.resumeCommand`: command to continue or resume a settled/stopped
  worker, or `"none"` when the host provides no supported resume command; rendered as
  `宿主未提供恢复命令，无需执行`, not as an executable command.

## Harness Templates

Each harness is a direct argv string array; the script never builds a shell
string. Templates (`orca-native`, `codebuddy-cli`, `mcode-cli`, `pi-cli`) verified
on 2026-12-30 against Orca 1.4.327 (`orca skills get orchestration`),
CodeBuddy 2.192.0 (`codebuddy --help`), MiniMax Code 0.8.9
(`mcode exec --help`), and Pi 1.12.0 (`pi --help`):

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

Omit turn, step, tool, permission-mode, and session restrictions (`--max-turns`,
`--max-steps`, `--tools`, `--permission*`, `--no-session-persistence`, and
similar flags) and use harness defaults. The sole permission exception is the user-approved CodeBuddy `-y`
(`--dangerously-skip-permissions`) in `codebuddy-cli` for headless read-file and
report-write in a trusted or isolated workspace; it skips per-action permission
checks for that run, so never copy it to other harnesses. No template may add
hidden equivalent limits or a runtime timeout. Existing-window reply, follow-up,
and recovery stay native host entries.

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
`.rope/issues/` evidence conventions, and git. Local merge rejects every staged,
unstaged, and non-ignored untracked path (git-ignored files are allowed and never
overwritten).

## Delivery Gate

Main-branch local merge uses `.rope/scripts/delivery-gate.mjs`; feature-branch
operations do not use this gate. Local merge takes an explicit target worktree,
target branch, and independently accepted full commit SHA, and reads neither
config nor evidence. Run `preflight`, `prepare`, and `merge` in order and
consume only their named PASS/FAIL summary, HINT guidance, and exit status; do not
duplicate dirty-tree or diff checks by hand; see
`rope-go/references/execution-rules.md` Delivery gate.

Removed flags such as `--check-only`, `--candidate <path>`, `--waive`/`--reason`,
`--approval`, `--issue` on `merge`, and `--config`/`--evidence-root` on `merge`
fail with `FAIL ARGS`.

### External Child Repository Delivery (M5/C4)

Default same-repo mode uses `<repo>/.rope/config.json` and evidence under
`<repo>/.rope/issues/<slug>/`. External child mode passes `--repo <target-repo>`
plus paired `--config <config-file>` and `--evidence-root <root>` on every
evidence command (`preflight`, `prepare`); passing only one fails. A child repo
without `.rope` never inherits parent config and the gate never creates
`<target>/.rope`. Evidence stays under `<root>/.rope/issues/<slug>/`; Git
refs/checks and `check`/`checkScripts` use the target repo. Local `merge` is not
an external-mode command: it takes only `--repo`/`--coordinator`,
`--target-branch`, and `--candidate-sha <full-sha>`.

Executable same-repo entry (ordinary project with `.rope/`):

```bash
node .rope/scripts/delivery-gate.mjs preflight --coordinator <repo> --issue <slug>
node .rope/scripts/delivery-gate.mjs prepare --coordinator <repo> --issue <slug> \
  --candidate-sha <sha> --evidence <evidence.json>
node .rope/scripts/delivery-gate.mjs merge --repo <repo> --target-branch <branch> \
  --candidate-sha <full-sha>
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
```

Binding: `prepare` writes `repo-binding.json` under
`<root>/.rope/issues/<slug>/` with
`schema: 1` and `repoCommonDir` = canonical realpath of `git -C <target>
rev-parse --git-common-dir` (shared by all worktrees of one clone). Every
external evidence command verifies it; cross-repo evidence, moved/re-cloned
targets, or reused SHA/slug in another repo fail named `FAIL BINDING` /
`BINDING` without side effects. Trust boundary is the local Coordinator and
host interface, not cryptographic authorship proof.

Re-binding: old evidence bound to another `repoCommonDir` is rejected, not
auto-rebound. Archive `<root>/.rope/issues/<slug>/`, create a fresh issue
directory with the same or new manifest and canonical Verifier verdict, then
run `prepare`. Never copy old approvals, dispatch, verdict or binding between
repos.

- `preflight --coordinator <path> [--issue <slug>]`: validate config and
  protected paths (`.rope/config.json`, the issue `manifest.json`, config
  `checkScripts`), print `PASS PROTECTED`, and with `--issue` validate the
  coordinator-side manifest (`PASS MANIFEST <slug>`) without freezing a hash.
  Reject a protected manifest tracked in coordinator HEAD/index or committed on
  the target main branch; unrelated historical branches are ignored.
- `prepare --coordinator <path> --issue <slug> --candidate-sha <sha>
  --evidence <json>`: validate config, issue manifest, candidate commit,
  criterion blobs at the candidate, required evidence fields, the canonical
  Verifier conclusion, and optional explicit authorization. Before writing,
  run `config.check` in a temporary detached worktree at the exact candidate
  SHA, remove it, and record `projectCheck` (schema, candidate SHA, command,
  verdict SHA-256, result, exitCode, signal) in `dispatch.json`; empty
  `config.check` records `result:"not-configured"` with null exitCode/signal.
  Non-zero exit, signal, or launch failure fails `FAIL CHECK` and writes no
  evidence.

  The Verifier writes the canonical verdict and settles with
  the host first; `prepare` runs after that settlement and never writes,
  fabricates, or promotes a verdict by itself. The independent
  Verifier owns direct creation of the canonical merge evidence file
  `.rope/issues/<slug>/verdict-<candidateSha>.md`; the path itself is
  candidate-bound.

  `prepare` rejects `evidence.verdictFile` whenever present and requires the
  canonical file `.rope/issues/<slug>/verdict-<candidateSha>.md` to already
  exist; it never creates, copies, wraps, or rewrites it. The report must carry
  one unambiguous explicit conclusion line in controlled grammar: `VERDICT: PASS` or `VERDICT: FAIL` (case, whitespace, full-width colon, markdown
  emphasis, or optional heading variations allowed; optional `--` reason),
  standalone `PASS` or `FAIL`, or standalone `验收通过`, `验收失败`, `验收不通过`,
  or `验收未通过`; extra heading/title or blank lines before it are tolerated
  with a `FORMAT (advisory)` notice. Empty reports, ambiguous body prose,
  quotes/examples/transcriptions, fenced, quoted, bulleted, or indented blocks,
  and duplicated or conflicting conclusions fail before any write.

  `prepare` preserves the canonical file bytes verbatim, writes
  `dispatch.json` with `verdictSha256` from those bytes, and writes
  `approval-merge.json` when authorized. A FAIL verdict cannot pass `prepare`.

  Provenance limitation: these are coordinator-side local files; the gate
  verifies canonical handoff location, candidate/manifest facts, and digest
  integrity, not file authorship or host attestation.

  It never runs delivery, changes the main branch, or rewrites the manifest;
  validation aggregates independently evaluable failures and any failure
  writes no file with an actionable `HINT <label>:` line. Existing identical
  evidence is left unchanged; differing existing `dispatch.json` or approval
  targets are rejected without writing.
- `merge --repo <target-worktree> --target-branch <branch> --candidate-sha
  <full-40-or-64-hex-sha>` (or `--coordinator <target-worktree>`): local landing
  consumes the exact full commit SHA from upstream independent acceptance;
  branch names, tags, abbreviated SHAs, and non-commit objects fail
  `FAIL CANDIDATE`. Accepts no `--issue`, `--approval`, `--candidate <path>`,
  `--waive`/`--reason`, `--check-only`, `--config`, or `--evidence-root`; reads
  no config, manifest, verdict, approval, evidence, or check. Errors name the
  actual target worktree path, never cwd. One operator command with at most
  five `git` subcommands on success:
  1. `git status --porcelain=v2 --branch --untracked-files=all --ignored=no -z`
     — wrong branch/detached HEAD fails `FAIL BRANCH`; staged, unstaged, or
     non-ignored untracked paths fail `FAIL WORKTREE`. Git-ignored files are
     allowed and left intact.
  2. `git rev-parse --verify --end-of-options <sha>^{commit}` — exact commit
     object only.
  3. `git merge-base --is-ancestor <current-HEAD> <candidate>` — fast-forward
     only; divergent or already-ahead targets fail `FAIL FAST-FORWARD`.
  4. `git merge --ff-only --no-overwrite-ignore <candidate>` — failure
     (including ignored-file collision) fails `FAIL MERGE`, preserving user
     files and refs.
  5. Final `git status --porcelain=v2 --branch --untracked-files=all
     --ignored=no -z` — mismatch fails `FAIL HEAD`/`FAIL BRANCH`/`FAIL WORKTREE`.
     Only exact final HEAD equal to the candidate on the requested branch
     prints `MERGED <branch> <old-sha> -> <candidate-sha>` and exits 0; already
     at that SHA is idempotent success. Failures exit 1 with named `FAIL <label>` and `HINT <label>` where actionable.
  Any `.rope/issues/*/manifest.json` committed in coordinator HEAD/index or
  target branch still blocks `preflight`/`prepare` (not local merge); unrelated
  historical branches do not participate.

## Approval Evidence

Coordinator writes `approval-merge.json` via `prepare` only after explicit user
consent; local merge reads no approval file and consumes only the accepted SHA.
Consent to a task or change does not authorize delivery, and old or
out-of-scope approvals cannot be reused.

Generated fields: `action` (`merge`), `sha` (full 40/64 hex candidate SHA),
`approvedBy` (non-empty user identifier), `quote` (non-empty authorization
words; wildcard `*` and boolean placeholders rejected), `approvedAt` (strict
ISO 8601 time), `targetBranch` (default `delivery.mainBranch`, `main`; must
match configured main branch), optional `expiresAt` (strict ISO, not in the
past). Missing, invalid, expired, or mismatched fields fail by name and write
nothing.

### Prepare Evidence Input

`prepare --evidence <json>` reads an object explicitly supplied by the
Coordinator:

- `handles`: object with `executor` and `verifier`; optional `orchestrator` is
  recorded when present.
- `seats`, `model`, `segment`: required fields recorded in `dispatch.json`.

Only required-field presence is checked; detailed field-shape checks and host
dispatch lookup are removed. Missing required fields or forbidden fields fail
by name and require refilling the evidence JSON.
- `projectCheck`, `check`, `checkResult`, `checkPassed`, and `configCheck` are
  not accepted in the evidence object: when present, `prepare` fails with an
  explicit hint. Only `prepare` records project check results after executing
  `config.check` itself against the exact candidate SHA; caller-supplied check
  claims never pass.
- `verdictFile` is not accepted: when present, `prepare` fails with an
  explicit hint. The independent Verifier writes the canonical handoff report
  directly to `.rope/issues/<slug>/verdict-<candidateSha>.md`; `prepare`
  validates its conclusion with the same grammar as above and preserves its
  raw bytes verbatim for `verdictSha256`. Read-only dispatch where the Verifier
  cannot write that coordinator-side path cannot produce machine-bound
  acceptance evidence; Coordinator reports `blocked` instead of saving on the
  Verifier's behalf or supplying a report file.
- `authorization` (optional): explicit user consent. When present it requires
  non-empty `actions` (only `merge`), `approvedBy`, `quote`, and strict ISO
  `approvedAt`; optional `expiresAt` must be strict ISO and not in the past.
  `merge` produces `approval-merge.json`; local merge reads no approval file.
  Without `authorization`, no approval file is written.

All inputs and output bytes are validated before any write; existing identical
files stay unchanged, differing `dispatch.json` or approval targets reject the
run, and `prepare` never overwrites a changed canonical verdict.

```json
{
  "handles": { "executor": "exec-1", "orchestrator": "orch-1", "verifier": "ver-1" },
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

`rope-init` installs `.rope/scripts/dispatch-seat.mjs` byte-for-byte from
`skills/rope-go/scripts/dispatch-seat.mjs` and keeps it executable. Public
commands: `preview`, `dispatch`, `--help`. `--repo <root>` defaults to cwd and
identifies the initiating worktree; `--json` emits machine-readable output.

- `preview --repo <root> --role <executor|executorText|orchestrator|verifier>
  --terminal <new|handle> --keep-open <keep|close>` is an on-demand lookup
  (not mandatory): prints selected seat (`host/model`), harness, argv, cwd,
  skipped seats, and `family`/`thinking` in `--json` `seat`, without starting
  anything or checking `AGENTS.override.md`. `--worktree`, `--spec-file`, and
  `--title` are accepted; omitted ones show `current`, `<spec-file>`/`<spec>`,
  and the inferred title. For `{launchTarget}` templates, preview queries host
  tables and prints one `idle-subagents:` line (JSON: `idleSubagents`); `(none)`
  means no resumable subagent.
- `--terminal` and `--keep-open` are required with no default. `--keep-open keep` adds the host keep-open flag; `close` omits it. The script never picks
  or releases handles: Coordinator decides continuation and releases kept
  terminals when the task line ends. For a handle, the script checks two host
  tables — terminal live/connected/writable and agent record state `done`;
  missing, exited, unlinked, working, blocked, or waiting handles fail before
  launch.
- Fixed roles use `agents.<role>`; a seat marked failed in the initiating
  worktree's local failure file yields an explicit no-available-seat error.
  `verifier` requires `--executor-model <model>`: the script looks up that
  model's `family` in configured `agents`, scans `agents.verifier` in order,
  and selects the first seat with a different `family` and no active local
  failure. Unknown models, missing/conflicting families, or no candidate are
  input errors.
- `dispatch --repo <root> --role <role> --terminal <new|handle> --keep-open
  <keep|close> [--executor-model <model>] --worktree <dir> --spec-file
  <path> [--title <text>]` uses the same selection and argv and starts the
  harness directly with an argv array, no shell. `--worktree` must be an
  existing directory path, not `current`/`active`/`path:`; the child inherits stdout/stderr
  there. `--terminal new` requires a readable non-empty
  `<dir>/AGENTS.override.md` before launch; `--terminal <handle>` skips this
  check. `--spec-file` must be a readable regular file; `{spec}` is its UTF-8
  content as one argument and `{specFile}` its absolute path. `--title`
  defaults to spec-file basename or role. No runtime limit; exit status
  propagates. The script never modifies the failure file, never infers seat
  failure from output, and never starts another seat after a failure.
- Local failure state: `.rope/seat-failures.local.tsv` in the initiating
  worktree,
  independent of `--worktree` and Git common dir. Each line is three
  tab-separated fields: seat `host/model`, reason, optional timezone-bearing
  ISO 8601 recovery time (future = active until then; empty = failed until
  deleted). Missing file means no failures; invalid columns/seats/reasons/times
  are input errors. Humans edit it; the script only reads it. Keep it
  untracked (e.g. `.git/info/exclude` or `.gitignore`).

## Worktree Override

`AGENTS.override.md` stays untracked at the worktree root. Generate it from
the project checkout root containing `.rope/scripts/`:

```bash
node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file>
```

`<role>` is `executor`, `verifier`, or `orchestrator`. `<issue-file>` is kept
for compatibility and must be readable, but its body is ignored: task content
and Base/delivery metadata belong in the dispatch spec/brief passed to
`dispatch-seat --spec-file` (or an absolute issue path), at least one carrying
the task. Copy this one-line metadata format when needed:

```
Base: <sha> | Delivery tool: `<delivery-gate.mjs>` | Target repo: `<repo>` | Delivery config: `<config>` | Evidence root: `<root>` | Issue slug: `<slug>` | Merge evidence: write the final independent verdict directly to `<root>/.rope/issues/<slug>/verdict-<sha>.md` for candidate `<sha>`.
```

Use `Merge evidence:` for Verifier delivery; omit otherwise. Resolve the
worktree selector with the host's query, not path parsing. The destination
worktree may lack uncommitted `.rope/` files. Generator rules:

- starts from `<worktree>/AGENTS.md` (or `<worktree>/CLAUDE.md`) full text
  and order;
- deletes the complete `## 多代理流程` section and keeps every other section;
- appends `## Role contract` with `.rope/roles/<role>.md` full text only; writes
  no `## Task`, issue body, `Base:`, delivery metadata, or credentials;
- refuses to overwrite a tracked `AGENTS.override.md`; otherwise writes
  `<worktree>/AGENTS.override.md` and adds `/AGENTS.override.md` to
  `.git/info/exclude` without changing existing entries or repeating on rerun.

Coordinator and Orchestrator write it; Executor and Verifier read it and must
not modify it. Missing or empty override is `blocked` (Executor) or `failed`
(Verifier); `dispatch-seat dispatch --terminal new` checks it before launch.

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

Reports land first at the agreed dispatch path; when a task forbids writing
files, the recipient returns the complete report in its response and the
superior records it or saves the verdict verbatim. Host-native orchestration
signals (completion, question, escalation, stop) only trigger collection or a
parent decision, never acceptance or authorization; native completion is not
automatically a Rope `ready` or verdict. New-dispatch launch configuration is
`.rope/config.json` `harnesses`; existing-window reply, follow-up, and recovery
stay native host entries. Never copy host CLI commands/flags into project role
documents or invent task/dispatch identifiers; report `blocked` when the host
protocol is unavailable.

Action receipts use one three-tier vocabulary, defined here and referenced by
role and rope-go documents (do not redefine elsewhere): `confirmed` means
positively verified from host records or execution evidence; `failed` means a
decisive failure (normal nonzero exit or explicit error) with no interruption;
`unknown` means interrupted, signaled, timed out, or host response lost, so
the effect may or may not have occurred. For `unknown`, never rerun a
side-effecting action before checking state: verify residual processes and
worktree state first, otherwise leave the result `unknown` for the coordinator
to hand-fill the verified conclusion.

After an initial or resumed dispatch, confirm delivery once for that round
from receiver input or execution evidence; if uncertain, record `unknown`
without blind resend. Record task/dispatch identifiers and the report path,
then wait for native signals without a Monitor, observer process, or polling
loop. Loss is not failure; verify residual processes and worktree state before
recovery.

On a completion signal, do one 收稿对账 pass: read the report, record
identifiers/path, and mechanically reconcile every Required-evidence item in
the same pass, returning `ok` or bouncing with the exact missing item. Do not
add a separate wait/read round for Return Gate.

For non-main-branch internal tasks, dispatch an independent Verifier only on
trigger: suspicion, high risk, repeated same-class failures, or disputed
evidence. Main-branch delivery still follows `delivery-gate.mjs` and requires
independent Verifier acceptance of the exact candidate commit; continue via
`dispatch.resumeCommand`, or redispatch while preserving the prior record when
the host provides no resume command.

## Rendering and Validation

`rope-init` inspects the repo root directly for static checks, verification
commands, and entrypoints (not executed). The user confirms the host preset,
seats (`{harness, host, model, thinking, family}` per fixed role and ordered
verifier), and per-harness argv templates; no family or name inference, no
baked-in defaults. Existing `.rope/config.json`, `.rope/routes.md`, roles, and
custom fields are preserved; only missing fields are added.

Templates use `{{path}}` placeholders rendered by `install-roles.mjs` before
writing role files and merging the managed block into `AGENTS.md` (or
`CLAUDE.md` when `AGENTS.md` is absent and `CLAUDE.md` exists).

`install-roles.mjs` requires `agents` and `dispatch` and fails with a named
upgrade hint when missing; `dispatch.resumeCommand: "none"` is valid.
`delivery-gate.mjs` keeps legacy configs without `agents`/`dispatch`/`delivery`
valid and validates each block only when present. `dispatch-seat.mjs` requires
`harnesses`, non-empty seat `harness` references, and direct seat `family`
values, and rejects `transports`/`heterogeneity` and `dispatch.timeoutMs` with
named errors.

Missing/invalid agent/dispatch/delivery config writes nothing; post-write
preflight failures leave already-written files in place; the installer never
executes the configured project check during init and reports it as not
executed. Existing `.rope/roles/*.md` and custom content are preserved on
rerun; installed `.rope/scripts/` copies are refreshed. `check: ""` means no
runnable check: check fields stay empty and `prepare` records
`projectCheck.result: "not-configured"` without a PASS.
