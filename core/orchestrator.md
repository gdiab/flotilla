# Orchestrator

The loop a lane session runs. Harness-neutral: an adapter wraps it as a skill
or command. In a pane-driven run the human is in the loop at step 3 and at
every gate. The session coordinates: it holds the claim, dispatches the
roles, reads their Status lines, files the attests, opens the gates and keeps
`RUN.md`. Every role, the worker included, runs as a fresh subagent with a
brief file (see "The coordinator and its subagents").

## Loop

1. **Load.** Read bindings (team, then personal; personal wins), then the
   campaign file. Build the redaction pattern list from the redaction binding
   and pass it to the ledger.
2. **Recover.** Query `ready(campaign)`, `rework(campaign)` (attested or
   surrendered items nobody holds: a rejected gate, a failed check, a
   surrender), `gatesOwed(campaign)` (items whose checks passed and that
   owe their next declared exit gate; open it, step 7), `expiredClaims(this
   session)`, and `waitingGates()` across campaigns. Never trust memory of
   an earlier session; the ledger is the state.
3. **Pick.** Show the human the inbox: waiting gates, the rework list (with
   each item's status and the reason from its latest surrender attest or
   gate decision, stale attests ignored), and the ready list. Take their pick, or default to the
   first ready item. Claim a rework item only when the human picks it.
4. **Claim.** `claim` with a 30-minute lease. Read `history(item)` and the
   target's `RUN.md`. Load the phase file the item names.
5. **Run the phase.**
   1. Write each role brief the phase names to its file before dispatch
      (see "Briefs and reports are files"). Each phase step runs in this
      session or in a worker dispatch, by "Where a step runs".
   2. Dispatch every role brief the phase names (scout, probe, checker,
      scribe, test-designer, worker) as a subagent with the brief, the role
      file and the output path.
   3. A checker brief in this step produces evidence; it does not judge. The
      exit-check run and the review come in step 6.
   4. A test-designer's brief and output live in the service's catalog
      directory (see "Briefs and reports are files"). Its BLOCKED with
      "brief names the planned change" is not a surrender: rewrite the brief
      to the role's Input list and dispatch it once more.
   5. Work outside the phase's steps (a change to this package, a new QA
      tool) is dispatched to the worker role as a subagent or a separate
      session, with a brief file. Only its Summary block comes back.
   6. Read each result back ("Reading a result back") and act on its Status
      line:
      - DONE: continue.
      - DONE_WITH_CONCERNS: file a progress attest that quotes the Summary's
        `Concerns:` line (its Result line when it has none), with the output
        file as its evidence, and continue.
      - NEEDS_CONTEXT: supply what the role named in a new brief that lists
        only the steps not yet done, and dispatch it once more. A new
        question repeats this; the same question again counts as BLOCKED.
      - BLOCKED: file a surrender attest with the role's reason, release the
        claim, and stop.
   7. Before reading a reference file this session will not edit, check its
      size without printing it (`wc -c`, bytes). Over 15,000 bytes, give a
      scout the path and the question the step needs. Ask the scout for a
      short answer with line references, constraints and open questions,
      never a summary of the whole file. Read the cited lines yourself if
      needed. Files the phase or a binding requires reading in full stay
      full reads.
   8. Renew the lease at each step boundary. Check the context size there
      (see "Fresh sessions").
   9. Before a wait on an external system (a build, a release, a human),
      renew with a lease that covers the expected wait, unless the wait
      ends the session ("Fresh sessions": release instead). A dispatch is a
      wait: renew with a lease that covers its whole expected run. After any
      wait, re-claim before the next attest of any kind (an attest on a
      lapsed claim is stored stale and status ignores it); after one longer
      than 30 minutes, also read `status` first. To re-claim, `renew` a live
      claim and `claim` a lapsed one. If another session now holds the item,
      still file the role's result as a progress or surrender attest with
      this session as holder, quoting its Status and reason and citing the
      output file (stored stale, it changes no status but shows in
      `history`). Do not edit `RUN.md`: the holder owns its RESUME HERE.
      Stop.
