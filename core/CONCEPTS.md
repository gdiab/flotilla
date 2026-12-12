# Concepts

| Concept | Definition |
|---|---|
| **Campaign** | A goal, a target source, a playbook map, a cadence and a done condition. File: `campaign.md`. |
| **Target** | One unit the campaign acts on: a service, repo, ticket or package. |
| **Work item** | One claimable unit in the ledger, usually one phase of one target. |
| **Playbook** | How one kind of work is done: an ordered list of phases, their checks, and a hazard list. One playbook run makes one kind of change. |
| **Phase** | A markdown contract: entry, inputs, role briefs, steps, evidence, exit checks, exit gate, creates. |
| **Role** | A reusable worker with a fixed job and tool access, briefed by the phase. |
| **Gate** | An abstract human stop between work items. Only a human can resolve one. |
| **Binding** | An org or person setting that fills in what the core leaves abstract: which tools fill a role, what a gate means, where sources come from, house rules. |
| **Ledger** | The durable record of work items, claims, attests, gates and dependencies. State is computed from these records. |
| **Attest** | An append-only statement on a work item: progress, completion, verdict, or surrender. |
| **Smoke catalog** | A service's list of read-only probes, written from its code at one commit by the test-designer role: every endpoint and background job, probed or excluded with a reason. Format: `templates/smoke-catalog.md`. |
| **Lesson loop** | The step that turns a repair or surprise into a playbook check or hazard before the next target. |

## Statuses

A work item's status is computed, never stored:

`open` → `claimed` → `attested` → `verified` → `closed`

Side states: `blocked` (a dependency is not yet verified), `waiting:<gate>` (a gate is open on it), `surrendered` (the holder gave up with a reason), `proposed` (filed by an agent for work with no playbook phase; needs human triage).

An item is **verified** only when all of these hold:

1. a completion attest exists and every evidence path it lists exists;
2. a checker verdict `pass` exists after that completion, and every evidence path that verdict lists exists;
3. a reviewer verdict `pass` exists after that completion (same evidence rule), if the phase requires review;
4. no gate is open on the item; every exit gate the phase declares (recorded
   on the item when it is created) has a human `approve` after that
   completion; and no gate kind's latest decision after that completion is
   `reject`. Approving one gate kind never clears a rejection of another.

No agent sets `verified`.

## Three layers

- **Core** (this package): the shape. Ships. Knows nothing about any org, stack, tracker, harness or person.
- **Playbooks**: one per kind of work. Live in the installation.
- **Bindings**: team, then personal; personal wins on conflict. Live in the installation.

An installation lives in the directory the harness adapter names, written `<install>/` in this package.

Rule of placement: if another engineer on the team needs it, team binding. If only one person needs it, personal binding. If no engineer at this org needs it, playbook or core.
