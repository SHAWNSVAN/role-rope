# Agent monitor

`agent-monitor.mjs` is the optional external observer Coordinator or
Orchestrator can run for report collection. One invocation watches one
registered batch as a finite-lived foreground process: it polls report paths
and registered Orca sessions, sends notifications to the registered chat
session through the Orca CLI, and exits when every item has a delivered result
notice or the deadline expires. It does not accept work, authorize delivery,
start or restart agents, or run as a daemon.

Register the batch spec (for example under `.rope/issues/<slug>/` or `.tmp/`)
and run:

    node .rope/scripts/agent-monitor.mjs --spec <file>

Unknown spec fields are rejected by name.

## Spec

| field | required | meaning |
| --- | --- | --- |
| `notify` | yes | target chat session id (`orca_session_id:...`) |
| `items` | yes | non-empty task list |
| `windowMs` | no | coalesce window from the first ready report (default 1000) |
| `pollMs` | no | report and session poll interval (default 500) |
| `deadlineMs` | no | maximum run time before one pending notice (default 600000) |
| `state` | no | dedupe state file (default `<spec>.state.json`) |

Each item:

| field | required | meaning |
| --- | --- | --- |
| `id` | yes | task id, unique per attempt |
| `attempt` | no | positive attempt number (default 1) |
| `report` | yes | report path, absolute or relative to the spec file |
| `session` | no | Orca session id for missing detection |

`id@attempt` is the dedupe key. Re-running with the same state file does not
resend results, missing alerts, or deadline notices already delivered.

## Behavior

- A report file existing means the result is ready; the executor writes it by
  atomic rename at the path the dispatch states.
- Ordinary results becoming ready within one window are sent as one
  `[AGENT-MONITOR] ready:` message listing each `id@attempt` and report path.
  Reports arriving later form their own batch and are still notified.
- When a registered session was seen with a `working` place and later has no
  places, a separate `[AGENT-MONITOR] missing:` message is sent immediately,
  never waiting for a window or a batch. Missing is an alert, not failure,
  and does not authorize redispatch.
- A session never seen working, or a report that never arrives, is listed in
  one `[AGENT-MONITOR] deadline:` pending notice at the deadline. A late report
  after a missing alert is still notified.
- Notifications use `orca agent send <notify> <message> --json`; failed sends
  are logged to stderr and retried on the next poll. Session places come from
  `orca agent show <session> --json`. `ORCA_BIN` overrides the binary for tests.

## State and exit codes

The state file records per `id@attempt`: `seenActive`, `missingNotified`,
`missingRequestId`, `resultNotified`, `resultRequestId`, `deadlineNotified`,
and is rewritten atomically on change.

| exit | meaning |
| --- | --- |
| 0 | every item has a delivered result notice |
| 3 | deadline reached with pending items (new pending items notified) |
| 1 | usage, spec, or state error, named on stderr |

Low-frequency collection fallback and deadline verification remain with the
superior; this observer only sends the notifications above.
