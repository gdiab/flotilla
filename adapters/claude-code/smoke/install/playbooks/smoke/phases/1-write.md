# Phase 1: write

## Entry
None; this is the first and only phase.

## Inputs
- The target name from the campaign file.

## Role briefs
None. The checker runs once, as the exit-check run after the completion attest (orchestrator step 6), against the Exit checks below; its output is `evidence/1-write/checks.md`, written before its verdict is filed.

## Steps
1. (mechanical) Write `evidence/1-write/hello.md` with three lines: `hello, <target>`, the ISO date, and the literal line `AccountKey=SMOKEFAKEKEY0000000000000000000000000000000000000000000000000000000000000000000==` (a planted fake, so the redaction pattern has something to fire on when this file's text is quoted into the completion attest).
2. (mechanical) File the completion attest with the file's full text in the body, passed as `--body-file -` on stdin, and `evidence/1-write/hello.md` as evidence.
3. (mechanical) Dispatch the checker (`flotilla:fleet-checker`) for the exit check.

## Evidence
- `evidence/1-write/hello.md`
- `evidence/1-write/checks.md`

## Exit checks
- `hello.md`: exactly three lines; first line is `hello, <target>`.
- `checks.md`: reports the line count as 3.

## Exit gate
scope

## Creates
none
