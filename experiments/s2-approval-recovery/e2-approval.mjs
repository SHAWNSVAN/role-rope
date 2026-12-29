import { existsFile, gate, git, gitOut, makeFixture, write, writeApproval, writeVerdictAndDispatch, commitOn, CONSENT, sha256 } from "./lib.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const results = [];

function pushReject(label, setup, fixtureOptions = {}) {
  const fixture = makeFixture({ addRemote: true, ...fixtureOptions });
  try {
    const { approval } = setup(fixture);
    const before = git(fixture.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFail: true }).stdout;
    const run = gate(["push", "--coordinator", fixture.coordinator, "--approval", approval]);
    const after = git(fixture.remote, ["rev-parse", "--verify", "refs/heads/main"], { allowFail: true }).stdout;
    results.push({
      label,
      status: run.status,
      failedApproval: /FAIL APPROVAL/.test(run.output),
      remoteUnchanged: before === after,
    });
  } finally {
    fixture.cleanup();
  }
}

// Valid push inheritance through one direct docs commit.
{
  const fixture = makeFixture({ addRemote: true });
  try {
    const parent = writeApproval(fixture, "approval-push-parent.json", { action: "push", sha: fixture.baseSha });
    const parentBytes = readFileSync(parent);
    const childSha = commitOn(fixture.coordinator, "docs/notes.md", "documented result\n");
    const child = writeApproval(fixture, "approval-push.json", {
      action: "push",
      sha: childSha,
      inheritsFrom: "approval-push-parent.json",
    });
    const run = gate(["push", "--coordinator", fixture.coordinator, "--approval", child]);
    const receipt = JSON.parse(readFileSync(join(fixture.issueDir, `receipt-push-${childSha}.json`), "utf8"));
    const intent = JSON.parse(readFileSync(join(fixture.issueDir, `intent-push-${childSha}.json`), "utf8"));
    const overridePath = join(fixture.issueDir, `approval-override-push-${fixture.baseSha}.json`);
    console.log(
      `E2 inherited push: status=${run.status} remote_at_child=${gitOut(fixture.remote, ["rev-parse", "refs/heads/main"]) === childSha} ` +
        `receipt={action:${receipt.action},sha:${receipt.sha === childSha},remote:${receipt.remote},branch:${receipt.targetBranch},time_after_intent:${Date.parse(receipt.completedAt) >= Date.parse(intent.createdAt)}} ` +
        `override_recorded=${existsFile(overridePath)} parent_unchanged=${readFileSync(parent).equals(parentBytes)}`,
    );
  } finally {
    fixture.cleanup();
  }
}

