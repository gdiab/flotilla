---
binding: roles
scope: team
---

# Roles in the smoke installation

- worker: `flotilla:fleet-worker`, a fresh subagent per dispatch. Under the orchestrator's "Where a step runs" rule the smoke phase's steps all run in the lane session (they read nothing and run no build), so the smoke dispatches no worker.
- checker: `flotilla:fleet-checker` (the plugin agent, by its namespaced name); the smoke confirms it is dispatched as a real subagent and writes only its evidence file.
- scout, probe, scribe, reviewer, test-designer: not used by the smoke playbook.
