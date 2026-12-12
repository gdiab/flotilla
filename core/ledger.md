# Ledger

The ledger is the agents' record. State is computed from append-only records,
never stored. Any backend that implements this interface and record shape can
hold it; the core does not care which.

## Record shape

Five append-only tables. Every row carries an identity (`by_id`, `by_kind` ∈
agent | session | human | delegate; `delegate` only on a delegated resolve), an idempotency key (`idem`), a timestamp (`at`) and
a global sequence number (`seq INTEGER`). A write repeated with the same
`idem` is a no-op that returns the original row; in `gates`, an `idem` already used by a
different gate event (another operation, gate, decision, identity, or different
question, quoted words, reason or source) is refused. `seq` is assigned at write
time from one counter shared by all five tables and strictly increases; it,
not `at`, orders records, and import requires it on every row.

| Table | One row per | Columns beyond id, idem, by, at, seq |
|---|---|---|
| `items` | work item | title, campaign, target, phase, requires_review, exit_gates (the phase's declared exit gate kinds, in order, or none), discovered_from, proposed |
| `deps` | dependency | item, blocked_by |
| `claims` | claim event | item, kind (claim \| renew \| release), ref (the claim this renews or releases), agent, session, worktree, lease_until |
| `attests` | statement | item, kind (progress \| completion \| verdict \| surrender), body (JSON), evidence (JSON array of paths), stale_claim |
| `gates` | gate event | item, kind (open \| resolve), ref (the gate this resolves), gate_kind, question, decision (approve \| reject \| withdraw), quoted_approval |

The ledger redacts free text before storing it (attest body strings, gate
questions, quoted approvals) with the redaction patterns it is given, so
every read and export shows only redacted text.

Schema stays within portable SQL so a new backend is a port, not a rewrite.
Status is computed in the adapter's code, not in SQL, for the same reason.

### Logical types

Every column has one of these logical types. A backend adapter maps each to
its own column type and lists the mapping in its README.

| Logical type | Columns | Rule |
|---|---|---|
| identifier | id, idem, by_id, item, blocked_by, ref, discovered_from, agent, session | string, at most 64 characters |
| kind | by_kind, kind, gate_kind, decision | string, at most 32 characters |
| free text | title, campaign, target, phase, exit_gates, worktree, body, evidence, question, quoted_approval | string, unbounded |
| timestamp | at, lease_until | ISO-8601 string (at most 32 characters) |
| integer | seq, requires_review, proposed, stale_claim | integer (`seq` needs 64 bits) |

Primary keys and unique keys sit on bounded columns only (`id`, `idem`), so
a backend whose unbounded string type cannot be indexed maps them to a
length-limited string type. The schema uses only table definitions with
column types, `PRIMARY KEY`, `NOT NULL`, `UNIQUE` and integer `DEFAULT`s; no
triggers, views, checks or backend-specific types.

## Interface

| Operation | Meaning |
|---|---|
| `create(item, exitGates[], blockedBy[])` | File a work item. Same campaign + an existing playbook phase → ready queue. Anything else → `proposed`, waits for human triage. `exitGates` records the phase's exit gate kinds; the item cannot verify until each is approved by a human. Every `blockedBy` id must name an existing item (`NotFound`, nothing filed). |
| `addDependency(item, blockedBy)` | Append a dependency to an existing item: it stays `blocked` until `blockedBy` is verified. Both items must exist (`NotFound`); a self or cyclic dependency is refused. Idempotent by `idem`. |
| `ready(campaign?)` | Unblocked, unclaimed, open items. |
| `pendingGates(item)` | The declared exit gate kinds, in order, still owed an approval newer than the latest completion, for an attested item whose checks pass with no gate open and no reject since the completion; `[]` otherwise. |
| `gatesOwed(campaign?)` | Every item with a non-empty `pendingGates`, for recovery. |
| `rework(campaign?)` | Items that stopped short of verified and that nobody holds: status `attested` or `surrendered` with no live claim, excluding items that only owe their next declared gate. |
| `claim(item, agent, session, worktree, lease)` | Atomic. Fails with `ClaimConflict` if a live claim exists. |
| `renew(item)` | Extend the lease. |
| `release(item)` | Give up a claim. |
| `attest(item, kind, body, evidence[])` | progress, completion, verdict(role, pass \| fail), surrender(reason). The holder is the explicit `session`, or the writer when it is a session identity. A completion needs a holder (else an error). An attest from a holder without the live claim (expired, released or taken over) is stored with `stale_claim = 1` and ignored by status. A verdict from an independent role (an agent identity, no session) has no holder and is never stale. A verdict's listed evidence must exist on disk for the verdict to count, like a completion's. |
| `gate(item, kind, question)` | Open a human gate. The item becomes `waiting:<kind>`. An empty or whitespace-only `question` is refused (an error; nothing is stored). Returns the gate id and `openedAt`, the stored time. |
| `resolve(gate, decision, quoted_approval, by, delegation?)` | **Human, or a delegate under a binding delegation.** Fails with `HumanRequired` unless `by.kind` is `human` or `delegate`. A `delegate` resolve must cite `delegation`, a section heading of the gates binding (else `DelegationRefused`); it is stored with `by_kind` `delegate` and the citation in the resolve record's question (`delegation: <section>`), so it reads as the delegate's decision, not the human's. `merge` and `scope` gates, and any gate whose question is marked `Tier G`, refuse a delegate (`HumanRequired`). Returns the resolve id and `at`, the stored time. |
| `withdraw(gate, reason, by)` | **Human, or the gate's opener** (the same identity, id and kind, that opened it); anyone else gets `HumanRequired`, and a delegate cannot withdraw. Closes a gate nobody has answered (opened by mistake, a duplicate, the wrong question) without answering it. `reason` is required. Stored as a resolve record with decision `withdraw` and the reason in `quoted_approval`. A withdrawn gate is no longer waiting, and status is computed as if it had never opened: a withdraw never counts as an approval or a reject, so a declared exit gate it stood for is still owed (`pendingGates`) and an earlier reject of its kind still stands. A gate that was answered or withdrawn cannot be withdrawn or answered again (`AlreadyResolved`). Returns the record id and `at`. |
| `accept(item, quoted_approval, source, by)` | **Human only.** Human triage of a `proposed` item: records the human's words verbatim and where and when they were typed (`source`; for a relayed answer, the source session and timestamp). After it the item is an ordinary item (open, blocked, claimed … verified), and work attested before the accept still counts. Stored like `close`, as a resolve record with gate kind `accept` and no open gate; it is not an exit-gate approval. Refuses an item not filed `proposed`, or one already accepted. |
| `history(item)` | All records, in order. |
| `status(item)` | The computed status (see CONCEPTS.md). Gate decisions count per gate kind and only when newer than the latest completion; a withdraw is not a decision. |
| `export()` / `import(jsonl)` | Move a ledger between backends as JSONL, one row per line, `{ table, ...row }`. Export reads every table in one read transaction (one snapshot). Import targets an empty ledger and validates before keeping anything: known columns only, an integer `seq` on every row, every referenced item present in the import or the ledger, every gate `resolve` (including close) by a human, except a delegated approve or reject citing a delegation and a `withdraw` by the opener of the gate it refers to, every resolve decision approve, reject or withdraw, every withdraw referring to an open gate of its item and kind, at most one resolve per gate instance, every close or accept an approve with no gate reference, and no id or idem twice in the file; any violation rejects the whole import. |

## Leases

A lease is a heartbeat, not a deadline. It says "this session is working the
item; assume it abandoned if not renewed by T". Work takes as long as it
takes; the session renews while it works. An expired lease makes the item
claimable again; the previous holder's attests stay.

## Start of every session

1. Query `ready`, `rework`, owed gates, your own expired claims, and waiting gates.
2. Claim one item.
3. Read `history(item)` and the target's `RUN.md` before acting.

Memory of an earlier session is never state.

## RUN.md

`RUN.md` is a view, not the source of truth: frontmatter (target, campaign,
repo, branch, playbook, current phase), a phase table generated from the
ledger, the gate log quoting each approval, the baseline numbers, open
questions, one `## RESUME HERE (date)` marker. It lives in the target's run
directory, `<install>/campaigns/<campaign>/<target>/RUN.md`, next to that
target's `evidence/`. Evidence paths in attests are relative to the workspace
root; a phase file's `evidence/<phase>/<file>` is relative to the run
directory (see orchestrator.md, "Where a target's files live").
