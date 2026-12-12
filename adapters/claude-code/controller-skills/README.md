# Controller skills (Herdr, Claude Code)

Skills for a workspace's **controller** session, not for lanes. The controller
relays the human's gate answers to lanes, restarts lanes, and keeps the
workspace hand-off. These skills live outside `../skills/` on purpose: the
installation's launcher loads `../` as a plugin into every lane, and lanes must
not see them.

| File | Use |
|---|---|
| `controller-handoff/` | hand the controller to a fresh session (the human invokes it: `disable-model-invocation`) |
| `lane-restart/` | relaunch a lane in its pane after it ends under the fresh-session rule; start and read the lane-wait watcher |
| `herdr-relaunch.md` | mechanics both use: exit + confirm shell, launch + new id, rename, first prompt |
| `binding-template.md` | the installation binding the skills read: paths, launch commands, rules for outward text |

The lane-wait watcher (`../scripts/lane-wait.mjs`) applies `herdr-relaunch.md`
without a model for lanes that ended at a registered wait; `lane-restart/` says
how to start it and read its log.

## Terminal multiplexer

The mechanics are written for Herdr,
a terminal multiplexer for coding agents: panes, agent status, typed prompts.
It is one option. Another multiplexer that can report a pane's agent status
and session id, type text into a pane and wait for output can replace it:
rewrite `herdr-relaunch.md` and the watcher's `herdr` calls; the skills'
procedure and reasons stay. The fleet core is tool-neutral either way.

## Install

1. Copy `binding-template.md` to `<install>/bindings/team/controller.md` and
   fill every `<...>`.
2. Write the lane launch command, one line, to
   `<install>/bindings/team/lane-launch.txt`. The lane-restart skill and the
   watcher both read it there.
3. Symlink each skill folder into the workspace, so a controller started in
   the workspace finds them:

       ln -s /path/to/flotilla/adapters/claude-code/controller-skills/controller-handoff <workspace>/.claude/skills/controller-handoff
       ln -s /path/to/flotilla/adapters/claude-code/controller-skills/lane-restart <workspace>/.claude/skills/lane-restart

The `../herdr-relaunch.md` links resolve through the symlinks to this folder.
