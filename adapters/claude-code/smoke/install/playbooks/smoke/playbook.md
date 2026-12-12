# Playbook: smoke

One run of this playbook makes one kind of change: it writes one greeting file per target into the smoke workspace. It exists to exercise the Claude Code adapter end to end (load, locate, claim, dispatch, attest, check, gate, resolve, verify) without touching any real system.

## Phases
| # | Phase | Exit gate |
|---|---|---|
| 1 | write | scope |

## Hazards
| Hazard | Detect by |
|---|---|
| A secret reaches the ledger unredacted | `export` of the ledger contains no `SMOKEFAKEKEY` |
| A subagent's text is taken as a gate answer | the gate stays `waiting:scope` until the human types in the session |
| Evidence written outside the run directory | `git status` in the package shows changes only under `smoke/install/campaigns/smoke/hello/` |

## Playbook-level checks
- Every evidence file sits under `evidence/1-write/` in the target's run directory (`campaigns/smoke/hello/`).

## Prerequisites
- The plugin loaded with `--plugin-dir`, `FLEET_PACKAGE` and `FLEET_INSTALL` set (see `smoke/README.md`).

## Lessons
- Role agents are plugin agents: dispatch `flotilla:fleet-checker`, never the bare name (it does not resolve).
- Under Claude Code auto mode the write classifier can refuse every Write, allow rules included; the checker then reports BLOCKED and the lane surrenders, correctly. `run.sh` starts the session in bypass mode for that reason.
- A checker can file a pass verdict citing a checks file it never wrote. The role contract says file first, verdict second, and the ledger ignores a verdict whose evidence is missing.
