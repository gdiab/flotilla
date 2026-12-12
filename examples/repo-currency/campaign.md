---
name: repo-currency
goal: no critical vulnerabilities; no dependency more than one major version behind; all checks green
playbook-map: { security: dependency-update, major: dependency-update, check: check-repair }
source: { kind: scan, brief: "list outdated or vulnerable packages and failing checks; one target per package or check" }
cadence: scheduled(weekly)
done: health(no critical CVEs; nothing > 1 major behind; all checks green)
dependencies: []
milestones-mirror: team-record
---

# repo-currency

A standing campaign. Each week the scout's scan brief produces the target list;
each target is one package update or one failing check. A breakage during an
update feeds the lesson loop: the next week's run carries the new hazard.

## Fleet
## Health
## Lessons
## Open questions
