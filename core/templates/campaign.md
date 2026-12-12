---
name: <campaign-name>
goal: <one sentence: what is true when this campaign is done>
playbook-map: { default: <playbook-kind> }   # or keyed by target type / ticket type
source: { kind: list, targets: [] }           # kind: list | query (binding-provided) | scan (scout brief)
cadence: once                                 # once | on-arrival | scheduled(<cron or interval word, e.g. weekly>)
done: all-targets                             # all-targets | health(<criteria>) | never
dependencies: []                              # [{ target, blocked-by: "<description (owner)>" }]
milestones-mirror: <binding name>             # how milestones reach the team record
time-zone: <IANA zone, e.g. Etc/UTC>           # RUN.md gate-log times are the ledger's times converted to this zone; UTC when absent
---

# <campaign-name>

## Fleet
<!-- generated from the ledger: one row per target per phase with status -->

## Health
<!-- standing campaigns only -->

## Lessons
<!-- one line per lesson-loop change, with the playbook diff it produced -->

## Open questions
