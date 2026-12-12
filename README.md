# flotilla

A framework for running a fleet of coding agents on a **campaign**: one goal
applied to a set of targets. Upgrade sixteen services to a new runtime, work a
ticket queue, keep a repository's dependencies current.

flotilla gives that work one shape (roles, phases, gates and a ledger) and two
plug points: **playbooks** for the kind of work and **bindings** for the
environment. The core is plain markdown and knows nothing about any
organisation, stack, tracker, harness or model. Adapters bind it to a harness
(Claude Code today) and a ledger store (SQLite today).

By George Diab. MIT licensed.

## Concepts

| Concept | In one line |
|---|---|
| Campaign | A goal, a target source, a playbook map, a cadence and a done condition (`campaign.md`). |
| Target | One unit the campaign acts on: a service, repository, ticket or package. |
| Playbook | How one kind of work is done: ordered phases, their checks, and a hazard list. |
| Phase | A markdown contract: entry, inputs, role briefs, steps, evidence, exit checks, exit gate. |
| Role | A reusable worker with a fixed job and tool access: scout, probe, worker, checker, reviewer, scribe, test-designer. |
| Gate | A human stop between work items. Only a human, typing in the session, resolves one. |
| Binding | Team or personal settings that fill in what the core leaves abstract: which tool fills a role, what a gate means, redaction patterns, house rules. |
| Ledger | The append-only record of items, claims, attests, gates and dependencies. Status is computed from it, never stored, and no agent can assert `verified`. |
| Lane | One harness session driving one target through its phases; several lanes share a ledger. |
| Controller | An optional long-lived session that relays the human's answers to lanes and restarts them. |

Full definitions: [`core/CONCEPTS.md`](core/CONCEPTS.md). The loop a lane runs:
[`core/orchestrator.md`](core/orchestrator.md).

## Layout

    core/                  the contract: concepts, orchestrator loop, ledger, gates, roles, templates, authoring guides
    adapters/claude-code/  Claude Code plugin: the fleet skill, gate-inbox command, seven role agents,
                           lane-wait watcher, controller skills, smoke installation
    adapters/ledger-sqlite/  the ledger as a SQLite file plus a CLI
    examples/              two campaign sketches (a ticket queue, repo currency) that test the abstraction
    test/                  the repository-wide no-specifics check

## Quick start: the smoke installation

Requirements: Node 22.13 or later (the ledger uses `node:sqlite`; there are no
npm dependencies) and Claude Code.

1. Clone this repository and run the tests:

       npm run check

2. Start a Claude Code session against the bundled smoke installation:

       adapters/claude-code/smoke/run.sh

   It loads the plugin in place, points `FLEET_INSTALL` at
   `adapters/claude-code/smoke/install/`, and starts in a scratch workspace.
   The smoke campaign touches no real system. It starts the session with
   `--permission-mode bypassPermissions`; read `run.sh` first.

3. In the session, type `/fleet` (it may appear as `/flotilla:fleet`), then
   `go`. The lane creates an item, writes a file, has the checker verify it,
   and stops at a `scope` gate with a question. Type your approval; the item
   reads `verified`.

4. Reset with `adapters/claude-code/smoke/run.sh --reset`.

The pass conditions for each stage are in
[`adapters/claude-code/smoke/README.md`](adapters/claude-code/smoke/README.md).

## An installation

The framework stays in this repository. Your campaigns live in an
**installation**: a directory, usually `fleet/` inside the workspace that holds
the code you work on, and usually its own git repository that the team shares.

    <workspace>/fleet/
      run.sh                    the launcher (see below)
      bindings/team/            gates.md, roles.md, sources.md, team-record.md, redaction.md (+ redaction.json),
                                environment.md, harness.md (+ harness.settings.json);
                                for the controller skills also controller.md and lane-launch.txt
      bindings/personal/        house-rules.md: one person's rules, including gate-identity; wins over team
      playbooks/<kind>/         playbook.md and phases/<n>-<name>.md for one kind of work
      campaigns/<name>/         campaign.md, ledger.db (git-ignored) and ledger.jsonl (its export),
                                and one run directory per target: RUN.md, evidence/

