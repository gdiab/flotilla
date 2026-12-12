# lane-wait test fixtures

Output that the `test/lane-wait-*.test.mjs` files replay. Tests change values
(ids, statuses, labels), never keys or nesting.

**These are scrubbed captures.** Each file was captured from the real tool,
then every identifying value was replaced while keys, nesting, value types and
enum values were kept: organization, project, repository, pipeline, app and
agent names; host names in URLs; user names and paths; session, pane, tab and
terminal ids; GUIDs (replaced with synthetic ones, consistently within a file;
Azure DevOps' well-known all-zero and `...-8888-...` service identities kept);
commit SHAs; build, release, definition, environment, deployment and approval
ids (renumbered: build 101, release 202); timestamps (replaced with synthetic
ones ten seconds apart, in their original order) and durations; process ids, counters and
viewport sizes; the shell prompt in `herdr-wait-output.json` (now `$ `). Free-text values such as a release description were
rewritten. Avatar, descriptor and display-name values are `"redacted"`.

| File | Source |
|---|---|
| `az-build-show.json` | `az pipelines build show --id <build> --organization https://dev.azure.com/<org> --project <project> -o json`. `az pipelines runs show`, which the watcher calls, reads the same Build object. |
| `az-release-show.json` | `az pipelines release show --id <release> ... -o json` for a one-environment release. |
| `herdr-*.json`, `herdr-*.err` | herdr 0.9.1, captured read-only from a pane running Claude Code (`pane get`, `agent get`, `pane process-info`), an idle agent pane (`agent wait`), and a scratch shell pane (`pane get`, `pane rename`, `pane process-info`, `pane wait-output`, and the `agent_not_found` replies). `.err` files are the JSON error line herdr prints on stderr with exit status 1. The process list in `herdr-process-info-agent.json` was cut to four entries of the captured shape. |

Not captured, so not replayed: a build whose status is not `completed` or whose
result is not `succeeded`, and a release environment in any status but
`succeeded`. Tests set those values from the Azure DevOps enums on the captured
objects. The replies of `herdr agent prompt`, `agent send-keys` and
`agent rename`, which the watcher does not read, are stubbed as empty output;
`pane run` printed nothing when captured. The one `agent_prompt_stalled` reply
in the tests has the captured error-line shape with the code named in herdr
0.9.1's help text; no real one was captured.