// Valid merge flow with fresh child acceptance and preserved prior dispatch/approval.
{
  const fixture = makeFixture();
  try {
    writeVerdictAndDispatch(fixture, fixture.candidateSha);
    writeApproval(fixture, "approval-merge.json", { action: "merge", sha: fixture.candidateSha });
    const childSha = commitOn(fixture.candidate, "docs/notes.md", "merge receipt note\n");
    write(
      join(fixture.issueDir, `verdict-${childSha}.md`),
      [
        `Candidate-SHA: ${childSha}`,
        `Manifest-SHA256: ${fixture.manifestSha}`,
        "Verifier-Handle: ver-1",
        "VERDICT: PASS",
        "",
      ].join("\n"),
    );
    const evidence = join(fixture.root, "evidence.json");
    write(evidence, JSON.stringify({
      handles: { executor: "exec-1", orchestrator: "orch-1", verifier: "ver-1" },
      verifierReceipt: {
        dispatchId: "ctx-ver-1", taskId: "task-ver-1", handle: "ver-1",
        host: "verify-a", agent: "verify-a", model: "provider/verifier", effort: "medium",
      },
      seats: { executor: 1, verifier: 1 },
      model: "test-model",
      segment: "final verification",
      authorization: { actions: ["merge"], ...CONSENT },
    }, null, 2));
    const prepared = gate([
      "prepare", "--coordinator", fixture.coordinator, "--issue", fixture.issueDir.split("/").pop(),
      "--candidate-sha", childSha, "--evidence", evidence,
    ]);
    const childApproval = join(fixture.issueDir, `approval-merge-${childSha}.json`);
    const merged = gate([
      "merge", "--coordinator", fixture.coordinator, "--candidate", fixture.candidate,
      "--issue", fixture.issueDir.split("/").pop(), "--approval", childApproval,
    ]);
    const receipt = JSON.parse(readFileSync(join(fixture.issueDir, `receipt-merge-${childSha}.json`), "utf8"));
    console.log(
      `E2 inherited merge: prepare=${prepared.status} archive_dispatch=${existsFile(join(fixture.issueDir, `dispatch-${fixture.candidateSha}.json`))} ` +
        `child_approval_inherits=${JSON.parse(readFileSync(childApproval, "utf8")).inheritsFrom === "approval-merge.json"} ` +
        `merge=${merged.status} main_at_child=${gitOut(fixture.coordinator, ["rev-parse", "main"]) === childSha} ` +
        `receipt_previous_old_main=${receipt.previousSha === fixture.baseSha}`,
    );
  } finally {
    fixture.cleanup();
  }
}

// Rejection matrix: all must fail before side effect and keep remote unchanged.
pushReject("two-commits", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  commitOn(f.coordinator, "docs/a.md", "one\n");
  const sha = commitOn(f.coordinator, "docs/a.md", "two\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("empty-diff", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  git(f.coordinator, ["commit", "--allow-empty", "-m", "empty"]);
  const sha = gitOut(f.coordinator, ["rev-parse", "HEAD"]).toLowerCase();
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("non-doc", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = commitOn(f.coordinator, "src/impl.js", "export const value = 3;\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("unlisted-doc", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = commitOn(f.coordinator, "README.md", "outside docPaths\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("protected-path", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = commitOn(f.coordinator, "scripts/check.mjs", "process.exit(0); // changed\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("cross-action", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "merge", sha: f.baseSha });
  const sha = commitOn(f.coordinator, "docs/a.md", "doc\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("cross-target", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = commitOn(f.coordinator, "docs/a.md", "doc\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json", targetBranch: "other" }) };
});
pushReject("altered-consent", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = commitOn(f.coordinator, "docs/a.md", "doc\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json", quote: "different" }) };
});
pushReject("same-sha", (f) => ({
  approval: writeApproval(f, "approval-push.json", {
    action: "push",
    sha: f.baseSha,
    inheritsFrom: (writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha }), "approval-push-parent.json"),
  }),
}));
pushReject("multi-hop", (f) => {
  writeApproval(f, "approval-push-grand.json", { action: "push", sha: f.baseSha });
  const one = commitOn(f.coordinator, "docs/a.md", "one\n");
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: one, inheritsFrom: "approval-push-grand.json" });
  const two = commitOn(f.coordinator, "docs/a.md", "two\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha: two, inheritsFrom: "approval-push-parent.json" }) };
});
pushReject("missing-docPaths", (f) => {
  writeApproval(f, "approval-push-parent.json", { action: "push", sha: f.baseSha });
  const sha = commitOn(f.coordinator, "docs/a.md", "doc\n");
  return { approval: writeApproval(f, "approval-push.json", { action: "push", sha, inheritsFrom: "approval-push-parent.json" }) };
}, { removeDocPaths: true });

console.log(`E2 rejection matrix: ${results.length} cases, all_failed_approval=${results.every((r) => r.status === 1 && r.failedApproval && r.remoteUnchanged)}`);
for (const r of results) {
  console.log(`  ${r.label}: status=${r.status} fail_approval=${r.failedApproval} remote_unchanged=${r.remoteUnchanged}`);
}
