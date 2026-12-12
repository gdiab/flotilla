---
catalog: smoke
template-version: 1
service: <service name>
repo: <repository path or url>
commit: <full commit id the catalog was written at>
written: <YYYY-MM-DD>
---

# <service>: smoke catalog at <short commit>

<!--
Written by the test-designer role from the code at `commit` alone, in
`<install>/catalogs/<service>/<commit>/smoke-catalog.md`. A catalog is valid
for its commit. For a later commit, dispatch the role again and compare the
two catalogs by row identity, Deployable + Kind + Handler + Method +
Template; IDs
(R1, J1, ...) label rows inside one catalog only.
-->

## Deployables

<!-- Each deployable under the service's root paths. Kind is `web`, `job host`,
or `web + job host` for one deployable that serves endpoints and runs jobs.
The runner maps each kind a deployable has to a host (web) and a job-status
surface (job host) from its environment; the catalog never holds a host
name. A job-status surface is any read-only
source, declared by the runner's environment, that answers two questions for
a job by the name in its row: when its host last started, and the start
time and outcome (succeeded or failed) of its last run. -->
| Deployable | Kind | Root path |
|---|---|---|
| <name> | web | `<path>` |
| <name> | job host | `<path>` |
| <name> | web + job host | `<path>` |

## Inventory

<!-- Two independent sources for endpoints, two for jobs, with the count each
gave. An endpoint is one handler reachable by one method at one resolved
template: a conventional template is counted once per handler it reaches, and
a handler once per template and method that reach it. -->
| Kind | Source | How it was read | Count |
|---|---|---|---|
| endpoint | A: <e.g. handler declarations> | <command or search, at the commit> | <n> |
| endpoint | B: <e.g. routing configuration or handler listing> | <command or search> | <n> |
| job | A: <e.g. job definitions> | <command or search> | <n> |
| job | B: <e.g. job host registration or deploy manifest> | <command or search> | <n> |

## Catalog

<!--
One row per endpoint and one per background job, IDs in dependency order: a
row that takes an input from another row's response comes after it.
- Deployable: a name from the Deployables table.
- Kind: `endpoint` | `job`.
- Method: the HTTP method for an endpoint; for a job, its trigger:
  `schedule <expr>`, `continuous`, `queue <name>`, `manual`.
- Handler: the code that answers, as `<type>.<member>` or the language's
  equivalent; for a job, its entry point. With Deployable, Kind, Method and
  Template it is the row's identity.
- Template: the endpoint's resolved path template (a conventional template
  expanded for this handler), or the job's name as its host knows it.
- Source: `<path>:<line>` at the commit.
- Run: `probe` | `probe-reject` | `excluded`.
- Request: for an endpoint, `<METHOD> <path>` with every parameter filled,
  with a literal or `{input:<name>}`; then each non-credential header as
  `; header <Name>: <value or {input:<name>}>`; then a body, if any, as
  `; body <JSON>`, sent with `Content-Type: application/json` unless a header
  part sets another. For a job, `status <job name>`: the job-status surface
  of its deployable answers it (see Deployables). Empty when excluded.
- Auth: `none`, or `<placement> <credential label>`, where placement is
  `bearer` or `header <Name>`. Never a credential value. Empty when excluded.
- Expect: the result that passes: a status code, plus at most one shape rule
  (`json array`, `json object with keys a,b`, `integer`, `non-empty body`);
  for a job, `host started after {input:<name>}` (the host's last start is
  later than that input, a time the Inputs table defines, for example the
  deploy time the runner's environment declares) or `last run succeeded`
  (the last run's outcome is succeeded). Empty when excluded.
- Proves / Reason: for a probe, what a pass shows; a `probe-reject` row also
  cites the `<path>:<line>` showing the rejection happens before any state
  change. For an exclusion, one reason word and a clause: `write` (no
  side-effect-free probe), `unreachable` (no host or caller can reach it),
  `external` (depends on a system outside the service), `destructive-read`
  (a read with a side effect), `input` (needs a value no read-only step can
  obtain).
-->
| ID | Deployable | Kind | Handler | Method | Template | Source | Run | Request | Auth | Expect | Proves / Reason |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R1 | <web> | endpoint | `<type>.<member>` | GET | `<template>` | `<path>:<line>` | probe | `GET <path>; header Accept: application/json` | bearer <label> | 200, json object with keys a,b | <what a pass shows> |
| R2 | <web> | endpoint | `<type>.<member>` | POST | `<template>` | `<path>:<line>` | probe-reject | `POST <path>; body {}` | none | 401 | auth runs before the handler, `<path>:<line>` |
| R3 | <web> | endpoint | `<type>.<member>` | DELETE | `<template>` | `<path>:<line>` | excluded | | | | write: <detail> |
| J1 | <job host> | job | `<entry point>` | schedule <expr> | `<job name>` | `<path>:<line>` | probe | `status <job name>` | none | last run succeeded | <what a pass shows> |

## Inputs

<!-- Every `{input:<name>}` used above. Where the runner gets it: a literal, a
field of an earlier row's JSON response (`R1 $.id`, `R1 $[0].id`, a JSON path
on an R row with a lower number), or a value the runner's environment
declares. A credential is never an input; it is an Auth
label. -->
| Name | What it is | Where the runner gets it |
|---|---|---|

## Coverage

<!-- Must add up; an inventory item missing from every count is a defect. -->
| Kind | Inventory (union of sources) | probe | probe-reject | excluded |
|---|---|---|---|---|
| endpoint | <n> | <n> | <n> | <n> |
| job | <n> | <n> | <n> | <n> |

## Unknowns

<!-- Source disagreements, templates whose parameters could not be filled,
anything the code alone could not settle. -->

## How a smoke step runs this catalog

The runner needs only this file, a host or job-status surface per
deployable, the credentials the Auth labels name, and the environment values
the Inputs table names. For each row that is
not `excluded`, R rows in number order and then J rows, one request at a
time, following no redirects (a 3xx is the answer): send Request (endpoints)
or read the status (jobs), compare with Expect, and record `PASS`, `FAIL` or
`SKIP <reason>` against the row's ID. A row whose input comes from a row that
did not `PASS`, or whose selector finds no value, a null, or more than one
value in that response, is `SKIP input-unavailable`. Every such row gets a result; a
`SKIP` follows the phase's named-skip rule, except after a stop (below). `excluded` rows are listed with their
reasons and not run.

A `probe-reject` row was shown safe only at the catalog's commit; on changed
code the rejection it relies on may be gone, and the request would then
write. The runner sends it only where a human approved that run, recorded
the way the phase records approvals, or where the environment declares the
host isolated from shared data; otherwise the row is `SKIP` with the reason
`probe-reject not approved`. Any answer to a `probe-reject` row other than
its Expect is a `FAIL` and stops the run: the rejection is gone or changed,
so the runner sends nothing more and reports it. Every row not yet run is
recorded `NOT RUN (stopped at <ID>)`, and the run's result is fail.

The runner never edits the catalog; a wrong row is a finding for the next
test-designer run.
