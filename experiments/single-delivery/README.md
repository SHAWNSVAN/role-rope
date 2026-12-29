# Single approved delivery vs check-only then merge

Base commit: `6a6fbddf782d9ed247f1e165d8630a7f8aab9602`.
Gate under test: `skills/rope-go/scripts/delivery-gate.mjs`
(sha256 `0dc975f23597af8b7657655c8838f1bd8de4585c31fae86787cacd4addd7e3fd`,
unchanged from base). Only temp git fixtures under `os.tmpdir()` are used; no
real main checkout, push, or publish is touched.

Commands:

```sh
node experiments/single-delivery/verify.mjs
```

Raw outputs from two local runs (Node v26.15.1, macOS arm64): `results-run1.json`
and `results-run2.json`.

## Fixture comparison

`prepare` creates a `verdict-<candidateSha>.md` PASS plus host verifier receipt,
then writes early user authorization (`approval-merge.json`). Each fixture has a
unique candidate commit; a project check command appends to a per-fixture log.

| run | flow | gate invocations | G5 evaluations | check command runs | delivered ms | outcome |
|---|---|---:|---:|---:|---:|---|
| 1 | check-only then merge | 2 | 2 | 1 | 436 + 418 = 853 | `PASS CHECK ONLY`, then `MERGED` |
| 1 | direct merge | 1 | 1 | 1 | 421 | `MERGED` |
| 2 | check-only then merge | 2 | 2 | 1 | 368 + 360 = 728 | `PASS CHECK ONLY`, then `MERGED` |
| 2 | direct merge | 1 | 1 | 1 | 422 | `MERGED` |

Timings include Node/git fixture overhead and vary with host load. Deterministic
counts on this base: direct merge evaluates one G5; check-only plus merge
evaluates G5 twice (second is `check-cache.json` reuse when the fingerprint
matches). Because base `6a6fbdd` still caches a G5 PASS, the configured check
command executes once in both flows for this fixture; `--check-only` writes
`check-cache.json`. A cache miss/unprovable fingerprint or a failed check would
execute the configured check twice.

Checks and side effects:

- Both flows exit 0 and move `main` fast-forward to the candidate SHA; both
  write matching intent and receipt records.
- Baseline `--check-only` leaves approval and verdict bytes unchanged, writes
  no ref move or intent, and adds only `check-cache.json`.
- `failureTamperedAcceptance` after `prepare`: exit 1 with `FAIL H1`, `main`
  unchanged, approval bytes unchanged, no intent/receipt. G5 still runs and
  writes `check-cache.json` (new cache file), unlike a fail-closed no-cache
  build.
- `failureG5` (check exits 7): exit 1 with `FAIL G5`, `main` unchanged, no
  intent/receipt, no cache file left.
- `failureMissingApproval` (no `--approval`): exit 1 with `FAIL APPROVAL`, G5 is
  not run, `main` unchanged, no intent/receipt, no cache file.
- Concurrent direct merge (two simultaneous processes): statuses `[0, 1]`, one
  intent, one receipt, `main` equals candidate SHA once.

## Document verification

Changed docs (only these three tracked files):

- `skills/rope-init/references/role-kit/roles/coordinator.md`
- `skills/rope-go/references/execution-rules.md`
- `skills/rope-init/references/role-kit-config.md`

Verified:

- `node --test tests/*.test.mjs` -> 149/149 pass.
- `grep -rn "ADR [0-9]" skills/` -> 0 matches.
- `git diff --check` -> clean.
- `delivery-gate.mjs`, `AGENTS.md`, and `docs/HANDOFF.md` unchanged.

The docs keep check-only required when approval is not yet granted and a
pre-approval PASS/FAIL preview is needed or explicitly requested; an
already-authorized, acceptance-ready delivery runs one direct formal `merge`,
which still evaluates all gates (including acceptance, approval, G5, and
pre-intent/pre-ref checks) before side effects.
