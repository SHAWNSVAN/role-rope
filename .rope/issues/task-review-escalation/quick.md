# Task-document review gate and parent-first escalation

status: done

## Problem / verified facts

- Task documents and dispatch commands were going out without an independent
  check; stale or broken commands reached executors.
- Sub-agent problems were escalating to the user, who lacked the details to
  choose reliably.

## Decisions / scope

- Add a task-document publication review in `rope-go`: full read-only review
  before first dispatch, approve cached by reviewed document hashes, delta
  review after command/path/acceptance changes, must-fix blocks publication;
  record verdict and hashes in `.rope/issues/<slug>/task-review.md`. Reuse
  `rope-reviewer` or a generic read-only worker; no new role or script.
- Sub-agent problems/blockers are handled first by the dispatching parent
  (Coordinator/Orchestrator); only user-only authorization or user decisions
  escalate to the user.
- Wired concise rules into role-kit `AGENTS.md`, role docs, and `rope-go`
  skill/execution-rules, with smoke contract assertions. No total-repo docs,
  global install, or push changed.

## Verification

- `npm run test:all`: 74/74 pass.
- `grep -rn "ADR [0-9]" skills/`: 0 hits.
- `git diff --check`: pass.
- Role-kit `AGENTS.md`: 4,036 bytes; no new role, script, or runtime file.
