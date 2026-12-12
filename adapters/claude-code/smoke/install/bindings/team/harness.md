---
binding: harness
scope: team
---

# Harness in the smoke installation

`harness.settings.json` is passed by `smoke/run.sh` with `--settings` and named in `FLEET_SETTINGS`, the same shape as a real installation. It denies every `az` call and any push, which the smoke never needs. The mode comes from the launcher's `--permission-mode bypassPermissions` flag, which outranks the file; see the smoke README for why.
