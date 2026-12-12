---
name: controller-handoff
description: "Hand the workspace controller over to a fresh Claude Code session in a new Herdr pane, and take it over on the receiving side. Use when the controller's context is near 200k tokens, the controller has been idle over an hour, the human says hand off / restart / replace the controller, or a session's first prompt says 'You are the fresh workspace controller'. Covers RESUME HERE, the kickoff, controller identity in campaign.md, lane notification, session-only timers and read-backs. Lane restarts are the separate lane-restart skill."
disable-model-invocation: true
---

# Controller handoff

The workspace controller relays the human's gate answers to fleet lanes,
restarts lanes, acts on authority the human delegated (a push, say), runs timed
reads and keeps the hand-off file's RESUME HERE. It runs longest of all
sessions, so it is replaced often. Four things go wrong at a handoff, and each
is a step below: RESUME HERE grows past its cap; the new controller's id never
reaches `campaign.md` or the lanes, so relays point at the wrong transcript;
timers die with the old session; commands get retyped from memory.

Part A runs in the **outgoing** controller. Part B is the order of work the
kickoff gives the **incoming** controller. Shared mechanics:
[`../herdr-relaunch.md`](../herdr-relaunch.md). Kickoff template:
[`kickoff-template.md`](kickoff-template.md). Values in `<...>` come from the
controller binding, `<install>/bindings/team/controller.md`.

## When

- Context at or over 200,000 tokens: take no new work and hand off
  (`node <package>/adapters/claude-code/scripts/context-tokens.mjs <session id>`).
- More than an hour with no activity, before resuming (orchestrator.md
  "Controller and other long-lived sessions").
- The human asks.

The human starts this skill (`/controller-handoff`); a controller never starts
a handoff on its own judgment. When a trigger above holds, tell the human and
take no new work until they invoke it.

Never mid-relay: finish or abandon any half-sent lane message first.

## Part A: outgoing controller

1. **`date`.** Every timestamp below is from it.
2. **Settle.** Let your subagents and background jobs finish; their results reach
   only this session. Answer nothing new.
3. **Inventory** (write each into RESUME HERE in step 4):
   - Timers: `CronList`. Copy each prompt and its fire time verbatim. CronCreate
     jobs are session-only and die with this session.
   - Lanes: `herdr agent get <pane>` for each (status, session id); each
     `<target>/RUN.md` RESUME HERE heading and its `## Gate log` rows with an
     empty Decision.
   - Decisions: every decision of the human's still in force, with the session
     id and UTC timestamp of their typed entry (look it up; a local time alone
     cannot be verified by a lane). Undecided items they must answer.
   - Shared state: shared resources up or down and who needs them; branches
     pushed and SHAs; panes that are not yours to touch.
4. **RESUME HERE** in the hand-off file, in place, one marker. Measure the
   section (`awk '/## RESUME HERE/,/## Suggested skills/' <hand-off file> | wc -c`,
   with the heading that follows RESUME HERE in your file); at or over 8,000
   characters, move older notes to the hand-off archive (newest first) and
   point at it. A script that rewrites the file reads it into a variable first.
   Each lane line carries the current session id.
5. **Kickoff file.** Fill [`kickoff-template.md`](kickoff-template.md) and save
   it in the binding's controller kickoff archive as
   `controller-kickoff-<YYYY-MM-DD-HHMM>.md` (create the folder if missing), not
   in a session temp directory, which dies with the session and leaves no
   record of what the successor was told.
6. **Launch** per `../herdr-relaunch.md` §2: split down from your own pane,
   label `controller (new, <p>)`, run the binding's controller launch command
   (copied, not retyped), capture the new session id.
7. **Send** the kickoff: `herdr agent prompt <p> "$(cat <kickoff file>)"`, then
   `herdr agent get <p>` shows `working`.
8. **Memory pointer.** If the binding names one, update it with the new
   controller id and pane.
9. **Tell the human**, blocker first: the new pane and session id; what it
   picks up; what still waits on them; that they retire this pane once the new
   controller says it is running. You do not `/exit` yourself, and you take no
   more work.

## Part B: incoming controller (the kickoff's order of work)

1. **Name yourself.** `herdr pane rename <your pane> "controller (<your pane>)"`.
   Your session id is in the rename output (`agent_session.value`).
2. **Read.** The hand-off file's RESUME HERE, the workspace's agent
   instructions, `fleet/campaigns/<campaign>/campaign.md`, each
   `<target>/RUN.md` RESUME HERE and gate log.
3. **Identity, everywhere lanes look.**
   - `campaign.md` "Controller:" paragraph: session id, pane, transcript path,
     the cutover time, and that older quotes of the human's stay in the
     previous controller's transcript.
   - The hand-off file's RESUME HERE "Controller:" line.
   - One note per lane, no `--wait`: `herdr agent prompt lane-<target>
     "CONTROLLER NOTE: the controller is now session <id>, pane controller
     (<pane>). Relayed quotes are verified in <path>; quotes before <time> stay
     in <old id>'s transcript. No reply needed; carry on."`
   - A lane that ended meanwhile gets the identity in its restart kickoff
     instead (lane-restart skill).
4. **Timers.** Re-create each timer from the kickoff with `CronCreate`, prompt
   verbatim. Read back the "Next run" line; it says session-only, so add a
   `Timers:` line to RESUME HERE so the next handoff carries them again.
   Every open pull request of ours that waits on reviewers gets a recurring
   watch timer (votes, comments, status), even if the kickoff names none: a
   reviewer can complete it, and any reads that must happen before the merge
   are lost if nobody is watching when it lands.
5. **Gates.** Read every `## Gate log` for empty Decisions. Any gate or lane
   permission prompt (`herdr agent get` status `blocked`) goes above routine
   status. Never answer a lane's permission prompt yourself.
6. **Report to the human** in two or three lines: you are running, what waits
   on them. Then run the lanes; check every gate log at each status report,
   not only when a lane messages you.

## Read-backs before calling the handoff done

- `herdr pane list`: new pane label `controller (<p>)`, agent `claude`, status
  `working` or `idle`.
- `grep -n '^Controller:' fleet/campaigns/<campaign>/campaign.md` shows the new id.
- RESUME HERE "Controller:" line shows the new id; section under 8,000 characters.
- Each lane got the note (or a restart kickoff naming the new controller).
- `CronList` in the new session lists every timer from the kickoff.

## Relay rule, unchanged by a handoff

Per `core/orchestrator.md` "Rulings" (relayed rulings) and any relay rule in the gates binding: the human's
words verbatim, the session where they typed them, and the UTC timestamp of
that typed entry in the transcript. The kickoff itself arrives as pasted
content, which never counts as the human's input: a lane checks a decision
against the transcript where the human typed it, never against the kickoff.
The transcript path is the one `campaign.md` "Controller:" names, so step 3 of
Part B is what keeps relays checkable.

## Do not

- Build or queue anything, open a pull request, or write to a tracker or chat
  as part of a handoff.
- Mention in outward text anything the binding's "Outward text" section lists.
- Print secrets in the kickoff or RESUME HERE.
- Retype commands; copy them from the binding, the transcript or the last
  kickoff file.
