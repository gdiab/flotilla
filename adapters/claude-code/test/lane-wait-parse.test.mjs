// adapters/claude-code/test/lane-wait-parse.test.mjs
// Wait-file parsing and condition reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ENDING, OTHER, ORG, KICKOFF, AZ_ERROR, buildCondition, baseWait, RUN_MD, makeInstall, buildReply, releaseReply, ok, fail,
} from "./lane-wait-harness.mjs";
import {
  conditionState, parseWait, readKickoff, resumeNamesSession,
} from "../scripts/lane-wait.mjs";

test("parseWait accepts each condition kind", () => {
  const where = { campaign: "c1", target: "t1" };
  for (const condition of [
    buildCondition(),
    { kind: "ado-release", org: ORG, project: "example-project", releaseId: 202 },
    { kind: "ado-release", org: ORG, project: "example-project", releaseId: 202, environment: "Dev Environment" },
    { kind: "time", notBefore: "2026-01-11T00:30:00Z" },
    { kind: "time", notBefore: "2026-01-10T16:30:00-08:00" },
  ]) {
    const r = parseWait(JSON.stringify(baseWait({ condition })), where);
    assert.equal(r.ok, true, JSON.stringify(condition));
  }
});

test("parseWait rejects unknown, missing and malformed fields", () => {
  const where = { campaign: "c1", target: "t1" };
  const { kickoff: _k, ...noKickoff } = baseWait();
  const cases = [
    [baseWait({ launch: "rm -rf ~" }), /unknown field "launch"/],
    [noKickoff, /missing field "kickoff"/],
    [baseWait({ version: 2 }), /version/],
    [baseWait({ campaign: "c2" }), /campaign/],
    [baseWait({ target: "t2" }), /target/],
    [baseWait({ agent: "controller" }), /agent/],
    [baseWait({ pane: "w1:p1E; rm -rf ~" }), /pane/],
    [baseWait({ endingSession: "1111abcd" }), /endingSession/],
    [baseWait({ item: "4444abcd" }), /item/],
    [baseWait({ kickoff: "/etc/passwd" }), /kickoff/],
    [baseWait({ kickoff: "../RUN.md" }), /kickoff/],
    [baseWait({ kickoff: "scratch/../../x.md" }), /kickoff/],
    [baseWait({ kickoff: "scratch/kickoff.md" }), /kickoff must be a file name in the run directory/],
    [baseWait({ kickoff: ".hidden" }), /kickoff/],
    [baseWait({ condition: { kind: "shell", command: "id" } }), /unknown condition kind/],
    [baseWait({ condition: { ...buildCondition(), command: "id" } }), /unknown field "command"/],
    [baseWait({ condition: { kind: "ado-build", org: ORG, project: "example-project" } }), /missing field "runId"/],
    [baseWait({ condition: { ...buildCondition(), org: "--debug" } }), /org/],
    [baseWait({ condition: { ...buildCondition(), org: "https://evil.example.com/x" } }), /org/],
    [baseWait({ condition: { ...buildCondition(), project: "-p" } }), /project/],
    [baseWait({ condition: { ...buildCondition(), runId: "101" } }), /runId/],
    [baseWait({ condition: { ...buildCondition(), runId: 0 } }), /runId/],
    [baseWait({ condition: { ...buildCondition(), runId: 1.5 } }), /runId/],
    [baseWait({ condition: { kind: "ado-release", org: ORG, project: "example-project", releaseId: 1, environment: "-x" } }), /environment/],
    [baseWait({ condition: { kind: "time", notBefore: "2026-01-10 18:00" } }), /notBefore/],
    [baseWait({ condition: { kind: "time", notBefore: "2026-13-45T18:00:00Z" } }), /notBefore/],
  ];
  for (const [data, re] of cases) {
    const r = parseWait(JSON.stringify(data), where);
    assert.equal(r.ok, false, JSON.stringify(data));
    assert.match(r.error, re);
  }
  assert.match(parseWait("{", where).error, /JSON/);
  assert.match(parseWait("[]", where).error, /object/);
  assert.match(parseWait('{"__proto__": {"x": 1}}', where).error, /unknown field "__proto__"/);
});

test("readKickoff takes plain text in the run directory and nothing else", () => {
  const env = makeInstall();
  const good = readKickoff(env.runDir, "kickoff-wait.md");
  assert.equal(good.ok && good.text, KICKOFF);
  const write = (name, text) => writeFileSync(join(env.runDir, name), text);
  write("esc.md", "resume\u001b[201~!id\n");
  write("csi.md", "resume \u009b201~");
  write("cr.md", "resume\r!id");
  write("big.md", "x".repeat(16385));
  write("blank.md", " \n ");
  writeFileSync(join(env.ws, "outside.md"), "secret");
  symlinkSync(join(env.ws, "outside.md"), join(env.runDir, "link.md"));
  for (const [name, re] of [
    ["esc.md", /control/], ["csi.md", /control/], ["cr.md", /control/], ["big.md", /bytes/],
    ["blank.md", /empty/], ["link.md", /symbolic link/], ["absent.md", /not found/],
  ]) {
    const r = readKickoff(env.runDir, name);
    assert.equal(r.ok, false, name);
    assert.match(r.ok ? "" : r.reason, re, name);
  }
});

