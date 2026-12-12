---
binding: gates
scope: team
---

# Gates in the smoke installation

Trust-ladder rung: 0. Nothing here reaches any real system; every gate is a check that the harness stops and waits for a human.

- `scope`: the write phase ends in a scope gate so the smoke proves one full gate round trip.
- `publish`, `merge`, `repo-write`, `shared-env`, `communicate`: not used by the smoke playbook; if one is ever opened here, that is a defect to report.

Forbidden outright (a stop, not a preference): any network call; any write outside the smoke workspace; printing a secret.
