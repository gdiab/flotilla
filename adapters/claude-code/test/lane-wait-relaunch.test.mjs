// adapters/claude-code/test/lane-wait-relaunch.test.mjs
// Rule 0, relaunching, claims, stale waits and the log.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, renameSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  script, fixture, fixtureJson, ENDING, NEW, OTHER, PANE, LABEL, LAUNCH, KICKOFF, buildCondition, baseWait, makeInstall, buildReply, ok, fail, world, mutations, logLines, waitFiles, pass, stamped,
} from "./lane-wait-harness.mjs";
import {
  createWatcher,
} from "../scripts/lane-wait.mjs";

test("Rule 0: a working or blocked ending session is not touched", async () => {
  for (const status of ["working", "blocked", "unknown"]) {
    const env = makeInstall();
    const w = world(env.ws, { start: { kind: "agent", session: ENDING, status } });
    await pass(env, w);
    assert.deepEqual(mutations(w), [], status);
    assert.deepEqual(waitFiles(env.runDir), ["WAIT.json"]);
    assert.match(logLines(env.install).join("\n"), new RegExp(`refused .*is "${status}"; not touched`));
  }
});

test("refusals: stale session, wrong label, busy pane, missing pane, wrong cwd, RUN.md", async () => {
  const cases = [
    [{ start: { kind: "agent", session: OTHER, status: "idle" } }, {}, /stale wait: pane w1:p1E hosts session 33333333/],
    [{ label: "controller (w1:p1E)" }, {}, /labelled "controller \(w1:p1E\)"/],
    [{ start: { kind: "busy" } }, {}, /runs 2\.1\.345|runs caffeinate|not a shell prompt/],
    [{ start: { kind: "missing" } }, {}, /pane w1:p1E not found/],
    [{ start: { kind: "shell" }, cwd: "/" }, {}, /shell is in "\/"/],
    [{}, { runMd: "# t1\n\n## RESUME HERE (x)\nanother session\n" }, /stale RUN\.md has no single RESUME HERE/],
  ];
  for (const [worldOpts, installOpts, re] of cases) {
    const env = makeInstall(installOpts);
    const w = world(env.ws, worldOpts);
    await pass(env, w);
    assert.deepEqual(mutations(w), [], String(re));
    assert.deepEqual(waitFiles(env.runDir), ["WAIT.json"], String(re));
    assert.match(logLines(env.install)[0], re);
  }
});

test("an idle ending session is exited, the lane relaunched and the kickoff sent", async () => {
  const env = makeInstall();
  const original = readFileSync(join(env.runDir, "WAIT.json"), "utf8");
  const w = world(env.ws);
  await pass(env, w);
  const herdr = w.calls.filter((c) => c[0] === "herdr").map((c) => c.slice(1, 3).join(" "));
  assert.deepEqual(herdr, [
    "pane get", // Rule 0 before the claim
    "pane get", // Rule 0 after the claim: still the ending session, idle
    "agent prompt",
    "pane wait-output",
    "pane get",
    "pane process-info", // shell in the foreground
    "pane get",
    "pane process-info",
    "pane run",
    "agent wait",
    "agent rename",
    "pane rename",
    "agent get",
    "agent prompt",
    "agent get",
  ]);
  assert.deepEqual(w.herdrCalls(["agent", "prompt"])[0], ["herdr", "agent", "prompt", PANE, "/exit"]);
  assert.deepEqual(w.herdrCalls(["pane", "run"]), [["herdr", "pane", "run", PANE, LAUNCH]]);
  assert.deepEqual(w.herdrCalls(["agent", "rename"]), [["herdr", "agent", "rename", PANE, "lane-t1"]]);
  assert.deepEqual(w.herdrCalls(["pane", "rename"]), [["herdr", "pane", "rename", PANE, LABEL]]);
  assert.equal(w.prompts.length, 1);
  assert.ok(w.prompts[0].startsWith(`${KICKOFF}\n\nWait over (lane-wait watcher, 2026-01-11T01:00:00.000Z): Azure DevOps build 101 completed: succeeded.`));
  const files = waitFiles(env.runDir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^WAIT\.done-20260111T010000Z\.json$/);
  assert.equal(readFileSync(join(env.runDir, files[0]), "utf8"), original);
  assert.ok(w.prompts[0].includes(`Wait record: ${files[0]}`));
  const log = logLines(env.install);
  assert.equal(log.length, 2);
  assert.match(log[0], new RegExp(`^2026-01-11T01:00:00.000Z c1/t1 launched Azure DevOps build 101 completed: succeeded; session 11111111 -> ${NEW}; kickoff next; record WAIT\\.done-`));
  assert.equal(log[1], `2026-01-11T01:00:00.000Z c1/t1 kickoff working; session ${NEW}`);
});

