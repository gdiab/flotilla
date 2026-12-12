---
binding: controller
scope: team
---

# Controller binding (template)

Copy to `<install>/bindings/team/controller.md` and fill every `<...>`. The
controller skills (`lane-restart`, `controller-handoff`) read their
workspace-specific values here and nowhere else, so a value changes in one
place. Copy commands into this file from a run that worked; do not retype
them from memory.

## Paths

- Workspace root: `<absolute path of the workspace that holds fleet/>`
- Hand-off file: `<workspace>/HANDOFF.md`. Its `## RESUME HERE (<date>)`
  section is the controller's resume point, at most 8,000 characters.
- Hand-off archive: `<workspace>/HANDOFF-history.md` (older notes, newest first).
- Controller kickoff archive: `<workspace>/<dir>/` (each kickoff a controller
  sent its successor, kept as a record).
- Session transcripts: `<the directory where the harness writes this
  workspace's session transcripts, as <session id>.jsonl>`.
- Agent memory pointer (optional): `<file and line that names the current
  controller, or "none">`.

## Launch commands

- Lane: in `lane-launch.txt` next to this file, one line, run from the
  workspace root in the lane's pane. It starts the installation's launcher
  (`fleet/run.sh` or equivalent) with the model and any account or proxy
  variables the lanes need. Write variables as `$NAME` so the pane's shell
  expands them; never put a secret value in the file.
- Controller: `<command that starts a controller session in the workspace,
  for example: claude --settings <harness settings file> --model <model>>`.
- Herdr workspace id: `<id, as in herdr pane list --workspace <id>>`.

## The human

- Name used in relays: `<how lanes and the controller refer to the human
  who answers gates>`. Rulings and gate answers are relayed per
  `core/orchestrator.md` "Rulings" (relayed rulings) and any relay rule in the gates binding.
- Notification for a blocker (optional): `<command, or "none">`.

## Lanes

- Actions a lane never takes (the kickoff repeats them): `<for example:
  push, write to the tracker, post to chat>`.
- What a lane does at the release step: `<for example: write "ready for
  controller push" in RUN.md RESUME HERE, open the communicate gate, stop>`.
- Shared resources and their locks: `<for example: a build machine, off by
  default, started by the controller; lanes serialize commands on it with
  fleet/campaigns/<campaign>/.vm.lock>`. Or "none".

## Installation repository

- Commit author for fleet files: `<name and e-mail the installation's commits use>`.
- Secret scan before each commit of `campaigns/<campaign>` (must print
  nothing): `<command; for example a grep for credential shapes that skips
  ledger.db and REDACTED values>`.

## Outward text

- Never mention in anything sent outside the team: `<internal hosts, build
  machines, tools>`.
- Never print secrets in a kickoff, RESUME HERE or a lane note.
