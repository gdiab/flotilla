# ledger-sqlite

Implements `core/ledger.md` on one SQLite file using Node's built-in
`node:sqlite`. No dependencies. Node 22.13 or later.

    node adapters/ledger-sqlite/cli.mjs <op> --db <file> --root <workspace> --by-id <who> --by-kind agent|session|human [args]

Ops: create dep ready rework pending claim renew release attest gate resolve withdraw close accept history status waiting expired export import.

`accept --item <id> --quoted "<the human's words>" --source "<session and timestamp>"` (human
identity only) takes an item filed `proposed` out of triage; it is stored as a resolve row with
gate kind `accept`, the words in `quoted_approval` and the source in `question`.
`--body`, `--evidence`, `--blocked-by` take JSON. `--body-file <path>` and `--evidence-file <path>`
read the same JSON from a file, and `-` reads it from stdin, so a value that may hold a secret
never passes through argv. Output is JSON on stdout; errors are
`ErrorName: message` on stderr with exit 1. Error messages never echo argument values: bad JSON
reports only `--body is not valid JSON` (or the flag concerned). `ClaimConflict` and `HumanRequired`
are the two errors an orchestrator must handle.

`gate --question` must not be empty or blank (`TypeError: question is required`). `gate` prints
`{ gateId, openedAt }` and `resolve` and `withdraw` print `{ id, at }`: the stored times, which the
`RUN.md` gate log copies (converted to the campaign's time zone) instead of typing a time.

A repeated `--idem` on `gate`, `resolve`, `withdraw`, `close` or `accept` replays the original row
only when the call is the same event: same operation, gate or item, decision, identity, and the same
text after redaction. Anything else is `Error: this idem is already used by a different gate event`.
Pass the same `--redact` on a retry: different patterns store different text, so the retry is refused.

`withdraw --gate <id> --reason "<why>"` closes a gate nobody has answered without answering it.
Only a human or the gate's opener (same `--by-id` and `--by-kind` as the `gate` call) may
(`HumanRequired` otherwise); a second withdraw, or a withdraw after a resolve, is `AlreadyResolved`.
It is stored as a resolve row with decision `withdraw` and the reason in `quoted_approval`; status,
`pending` and `waiting` ignore it as a decision, so an owed exit gate stays owed and an earlier
reject stands.

`create --exit-gates "publish,communicate"` records the phase's exit gate kinds, in order; the
item stays `attested` until a human approves each one after the latest completion.

`dep --item <id> --blocked-by <id>` appends one dependency to an existing item (`NotFound` if
either is missing; `Error: dependency cycle` for a self or cyclic edge).

`pending --item <id>` prints the declared exit gates that item still owes (in order) once its
checks pass; `pending [--campaign <c>]` lists every item owing one. `rework` leaves those out.

`attest --kind completion` needs a holder: `--session <id>`, or `--by-kind session` (the
`--by-id` is then the holder). An attest whose holder lacks the live claim is stored stale.

`--lease <minutes>` sets the lease for `claim` and `renew` (default 30).
`--redact <file.json>` takes a JSON array of `{ "name", "regex", "flags" }` (flags default to `g`)
and passes it to `openLedger` as `redactPatterns`. The ledger redacts before storing: every
string key and value of an attest body (never the serialized JSON), gate questions, and
quoted approvals. Evidence paths are stored as given. `waiting`, `history` and `export` print
what was stored, so they show only redacted text.

`redact-file.mjs --redact <file.json> <in> <out>` copies a file with the same patterns applied,
line by line (a line with no match is copied byte for byte), and prints only
`{ bytesIn, bytesOut, redactions }`, never content. It replaces an existing `<out>` (a retry copies
to the same path). A session uses it to put a file it must not read (an external reviewer's output
or log) into evidence.

Export the ledger to JSONL after each session and commit the file:

    node adapters/ledger-sqlite/cli.mjs export --db fleet/campaigns/<name>/ledger.db --root . > fleet/campaigns/<name>/ledger.jsonl

`export` reads all five tables inside one read transaction, so the file is one consistent
snapshot even while another lane writes. `import` targets a fresh, empty ledger: it moves a
ledger between backends. It validates the whole file first and keeps nothing if any line
fails: unknown columns, a missing or non-integer `seq`, a row whose `item` (or a dep's
`blocked_by`) is in neither the file nor the ledger, a gate `resolve` not by a human (except a
delegate's cited approve or reject, and a `withdraw` by the gate's opener), or a resolve decision
other than approve, reject or withdraw, a withdraw that does not match an open gate of its item and
kind, a second resolve of one gate, a close or accept that is not an approve with no ref, or an id or
idem repeated in the file. Importing into a
ledger that already has rows is unsupported and can interleave `seq` values.

## Type mapping

The logical types in `core/ledger.md`, as this adapter stores them and as a
server SQL adapter (SQL Server, say) would:

| Logical type | SQLite | SQL Server |
|---|---|---|
| identifier (id, idem, by_id, refs; at most 64) | TEXT | NVARCHAR(64) |
| kind (at most 32) | TEXT | NVARCHAR(32) |
| free text | TEXT | NVARCHAR(MAX) |
| timestamp (ISO-8601) | TEXT | NVARCHAR(32) |
| integer, seq | INTEGER | BIGINT |

Primary and unique keys are on `id` and `idem` only, both bounded, because
SQL Server cannot index NVARCHAR(MAX). `test/schema-conformance.test.mjs` keeps
`schema.sql` inside the documented constructs.

Every row carries its global `seq`; export orders by it and import restores the
counter so later writes sort after imported rows. The same JSONL imports into any
other backend that implements the record shape.

`resolve ... --by-id controller --by-kind delegate --delegation "<gates binding section heading>" --gates <gates.md>`
records a delegated decision: the heading must exist in the file given by `--gates` (`DelegationRefused` otherwise);
merge and scope gates, and gates whose question says `Tier G`, refuse it (`HumanRequired`). The citation is stored
as `delegation: <heading>` in the resolve row's `question`.
