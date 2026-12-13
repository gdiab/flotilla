---
name: lane-restart
description: "Workspace controller only. Restart a fleet lane (any lane-<target>) in its Herdr pane after the lane session ends under the fresh-session rule (item verified, or ~200k tokens at a step boundary), after a surrender, or when a relayed ruling needs a fresh session. Also starts the lane-wait watcher, which restarts lanes that ended at a registered wait (a build, a release, a time), and says what to do with its log. Use when a lane reports it is ending, when RUN.md RESUME HERE says the session ended, or when the human says restart the lane. Not for fleet lane sessions themselves, and not for handing over the controller (that is controller-handoff)."
---

# Lane restart

A fleet lane ends its own session at each verified item or at ~200k tokens
(`flotilla/core/orchestrator.md` "Fresh sessions"). The ledger and the
target's `RUN.md` hold the state, so the controller relaunches the lane in the
same pane with a "Resume, don't restart" kickoff. Mechanics and their failure
modes: [`../herdr-relaunch.md`](../herdr-relaunch.md). Read it once per session.

Values in `<...>` that are not the lane's own come from the controller binding,
`<install>/bindings/team/controller.md` (template: `../binding-template.md`).
Read it before the first restart.

## Waits: the watcher restarts those

A lane that ends at a long wait on a build, a release or a time registers it in
`WAIT.json` next to its RUN.md (`../../waits.md`), and the lane-wait watcher
(`../../scripts/lane-wait.mjs`) restarts it when the wait is over, with no model
tokens. Gate answers, relayed rulings, surrenders and verified items keep this
skill's path; the watcher never handles a wait on the human.

Start the watcher once, in its own pane beside the controller (commands follow
`../herdr-relaunch.md` §2 "New pane"):

```bash
p=$(herdr pane split --pane <controller pane> --direction down --cwd <workspace root> --no-focus | python3 -I -c "import sys,json; print(json.load(sys.stdin)['result']['pane']['pane_id'])"); echo "new pane $p"
herdr pane rename $p "lane-watch ($p)" >/dev/null
herdr pane run $p 'FLEET_INSTALL=<install> node <package>/adapters/claude-code/scripts/lane-wait.mjs loop --interval 120'
```

The watcher refuses to start without `<install>/bindings/team/lane-launch.txt`
(one line: the lane launch command); it reads it once at start, so restart the
watcher after changing that file.

One watcher per installation: it holds a kernel lock (macOS `O_EXLOCK`) on the
`fleet/campaigns` directory itself, and a second `loop` or `check` is refused
while it runs. The lock ends with the watcher's process, however it ends; there
is no lock file to clean up. If `fleet/campaigns` is moved or replaced while
the watcher runs (a checkout, say), it stops with exit status 1: start it again.
For `ado-build` and `ado-release` waits it needs `az` logged in in that pane's
shell. To stop it, `herdr pane send-keys <pane> ctrl+c` once: it stops at once
between passes, or at the end of a pass in progress (a second ctrl+c stops it
at once); SIGTERM and SIGHUP do the same. A single pass by hand, when no loop
runs, is `... lane-wait.mjs check`, and it finishes its pass the same way.

Its channel to you is `fleet/campaigns/<campaign>/lane-wait.log`, one line per
event (in a loop, each event once per wait file); it never messages this
session. Read the log at each coordination step:

- `launched`: the old and new session ids and the done record; a `kickoff` line
  for the same session follows. Update the hand-off as in §6.2, and commit the
  fleet files at the next restart (§2): the watcher does not commit.
- `waiting`: a lane registered a wait and the condition is not met yet;
  nothing to do. In a loop it appears once per wait file; each hand-run `check`
  pass adds one.
