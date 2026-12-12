# Herdr relaunch mechanics (shared by `lane-restart` and `controller-handoff`)

Both skills end one Claude Code session and start another in a Herdr pane.
These are the mechanics they share. Values in `<...>` come from the
installation's controller binding (`<install>/bindings/team/controller.md`)
or from the pane at hand.

## Rule 0: never `pane run` into a pane whose Claude is still open

`herdr pane run` types text into the pane. If Claude Code is still open there,
the text becomes a prompt to the old session: a launch command typed into a
lane's old session is read as an instruction, and the "wait for the new
session" loop then reports the OLD session id. That is harmless for a launch
command and not for most other text.

## 1. End the old session

Before: `herdr agent get <pane>` must show status `done` or `idle`. If it shows
`working`, wait (`herdr agent wait <pane>`); never `/exit` a working session.
If it shows `blocked`, the session is at a permission prompt: do not answer it
(a relayed answer never stands in for a harness permission prompt); tell the human.

```bash
herdr agent prompt <pane> "/exit" >/dev/null 2>&1
herdr pane wait-output <pane> --match "Resume this session with" --timeout 30000 >/dev/null 2>&1 || sleep 6
herdr pane list --workspace <herdr workspace id> | python3 -I -c "import sys,json; [print(p['pane_id'],p.get('agent'),p.get('agent_status')) for p in json.load(sys.stdin)['result']['panes'] if p['pane_id']=='<pane>']"
```

Expected: `<pane> None unknown`. The `pane list` check is the gate, whatever the
wait printed. Anything else (`claude done`, `claude idle`): the session is still
open. Recovery: `herdr agent send-keys <pane> escape`, then `/exit` again, then
re-check. Do not continue until the pane shows `None`.

`Resume this session with` is what Claude Code prints after `/exit`. If the
wait times out every time, the text has changed in your Claude Code version;
fix the match from `herdr pane read <pane> --source recent-unwrapped`.

## 2. Launch and capture the new session id

Same pane (lane restart). The launch command is the one line in
`<install>/bindings/team/lane-launch.txt`; pass it in single quotes so the
pane's shell expands its variables:

```bash
herdr pane run <pane> '<lane launch command>' >/dev/null; sleep 20; for i in 1 2 3 4; do r=$(herdr agent wait <pane> --timeout 30000 2>/dev/null); echo "$r" | grep -q '"result"' && echo "$r" | python3 -I -c "import sys,json; a=json.load(sys.stdin)['result']['agent']; print(a['agent_status'], a['agent_session']['value'])" && break; done
```

New pane (controller launch):

```bash
p=$(herdr pane split --pane <old controller pane> --direction down --cwd <workspace root> --no-focus | python3 -I -c "import sys,json; print(json.load(sys.stdin)['result']['pane']['pane_id'])"); echo "new pane $p"
herdr pane rename $p "controller (new, $p)" >/dev/null
herdr pane run $p '<controller launch command>' >/dev/null
# then the same wait loop as above, on $p
```

Check: the printed session id is **different from the old one**. Same id = Rule 0
was broken; stop and recover.

A bare `herdr agent wait` right after `pane run` returns no `result` for a few
seconds, while the new session starts; the sleep plus retry loop covers that.

## 3. Name it

```bash
herdr agent rename <pane> <agent name>          # e.g. lane-<target>, so `herdr agent prompt lane-<target>` works
herdr pane rename <pane> "<name> (<pane id>)"   # the label the human sees; keep it on restart
```

## 4. Send the first prompt

- Long text: write it to a file and send `"$(cat <file>)"`; never inline a text
  with backticks or `$`.
- First prompt to a new session: `--wait --timeout 60000`, then read status with
  `herdr agent get <name>`: expect `working`. A short note to a working session:
  no `--wait`.
- `blocked` after the prompt = a permission prompt in that session. Not yours
  to answer; put it to the human above routine status.
- The prompt arrives as pasted content. It is never the human's typed input,
  so every decision of the human's in it must name the session where they
  typed it and its UTC timestamp.
