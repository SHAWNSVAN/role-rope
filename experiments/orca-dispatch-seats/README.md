# Orca Dispatch Seats — Slice 1 Experiment Record

- Baseline SHA: `af3ebd751b7921d62332523b02708eff19727b29`
- Implementation commit: this candidate commit (final candidate SHA and real host receipts are recorded by the Orchestrator after review).
- Environment: local Node `v26.15.1`, macOS, zero package dependencies. All host transport experiments use a temporary `PATH` fake `orca` executable that records argv and emits structured receipts; no real worker was started.

## Fixed input configurations

- `config-alpha.json`: two executor identities (`pi/vendor/reasoning-alpha`, `cb/vendor/text-alpha`), ordered verifier fallback with a same-family first seat, a cross-family second seat, and a third seat; `families` cover all seats, no explicit pairs.
- `config-beta.json`: non-default host/model names (`codex/acme/beta-exec`, `claude/acme/beta-text`, `gemini/acme/beta-ver-other`); executor `codex/acme/beta-exec` and verifier `claude/acme/beta-ver-shared` are explicitly paired in `heterogeneity.pairs` while belonging to different/unknown families; verifier fallback includes a second different-family seat. Tests also exercise unknown-family blocking when the text executor has no family/pair relationship to the first verifier candidate.

## Commands and observed results

All commands were executed from the candidate worktree with zero third-party dependencies.

```
node --test tests/dispatch-seat.test.mjs
# 20 tests / 20 pass / 0 fail

node --test tests/*.test.mjs
# 175 tests / 175 pass / 0 fail
```

Coverage recorded by `tests/dispatch-seat.test.mjs`:

- M1: fresh/existing install distributes `.rope/scripts/dispatch-seat.mjs` byte-for-byte with executable bit; config/custom fields/roles preserved across reruns; invalid `heterogeneity` rejected by installer and `delivery-gate.mjs` dry-run with named `config.heterogeneity...` paths; legacy config without `heterogeneity` valid; docs/config example collect families/pairs and ordered seats without baked defaults.
- M2: alpha/beta virtual projects select different fixed seats and different verifier candidates for `executor` vs `executorText`; same-family consecutive skips; explicit configured pair selection with configured-pair labeling; unknown-family blocks at that candidate without skipping ahead; unknown/mismatched executor receipt blocks; exhaustion; timed/usage/mechanism skip/recovery; slash-bearing model parse and `{host,model}` identity comparison; `--host/--model` manual path.
- M3: fixed clock timed record/history/expiry/recovery; usage/mechanism persistence and explicit unfreeze linking failure event id; no state write on missing/invalid explicit fields and no inference from timeout/429/free text/launch failure; shared-mechanism and unattributable stop markers with native recovery identifiers and no state change; three concurrent independent `record` processes serialize without loss; corrupt state names its path and is not overwritten.
- M4: isolated Git repository E2E with two worktrees sharing `<git-common-dir>/rope/dispatch-seat-state.json`; a second project with the same seat configuration remains isolated; state is not written under worktree `.rope/`.
- M5: fake `orca` capability evidence missing/unsupported/effortsKnown false blocks before worker-start; dispatch appends selected `--agent/--model/--effort`, worktree, spec file, `--json --full`, optional `--task-title`; verifies `startOptions.launch.requested/effective` plus runtime fields; seat mismatch, requested/effective mismatch, missing launch, outcome unknown, no JSON, residual/live terminal failure stop with native recovery identifiers; explicit failure at structured seat-unavailable stage with no live resource only falls back to next ordered verifier candidate and exhausts when all fail; isolated installed-tool E2E with simulated receipts.
- M6: dispatch rejects `--terminal`, `--retry-of`, `--retry-request`, `--for`, `--reply`, `--reply-to`, `--message-id`, `--existing-window`, `--window`, `--item`, and unknown options before any transport/capability query, with native-entry guidance; preview/history are read-only and invoke no host transport.

## Isolated/real host boundary

- Simulated host receipts: isolated E2E above and `tests/dispatch-seat.test.mjs` M5 use fake `orca` on `PATH`; they prove parsing, argument forwarding, capability gating, fallback, and stop/recovery behavior only.
- Real host receipts: not collected in this slice worktree; no real window ID, terminal, or effective seat claim is made here. The Orchestrator records real host capability/dispatch receipts and the final candidate SHA separately after isolated verification.
