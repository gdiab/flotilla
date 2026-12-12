# Roles

A role is a reusable worker with a fixed job and tool access, briefed by a
phase. Roles hand work to each other only through files and the ledger. Each
file below has the same headings: Purpose, Access, Input, Output, Never,
Summary format. A role file may add sections (Rules, a scope note).

| Role | Job | Access | Model guidance |
|---|---|---|---|
| scout | Map a target; list hazards, risk surface, unknowns; recommend stop or go | read-only | strongest available |
| worker | Make the change described in the phase | write, in its own worktree | the lane session's model; a fresh subagent per dispatch |
| checker | Run the phase's declared checks; report numbers vs the baseline; never fix | run scripts, read, write its own evidence file and verdict | small, fast |
| reviewer | Review the change set; findings with a severity | read, write its own review file and verdict | a different model family from the worker |
| probe | Read a running or deployed system: logs, telemetry, job history, health | read-only, network to declared hosts | small, fast |
| test-designer | Write a service's smoke catalog from its code at one commit; its brief names no planned change | read-only, no network | strongest available |
| scribe | Draft outbound text for a communicate gate; never sends | its draft file only | binding decides style |

## Summary format (every role)

Every role ends its output with this block, verbatim headings:

    ## Summary
    Role: <role>  Item: <ledger id>  Brief: <brief path>  Evidence: <paths>
    Result: <one line>
    Findings: <numbered; each with severity for reviewer, pass/fail for checker>
    Negative findings: <each "X is absent" line names two independent sources that agree, or is listed under Unknowns instead>
    Unknowns: <what could not be established>
    Concerns: <with DONE_WITH_CONCERNS, each concern in one clause, or their count and the heading that holds them; otherwise none>
    Status: DONE | DONE_WITH_CONCERNS | BLOCKED | NEEDS_CONTEXT

The block is at most 10 lines and 2,000 bytes, in the output file and in the
reply. A list that does not fit (findings, negative findings, unknowns,
concerns) gives its count and names the heading above the Summary in the
output file that holds it in full. The orchestrator never reads that section itself: it
cites it as evidence, or a worker dispatch reads it.

`Status` is the one line the orchestrator acts on. DONE_WITH_CONCERNS means
the work is complete but the role doubts it; BLOCKED means it cannot
complete; NEEDS_CONTEXT means the brief was missing something it names.

`Brief:` is the path of the brief this output answers, copied from the
dispatch. The orchestrator accepts an output only when it names the brief
of the dispatch it just made.

## Roles never dispatch roles

A role does all of its own work. It never starts another role, a helper, or
a reviewer of its own output (an external reviewer a binding names is
dispatched by the orchestrator, never by a role). Review is the
orchestrator's job and arrives after the role reports. The brief is a
file; the output is a file; the report back to the orchestrator is the
Summary block and nothing else: no log, no command output, no file
contents.

The two-source rule: a finding that something is absent (no telemetry, no
references, no callers, no failures, no messages) counts only when two
independent sources agree. A wrong query and a true absence look identical
from one source.

## Shared rules (every role)

- Printing config: a role may print a committed config value that is not secret-shaped. A secret-shaped value (a connection string with credentials, a key, a token, a password, a SAS signature) is never printed; to check one, print its length or its host part only. A role file may be stricter (probe prints no connection string at all).