test("a pane already at the shell prompt is launched without /exit; a failed build is the outcome", async () => {
  const env = makeInstall();
  const w = world(env.ws, { start: { kind: "shell" }, az: () => ok(buildReply({ result: "failed" })) });
  await pass(env, w);
  assert.deepEqual(w.herdrCalls(["agent", "send-keys"]), []);
  assert.equal(w.herdrCalls(["agent", "prompt"]).length, 1);
  assert.match(w.prompts[0], /Azure DevOps build 101 completed: failed\./);
  assert.match(logLines(env.install)[0], /launched/);
});

test("a launch whose session id equals the ending one leaves WAIT.json in place and logs it", async () => {
  const env = makeInstall();
  const original = readFileSync(join(env.runDir, "WAIT.json"), "utf8");
  const w = world(env.ws, { start: { kind: "shell" }, launchSession: ENDING });
  await pass(env, w);
  assert.deepEqual(waitFiles(env.runDir), ["WAIT.json"]);
  assert.equal(readFileSync(join(env.runDir, "WAIT.json"), "utf8"), original);
  assert.deepEqual(w.herdrCalls(["agent", "rename"]), []);
  assert.deepEqual(w.prompts, []);
  assert.match(logLines(env.install)[0], /launch-failed .*equals the ending one.*wait file left as WAIT\.json/);
});

test("a launch that starts no session, or a session that will not exit, is a logged failure", async () => {
  const none = makeInstall();
  const w1 = world(none.ws, { start: { kind: "shell" }, launchSession: null });
  await pass(none, w1);
  assert.deepEqual(waitFiles(none.runDir), ["WAIT.json"]);
  assert.match(logLines(none.install)[0], /launch-failed .*no session appeared/);

  const stuck = makeInstall();
  const w2 = world(stuck.ws, { exitWorks: false });
  await pass(stuck, w2);
  assert.deepEqual(w2.herdrCalls(["pane", "run"]), []);
  assert.equal(w2.herdrCalls(["agent", "send-keys"]).length, 1);
  assert.deepEqual(w2.herdrCalls(["agent", "prompt"]).map((c) => c[4]), ["/exit", "/exit"]);
  assert.deepEqual(waitFiles(stuck.runDir), ["WAIT.json"]);
  assert.match(logLines(stuck.install)[0], /launch-failed .*did not close after \/exit twice/);
});

test("loop mode does not retry a failed launch until WAIT.json changes", async () => {
  const env = makeInstall();
  const w = world(env.ws, { start: { kind: "shell" }, launchSession: null });
  const watcher = createWatcher({ install: env.install, deps: w.deps, loop: true });
  await watcher.checkOnce();
  await watcher.checkOnce();
  assert.equal(w.herdrCalls(["pane", "run"]).length, 1);
  writeFileSync(join(env.runDir, "WAIT.json"), JSON.stringify(baseWait({ condition: buildCondition(101) })));
  await watcher.checkOnce();
  assert.equal(w.herdrCalls(["pane", "run"]).length, 2);
});

test("two passes never launch twice", async () => {
  const env = makeInstall();
  const w = world(env.ws);
  await pass(env, w);
  await pass(env, w);
  assert.equal(w.herdrCalls(["pane", "run"]).length, 1);
  assert.equal(logLines(env.install).length, 2); // launched, kickoff
});

test("two watchers running at once launch once", async () => {
  const env = makeInstall();
  const w = world(env.ws);
  await Promise.all([pass(env, w), pass(env, w)]);
  assert.equal(w.calls.filter((c) => c[0] === "az").length, 2); // both read the wait before either claimed it
  assert.equal(w.herdrCalls(["pane", "run"]).length, 1);
  assert.equal(w.prompts.length, 1);
  assert.equal(waitFiles(env.runDir).filter((n) => n.startsWith("WAIT.done-")).length, 1);
});

