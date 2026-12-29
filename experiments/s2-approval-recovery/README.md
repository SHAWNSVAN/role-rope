# S2 approval inheritance and action recovery experiments

Baseline: `78e6c85745aea25da8573550ccd52674bf9903ed` plus the S2 gate changes in
the same commit as this directory. Every run uses disposable temp git repos,
local bare remotes, and fake publish commands; no real remote, release, or main
branch is touched.

Commands:

```sh
node experiments/s2-approval-recovery/e2-approval.mjs
node experiments/s2-approval-recovery/e3-recovery.mjs
```

Observed results (2026-12-28 local run):

- E2: inherited push status 0, remote advanced to child SHA, receipt bound to
  `push`/child/`origin`/`main` with completion after intent creation, one
  override record, parent approval unchanged; inherited merge prepare/merge
  status 0, prior dispatch archived, child approval `inheritsFrom` prior
  approval, main fast-forwarded to child and receipt recorded old main; 11/11
  rejection matrix cases status 1 with `FAIL APPROVAL` and unchanged remote
  (two commits, empty diff, non-doc, unlisted doc, protected path, cross
  action, cross target, altered consent, same SHA, multi-hop, missing
  `docPaths`).
- E3: push receipt-write-failure remote pre-receive counter 1, retry status 1
  with counter still 1, manual registration status 0 and idempotent repeat 0,
  conflicting payload status 1, intent bytes unchanged; publish SIGKILL after
  side effect (status null/SIGKILL) fake publish count 1, intent pending with
  version/tag, restart blocked with count still 1, manual record 0 and retry
  after record 1 with count 1; concurrent publish statuses `0,1` with fake
  publish count 1; publish no-effect fail + release with evidence 0,
  identical release 0, retry succeeds once, conflicting release 1; merge
  receipt failure moved main to child, false release rejected 1, retry blocked
  1, manual registration 0 and idempotent repeat 0 with intent bytes preserved.
