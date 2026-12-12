# Phase <n>: <name>

## Entry
<!-- which ledger items must be verified first -->

## Inputs
<!-- what the phase reads: files, evidence from earlier phases, baseline -->

## Role briefs
<!-- for each role used: the task, its inputs, where its output goes -->
### <role>
- Task:
- Inputs:
- Output: `evidence/<n>-<name>/<file>`

## Steps
<!-- ordered; each marked mechanical or judgment -->
1. (mechanical)
2. (judgment)

## Evidence
<!-- files the phase must produce, with names; paths are relative to the target's run directory -->
- `evidence/<n>-<name>/<file>`

## Exit checks
<!-- machine-checkable conditions on the evidence -->
- `<file>`: <condition>

## Exit gate
<!-- scope | repo-write | publish | communicate | shared-env | merge | none -->
none

## Creates
<!-- work items this phase may file for other targets or roles -->