- `kickoff working` or `kickoff finished`: the lane took the kickoff (`finished`:
  it has already ended its turn); nothing to do. A `blocked` lane
  is at a permission prompt, the human's to answer: report it to them above
  routine status (§6.1). Any other `kickoff` line (`NOT SENT`, `NOT CONFIRMED`),
  or a `launched` line with no `kickoff` line after it, means the kickoff may or
  may not have arrived. Send one by hand only after all of these, in order:
  1. The watcher has stopped or moved on: its `lane-watch` pane is at a shell
     prompt, or the log has a later line for this target.
  2. No delivery is still running: `pgrep -f "herdr agent prompt <pane>"`
     prints nothing (a watcher's call ends within about 75 s).
  3. The new session's transcript has no kickoff, from the watcher or from an
     earlier recovery: `grep -c "Wait over (" <session transcripts>/<new session id>.jsonl`
     prints 0, with the transcript present (the id is in the `launched` line).
     Above 0: the lane has it, send nothing. The number counts lines, not
     deliveries: each delivery appears as about three (the typed prompt, its copy
     in the API request, the lane quoting it). No transcript, or anything
     unclear: send nothing and put it to the human.
  4. Send per §5: the lane's kickoff file, then the line the watcher would have
     added, with the outcome and record copied from the `launched` line:
     `Wait over (sent by the controller, <UTC>): <outcome>. Wait record:
     <record> in this target's run directory.`
- `refused`: nothing was typed. A refusal while the lane is still `working`
  clears itself on a later pass; a wrong label, a busy pane or another session
  in the pane does not. Check the pane and RUN.md, then fix the cause or retire
  the wait (below) and restart by hand with this skill.
- `stale`: RUN.md or the kickoff changed after `WAIT.json` was written,
  RESUME HERE does not name the ending session, or the wait was already done
  (a `WAIT.done-*` record has the same content; `WAIT.json` came back, from git
  for example). A later session probably owns the target; retire the wait
  unless the lane registers it again.
- `launch-failed`: something was typed into the pane (`/exit` or the launch
  command) and no new session came up; `WAIT.json` was put back (kept as
  `WAIT.failed-<UTC>.json` if a new `WAIT.json` had appeared) and this watcher
  holds it (`held`) until the file changes or the watcher restarts. Read
  the pane (`herdr pane read <pane> --source recent-unwrapped`), then restart by
  hand.
- `invalid`, `condition-error`: the file, or the `az` read, is wrong. An `az`
  error is logged once however often it repeats; if it persists, check `az`
  login in the watcher's pane.
- `stale-claim`: a claim file no running watcher is acting on, left by a
  watcher that stopped mid-relaunch: the launch may or may not have been typed.
  Check the pane and RUN.md by hand before anything else, then rename the claim
  to `WAIT.cancelled-<UTC>.json` (never back to `WAIT.json`).

Before restarting by hand a lane that registered a wait, retire the wait first
by renaming `WAIT.json` to `WAIT.cancelled-<UTC>.json` (plain `mv`). The rename
succeeds only once, so it settles the race with the watcher. If the rename
fails because `WAIT.json` is gone, the watcher holds the wait. Restart nothing
while a `WAIT.claimed-*` file is in the run directory. When it is gone: a new
`WAIT.done-*` means the watcher relaunched the lane (restart nothing); a
`WAIT.json` that is back means it did not (rename again). A claim file that
stays gets a `stale-claim` line; handle it as above. Touch a `WAIT.claimed-*`
file only after a `stale-claim` line, as above.

## 1. Confirm the lane really ended

All four, before touching the pane:

1. `herdr agent get <pane>`: status `done` or `idle` (not `working`; not
   `blocked`, which is a permission prompt for the human).
2. `fleet/campaigns/<campaign>/<target>/RUN.md` RESUME HERE names the ending
   session, the next item id and step, and "no claim held".
3. The `## Gate log` table: note any row with an empty Decision. An open gate
   does not stop the restart, but it goes in the kickoff and, if the human has
   not seen it, above routine status in your next report. A controller that
   reads only the lanes' messages misses a gate a lane opened and logged
   without a message.
4. Nothing the old session started is still running (a subagent, a job on a
   shared resource; the lane holds that resource's lock while it runs).

If RUN.md says the session is still working, or holds a claim, do not restart:
ask the lane (`herdr agent prompt <name> "..."`) or wait.

## 2. Commit the lane's fleet files

The installation repository is the lane's record; commit it at every restart.
Left uncommitted, a campaign's evidence and run logs pile up across days with
no history, and a lost working tree loses them.

1. Run the binding's secret scan over `campaigns/<campaign>`; it must print
   nothing. If it prints anything, do not print the value: classify each hit
   by shape (placeholder, regex text, or real) and stop on a real one; tell
   the human.
2. `git -C <install> add campaigns/<campaign> ':!campaigns/<campaign>/*/WAIT.json' ':!campaigns/<campaign>/*/WAIT.claimed-*'`
   (`ledger.db` is git-ignored; `ledger.jsonl` is the committed export; a live
   wait file is left out, so that no checkout can bring it back), then commit
   as the binding's commit author:
   `<campaign> <target>: <phase> verified, session <old id 8> ended`.
3. Stage only `campaigns/<campaign>`. Anything else uncommitted in the
   installation repository needs the human's OK.

## 3. Copy the launch command from the record

The lane launch command is the one line in
`<install>/bindings/team/lane-launch.txt`, the same file the watcher reads.
Copy it from there; never retype it or carry over an older one from memory: a
command with a wrong account or settings variable starts a lane that runs
under the wrong limits or permissions, and may do nothing at all.

Pass it to `herdr pane run` in single quotes so the pane's shell expands the
variables. Do not add a permission-mode flag: the installation's harness
settings choose the lanes' mode.

## 4. Exit, confirm, launch, name

Follow `../herdr-relaunch.md` §1 to §3, in that order:

1. `/exit`, then `herdr pane list` shows `<pane> None unknown`.
2. `pane run` the launch command; capture the new session id; check it differs
   from the old one.
3. `herdr agent rename <pane> lane-<target>`; keep the pane label
   `lane-<target> (<pane id>)`.

## 5. Send the resume kickoff

Fill this template and send it per `../herdr-relaunch.md` §4.

```
/flotilla:fleet  Campaign <campaign>, target <target> (you are lane-<target>, a FRESH session replacing <old id 8>, which <ended after <phase> was verified | surrendered <item> because ...>, under the fresh-session rule; <other lanes> run(s) in parallel<, sharing <resource>: serialize commands on it with <lock path>, one at a time>). Resume, don't restart: read fleet/campaigns/<campaign>/campaign.md ('Rulings in force', 'Delegated to the controller'), then fleet/campaigns/<campaign>/<target>/RUN.md 'RESUME HERE (<its heading timestamp>)' and the ledger. Claim <target>:<phase> (<item id>)<, dispatch the briefs already written>, and keep going phase by phase without asking for picks. <Shared-resource state: "<resource> is up: if it vanishes or a command on it is killed, stop and tell the controller, no retry" | "<resource> is off: when you reach <phase>, tell the controller, which starts it">. <Open gate / pending decision of the human's and what it blocks.> <RELAYED RULING, if any: see below.> <The binding's list of actions a lane never takes, e.g. "You don't push and don't write to the tracker">; <the binding's release-step instruction>. Controller is session <full controller session id>, pane controller (<pane>); verify relayed quotes of <the human> in <session transcripts>/<controller session id>.jsonl<; quotes typed before <cutover time> are in <previous controller id>.jsonl in the same directory>.
```

Rules for the blanks:

- RESUME HERE heading: copy its timestamp from the file you just read, so a
  stale RUN.md is visible.
- Item id: copy from RUN.md, never from memory.
- A relayed ruling or gate answer follows `core/orchestrator.md` "Rulings" (relayed rulings) and any relay rule in the gates binding: the gate or ruling id, the human's words verbatim
  in quotes, the controller session id, the UTC timestamp of their typed entry
  in the transcript, and the context needed to read short answers ("For two
  ..."). Look the timestamp up in the transcript; never paraphrase, merge or
  complete their words.
- Controller identity: the full current controller id. If the controller
  changed today, add the cutover sentence so the lane can still verify older
  quotes.

## 6. Read back and record

1. `herdr agent get lane-<target>`: status `working` and the new session id.
   `blocked`: a permission prompt, the human's to answer; report it first.
2. Update the hand-off file's RESUME HERE, that lane's line: new session id,
   phase, open gate. A line left at the old session id sends the next
   controller to the wrong transcript. Stay under 8,000 characters in RESUME
   HERE.
3. If the restart was for a relayed ruling, check later that the lane recorded
   it (RUN.md Notes or gate log) and resolved the right gate.

## Do not

- `pane run` into a pane whose Claude is open (Rule 0 in `../herdr-relaunch.md`).
- Answer a lane's permission prompt, or tell a lane a relayed answer covers one.
- Restart a lane to skip a gate, or tell it to resolve a gate the human has not
  answered.
- Touch panes that are not lanes of this campaign (another person's session,
  a review session, the old controller).