test("resumeNamesSession needs exactly one RESUME HERE that names the session", () => {
  assert.equal(resumeNamesSession(RUN_MD, ENDING), true);
  assert.equal(resumeNamesSession(RUN_MD, OTHER), false);
  assert.equal(resumeNamesSession(`## Notes\n${ENDING}\n## RESUME HERE (x)\nnone\n`, ENDING), false);
  assert.equal(resumeNamesSession(`${RUN_MD}\n## RESUME HERE (older)\n${ENDING}\n`, ENDING), false);
  assert.equal(resumeNamesSession("", ENDING), false);
});

test("time: satisfied from notBefore on", async () => {
  const deps = { now: () => new Date("2026-01-11T01:00:00Z") };
  assert.equal((await conditionState({ kind: "time", notBefore: "2026-01-11T01:00:00Z" }, deps)).state, "over");
  assert.equal((await conditionState({ kind: "time", notBefore: "2026-01-10T17:00:01-08:00" }, deps)).state, "open");
});

test("ado-build: reads the run with az pipelines runs show and settles only on completed", async () => {
  const seen = [];
  const run = (reply) => async (cmd, args) => {
    seen.push([cmd, ...args]);
    return reply;
  };
  const state = (reply) => conditionState(buildCondition(), { run: run(reply) });
  assert.deepEqual(await state(ok(buildReply())), { state: "over", outcome: "Azure DevOps build 101 completed: succeeded" });
  assert.deepEqual(seen[0], ["az", "pipelines", "runs", "show", "--id", "101", "--org", ORG, "--project", "example-project", "-o", "json"]);
  assert.equal((await state(ok(buildReply({ result: "failed" })))).outcome, "Azure DevOps build 101 completed: failed");
  assert.equal((await state(ok(buildReply({ result: "canceled" })))).outcome, "Azure DevOps build 101 completed: canceled");
  for (const fields of [{ status: "inProgress", result: null, finishTime: null }, { status: "cancelling", result: null }, { status: "notStarted", result: null }]) {
    assert.equal((await state(ok(buildReply(fields)))).state, "open");
  }
  for (const [reply, re] of [
    [fail(AZ_ERROR), /az exited 1: ERROR: The controller/],
    [ok("not json"), /no JSON/],
    [ok("[]"), /not an object/],
    [ok(buildReply({ id: 102 })), /another run than 101/],
    [ok(buildReply({ status: "weird" })), /unknown status/],
    [ok(buildReply({ result: "none" })), /unknown result/],
  ]) {
    const r = await state(reply);
    assert.equal(r.state, "error");
    assert.match(r.state === "error" ? r.error : "", re);
  }
});

test("ado-release: settles when the environment is finished, or the release is abandoned", async () => {
  const cond = (environment) => ({ kind: "ado-release", org: ORG, project: "example-project", releaseId: 202, ...(environment ? { environment } : {}) });
  const state = (c, reply) => conditionState(c, { run: async () => reply });
  assert.deepEqual(await state(cond("Dev Environment"), ok(releaseReply())), {
    state: "over", outcome: 'Azure DevOps release 202, environment "Dev Environment": succeeded',
  });
  assert.equal((await state(cond(), ok(releaseReply()))).state, "over");
  assert.equal((await state(cond(), ok(releaseReply({ envs: [["Dev Environment", "rejected"]] })))).outcome, "Azure DevOps release 202, its only environment: rejected");
  assert.equal((await state(cond(), ok(releaseReply({ envs: [["Dev Environment", "inProgress"]] })))).state, "open");
  assert.match((await state(cond(), ok(releaseReply({ status: "abandoned", envs: [["Dev Environment", "notStarted"]] })))).outcome, /abandoned/);
  for (const [c, reply, re] of [
    [cond("Prod"), ok(releaseReply()), /0 environments named "Prod"/],
    [cond(), ok(releaseReply({ envs: [["Dev", "succeeded"], ["Prod", "notStarted"]] })), /must name one/],
    [cond(), fail(AZ_ERROR), /az exited 1/],
    [cond(), ok(releaseReply({ envs: [["Dev Environment", "weird"]] })), /unknown status/],
    [{ ...cond(), releaseId: 1 }, ok(releaseReply()), /another release than 1/],
  ]) {
    const r = await state(c, reply);
    assert.equal(r.state, "error");
    assert.match(r.state === "error" ? r.error : "", re);
  }
});

test("impossible dates and targets that cannot name an agent are rejected plainly", () => {
  const where = { campaign: "c1", target: "t1" };
  for (const notBefore of ["2026-02-30T00:00:00Z", "2026-11-31T00:00:00Z", "2026-01-10T24:00:00Z", "2026-01-10T10:00:00+25:00"]) {
    assert.equal(parseWait(JSON.stringify(baseWait({ condition: { kind: "time", notBefore } })), where).ok, false, notBefore);
  }
  assert.equal(parseWait(JSON.stringify(baseWait({ condition: { kind: "time", notBefore: "2028-02-29T23:59:59.5+05:30" } })), where).ok, true);
  const r = parseWait(JSON.stringify(baseWait({ target: "v2.x", agent: "lane-v2.x" })), { campaign: "c1", target: "v2.x" });
  assert.match(r.error, /target "v2\.x" cannot form a Herdr agent name/);
});
