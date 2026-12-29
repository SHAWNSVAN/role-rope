# S3 C4/M5/M6 child-repository delivery experiment (E4)

Reproduces the frozen E4 contract against two independent local Git clones with
the same candidate SHA and issue slug, each managed by a separate directory that
stores its own config and evidence; target children contain no `.rope`.

Run from the repository root:

```bash
node experiments/s3-child-delivery/e4-child.mjs
node --test tests/s3-child-delivery.test.mjs
node --test tests/*.test.mjs
```

The script uses only local temporary repositories, a local bare remote, and a
fake configured publish command; it performs no real push or publish. It runs
brief (with canonical Verifier verdict path), preflight, prepare, check-only,
and local simulated merge/push/publish for both clone directions, then checks:

- swapped config files and swapped evidence fail `FAIL BINDING`;
- changing config bytes fails binding in check-only and preflight;
- moving or re-cloning the target fails binding, while a same-repo linked
  worktree sharing the Git common-dir passes;
- record-receipt and release-intent reject changed binding and accept restored
  binding;
- parent repo refs/config/check marker stay unchanged, child repos gain no
  `.rope`, and the ordinary same-repo preflight entry still passes.

Latest recorded run (base `4b962ac93fbefc8b7c1b1a4d8c769c62f9085a4f` plus this
change): exit 0, two-way positive delivery for A/B, 7 binding rejections, and
ordinary same-repo smoke PASS. Full output is printed by the command above;
evidence/config files are under each test's temporary root and removed on exit.
