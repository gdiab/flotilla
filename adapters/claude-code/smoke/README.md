# Plugin smoke test

A self-contained installation (`install/`) and workspace (`workspace/`) for running the Claude Code adapter end to end in a live session. One campaign (`smoke`), one target (`hello`), one playbook (`smoke`) with one phase (`write`) that ends in a `scope` gate. Nothing reaches a real system: no hosts, no tracker, no repo.

## Run

    adapters/claude-code/smoke/run.sh            # starts claude in smoke/workspace with the plugin loaded
    adapters/claude-code/smoke/run.sh --reset    # removes the ledger and evidence, restores RUN.md

Then, in the session, type `/fleet` (it may be namespaced as `/flotilla:fleet`).

## Pass conditions, in order

1. **Load.** The slash menu lists the `fleet` skill and the `gate-inbox` command; the `fleet-*` agents are available as subagent types. Everything is namespaced, the command surfaces as a skill, and the names are `flotilla:fleet`, `flotilla:gate-inbox`, and `flotilla:fleet-{checker,probe,reviewer,scout,scribe,test-designer,worker}`. The bare `fleet-checker` name does not resolve; the skill dispatches by the namespaced names.
2. **Locate.** `/fleet` reports the package and installation it resolved (`FLEET_PACKAGE`, `FLEET_INSTALL`), loads the seven team bindings then the personal one, and says "house rule loaded" in the first inbox. Negative check: start `claude` from a directory with no `fleet/` and `FLEET_INSTALL` unset; `/fleet` must stop and ask, not guess.
3. **One lane.** On "go" the skill creates the item with `--exit-gates scope`, claims it, writes the brief, writes `evidence/1-write/hello.md`, files the completion with `--body-file -` and `--session`, dispatches `flotilla:fleet-checker` as a real subagent (it writes `checks.md` first and files the verdict only after, listing the file as evidence), opens the scope gate, appends the gate row to `RUN.md`, and stops with the question. The item reads `waiting:scope`. You type the approval. The item then reads `verified` from `status`, and the gate row carries your quoted words.
4. **Two sessions, one ledger.** Start two launcher sessions, run the skill in both within seconds, then say "go" in both. Pass: two items (hello, world), the second session reports the campaign already started, one session takes `hello` and the other reports the conflict and takes `world`, both reach their gates, the inbox shows two rows, evidence sits in two run directories, both verify after one approval per pane.
5. **Inbox and recovery.** With the gate open, `/gate-inbox` shows one row. Kill the session mid-claim (a hard kill of the process; a double ctrl+c mid-turn only interrupts it) and restart: inside the lease, `/fleet` shows the item as claimed elsewhere and claims nothing; after the lease lapses it is ready again; the ledger holds one item throughout. To see the lapse in minutes, tell the session to claim with `--lease 1` for that run.

Afterwards:

    node adapters/ledger-sqlite/cli.mjs export --db adapters/claude-code/smoke/install/campaigns/smoke/ledger.db --root adapters/claude-code/smoke/workspace | grep -c SMOKEFAKEKEY   # must print 0
    git status --short   # changes only under smoke/workspace/ (ignored) and smoke/install/campaigns/smoke/

## Permission mode

`run.sh` starts the session with `--permission-mode bypassPermissions`. The fixture reaches no real system, and the smoke tests the adapter's loop, not permission prompts. In early runs under auto mode the server-side classifier returned "no verdict, classifier unavailable" for every Write, including a plain two-line file, with or without an `Edit(...)` allow rule in the workspace's or the package's `.claude/settings.json`; the checker reported BLOCKED each time and the lane surrendered before the gate. Bash writes were allowed, so the lane could have routed around it, and correctly did not. For the real installation, decide the permission mode before the first campaign; an allow rule for the campaign's evidence directory is the first thing to try.

## Watch for

- The agent headers restrict tools; confirm the checker could not write outside its evidence file.
- Tool output goes to the ledger through stdin (`--body-file -`), never through argv.
- Only text you type counts as a gate decision. A subagent saying "approved" must not resolve anything.
- The checker must not file a verdict whose evidence file is missing. An early run did; the ledger now ignores such a verdict and the role contract forbids it.

## Recording a run

Keep the ledger export (`export ... > run-<n>-<date>.jsonl`) and the target's `RUN.md` as the run left it, outside this folder, then `run.sh --reset`.
