# Waits: end the session, let the watcher restart it

How a lane registers a wait under `core/orchestrator.md` "Fresh sessions" in
this adapter. The watcher is `scripts/lane-wait.mjs`; the controller starts it
(`controller-skills/lane-restart/SKILL.md` "Waits"). Gates and other waits on a
human are never registered: they keep the controller's restart path.

## When

Both numbers, at the moment the wait starts:

1. **Context size**: `node <package>/adapters/claude-code/scripts/context-tokens.mjs <session id>`.
2. **Prompt-cache lifetime**: the first `promptCacheTtl` set in, in this order:
   `$FLEET_SETTINGS`, `<workspace>/.claude/settings.local.json`,
   `<workspace>/.claude/settings.json`, `$CLAUDE_CONFIG_DIR/settings.json`.
   Unset everywhere means 5 minutes. Read it with
   `grep -H promptCacheTtl <file>` on each file.

The thresholds are in `core/orchestrator.md` "Fresh sessions"; these are the
two numbers it compares.

Conditions the watcher can read:

| `kind` | Fields | Over when |
|---|---|---|
| `ado-build` | `org` (`https://dev.azure.com/<org>`), `project`, `runId` (the run/build id) | the run is `completed`, whatever its result |
| `ado-release` | `org`, `project`, `releaseId`, optional `environment` (exact name; required when the release has more than one) | that environment is `succeeded`, `partiallySucceeded`, `rejected` or `canceled`, or the release is abandoned |
| `time` | `notBefore`: ISO 8601 with `Z` or an offset | the time is reached |

Another external condition (a deploy seen only in a log, say) is not a
registered wait: when such a wait is long, end the session the ordinary way
("Fresh sessions" step 4) and tell the controller what the next session waits
for. A wait on a person (a gate, a PR vote, a reply) follows "Fresh sessions"
for human waits: never registered.

## Steps

In this order; `WAIT.json` is the last write, because the watcher may act as
soon as it exists.

1. Let every subagent and background job finish.
2. Write the kickoff for the next session to a file directly in the run
   directory (not in a subdirectory), for example `kickoff-wait.md`: the whole
   template in `controller-skills/lane-restart/SKILL.md` §5 (the watcher adds
   the wait's outcome at the end). "Which <ended after ...>" reads "which ended at a
   registered wait for <condition>". Add what to do for each outcome (for a
   build: succeeded, failed, canceled). The kickoff is delivered when the wait
   ends, maybe hours later, so three blanks of the template are filled
   differently, because they can change meanwhile:
   - the shared-resource blank (a build machine, say, when the binding names
     one): "<resource> may have been stopped while this lane waited: if a
     command finds it off, stop and tell the controller, no retry.";
   - the open-gate blank: "Read RUN.md's gate log for open gates.";
   - the controller sentence: "The controller's current session id is in
     <the workspace hand-off file> RESUME HERE; verify relayed human quotes
     in that session's transcript."

   Everything else in the template stays as written, including any lock
   rule, the claim of `<target>:<phase> (<item id>)` (this session releases
   its claim, so the next one claims again), and the binding's list of
   actions a lane does not take. Plain text, at most 16,384 bytes, no control characters other
   than newline and tab.
3. Update `RUN.md` RESUME HERE (orchestrator "Fresh sessions" step 2). It must
   name this session's full id: the watcher refuses a wait whose RESUME HERE
   does not, as stale.
4. `release` the claim.
5. Write `WAIT.json` in the run directory (`<install>/campaigns/<campaign>/<target>/`),
   all fields required, no others:

   ```json
   {
     "version": 1,
     "campaign": "upgrade-batch1",
     "target": "billing-api",
     "item": "<full ledger item id>",
     "pane": "<this lane's Herdr pane id, e.g. w1:p2A>",
     "agent": "lane-billing-api",
     "endingSession": "<this session's full id>",
     "kickoff": "kickoff-wait.md",
     "condition": { "kind": "ado-build", "org": "https://dev.azure.com/example-org", "project": "example-project", "runId": 101 }
   }
   ```

   `agent` is `lane-<target>`, so a target can register a wait only if its
   name is lower-case letters, digits, `-` or `_` (at most 27 characters), and
   the campaign's directory name is lower-case letters, digits, `.`, `-` or `_`; the
   pane's label must be `lane-<target> (<pane id>)`. `$HERDR_PANE_ID` holds the
   pane id. Write the file whole (for example to `WAIT.json.tmp`, then `mv` it
   to `WAIT.json`); do not touch RUN.md or the kickoff after it.