test("a WAIT.json rewritten while its condition was read is not acted on", async () => {
  const env = makeInstall();
  const w = world(env.ws, {
    az: () => {
      writeFileSync(join(env.runDir, "WAIT.json"), JSON.stringify(baseWait({ condition: buildCondition(102) })));
      return ok(buildReply());
    },
  });
  await pass(env, w);
  assert.deepEqual(w.herdrCalls(["pane", "run"]), []);
  assert.deepEqual(waitFiles(env.runDir), ["WAIT.json"]);
  assert.match(readFileSync(join(env.runDir, "WAIT.json"), "utf8"), /102/);
});

test("a claim left by a stopped watcher is logged and not acted on", async () => {
  const env = makeInstall({ wait: null });
  writeFileSync(join(env.runDir, "WAIT.claimed-999999999-20260111T000000Z-abcd1234.json"), JSON.stringify(baseWait()));
  const w = world(env.ws);
  await pass(env, w);
  assert.deepEqual(w.calls, []);
  assert.match(logLines(env.install)[0], /stale-claim WAIT\.claimed-999999999-/);
});

test("loop mode logs a repeated refusal once; an invalid file is logged, never acted on", async () => {
  const env = makeInstall();
  const w = world(env.ws, { start: { kind: "agent", session: ENDING, status: "working" } });
  const watcher = createWatcher({ install: env.install, deps: w.deps, loop: true });
  await watcher.checkOnce();
  await watcher.checkOnce();
  assert.equal(logLines(env.install).length, 1);

  const bad = makeInstall({ wait: { ...baseWait(), launch: "id" } });
  const w2 = world(bad.ws);
  await pass(bad, w2);
  assert.deepEqual(w2.calls, []);
  assert.match(logLines(bad.install)[0], /invalid unknown field "launch"/);
});

test("a wait still open is logged once as waiting and nothing runs", async () => {
  const env = makeInstall({ wait: baseWait({ condition: { kind: "time", notBefore: "2026-01-12T00:00:00Z" } }) });
  const w = world(env.ws);
  const watcher = createWatcher({ install: env.install, deps: w.deps, loop: true });
  for (let i = 0; i < 3; i++) await watcher.checkOnce();
  assert.deepEqual(w.calls, []);
  assert.equal(logLines(env.install).length, 1);
  assert.match(logLines(env.install)[0], /c1\/t1 waiting not before 2026-01-12T00:00:00Z/);
  assert.match(w.lines[0], /c1\/t1 waiting not before 2026-01-12T00:00:00Z/);
});

test("a wait whose RUN.md or kickoff changed after WAIT.json is stale, even at a shell prompt", async () => {
  for (const file of ["RUN.md", "kickoff-wait.md"]) {
    const env = makeInstall();
    const t = Date.now() / 1000 + 60;
    utimesSync(join(env.runDir, file), t, t); // a later session wrote it after the wait was registered
    const w = world(env.ws, { start: { kind: "shell" } });
    await pass(env, w);
    assert.deepEqual(mutations(w), [], file);
    assert.match(logLines(env.install)[0], /stale .*changed after WAIT\.json/, file);
  }
});

