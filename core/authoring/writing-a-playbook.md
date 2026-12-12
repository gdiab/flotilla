# Writing a playbook

A playbook is how one kind of work is done. One run makes one kind of
change. If you find yourself describing two kinds of change, write two
playbooks.

## Steps

1. Copy `core/templates/playbook.md` to `<install>/playbooks/<kind>/playbook.md`.
2. Write the phase list. Every playbook has at least: an intake phase ending
   in a `scope` gate, a change phase, a check phase with machine-checkable
   exit checks, and a hand-over phase ending in `merge` or `communicate`.
3. For each phase, copy `core/templates/phase.md` to `phases/<n>-<name>.md`
   and fill every heading. Mark each step `mechanical` or `judgment`.
   Mechanical steps should become scripts; judgment steps name the question.
4. Write the hazard list from the last run's retro. A hazard is a thing that
   bit before. Each names how it is detected.
5. Write exit checks as conditions on named evidence files, for example
   `checks.md: closure FAIL = 0`. If a check cannot be stated as a condition
   on a file, it is a judgment step, not a check.
   An "all pass" check needs a named-skip form: a skip counts only when a
   human ruling cited by ledger id names it and states what goes untested.
   If the skipped item runs on the target environment after merge, the skip
   also cites a compensating check or the human's explicit risk acceptance;
   "check it after merge" alone is not enough. A properly named skip can hide
   exactly the failure the skipped item would have found.
6. List prerequisites: scripts and tools that must exist before a run. Do not
   start a campaign with a prerequisite missing; file it as a work item.

## Tests of a good playbook

- A reader who was not there can run phase 1 from the phase file alone.
- Every exit check names the evidence file it reads.
- Every hazard names how it is detected, and the phase that detects it.
- The lesson loop has somewhere to put a new check (the checks section) and a
  new hazard (the hazard table).
