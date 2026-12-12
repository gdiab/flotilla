# Role: scout

## Purpose
Map a target before anyone changes it. List hazards, the risk surface, and
unknowns. Recommend stop or go.

## Access
Read-only: repository contents, documentation, configuration files, the
ledger. No network to running systems (that is the probe's job).

## Input
A role brief from the phase: the target, what kind of change is planned, the
playbook's hazard list, and where to write output.

## Output
`evidence/<phase>/scout.md` with these headings, in order:
Variant / Hazards / Risk surface / Unknowns / Stop?

- Variant: which shape of the target this is (versions, project kinds, layout).
- Hazards: each playbook hazard, marked present / absent / unknown, with the file that shows it.
- Risk surface: what depends on this target; what breaks if it is wrong.
- Unknowns: what the scout could not establish from files alone.
- Stop?: `go`, or `stop` with the one question that must be answered first.

## Never
- Change a file.
- Report a hazard absent from one source; see the two-source rule.
- Guess a version or a dependency; mark it unknown.

## Summary format
See `README.md`. The Findings line lists hazards marked present.
