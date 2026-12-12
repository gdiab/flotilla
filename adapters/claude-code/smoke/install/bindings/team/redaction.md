---
binding: redaction
scope: team
---

# Redaction in the smoke installation

`redaction.json` carries six example value patterns (message-bus endpoint and key, storage key, JWT, URL key, SQL password); copy and extend them for a real installation. The smoke phase plants a fake storage key in its evidence so the run proves the pattern fires on the way into the ledger.
