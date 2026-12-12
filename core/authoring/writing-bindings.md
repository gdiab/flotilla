# Writing bindings

Bindings fill in what the core leaves abstract. They live in the workspace
that runs campaigns, under `<install>/bindings/team/` and
`<install>/bindings/personal/`. Personal wins over team on conflict.

## Rule of placement

- Another engineer on the team needs it: `team/`.
- Only you need it: `personal/`.
- No engineer at this org needs it: it belongs in a playbook or the core.

## The seven bindings

| File | Holds |
|---|---|
| `gates.md` | What each gate kind means here: who approves, what is forbidden outright, how a draft is prepared. The current trust-ladder rung. |
| `roles.md` | Which tool or model fills each role. The reviewer must be a different model family from the worker. |
| `sources.md` | How `query` and `scan` sources resolve: the tracker query tool, the scan brief. |
| `team-record.md` | How milestones reach the team's tracker: cadence, who sends, drafted by the scribe. |
| `redaction.md` | Value patterns to redact in every evidence file and attest: one `{ name, regex }` per line. Never redact by setting name. |
| `environment.md` | Hosts, host discovery rules, query windows, build hosts, and the per-role host allow-list the probe reads. |
| `house-rules.md` | Personal: rules only you hold yourself to. |

Each file starts with the frontmatter in `core/templates/binding.md`. A machine-readable companion file next to a binding (for example a `.json` pattern list) carries no frontmatter; the binding's markdown file names it.

## Tests of a good binding

- Every rule is one line and names its reason.
- Every forbidden action is stated as a stop, not as a preference.
- Nothing in `team/` names a person's private preference.
- The redaction file has at least one test string per pattern, in a
  `## Test strings` section, so a reader can verify the pattern by eye.
