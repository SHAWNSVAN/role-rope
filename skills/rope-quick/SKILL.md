---
name: rope-quick
description: Solo single-session path for small tasks that fit one fresh context window — already-diagnosed fixes and small features. Grill-lite up front (fact self-check + one decision-question round), red→green/test-first at the nearest seam, commit, and sync .rope/ docs inline. Invoke by name on a small fix or a prepared briefing (often in a worktree).
disable-model-invocation: true
---

# Rope Quick

Solo session for a small task fitting **one fresh context window** (Quick Fix Path): an already-diagnosed fix **or** a small feature. Flow: grill-lite direction → red→green / test-first change → local commit → inline `.rope/` doc sync. No issue package, no leaf dispatch, no issue-level verify; the human is the accept gate.

The boundary is the window, not the kind of work: WHEN the task needs parallel slices, a new architecture decision, or more context than one fresh window holds THEN stop and hand back to the full pipeline (see Stop lines).

## Startup

1. Input is a briefing file (e.g. `*-BRIEFING.md` at repo/worktree root) or an inline problem statement. MUST treat briefing content as verified clues, not conclusions.
2. Load `.rope/GLOSSARY.md` (legacy lookup per [current documents](../rope-clear/references/current-docs.md#project-language)), `.rope/routes.md`, and the specs / adr / research named by routes or briefing; respect repo agent docs (`AGENTS.md` / `CLAUDE.md`).
3. WHEN in a worktree THEN symlinked shared resources (`.env.local`, `node_modules`, venvs) are read-only; MUST_NOT modify them.
4. No entry gate: the user declaring quick is the gate.

## Grill-lite (direction)

Before touching code, in this order:

1. **Fact self-check.** Re-verify key facts the brief relies on against the tree (open the named files; confirm the cited behavior exists). Briefing content is verified clues, not conclusions. WHEN a fact fails the check THEN escalate to the user before any code.
2. **One round of decision questions.** Only decisions that genuinely branch the work — each with a recommendation, a concrete example, and a tradeoff (prefer the host's structured question tool). MUST_NOT run additional rounds; needing a second round is a stop-line symptom.
3. **Record.** Write confirmed facts and Q&A (question → chosen answer) into `quick.md` — the session's requirement alignment and the first input a future session reads. Confirm the chosen direction's scope: files and layers it may touch.

## Stop lines

MUST abort to the full pipeline (grill/shape) WHEN any of:

1. The fix now needs a **new architecture decision** (amending an existing ADR is allowed, but the user MUST confirm the disposition).
2. The same fix failed twice.
3. The change sprawls beyond the agreed scope across layers.
4. Schema, destructive, or production operation.

WHEN triggered THEN stop changing code, write what is known (root cause, evidence, open decision), record `status: stopped` in `quick.md`, and recommend the full pipeline. MUST_NOT absorb a new decision silently.

## Fix loop

1. **Bug fixes are red→green mandatory**: write a failing test reproducing the reported symptom at the nearest seam (UI seams bind role / accessible name / label, `data-testid` as fallback — MUST_NOT use CSS selectors or DOM structure); run the focused command and confirm red before fixing. **Small features are test-first**: a test for the new behavior at the nearest seam comes before implementation (red optional when the behavior is genuinely new, but the test lands with the change).
2. Minimal change to green; rerun the focused suite. WHEN config/docs-only OR **style-only UI changes** (colors, spacing, layout — no behavior claim touched) THEN waive red with a stated reason; for style-only UI verify with a screenshot artifact or human look instead.
3. Commit per repo discipline (Conventional Commit when the repo uses it); keep commits inside the agreed scope.

## Doc sync (four homes)

Read [current documents](../rope-clear/references/current-docs.md) before updating durable text; revise the current owner instead of appending a conflict.

Consider every changed file against `.rope/specs/`, `.rope/adr/`, `.rope/research/`, and `.rope/GLOSSARY.md`: each is updated or explicitly skipped with a reason. MUST correct falsified research conclusions in this session; MUST_NOT defer to rope-summary.

## Record and closing report

1. Write `.rope/issues/<slug>/quick.md` (~30 lines): problem, root cause / feature ask, grill-lite record (confirmed facts + Q&A), chosen direction + user decision, red/green evidence (command + outcome), doc updates (files or skip reasons), human leftovers (deploy/notify), `status: done | stopped`.
2. Quick is exempt from the issue-level manifest (`.rope/issues/<slug>/manifest.json`, separate from repo-level `.rope/config.json`): MUST_NOT generate or check one. WHEN a stop line sends the task to the full pipeline THEN shape adds the manifest before any gate applies.
3. Closing report: diff summary + commits, red→green evidence, doc updates, and a **risk-focus section** — required WHEN the diff touches auth/secret/schema/adapter or another risk boundary: name up to three specific spots in the diff most worth human review and why, not a generic "please review". List human leftovers.

## Guardrails

- Solo session: MUST_NOT spawn leaf/subagents.
- MUST_NOT claim green for a bug fix without cited red evidence or a stated waiver.
- Human gates unchanged: production deploy, destructive ops, schema.
- MUST_NOT upgrade quick into a full issue mid-session; stop and hand back instead.
