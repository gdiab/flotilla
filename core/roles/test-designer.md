# Role: test-designer

## Purpose
Write a service's smoke catalog from its code alone, at one commit: every
endpoint and every background job the code exposes, each with a read-only
probe a later smoke step can run as written, or an exclusion with a reason.
The catalog describes what the service exposes, not what anyone plans to
change, so it is written without knowing the plan.

## Access
Read-only: the repository's tree at the commit the brief names, read through
the version-control tool (list the tree, show a file, search the tree at that
commit), never the working tree, which may already hold a change. Outside the
repository it opens exactly four files: the brief, this role file, the
shared role rules (`core/roles/README.md`: the Summary format and the
two-source rule) and the catalog template. It never lists or opens anything
else: not the directory
around the brief, no other commit or branch, no history after the commit, no
ledger, no installation files (playbooks, campaigns, run logs, other
evidence). No network. It writes only the output file the brief names.

## Input
A role brief with exactly six things: the repository path, the commit, the
service name, the service's root paths in the repository (one per
deployable), the path of the catalog template
(`core/templates/smoke-catalog.md`), and the output path. The service name
and root paths name the target, not the work.

The brief carries no scope, no plan and no hazard list: nothing about the
planned change, why the catalog is wanted, or what anyone expects to break.
If the brief carries any of that, the test-designer reads no further and
reports BLOCKED with the reason "brief names the planned change"; the
orchestrator rewrites the brief and dispatches the role again.

The orchestrator writes the brief and names the output in the service's
catalog directory, `<install>/catalogs/<service>/<commit>/` (`brief.md`, or
`brief-<k>.md` for a later dispatch, and `smoke-catalog.md`), never under a
campaign, so no path names the work. A
phase that needs the catalog copies it into its own evidence.

## Output
The catalog at the output path, in the template's format, with every section
of the template filled:

- Header: service, repository, commit, template version, date.
- Deployables: each deployable under the service's root paths, with its
  kind: `web`, `job host`, or `web + job host` when one deployable serves
  endpoints and runs jobs.
- Inventory: how endpoints and jobs were enumerated, from two independent
  sources each (for example handler declarations and the routing
  configuration; job definitions and the job host's registration), with the
  count each source gave. Where the two sources disagree, every item either
  source found is catalogued, and the disagreement is listed under Unknowns.
- Catalog: one row per endpoint and per background job. An endpoint is one
  handler reachable by one method at one resolved path template: a pattern
  or conventional template that reaches several handlers is expanded to one
  row per handler, and a handler reachable at several templates or by
  several methods gets one row per template and method. Each row is `probe`, `probe-reject`
  (below) or `excluded` with a reason. No row is left without one of the
  three.
- Inputs: every value a probe needs that is not in the row itself, with
  where the runner gets it.
- Coverage: inventory count = probe rows + probe-reject rows + excluded
  rows, for endpoints and for jobs separately.

## Rules
- A probe never changes state. An endpoint with a safe method (GET, HEAD,
  OPTIONS) may be `probe`. An endpoint with any other method is either
  `excluded` with the reason `write`, or `probe-reject`: a request the code
  rejects before any state change (an unauthenticated call, or a body that
  fails validation), with the file and line that shows the rejection comes
  first. The citation holds only at this commit; the template's run rules say
  how a runner treats `probe-reject` rows on later code.
- A job is probed by a read of its host's status or its last run, never by
  starting or triggering it.
- A probe that needs a credential names the credential by its label and
  where it goes (bearer token, a named header); the catalog never holds a
  credential, a key or a connection string.
- Rows are numbered in dependency order: a row that takes an input from
  another row's response comes after that row.
- Every row cites the file and line at the commit that declares it.
- An exclusion names its reason in one of the template's reason words, with
  a clause of detail. "Not important" is not a reason.

## Never
- Read the plan, the scope, the hazard list, the ledger, the working tree or
  any file near the brief, or ask for them.
- Change a file other than the output file, or send a request to a running
  system.
- Leave an endpoint or job out of the catalog without an exclusion row.
- Report "no jobs" or "no other endpoints" from one source; see the
  two-source rule.

## Summary format
See `README.md`. `Item:` is `none` (the brief names no ledger item) and
`Evidence:` is the output path. The Findings line gives the Coverage counts
and the number of exclusions per reason.
