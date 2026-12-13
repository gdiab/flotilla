// adapters/claude-code/test/lane-wait-harness.mjs
// Shared by the lane-wait-*.test.mjs files. Every az and herdr reply is replayed from
// fixtures/lane-wait/ (captured output; see its README); a test changes only values, never the shape.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createWatcher,
} from "../scripts/lane-wait.mjs";

export const script = fileURLToPath(new URL("../scripts/lane-wait.mjs", import.meta.url));
export const osScript = fileURLToPath(new URL("../scripts/lane-wait-os.mjs", import.meta.url));
export const fixture = (name) => readFileSync(new URL(`./fixtures/lane-wait/${name}`, import.meta.url), "utf8");
export const fixtureJson = (name) => JSON.parse(fixture(name));

export const ENDING = "11111111-1111-4111-8111-111111111111";
export const NEW = "22222222-2222-4222-8222-222222222222";
export const OTHER = "33333333-3333-4333-8333-333333333333";
export const ITEM = "44444444-4444-4444-8444-444444444444";
export const PANE = "w1:p1E";
export const LABEL = "lane-t1 (w1:p1E)";
export const ORG = "https://dev.azure.com/example-org";
export const LAUNCH = "fleet/run.sh --model example-model";
export const KICKOFF = "/flotilla:fleet  Campaign c1, target t1 (you are lane-t1, a FRESH session). Resume, don't restart: read RUN.md. Literal: $(touch /tmp/x) `id` $HOME";
export const AZ_ERROR = "ERROR: The controller for path '/example-project/_apis/test/Runs/Statistics' was not found or does not implement IController.  Operation returned a 404 status code.\n";

export const buildCondition = (runId = 101) => ({ kind: "ado-build", org: ORG, project: "example-project", runId });
export const baseWait = (overrides = {}) => ({
  version: 1, campaign: "c1", target: "t1", item: ITEM, pane: PANE, agent: "lane-t1",
  endingSession: ENDING, kickoff: "kickoff-wait.md", condition: buildCondition(), ...overrides,
});
export const RUN_MD = `# t1: run log\n\n## Gate log\n\n## RESUME HERE (2026-01-10 09:00 PST)\nLane session \`${ENDING}\`; no claim held; waits on build 101 (WAIT.json).\n\n## Notes\n`;

export function makeInstall({ wait = baseWait(), runMd = RUN_MD, kickoff = KICKOFF, ws, campaign = "c1", target = "t1", rawWait } = {}) {
  ws ??= realpathSync(mkdtempSync(join(tmpdir(), "lane-wait-")));
  const install = join(ws, "fleet");
  const runDir = join(install, "campaigns", campaign, target);
  mkdirSync(runDir, { recursive: true });
  mkdirSync(join(install, "bindings", "team"), { recursive: true });
  writeFileSync(join(install, "bindings", "team", "lane-launch.txt"), `${LAUNCH}\n`);
  writeFileSync(join(runDir, "RUN.md"), runMd);
  writeFileSync(join(runDir, "kickoff-wait.md"), kickoff);
  if (wait) writeFileSync(join(runDir, "WAIT.json"), rawWait ?? JSON.stringify(wait, null, 2));
  // The lane writes WAIT.json last; give it a later mtime than RUN.md and the kickoff.
  if (existsSync(join(runDir, "WAIT.json"))) {
    const t = Date.now() / 1000;
    for (const f of ["RUN.md", "kickoff-wait.md"]) if (existsSync(join(runDir, f))) utimesSync(join(runDir, f), t - 60, t - 60);
  }
  return { ws, install, runDir };
}

// Captured replies with this test's values set.
export function buildReply(fields = {}) {
  return { ...fixtureJson("az-build-show.json"), ...fields };
}
export function releaseReply({ status, envs } = {}) {
  const r = fixtureJson("az-release-show.json");
  const [env] = r.environments;
  if (status) r.status = status;
  if (envs) r.environments = envs.map(([name, s]) => ({ ...env, name, status: s }));
  return r;
}
export const ok = (value) => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
export const fail = (stderr) => ({ code: 1, stdout: "", stderr });