6. **Evidence, attest, verdicts.**
   1. Every evidence file the phase lists is written redacted: by the role
      whose brief names it, or by this session when no brief does. Confirm
      each exists, by its size, without printing it; the files of steps 6.3
      and 6.5 come later.
   2. File a completion attest listing the paths.
   3. Then dispatch the checker's exit-check run. It writes its checks file
      and files its verdict.
   4. Every checker or reviewer brief quotes the verdict body shape from the
      role file (`{"role":"checker","result":"pass"|"fail",...}`). The
      ledger refuses any other shape.
   5. If the phase asks for review, dispatch the reviewer. It files its
      verdict. When a binding fills the reviewer role with an external tool
      that cannot write the ledger:
      - this session dispatches the tool with the reviewer's brief, its
        output and log going to scratch files outside the evidence
        directory;
      - it copies both into evidence (the review file the brief names, the
        log under the phase's evidence directory) through the adapter's
        redaction filter, which prints only counts, then deletes the scratch
        files;
      - it reads the review file's Summary block back ("Reading a result
        back") and transcribes the verdict as an agent identity named for
        the tool, with `transcribed_by` (this session) in the body and the
        review file as evidence; body and result follow `roles/reviewer.md`
        Output.
   6. Read `status(item)`. If it is `verified`, go to step 7.
   7. If the phase declares an exit gate, status stays `attested` after the
      checks pass until the gate is approved. When the checker and (if
      asked) the reviewer passed, go to step 7 and open it now.
   8. If status is `attested` because a check or the review failed, and the
      phase allows fix rounds, run one fix round: the worker fixes, then the
      checker and the reviewer re-run. Read status again. Repeat up to the
      phase's limit.
   9. If it is still not verified, file a surrender attest naming the
      failing check or finding, release the claim, and stop. The item shows
      as surrendered in the next session's rework list.
7. **Gate or loop.**
   1. If the phase has an exit gate, open the first declared gate with its
      question; with more than one declared, the first in
      `pendingGates(item)`. Opening it releases the claim.
   2. Append the gate to `RUN.md`'s gate log with the question and no
      decision yet. The row's time is the gate's `openedAt` from the CLI
      output, converted to the campaign's `time-zone` (UTC when it names
      none), never a typed time. Put the question in front of the human and
      stop.
   3. Verification completes when the human approves the last declared
      gate. Until then the item stays `attested` and its dependents stay
      blocked.
   4. Otherwise regenerate the phase table in `RUN.md`. If the target has no
      item left, run step 8 now, from this session. Then end the session
      (see "Fresh sessions"). The next session starts at step 1.
8. **Lesson loop** (end of each target). List every repair the worker made
   beyond the planned change and every surprise in the evidence. For each,
   propose a playbook change: a new exit check, a new hazard, or a script
   replacing a repeated manual repair. A worker dispatch does both: its
   brief names every worker report and each phase's checks and review
   files; it sizes any other evidence file before reading it (step 5.7);
   it writes the complete list and the proposals as a diff to the playbook
   and applies nothing. Present the diff to the human for approval (by path
   when over 15,000 bytes). Apply only what is approved: a second worker
   dispatch, whose brief names the approved parts, applies them and records
   the lesson in the playbook's Lessons section and the campaign's.

## The coordinator and its subagents

A subagent starts fresh, reads files, writes its output to files and replies
with its Summary block only, so what it read never enters this session. This session files every attest except the
checker's and the reviewer's verdicts, which those roles file themselves,
and transcribes an external reviewer's verdict (step 6.5).