To start one:

1. Copy `adapters/claude-code/smoke/install/` as a starting point, or write
   each file from [`core/templates/`](core/templates/) and
   [`core/authoring/writing-bindings.md`](core/authoring/writing-bindings.md).
2. Write a playbook for your kind of work:
   [`core/authoring/writing-a-playbook.md`](core/authoring/writing-a-playbook.md).
3. Write the launcher, `run.sh`. Like `adapters/claude-code/smoke/run.sh`, it
   exports `FLEET_PACKAGE` (this checkout), `FLEET_INSTALL` (the installation)
   and `FLEET_SETTINGS` (`bindings/team/harness.settings.json`), then starts
   `claude --settings "$FLEET_SETTINGS" --plugin-dir "$FLEET_PACKAGE/adapters/claude-code"`
   with the model and permission mode your harness binding chooses. The fleet
   skill refuses to run a lane without `FLEET_SETTINGS`.
4. Write a `campaign.md` under `campaigns/<name>/` from
   [`core/templates/campaign.md`](core/templates/campaign.md), start a session
   with the launcher, and type `/fleet`.

More on discovery and loading: [`adapters/claude-code/README.md`](adapters/claude-code/README.md).

### Several lanes and a controller

Each lane is its own session, in its own terminal pane, on one target. Lanes
share the campaign's ledger; a claim with a lease keeps two lanes off one item.
A lane ends its own session at each verified item or when its context grows
large, and the next session resumes from the ledger and `RUN.md`.

Restarting lanes, relaying the human's gate answers and handing the controller
itself over are in
[`adapters/claude-code/controller-skills/`](adapters/claude-code/controller-skills/).
They are written for Herdr, a terminal multiplexer for coding agents, which is
one option; they read workspace-specific values from a controller binding you
fill in from `binding-template.md`. The lane-wait watcher
(`adapters/claude-code/scripts/lane-wait.mjs`) restarts a lane that ended at a
long wait (an Azure DevOps build or release, or a time) without a model in the
loop; see [`adapters/claude-code/waits.md`](adapters/claude-code/waits.md).

## Tests and checks

    npm test             # node --test over core, adapters and test/
    npm run check:core   # core/ names no stack, tracker, harness or model
    npm run check:repo   # no file, path or commit holds an e-mail address, home directory or IP address
    npm run check        # all three

`check:repo` can also keep names out of the repository (a client you built a
fork for, colleagues, internal hosts) without writing them down here: put them
in a private file, one per line, and set `FLOTILLA_PRIVATE_TERMS` to its path.
A public list, even a hashed one, would confirm a guess, so the list never
lives in the repository. See `test/no-specifics.mjs` for how terms match.

### Before publishing a fork

1. `FLOTILLA_PRIVATE_TERMS=<your list> npm run check`.
2. `gitleaks detect --source . -v` (history) and `gitleaks dir . -v` (tree):
   secrets are gitleaks' job, not `check:repo`'s.
3. Read the test fixtures under `adapters/claude-code/test/fixtures/` if you
   recaptured them: they are tool output, scrubbed by hand.

## Status and limits

- Version 0.1. The core, the Claude Code adapter and the SQLite ledger have
  been used for real multi-lane campaigns; the interfaces may still change.
- Claude Code is the only harness adapter, and SQLite the only ledger store.
  A server SQL ledger is a port of `adapters/ledger-sqlite/schema.sql`
  (see that adapter's type mapping), not built.
- The lane-wait watcher runs on macOS only: its one-watcher lock is a macOS
  `O_EXLOCK` lock. It needs Herdr, and `az` for Azure DevOps conditions.
- The controller skills assume Herdr.
- No runner: each lane is a session a person (or the controller) starts.
- The two `examples/` are sketches; their playbooks are not written.
- Not published to npm (`"private": true` in `package.json`): there is nothing
  to import; you clone the repository and load the adapter in place.
