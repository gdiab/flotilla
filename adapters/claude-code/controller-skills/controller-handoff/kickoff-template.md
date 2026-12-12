# Controller kickoff template

Fill every `<…>`; delete a section only if it is truly empty and say so
("Timers: none"). Values marked *binding* come from
`<install>/bindings/team/controller.md`.

```
You are the fresh workspace controller. The previous controller is session <old full id> (pane `controller (<old pane>)`, transcript <session transcripts (binding)>/<old full id>.jsonl); <the human> retires it once you are running. You are session <new full id> in pane <new pane>. First rename your pane to `controller (<new pane>)` (`herdr pane rename <new pane> "controller (<new pane>)"`).

Read first: <hand-off file (binding)> "RESUME HERE (<exact heading text>)" (the workspace's agent instructions apply), then fleet/campaigns/<campaign>/campaign.md and each <target>/RUN.md RESUME HERE. Use the controller-handoff skill, Part B, and lane-restart for any lane that ends.

Take over in this order:
1. Identity: campaign.md "Controller:" paragraph and the hand-off file's "Controller:" line, then a short note to each lane (<lane names>; no --wait while they work): new session id and pane; relayed quotes of <the human> from now on are verified in YOUR transcript; quotes typed before <cutover, local time and UTC> stay in <old id>'s transcript.
2. Timers (the previous controller's timers die with it). Re-create each, prompt verbatim:
   - <fire time> (<cron expr>): "<prompt copied from CronList>"
   Already done and not to repeat: <timed reads that already ran, with result>.
3. Run the lanes: relay gates and rulings exactly per `core/orchestrator.md` "Rulings" (relayed rulings) and any relay rule in the gates binding (the human's words verbatim + your session id + UTC timestamp from your own transcript). Put any gate that needs <the human> above routine status. Check every RUN.md gate log each time you report status.
4. Lane restarts: lane-restart skill. The lane launch command is <install>/bindings/team/lane-launch.txt. NEVER `pane run` into a pane whose Claude is still open.
5. Shared resources: <resource: up since … under <the human>'s … OK | off>. <Who needs it next; when to shut it down; how lanes serialize (lock path)>. Or "none".
6. Delegated authority: <what you may do without asking, e.g. pushes, with <the human>'s words and timestamp>; branches on origin: <branch @ sha>. Never rewrite them; new commits go on top. <Checks before each push.>
7. Keep the hand-off file's RESUME HERE current in place, under 8,000 characters.

What <the human> has already decided (do not re-ask), each with where and when they typed it:
- <YYYY-MM-DD HH:MM local = <UTC>Z> (session <id>, or "typed in lane-<target>"): "<their words or exact ruling>". <Status: done at …>.

Not decided (ask <the human> before acting):
- <item>: <what it blocks>.

Sessions that are not yours to touch: <pane label: who owns it, reports to whom>.

Also pending with <the human> (raised; they may come back to it): <items>.

<Outward-text rule from the binding.> Never print secrets.

When you have done steps 1 and 2, tell <the human> in two or three lines that you are running, and what waits on them.
```

## Checklist before sending

- [ ] Both full session ids and both panes are in the first paragraph.
- [ ] RESUME HERE heading is quoted exactly as it stands now.
- [ ] Every decided item has a session id and a timestamp a lane can verify;
      none is "today" or local-time-only.
- [ ] Every CronList entry is listed under step 2.
- [ ] Launch commands copied from the binding, not memory.
- [ ] Panes to leave alone are named.
- [ ] No secrets; no outward text mentions what the binding's "Outward text" lists.
- [ ] Saved in the binding's controller kickoff archive before sending.
