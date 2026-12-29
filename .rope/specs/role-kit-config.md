# Role Kit Config Contract

Canonical contract:
[skills/rope-init/references/role-kit-config.md](../../skills/rope-init/references/role-kit-config.md).

That reference ships with the `rope-init` skill and defines `.rope/config.json`
fields, init detection preview (including CI entrypoint provenance without
execution), installed project scripts, main-branch delivery (including
delivery-gate aggregated failures, repair hints, canonical Verifier handoff
binding with digest integrity (not author authentication), preflight manifest
freeze, host-verified completed/succeeded verifier receipts with dispatch/task/
handle/seat matching, protected-manifest blocking for HEAD/index/target/candidate,
actual clean main-checkout fast-forward-only merge, precondition-safe skipped
checks, and advisory-only report formatting), shared read-only dispatch, and
the worktree `AGENTS.override.md` generation contract. Update the canonical
file first; this spec stays a pointer.

## Closeout and pruning

Closeout evidence reuse, prose-to-check replacement proof, waiver applicability,
repeated-failure disposition, and the read-only cleanup preview are owned by the
shipped
[closeout and pruning contract](../../skills/rope-clear/references/closeout-and-pruning.md).
The inventory entrypoint remains `skills/rope-go/scripts/inventory.mjs`; its
structured record keeps `cleanupPreview`, `diagnostics`, and `nextStep` without
deleting or mutating refs or worktrees.
