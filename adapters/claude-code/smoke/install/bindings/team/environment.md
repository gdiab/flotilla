---
binding: environment
scope: team
---

# Environment in the smoke installation

- Hosts: none. The probe host allow-list is empty; any host is a stop.
- Workspace: the `smoke/workspace/` directory next to this installation (the session's cwd and the ledger's `--root`). The target's run log and evidence live in its run directory, `campaigns/smoke/hello/`, inside this installation; nothing is written anywhere else.
