---
name: ticket-queue
goal: every ticket matching the query is resolved or handed back with a reason
playbook-map: { bug: bugfix, chore: chore }
source: { kind: query, name: tracker-query, query: "status = Ready AND assignee = fleet" }
cadence: on-arrival
done: never
dependencies: []
milestones-mirror: team-record
---

# ticket-queue

Each ticket is a target. The playbook is chosen by issue type. Comments back
to the tracker go through a *communicate* gate; the scribe drafts, a human
sends. Nothing in the core knows what a ticket is: the `sources` binding
turns the query into a target list, and the `team-record` binding turns a
milestone into a comment.

## Fleet
## Lessons
## Open questions
- What does "handed back" mean for this team: reassign, label, or comment?