test("the log is never written through a symlink or a hard link, and holds no raw wait-file text", async () => {
  const env = makeInstall({ rawWait: JSON.stringify({ ...baseWait(), "$(touch /tmp/x)": 1 }) });
  const victim = join(env.ws, "victim.zsh");
  writeFileSync(victim, "# start-up file\n");
  symlinkSync(victim, join(env.install, "campaigns", "c1", "lane-wait.log"));
  const w = world(env.ws);
  await pass(env, w);
  assert.equal(readFileSync(victim, "utf8"), "# start-up file\n");
  assert.match(w.lines.join("\n"), /lane-wait\.log not written/);

  const hard = makeInstall({ rawWait: JSON.stringify({ ...baseWait(), "$(touch /tmp/x)": 1 }) });
  const victim2 = join(hard.ws, "victim.zsh");
  writeFileSync(victim2, "# start-up file\n");
  linkSync(victim2, join(hard.install, "campaigns", "c1", "lane-wait.log"));
  await pass(hard, world(hard.ws));
  assert.equal(readFileSync(victim2, "utf8"), "# start-up file\n");

  const plain = makeInstall({ rawWait: JSON.stringify({ ...baseWait(), "$(touch /tmp/x)": 1 }) });
  await pass(plain, world(plain.ws));
  assert.match(logLines(plain.install)[0], /invalid unknown field/);
  assert.doesNotMatch(logLines(plain.install)[0], /\$\(|touch/);
});

test("a FIFO or symlink where the watcher reads a file is refused without blocking", () => {
  for (const file of ["RUN.md", "WAIT.json", "kickoff-wait.md", "lane-wait.log"]) {
    const env = makeInstall();
    const path = file === "lane-wait.log" ? join(env.install, "campaigns", "c1", file) : join(env.runDir, file);
    rmSync(path, { force: true });
    execFileSync("mkfifo", [path]);
    if (file !== "WAIT.json") utimesSync(path, Date.now() / 1000 - 60, Date.now() / 1000 - 60);
    const runner = join(env.ws, "run-pass.mjs");
    writeFileSync(runner, [
      `import { createWatcher } from ${JSON.stringify(script)};`,
      `const deps = { run: async () => ({ code: 1, stdout: "", stderr: "" }), sleep: async () => {}, now: () => new Date(), print: (l) => console.log(l) };`,
      `await createWatcher({ install: ${JSON.stringify(env.install)}, deps }).checkOnce();`,
      `console.log("pass finished");`,
    ].join("\n"));
    const r = spawnSync(process.execPath, [runner], { timeout: 5000, encoding: "utf8" });
    assert.equal(r.signal, null, `${file}: the pass blocked`);
    assert.match(r.stdout, /pass finished/, `${file}: ${r.stderr}`);
  }
});

test("a claim no watcher in this process is acting on is logged as stale, whatever its name says", async () => {
  const env = makeInstall({ wait: null });
  for (const name of [`WAIT.claimed-${stamped(new Date("2026-01-11T00:55:00Z"))}-abcd1234.json`, "WAIT.claimed-1-20260111T000000Z-abcd1234.json"]) {
    writeFileSync(join(env.runDir, name), "{}");
  }
  const w = world(env.ws);
  await pass(env, w);
  const log = logLines(env.install).join("\n");
  assert.match(log, /stale-claim WAIT\.claimed-20260111T005500Z-abcd1234\.json/);
  assert.match(log, /stale-claim WAIT\.claimed-1-/);
});

test("the launch is logged before the kickoff, so a watcher stopped mid-kickoff leaves a trace", async () => {
  const env = makeInstall();
  const w = world(env.ws, { hooks: { hang: (cmd, args) => cmd === "herdr" && args[0] === "agent" && args[1] === "rename" } });
  await Promise.race([pass(env, w), new Promise((resolve) => setTimeout(resolve, 200))]);
  assert.match(logLines(env.install).join("\n"), new RegExp(`launched .*session 11111111 -> ${NEW}; kickoff next; record WAIT\\.done-`));
});

test("a session that turns working before /exit is a refusal, and the next pass retries", async () => {
  const working = () => {
    const r = fixtureJson("herdr-pane-get-agent.json");
    Object.assign(r.result.pane, { pane_id: PANE, label: LABEL, agent_status: "working" });
    r.result.pane.agent_session.value = ENDING;
    return ok(r);
  };
  // The human types into the ending session right after the claim: the first or second read of
  // the pane after the claim shows it working. Nothing may be typed on a stale read, and a refusal is
  // retried on the next pass.
  for (const nth of [1, 2]) {
    const env = makeInstall();
    let afterClaim = 0;
    const hooks = { paneGet: () => (!existsSync(join(env.runDir, "WAIT.json")) && ++afterClaim === nth ? working() : undefined) };
    const w = world(env.ws, { hooks });
    const watcher = createWatcher({ install: env.install, deps: w.deps, loop: true });
    await watcher.checkOnce();
    await watcher.checkOnce();
    assert.doesNotMatch(logLines(env.install).join("\n"), /launch-failed|held/, `read ${nth}`);
    assert.equal(w.herdrCalls(["pane", "run"]).length, 1, `read ${nth}`);
  }
});

test("a transient non-shell read after /exit does not fail the relaunch", async () => {
  for (const reply of [
    () => { const r = fixtureJson("herdr-process-info-agent.json"); r.result.process_info.pane_id = PANE; return ok(r); },
    () => fail(fixture("herdr-pane-get-missing.err")),
  ]) {
    const env = makeInstall();
    const w = world(env.ws, { hooks: { processInfo: (n) => (n === 1 ? reply() : undefined) } });
    await pass(env, w);
    assert.equal(w.herdrCalls(["pane", "run"]).length, 1, logLines(env.install).join(" | "));
  }
});

test("a kickoff herdr did not confirm is logged as such", async () => {
  const env = makeInstall();
  // Same shape as the captured herdr error lines; the code is from herdr 0.9.1's help text.
  const stalled = '{"error":{"code":"agent_prompt_stalled","message":"no working or blocked state observed"},"id":"cli:agent:prompt"}\n';
  const w = world(env.ws, { hooks: { prompt: () => fail(stalled) } });
  await pass(env, w);
  assert.match(logLines(env.install).join("\n"), /kickoff NOT CONFIRMED \(agent_prompt_stalled; status idle\)/);
});

test("loop mode logs a flapping or varying az error once", async () => {
  const env = makeInstall();
  let n = 0;
  const w = world(env.ws, {
    az: () => (++n % 2 === 0
      ? ok(buildReply({ status: "inProgress", result: null }))
      : fail(`ERROR: HTTPSConnectionPool(host='dev.azure.com', port=443): Max retries exceeded (object at 0x1000000${n}0)\n`)),
  });
  const watcher = createWatcher({ install: env.install, deps: w.deps, loop: true });
  for (let i = 0; i < 10; i++) await watcher.checkOnce();
  const lines = logLines(env.install);
  assert.equal(lines.filter((l) => / condition-error /.test(l)).length, 1, lines.join(" | "));
  assert.equal(lines.filter((l) => / waiting /.test(l)).length, 1, lines.join(" | "));
  assert.equal(lines.length, 2, lines.join(" | "));
});

test("the console prints waiting again after a condition error clears", async () => {
  const env = makeInstall();
  let n = 0;
  const w = world(env.ws, { az: () => (++n === 2 ? fail("ERROR: transient\n") : ok(buildReply({ status: "inProgress", result: null }))) });
  const watcher = createWatcher({ install: env.install, deps: w.deps, loop: true });
  for (let i = 0; i < 3; i++) await watcher.checkOnce();
  const kinds = w.lines.map((l) => l.split(" ")[2]);
  assert.deepEqual(kinds, ["waiting", "condition-error", "waiting"], w.lines.join(" | "));
  assert.equal(logLines(env.install).filter((l) => / waiting /.test(l)).length, 1);
});

test("a lane that took the kickoff and already ended its turn is logged as finished", async () => {
  const env = makeInstall();
  // herdr agent prompt --wait exits 0 (it saw the session work) and the session is idle again within the 60 s.
  const w = world(env.ws, { hooks: { promptEndsIdle: true } });
  await pass(env, w);
  assert.equal(w.prompts.length, 1);
  assert.match(w.prompts[0], /Wait over \(lane-wait watcher, /);
  const log = logLines(env.install).join("\n");
  assert.match(log, /kickoff finished \(the lane took the kickoff and ended its turn; status idle\)/);
  assert.doesNotMatch(log, /NOT CONFIRMED/);
});

test("a wait removed or replaced during its condition read is not logged as waiting", async () => {
  for (const change of ["remove", "replace"]) {
    const env = makeInstall();
    const w = world(env.ws, {
      az: () => {
        if (change === "remove") rmSync(join(env.runDir, "WAIT.json"));
        else writeFileSync(join(env.runDir, "WAIT.json"), JSON.stringify(baseWait({ condition: buildCondition(102) })));
        return ok(buildReply({ status: "inProgress", result: null }));
      },
    });
    await pass(env, w);
    assert.deepEqual(logLines(env.install), [], change);
  }
});

test("in loop mode a waiting line the log could not take is written on a later pass", async () => {
  const env = makeInstall();
  const w = world(env.ws, { az: () => ok(buildReply({ status: "inProgress", result: null })) });
  const log = join(env.install, "campaigns", "c1", "lane-wait.log");
  mkdirSync(log); // a directory where the log file goes: the append fails
  const watcher = createWatcher({ install: env.install, deps: w.deps, loop: true });
  await watcher.checkOnce();
  rmSync(log, { recursive: true });
  await watcher.checkOnce();
  await watcher.checkOnce();
  const lines = logLines(env.install);
  assert.equal(lines.length, 1, lines.join(" | "));
  assert.match(lines[0], / waiting /);
});

test("one lane's slow az read does not hold up another lane's relaunch", { timeout: 10000 }, async () => {
  const fast = makeInstall({ campaign: "c2", wait: baseWait({ campaign: "c2", condition: { kind: "time", notBefore: "2026-01-11T00:00:00Z" } }) });
  const slow = makeInstall({ ws: fast.ws, campaign: "c1", target: "t0", wait: baseWait({ target: "t0", agent: "lane-t0", pane: "w1:p9Z" }) });
  let release;
  const relaunched = new Promise((resolve) => { release = resolve; });
  const w = world(fast.ws, { az: async () => { await relaunched; return ok(buildReply({ status: "inProgress", result: null })); } });
  const run = w.deps.run;
  w.deps.run = async (cmd, args) => {
    const r = await run(cmd, args);
    if (cmd === "herdr" && args[0] === "pane" && args[1] === "run") release();
    return r;
  };
  await pass(slow, w);
  assert.equal(w.herdrCalls(["pane", "run"]).length, 1);
});

test("two waits on one pane are handled one after the other", async () => {
  const a = makeInstall({ campaign: "c1" });
  makeInstall({ ws: a.ws, campaign: "c2", wait: baseWait({ campaign: "c2" }) });
  const w = world(a.ws);
  await pass(a, w);
  assert.equal(w.herdrCalls(["pane", "run"]).length, 1);
  assert.match(logLines(a.install, "c2").join("\n") + logLines(a.install, "c1").join("\n"), /stale wait: pane w1:p1E hosts session 22222222/);
});

test("waits on one pane take turns across watchers in one process", async () => {
  const a = makeInstall({ campaign: "c1" });
  makeInstall({ ws: a.ws, campaign: "c2", wait: baseWait({ campaign: "c2", condition: buildCondition(102) }) });
  const w = world(a.ws, { start: { kind: "shell" }, az: (args) => ok(buildReply({ id: Number(args[args.indexOf("--id") + 1]) })) });
  const slowFor = (runId) => ({
    ...w.deps,
    run: async (cmd, args) => {
      if (cmd === "az" && args.includes(String(runId))) await new Promise((resolve) => setTimeout(resolve, 50));
      return w.deps.run(cmd, args);
    },
  });
  await Promise.all([
    createWatcher({ install: a.install, deps: slowFor(102), loop: true }).checkOnce(),
    createWatcher({ install: a.install, deps: slowFor(101) }).checkOnce(),
  ]);
  assert.equal(w.herdrCalls(["pane", "run"]).length, 1);
});

test("a claim this process is acting on is in progress; any other claim is logged", async () => {
  const env = makeInstall();
  writeFileSync(join(env.runDir, "WAIT.claimed-20991231T000000Z-abcd1234.json"), "{}"); // future-dated
  const w = world(env.ws);
  const run = w.deps.run;
  let second = null;
  w.deps.run = async (cmd, args) => {
    const r = await run(cmd, args);
    if (cmd === "herdr" && args[0] === "agent" && args[1] === "wait" && !second) {
      // a pass over the same run directory while the relaunch is in flight, an hour later
      const w2 = world(env.ws, { start: { kind: "agent", session: NEW, status: "idle" } });
      w2.deps.now = () => new Date("2026-01-11T02:00:00.000Z");
      second = createWatcher({ install: env.install, deps: w2.deps }).checkOnce();
      await second;
    }
    return r;
  };
  await createWatcher({ install: env.install, deps: w.deps, loop: true }).checkOnce();
  const log = logLines(env.install).join("\n");
  assert.equal((log.match(/stale-claim/g) ?? []).length, 2, log); // the future-dated one, once per pass
  assert.match(log, /stale-claim WAIT\.claimed-20991231T000000Z-abcd1234\.json/);
  assert.match(log, /launched/);
});

test("a claim renamed during the relaunch still gets its launched and kickoff lines", async () => {
  const env = makeInstall();
  const w = world(env.ws);
  const run = w.deps.run;
  w.deps.run = async (cmd, args) => {
    const r = await run(cmd, args);
    if (cmd === "herdr" && args[0] === "agent" && args[1] === "wait") {
      const claim = readdirSync(env.runDir).find((n) => n.startsWith("WAIT.claimed-"));
      if (claim) renameSync(join(env.runDir, claim), join(env.runDir, "WAIT.cancelled-20260111T011600Z.json"));
    }
    return r;
  };
  await pass(env, w);
  const log = logLines(env.install).join("\n");
  assert.match(log, /launched .*record not kept \(claim file gone: ENOENT\)/);
  assert.match(log, /kickoff working/);
});

test("a directory entry that vanishes during the scan does not stop the pass", () => {
  const env = makeInstall({ wait: null });
  const runner = join(env.ws, "f-runner.mjs");
  writeFileSync(runner, [
    `import fs from "node:fs";`,
    `import { syncBuiltinESMExports } from "node:module";`,
    `const real = fs.readdirSync;`,
    `fs.readdirSync = (p, ...rest) => (String(p).endsWith("/campaigns/c1") ? [...real(p, ...rest), "ledger.db-journal"] : real(p, ...rest));`,
    `syncBuiltinESMExports();`,
    `const { createWatcher } = await import(${JSON.stringify(script)});`,
    `const deps = { run: async () => ({ code: 1, stdout: "", stderr: "" }), sleep: async () => {}, now: () => new Date(), print: () => {} };`,
    `await createWatcher({ install: ${JSON.stringify(env.install)}, deps }).checkOnce();`,
    `console.log("pass finished");`,
  ].join("\n"));
  const r = spawnSync(process.execPath, [runner], { encoding: "utf8", timeout: 10000 });
  assert.match(r.stdout, /pass finished/, r.stderr);
});

test("a wait already done does not come back to life from git", async () => {
  const env = makeInstall();
  const git = (...args) => execFileSync("git", ["-C", env.install, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "a restart commit while the wait is registered");
  const w = world(env.ws);
  await pass(env, w);
  assert.equal(w.herdrCalls(["pane", "run"]).length, 1);
  writeFileSync(join(env.runDir, "RUN.md"), `# t1\n\n## RESUME HERE (later)\nLane session \`${NEW}\`; item verified; ended.\n`);
  git("stash", "push", "-q", "-m", "someone tidies the fleet repo"); // brings back WAIT.json and the old RUN.md
  assert.ok(existsSync(join(env.runDir, "WAIT.json")));
  const w2 = world(env.ws, { start: { kind: "shell" } });
  await pass(env, w2);
  assert.deepEqual(mutations(w2), []);
  assert.match(logLines(env.install).at(-1), /stale this wait was already done \(WAIT\.done-/);
});

test("a run directory whose name the watcher cannot use is reported, not skipped", async () => {
  const env = makeInstall({ wait: null });
  const odd = makeInstall({ ws: env.ws, campaign: "Upgrade1", wait: baseWait({ campaign: "Upgrade1" }) });
  const w = world(env.ws);
  await pass(env, w);
  assert.deepEqual(mutations(w), []);
  assert.match(logLines(odd.install, "Upgrade1").join("\n"), /\(a directory name not shown\)\/t1 invalid campaign .*lower-case/);
});

test("the stale-claim line says what to rename the claim to", async () => {
  const env = makeInstall({ wait: null });
  writeFileSync(join(env.runDir, "WAIT.claimed-20260111T000000Z-abcd1234.json"), "{}");
  await pass(env, world(env.ws));
  assert.match(logLines(env.install)[0], /rename it to WAIT\.cancelled-<UTC>\.json/);
});
