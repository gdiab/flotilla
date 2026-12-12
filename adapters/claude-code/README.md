# claude-code adapter

Packages the flotilla core as a Claude Code plugin. The core files
stay plain markdown; this folder only adds the plugin manifest, the `fleet`
skill (runs `core/orchestrator.md`), the `gate-inbox` command, and seven agent
headers over `core/roles/`. The lane session only coordinates: every role,
the worker included, runs as a subagent (`core/orchestrator.md`, "The
coordinator and its subagents").

## Load it

The supported local load is the `--plugin-dir` flag, pointing at this folder
in place (no copy, no symlink):

    claude --plugin-dir /path/to/flotilla/adapters/claude-code

Start that from a workspace with `fleet/bindings/`, or with `FLEET_INSTALL`
pointing at the installation directory, then run the skill.
Plugin skills and commands are namespaced by the plugin name, so the skill may
appear as `/flotilla:fleet` and the command as
`/flotilla:gate-inbox` rather than `/fleet` and `/gate-inbox`.

## Installation discovery

The skill resolves `<install>` as `$FLEET_INSTALL` when set, else
`<workspace>/fleet/`, where the workspace is the nearest ancestor of the
current directory holding `fleet/bindings/`. The installation is its own
repository (bindings, playbooks, campaigns), separate from this package.

    export FLEET_INSTALL=/path/to/workspace/fleet

In practice the installation's launcher (`<install>/run.sh`) sets this, sets
`FLEET_PACKAGE`, and passes the installation's `bindings/team/harness.settings.json`
to Claude Code with `--settings`, so the lane's permission rules apply to that
session only. The skill refuses to run a lane when `FLEET_SETTINGS` is unset.

## Package discovery

The skill needs the package root (for `core/` and the ledger CLI). It uses
`$FLEET_PACKAGE` when set, else four levels up from the skill's directory.
The fallback works only for an in-place load like the one above. A cached
plugin install copies just this folder, so `core/` and
`adapters/ledger-sqlite/` are not next to it: set `FLEET_PACKAGE` to the
package checkout before starting the session in that case.

    export FLEET_PACKAGE=/path/to/flotilla

Loaded, the plugin exposes `flotilla:fleet`, `flotilla:gate-inbox` (the
command surfaces as a skill) and seven agents as `flotilla:fleet-<role>`.
`smoke/README.md` is the end-to-end check in a live session.

## Scripts

- `scripts/context-tokens.mjs <session id>`: a session's context size in
  tokens, for the limits in `core/orchestrator.md` "Fresh sessions".
- `scripts/lane-wait.mjs check | loop --interval <s>`: the lane-wait watcher
  (macOS only, Herdr panes, Azure DevOps or clock conditions).
  A lane that ends at a long wait on a build, a release or a time writes
  `WAIT.json` and a kickoff file next to its `RUN.md` (`waits.md` is the lane's
  how-to); the watcher reads the condition (`az` read-only, or the clock) and,
  once it is over, relaunches the lane in its Herdr pane with the steps in
  `controller-skills/herdr-relaunch.md` and logs each event to
  `<install>/campaigns/<campaign>/lane-wait.log`. The launch command it types
  is the installation's `bindings/team/lane-launch.txt`, one line, never text
  from a wait file. It runs in its own pane,
  labelled `lane-watch (<pane id>)`; the start commands are in
  `controller-skills/lane-restart/SKILL.md` "Waits". Gates keep the
  controller's restart path. Its contact with the operating system (files
  lanes can write, the one-watcher lock, running a tool) is
  `scripts/lane-wait-os.mjs`. Tests: `test/lane-wait-*.test.mjs` over
  `test/lane-wait-harness.mjs`, replaying the captured `az` and `herdr` output
  in `test/fixtures/lane-wait/`.

Another harness gets its own adapter folder; nothing in `core/` changes.