**Where a step runs.** A step runs in this session only when it reads
nothing but files on disk of at most 15,000 bytes each and runs no build,
test, script or query of a running system (dispatches, including an external
tool's, ledger calls and the redaction filter excepted): a judgment over Summaries and small
evidence files, a ruling, a gate's question. Every other phase step runs in
a worker dispatch, including every edit to the target and every step that
must read a file over 15,000 bytes in full.

**Worker dispatches.**
- One dispatch runs consecutive worker steps. It ends before a step this
  session must act on (another role's dispatch, a ruling, a gate) and
  before a second long-running step (a build, a test run, a wait on an
  external system).
- A fix round starts its own dispatches.
- The brief carries what `roles/worker.md` Input lists.
- A phase evidence file that several dispatches write (such as `change.md`)
  keeps every earlier dispatch's entries.
- The worker files no attest; it may `create` a discovered item ("Agents
  creating work").
- A subagent cannot ask the human and makes no ruling: it returns such a
  question as NEEDS_CONTEXT. This session asks the human or rules, records
  the ruling (see "Rulings"), then dispatches again (step 5.6).

**Reading a result back.** A subagent's reply is a notification, not the
record.
- Output paths are the fixed names the phase, role file or catalog gives;
  every dispatch has its own brief path ("Briefs and reports are files").
- Read only the output file's Summary block: from the last `## Summary`
  heading to the next heading or the end of the file, at most 2,000 bytes.
- Accept the result only when that block's first line names this
  dispatch's brief (`Brief: <brief path>`). A file naming another brief is
  a stale result. Act on an accepted block's Status line; where the reply
  and the file differ, the file wins.
- If the file is missing, stale, or has no Status line, dispatch the role
  once more: a re-send, with a new brief path and the same output path.
  The re-sent brief is a byte-for-byte copy of the previous brief; add,
  remove or change nothing. If the result is still not accepted, act as on
  BLOCKED, with that reason.
- The read-back, every attest that cites the result, and a transcribed
  verdict's evidence use that dispatch's output path.

**Large output.** This session never prints command output over 15,000
bytes. Build and test logs, pipeline and release data, and any output whose
size it cannot bound go to a file that a subagent reads.

## Fresh sessions

Every model call rereads the session's whole context, so a long session costs
more with each call: a lane that never restarts can grow from tens of thousands
to hundreds of thousands of tokens per call. The ledger and `RUN.md` hold the state, so a new session loses nothing.
End the session:

- when an item reaches `verified`, including through a gate's `resolve`, before
  going back to step 2 (the target's last item runs the lesson loop, step 8,
  first);
- at a step boundary, when the context is over 200,000 tokens. The adapter says
  how to read the size;
- at a wait on an external system (a build, a release, a fixed time) expected
  to outlast the harness's prompt-cache lifetime, when the context is over
  100,000 tokens: once the cache expires, the next call writes the whole
  context again. Register the wait, so that a fresh session starts when it is
  over, whatever its outcome; a condition the adapter cannot watch ends the
  session the ordinary way (step 4). A shorter wait, or one at 100,000 tokens
  or less, is waited out in the session. The adapter says how to read the
  lifetime and how to register a wait.

A wait on a human (a gate, a question) is never registered, and an open gate
does not end the session by itself. To end a session:

1. Let every role subagent and background job finish. Their results reach only
   the session that started them.
2. Update `RUN.md`'s RESUME HERE: the item, the next step, and any wait. For a
   registered wait, also this session's full id, the condition, and the next
   step for each outcome.
   `RUN.md` keeps exactly one RESUME HERE. Move the previous one, and any
   older "superseded" or "earlier resume point" section, to `RUN-history.md`
   in the same directory, newest first. Every session reads `RUN.md` at
   claim; `RUN-history.md` is read only when an item needs an earlier point
   (otherwise superseded resume points can become most of `RUN.md`, reread by
   every restart).
3. `release` the claim. Do not renew it to cover the restart: a live claim makes
   the next session's `claim` fail with `ClaimConflict`. A registered wait
   too.
4. For a registered wait, register it now, as the session's last write, and
   stop; the adapter's watcher ends this session and starts the next one when
   the wait is over. Otherwise tell the human or the controller to start the
   next session with the installation's launcher.

A session is started by hand for a target with a registered wait only when no
watcher is acting on that wait, and it retires the wait before it claims (the
adapter says how), so the watcher never starts a second session for it.

## Controller and other long-lived sessions

A controller (the session that relays gate answers, restarts lanes and keeps
the workspace hand-off) and any owner session outside the lane loop follow the
same limits, because they run longest and so grow largest:

- Check the context size (the adapter's command) before each dispatch to a
  lane or worker and after each completed coordination step.
- At 200,000 tokens or more, take no new work. Hand off with the steps in
  Fresh sessions: let subagents and background jobs finish, write the
  hand-off, release any claim, and ask the human to start the next session.
- Before resuming after longer than the harness's prompt-cache lifetime with
  no model or tool activity in the session, hand off the same way: the prompt
  cache has expired, so the next call pays for the whole context again. The
  adapter says how to read the lifetime.
- Never send new work into another session that is at 200,000 tokens or more
  or has been inactive for longer than the prompt-cache lifetime; start a
  fresh session with a short brief file instead: a job sent into a large,
  idle session pays to rewrite its whole context into the cache on every call,
  often ten times or more what a fresh session costs.
- A lane that ended at a registered wait is restarted by the adapter's
  watcher. Read its log at each coordination step and act on each line as the
  adapter says. Every other restart keeps the controller's path.
- The controller's RESUME HERE in the workspace hand-off is at most 8,000
  characters. At each hand-off, move older notes to the hand-off's archive
  file; read the archive only when an earlier point is needed.

## Rulings

When the orchestrator must decide something the phase, playbook and bindings
do not answer (a conflict between two files, an ambiguity in a brief, a
reviewer finding that contradicts the plan), it decides. It records the
decision as a progress attest on the item:
`{ "ruling": "<what>", "why": "<why>", "cost_if_wrong": "<what rework it costs>" }`.
A ruling never resolves a gate, never widens access, and never overrides a
forbidden action; those are the human's.

A human ruling relayed to the lane by another session (a pasted message, a
hand-off) is recorded only after the lane reads the human's own answer in
that session's transcript. The record cites the session id, the timestamp of
the answer, and the question it answered. Where the relay and the transcript
differ, the transcript wins and the difference is noted. A relayed ruling
still never resolves a gate: only the human, typing in the lane's own
session, does.

## Where a target's files live

Each target of a campaign has a run directory,
`<install>/campaigns/<campaign>/<target>/`, holding its `RUN.md` and its
`evidence/`. Every `evidence/<phase>/<file>` path in a phase file or a brief
is relative to that run directory, so two targets in one campaign never
share an evidence path. The ledger stores evidence paths relative to the
workspace root it was opened with. An orchestrator therefore prefixes the run
directory when it files an attest.

## Briefs and reports are files

A role brief is written to `evidence/<phase>/brief-<role>.md` before
dispatch; a later dispatch of that role in the phase writes
`brief-<role>-<k>.md`, `k` the next free number from 2. Worker dispatches
are numbered instead: `brief-worker-<n>.md` with report `worker-<n>.md`,
`n` the next number not yet used in `evidence/<phase>/`; a re-send of
worker dispatch `n` writes `brief-worker-<n>-<k>.md` and keeps the report
`worker-<n>.md`.
Every brief path is unique, re-sends included, and the role names it on its
Summary's first line. The role's output is the evidence file the brief
names, at its fixed name. The role's reply is its Summary block. Nothing
else passes between them. The orchestrator pastes no history into a brief.

One exception: a test-designer must not learn the planned change, and a
campaign's run directory names it. Its brief is
`<install>/catalogs/<service>/<commit>/brief.md` (a later dispatch:
`brief-<k>.md`) and its output is
`smoke-catalog.md` beside it. The brief holds only what
`roles/test-designer.md` Input lists. Its repository path is the service's
main checkout, not a change worktree, whose name can carry the work's
ticket. The catalog belongs to the service at that commit, so any later
campaign reuses it. A phase that needs it copies it into its own evidence
and cites the catalog path.

## Resolving a gate

A human reads the question and answers in the session. The orchestrator
files `resolve` with the human's identity and the quoted message. Then it
appends the decision and the quoted message to the gate's row in `RUN.md`'s
gate log, with the resolve's time (`at` in the CLI output, converted to the
campaign's time zone).

- If the decision is `approve` and the item declares further exit gates that
  are not yet approved, open the next one now, with its question, and stop
  again. Do not re-attest; the completion already stands.
- Only a reject sends the item to rework (step 2).
- If the answer is anything but a clear yes, the decision is `reject`, and
  the item stays attested. The loop then continues at step 2, where the item
  appears in `rework`.
- Claim the item again before any rework. A sessionful attest without a live
  claim is stored as stale and ignored by status.

A gate opened by mistake (a duplicate, an empty or wrong question) is
withdrawn, not rejected. The human or the session that opened it files
`withdraw` with a reason. The gate's row in the gate log reads `withdrawn`,
the reason, and the withdraw's time. A withdraw is not a decision: if the
item still owes that gate, open a new instance with the right question
(`pendingGates(item)`).

## Agents creating work

Any role may `create` an item with `discovered_from` set. Same campaign and
an existing playbook phase: it goes to the ready queue. Anything else: it is
filed `proposed` and waits for human triage. A `proposed` item never
verifies, and it blocks its dependents until the human's words are recorded
with `accept` (quoted, with their source, like a gate resolve).

Bulk items (one per target per phase) are created from the playbook when a
campaign starts. Each has `exitGates` set from the phase's Exit gate
section, so a crash between the checks passing and the gate opening never
leaves the item verified. Their idempotency keys are deterministic
(campaign, target, phase), so two sessions starting one campaign at the same
time converge on one set of items: the second create returns the existing
item. A dependency discovered later (for example a shared target found at
intake) is attached to an existing item with `addDependency`. Re-running
`create` with the same `idem` never adds one.

A phase missing from the playbook can be added mid-campaign: write the
phase file, then `create` one item per target with the deterministic key
`<campaign>:<target>:<phase>`, blocked by the phase before it. Then
`addDependency` each later item of that target on the new one. Phase names
already in the ledger are not renamed during the campaign; a renumbering
waits for the next one.

## Later: a runner

A runner that walks every campaign, claims ready items, starts role agents
in worktrees, and notifies the human when gates wait needs no change to any
file format in this package. It is not part of v1.
