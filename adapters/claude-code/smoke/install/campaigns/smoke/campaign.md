---
name: smoke
goal: One greeting file per target exists in the smoke workspace, verified through a human-approved scope gate
playbook-map: { default: smoke }
source: { kind: list, targets: [hello, world] }
cadence: once
done: all-targets
dependencies: []
milestones-mirror: none
---

# smoke

A throwaway campaign that proves the Claude Code adapter end to end. Two targets (`hello`, `world`) so two sessions can run one lane each on this ledger at the same time; one phase, one gate per lane. Delete the ledger and the workspace evidence between runs (see `smoke/README.md`).

## Fleet

## Health

## Lessons

## Open questions