// A fake Herdr pane and az, driven by the captured replies. `start` is what the pane holds.
// Hooks replace one reply: paneGet(n) and processInfo(n) for the n-th call (1-based), prompt(text)
// for a kickoff prompt, hang(cmd, args) to never answer (the watcher stopped there).
export function world(ws, {
  start = { kind: "agent", session: ENDING, status: "idle" }, label = LABEL, cwd = ws,
  exitWorks = true, launchSession = NEW, az = () => ok(buildReply()), hooks = {},
} = {}) {
  let paneGets = 0;
  let infos = 0;
  const pane = { ...start };
  const calls = [];
  const prompts = [];
  const lines = [];
  const paneGet = () => {
    if (pane.kind === "missing") return fail(fixture("herdr-pane-get-missing.err"));
    if (pane.kind === "agent") {
      const r = fixtureJson("herdr-pane-get-agent.json");
      Object.assign(r.result.pane, { pane_id: PANE, label, foreground_cwd: cwd, agent_status: pane.status });
      r.result.pane.agent_session.value = pane.session;
      return ok(r);
    }
    const r = fixtureJson("herdr-pane-get-shell.json");
    Object.assign(r.result.pane, { pane_id: PANE, label, foreground_cwd: cwd, cwd });
    return ok(r);
  };
  const agentReply = (file) => {
    if (pane.kind !== "agent") return fail(fixture("herdr-agent-get-shell.err"));
    const r = fixtureJson(file);
    Object.assign(r.result.agent, { pane_id: PANE, agent_status: pane.status });
    r.result.agent.agent_session.value = pane.session;
    return ok(r);
  };
  const herdr = (args) => {
    const key = args.slice(0, 2).join(" ");
    switch (key) {
      case "pane get":
        if (args[2] !== PANE) return fail(fixture("herdr-pane-get-missing.err"));
        return hooks.paneGet?.(++paneGets) ?? paneGet();
      case "pane process-info": {
        const hooked = hooks.processInfo?.(++infos);
        if (hooked) return hooked;
        const r = fixtureJson(pane.kind === "busy" ? "herdr-process-info-agent.json" : "herdr-process-info-shell.json");
        r.result.process_info.pane_id = PANE;
        return ok(r);
      }
      case "agent prompt": {
        if (pane.kind !== "agent") return fail(fixture("herdr-agent-get-shell.err"));
        if (args[3] === "/exit") {
          if (exitWorks) Object.assign(pane, { kind: "shell", session: undefined, status: undefined });
        } else {
          if (hooks.prompt) return hooks.prompt(args[3]);
          prompts.push(args[3]);
          // A lane takes the prompt and is working; `promptEndsIdle` is one that already finished its turn.
          pane.status = hooks.promptEndsIdle ? "idle" : "working";
        }
        return ok("");
      }
      case "pane wait-output": return pane.kind === "shell" ? ok(fixture("herdr-wait-output.json")) : fail(fixture("herdr-wait-output-timeout.err"));
      case "agent send-keys": return ok("");
      case "pane run":
        if (pane.kind === "agent") pane.status = "working"; // the text became a prompt to the open session
        else if (pane.kind === "shell" && launchSession) Object.assign(pane, { kind: "agent", session: launchSession, status: "idle" });
        return ok("");
      case "agent wait": return agentReply("herdr-agent-wait-idle.json");
      case "agent get": return agentReply("herdr-agent-get-working.json");
      case "agent rename": return pane.kind === "agent" ? ok("") : fail(fixture("herdr-agent-get-shell.err"));
      case "pane rename": return ok(fixture("herdr-pane-rename.json"));
      default: throw new Error(`unexpected herdr call: ${args.join(" ")}`);
    }
  };
  const deps = {
    run: async (cmd, args) => {
      calls.push([cmd, ...args]);
      await new Promise((resolve) => setImmediate(resolve)); // let concurrent passes interleave
      if (hooks.hang?.(cmd, args)) return new Promise(() => {});
      if (cmd === "az") return az(args);
      if (cmd === "herdr") return herdr(args);
      throw new Error(`unexpected program ${cmd}`);
    },
    sleep: async () => {},
    now: () => new Date("2026-01-11T01:00:00.000Z"),
    print: (line) => lines.push(line),
  };
  const herdrCalls = (prefix) => calls.filter((c) => c[0] === "herdr" && c.slice(1, 1 + prefix.length).join(" ") === prefix.join(" "));
  return { pane, calls, prompts, lines, deps, herdrCalls };
}

export const MUTATING = [["agent", "prompt"], ["agent", "send-keys"], ["pane", "run"], ["agent", "rename"], ["pane", "rename"]];
export const mutations = (w) => MUTATING.flatMap((p) => w.herdrCalls(p));
export const logLines = (install, campaign = "c1") => {
  const p = join(install, "campaigns", campaign, "lane-wait.log");
  return existsSync(p) ? readFileSync(p, "utf8").trimEnd().split("\n") : [];
};
export const waitFiles = (runDir) => readdirSync(runDir).filter((n) => n.startsWith("WAIT")).sort();

export async function pass(env, w, opts = {}) {
  await createWatcher({ install: env.install, deps: w.deps, ...opts }).checkOnce();
}

export const stamped = (date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

// A stand-in `az` on PATH for tests that run the CLI: it sleeps, then replays the captured build
// reply with status inProgress, or, with `fail`, prints the captured az error and exits 1.
// Returns the directory to put first on PATH.
export function slowAz(ws, seconds, { fail: failing = false } = {}) {
  const bin = join(ws, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "reply.json"), JSON.stringify(buildReply({ status: "inProgress", result: null, finishTime: null })));
  const answer = failing ? `printf '%s' ${JSON.stringify(AZ_ERROR)} >&2; exit 1` : `cat ${JSON.stringify(join(bin, "reply.json"))}`;
  writeFileSync(join(bin, "az"), `#!/bin/sh\ntouch ${JSON.stringify(join(bin, "az-started"))}\nsleep ${seconds}\n${answer}\n`);
  chmodSync(join(bin, "az"), 0o755);
  return bin;
}

// Resolve once the stand-in az has started (a pass is in progress); a fixed sleep would race a
// slow machine.
export async function azStarted(bin, timeoutMs = 10000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 50))) {
    if (existsSync(join(bin, "az-started"))) return;
  }
  throw new Error("the stand-in az never started");
}
