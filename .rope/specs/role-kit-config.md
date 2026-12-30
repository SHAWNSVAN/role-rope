# Role Kit Config Contract

Canonical contract:
[skills/rope-init/references/role-kit-config.md](../../skills/rope-init/references/role-kit-config.md).

That reference ships with the `rope-init` skill and defines `.rope/config.json`
fields, init detection preview (including CI entrypoint provenance without
execution), installed project scripts, main-branch delivery (including
exact-SHA local merge via explicit target worktree, target branch, and accepted
full commit SHA with bounded five-git-subcommand fast-forward verification and no
local checks/cache/waivers/ledger; prepare-run configured project check in an
isolated exact-candidate worktree with candidate/config/command/verdict-bound
`projectCheck` evidence required by push/publish G1 (empty config keeps explicit
skip semantics); push/publish aggregated failures, repair
hints, canonical Verifier handoff binding with digest integrity (not author
authentication), preflight manifest freeze, host-verified completed/succeeded
verifier receipts with dispatch/task/handle/seat matching, protected-manifest
blocking for preflight/prepare/push/publish, push/publish fresh independent
acceptance including inherited SHAs, advisory-only report formatting, single
documentation follow-up approval inheritance with one-use override records for
push/publish, and push/publish immutable action intents/receipts/resolutions with
legacy merge intent recovery and manual recovery conflict rules), shared
read-only dispatch, and external child-repository delivery with explicit target
repo/config/evidence root, Git common-dir plus actual config-byte binding for
evidence and push/publish action intents, cross-repo isolation, and the release
brief external flags/canonical Verifier verdict path, and the worktree
`AGENTS.override.md` generation contract. It also defines per-seat `family`,
`harnesses` argv templates, the selector's no-runtime-limit boundary, and the
installed `dispatch-seat.mjs` `preview`/`dispatch` boundary. Only those two public commands
remain (plus `--help`): fixed roles read their configured seat, Verifier scans
`agents.verifier` in order using `--executor-model` to skip same-family seats,
and unknowns or missing fields fail as input errors. Failure state is the
initiating worktree's human-edited, read-only
`.rope/seat-failures.local.tsv`; shared Git common-dir state, locks, event
history, automatic recording, capability probes, receipt parsing, result
classification, and automatic fallback are removed. Existing-window reply,
follow-up, and recovery stay native host commands. Update the canonical file
first; this spec stays a pointer.

## Closeout and pruning

Closeout evidence reuse, prose-to-check replacement proof, waiver applicability,
repeated-failure disposition, and the read-only cleanup preview are owned by the
shipped
[closeout and pruning contract](../../skills/rope-clear/references/closeout-and-pruning.md).
The inventory entrypoint remains `skills/rope-go/scripts/inventory.mjs`; its
structured record keeps `cleanupPreview`, `diagnostics`, and `nextStep` without
deleting or mutating refs or worktrees.
