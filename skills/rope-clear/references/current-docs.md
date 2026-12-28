# Current documents

Read when maintaining or consuming project knowledge. Current instructions
and historical evidence serve different readers; keep their boundaries explicit.
Evidence reuse, prose/check replacement proof, waiver lookup, repeated-failure
disposition, and cleanup preview follow
[closeout and pruning](closeout-and-pruning.md).

## Read current truth

1. Start from repo instructions and routes, then the relevant current source.
   Treat search snippets as leads: open the enclosing section and its status,
   scope, and replacement links before using it as a requirement.
2. Check evidence appropriate to the claim. Source/tests establish implemented
   behavior; an accepted decision establishes intended behavior. A mismatch
   is a conflict to resolve, not automatic permission to rewrite either side.
3. For superseded/deprecated material, follow the explicit replacement.
   For a partially superseded ADR, identify which clauses survive. Unknown
   status or competing active sources that change the task's contract require
   a decision; carry uncertainty instead of silently choosing by recency.

## Maintain one owner

- Before writing, classify the information and find its existing owner:
  `.rope/GLOSSARY.md` for short domain definitions; specs for current behavior
  and implementation contracts; ADRs for qualifying design tradeoffs; research
  for reusable source-backed facts; the current issue for task progress and
  temporary evidence; routes for navigation. Split mixed paragraphs by role
  and link them rather than grow a glossary into an implementation manual.
- Edit the smallest existing current document in place. Replace obsolete
  clauses and remove redundant explanations within the authorized scope;
  adding a later contradictory paragraph is not an update.
- Give a rule one authoritative home; other documents link to it. Current
  facts belong in current specs/research/glossary, task history in task records.
  Retire task-local evidence that has stopped being true rather than append
  an opposing map line. Keep reusable findings distinct from hypotheses.
  When prose is replaced by a check or pointer, prove the replacement and
  remove duplicate active re-check instructions per
  [closeout and pruning](closeout-and-pruning.md#prose-superseded-by-checks);
  reuse recorded evidence and waivers instead of re-checking them.
- Ordinary committed prose uses Git for history, not another Markdown archive.
  Before removing uncommitted/untracked content, get an explicit preservation
  choice. A timestamp alone proves neither truth nor recoverability.
- Retain formal ADR decision history. For an approved replacement, update
  status and the replacement link/scope; keep partial supersession precise.
  Amend an existing ADR for a confirmed clarification; record a genuinely new
  decision through the repo's architecture gate. Current navigation points
  to the applicable rule, with history clearly identified as history.
- Resolve skill runtime references relative to the loaded skill directory.
  Installed copies are deployment outputs, not extra canonical sources; report
  discrepancies and leave installation changes to an authorized update.

## Handoff documents (if present)

Some repos keep one `docs/HANDOFF.md` as a take-over snapshot. Enforce:

- Only three sections: take-over orientation, current baseline, current todos
  (for example Chinese headings `接手先看`, `当前基线`, `当前待办`); title and
  verification date are allowed.
- UTF-8 size at most 4096 bytes (roughly 1k+ Chinese characters).
- No closed records, verification history, or handoff archive files; delete
  completed records. Git keeps them: retrieve with
  `git log -p -- docs/HANDOFF.md`. Conversation search tools do not index Git.
- Durable decisions belong in `.rope/specs/` or `.rope/adr/`; HANDOFF keeps
  only navigation pointers (`.rope/routes.md`, `.rope/specs/index.md`).
- Verify with `wc -c docs/HANDOFF.md` (<=4096), required headings present,
  links resolve, and no handoff archive file exists.

## Project language

The sole Rope glossary is `.rope/GLOSSARY.md`, inside `.rope/`, not at the
repo root. Until migration, read and update `.rope/CONTEXT.md` when it is the
only glossary; route its rename through rope-clear rather than create a
second vocabulary. If both exist, surface conflicting
definitions instead of treating both as authoritative or choosing by recency.
Initialization preserves existing content; cleanup owns legacy migration.

## Completion check

For every changed rule, inspect its current owner, duplicates, inbound links,
and the search hits that originally exposed it. Current readers must reach one
applicable rule; historical hits must expose status/scope and replacement.
Global grep and external retrieval indexes may still return history — this
contract does not filter arbitrary tools or promise to purge existing sessions.
If an index needs refreshing, report its owner and remaining action explicitly.