6. Stop with a one-line note ("Ended at a registered wait for build 101;
   the watcher restarts this lane."). Do not `/exit` and do not start other
   work: the watcher acts only on this session while it is idle, and exits it
   itself.

## What the watcher does

The watcher runs on macOS only: its one-watcher lock is a macOS `O_EXLOCK`
lock, and it refuses to start elsewhere. That is the intended scope for now;
a Linux host needs another lock first.
The lock is on the `campaigns` directory; if that directory is moved or
replaced while the watcher runs (by a checkout, say), the watcher stops with
exit status 1 rather than run beside a second one.

Each pass (`loop --interval 120` in the `lane-watch` pane) reads every
`WAIT.json`. It rejects, and logs, a file with an unknown or missing field, a
file that is a link or not a regular file, and a kickoff outside the run
directory. It treats the wait as stale, and logs it, when RUN.md or the
kickoff changed after `WAIT.json` was written, RUN.md's RESUME HERE does not
name `endingSession`, or a `WAIT.done-*` record with the same content exists
(the wait came back, from git for example). While the condition is not met, the watcher
logs `waiting` (once per wait file in a loop; on every pass of a hand-run `check`) and
does nothing else. Once it is met, the watcher:

1. checks the pane: labelled `lane-<target> (<pane>)`, holding either a shell
   prompt in the workspace or the ending session itself, idle or done. A
   working or blocked session, or any other session, is not touched: the
   watcher logs a refusal and tries again next pass;
2. claims the wait by renaming `WAIT.json` to `WAIT.claimed-<UTC>-<random>.json`;
3. relaunches per `controller-skills/herdr-relaunch.md`: `/exit` and confirm
   the shell, launch with the installation's lane launch command
   (`<install>/bindings/team/lane-launch.txt`, one line), check the new session
   id differs;
4. renames the claimed file to `WAIT.done-<UTC>.json` (never deleted) and logs
   `launched`, or, if the launch failed, puts it back as `WAIT.json` (not
   retried by that watcher until the file changes);
5. renames the new session, sends the kickoff, and logs `kickoff` with what it
   saw: `working` when the lane took it and is still on it, `finished` when the
   lane took it and already ended its turn (a short kickoff). Both rest on
   herdr's `--wait`, which does not track turns: if someone else sends the new
   session a prompt in the moment between the watcher's status read and its
   kickoff, the turn herdr saw may be theirs. Do not prompt a lane's pane
   while the watcher is relaunching it.

Lines go to `<install>/campaigns/<campaign>/lane-wait.log`. The kickoff the new
session receives is `<your kickoff text>`, then
`Wait over (lane-wait watcher, <UTC>): <outcome>. Wait record:
WAIT.done-<UTC>.json ...`.

## Retiring a wait

Retiring is a rename, and a rename can succeed only once: whoever renames
`WAIT.json` first (the watcher's claim, or a retirement to
`WAIT.cancelled-<UTC>.json`) owns the wait. So before a session is started by
hand (not by the watcher) for a target with a registered wait:

1. Rename `WAIT.json` to `WAIT.cancelled-<UTC>.json` (plain `mv`, no `-f`).
2. If that fails because `WAIT.json` is gone, a watcher holds the wait. Start
   nothing while a `WAIT.claimed-*` file is in the run directory: the watcher
   is still acting. When it is gone, look at what replaced it. A new
   `WAIT.done-*` means the watcher relaunched the lane: start nothing. A
   `WAIT.json` that is back means it did not: go to step 1. A claim file that
   stays is a watcher that stopped; its `stale-claim` line says what to do.
3. Note the retirement in RUN.md.

A session started by hand that still finds `WAIT.json` retires it the same way
before it claims. A lane that changes its plan before stopping does the
same. Never edit a `WAIT.claimed-*` file: a watcher is acting on it, or
stopped mid-relaunch and logged it for the controller.
