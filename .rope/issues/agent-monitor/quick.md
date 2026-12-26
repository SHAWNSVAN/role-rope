# Agent monitor: optional external report observer

## Scope

Implement the 12-26 independent observer experiment as a shipped optional
script: watch one registered executor batch, coalesce same-window report
readiness into one Orca notification, report missing sessions separately,
keep late reports, dedupe per `id@attempt`, and bound the run with a deadline
pending notice. Notifications stay non-authoritative; low-frequency fallback
and acceptance stay with Coordinator/Orchestrator. No daemon and no automatic
installation.

## Changes

- `skills/rope-go/scripts/agent-monitor.mjs`: CLI taking `--spec <file>`,
  polling report files and `orca agent show`, sending through
  `orca agent send`, atomic state file, exit codes 0/3/1.
- `skills/rope-go/references/agent-monitor.md`: spec, messages, state, and
  exit-code contract; pointer from rope-go `SKILL.md`.
- `install-roles.mjs` installs `.rope/scripts/agent-monitor.mjs` beside the
  gate and brief scripts; role-kit Coordinator/Orchestrator report-collection
  rules name the command while keeping the fallback independent of it.
- `tests/agent-monitor.test.mjs`: coalescing, late report, missing detection,
  never-seen-working, restart dedupe, failed-send retry, spec validation.

## Evidence

- `npm run test:all`: 73/73 passed (node --test).
- `git diff --check`: clean.
- Tests use a fake `orca` binary via `ORCA_BIN`; the real Orca integration was
  not re-run end-to-end against live sessions in this change.
