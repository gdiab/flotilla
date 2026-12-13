#!/usr/bin/env node
// @ts-check
// Restart a fleet lane in its Herdr pane when the external wait it registered is over.
// A lane that ends its session at a long wait writes WAIT.json next to its RUN.md
// (adapters/claude-code/waits.md). This watcher reads each wait's condition (Azure DevOps
// read-only, or the clock) and, once it is met, relaunches the lane with the steps in
// controller-skills/herdr-relaunch.md, then writes lines to the campaign's lane-wait.log.
// It never runs text from a wait file: the launch command is the installation's
// bindings/team/lane-launch.txt (LAUNCH_FILE below, read once at start), and the
// lane's kickoff text is only typed into the new session as its first prompt.
//
// Usage: lane-wait.mjs check [--install <dir>]                       one pass over every campaign
//        lane-wait.mjs loop --interval <seconds> [--install <dir>]   a pass every <seconds>
// <dir> is the installation (default $FLEET_INSTALL); waits are <dir>/campaigns/*/*/WAIT.json.
import { createHash, randomUUID } from "node:crypto";
import { linkSync, lstatSync, readdirSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { acquireLock, appendLine, moveNoClobber, readRegular, realDirs, runProgram } from "./lane-wait-os.mjs";

/**
 * @typedef {{ kind: "ado-build", org: string, project: string, runId: number }} BuildCondition
 * @typedef {{ kind: "ado-release", org: string, project: string, releaseId: number, environment?: string }} ReleaseCondition
 * @typedef {{ kind: "time", notBefore: string }} TimeCondition
 * @typedef {BuildCondition | ReleaseCondition | TimeCondition} Condition
 * @typedef {{ version: 1, campaign: string, target: string, item: string, pane: string, agent: string,
 *   endingSession: string, kickoff: string, condition: Condition }} Wait
 * @typedef {{ state: "over", outcome: string } | { state: "open", detail: string } | { state: "error", error: string }} ConditionState
 * @typedef {{ label: string | null, cwd: string | null }} PaneBase
 * @typedef {(PaneBase & { state: "agent", kind: string, session: string | null, status: string })
 *   | (PaneBase & { state: "shell" }) | (PaneBase & { state: "busy", foreground: string })
 *   | { state: "missing", reason: string } | { state: "error", reason: string }} PaneView
 * @typedef {{ action: "launch" } | { action: "exit" } | { action: "refuse", reason: string }} Verdict
 * @typedef {{ stage: "refused" | "failed", reason: string } | { stage: "launched", session: string }} Relaunch
 * @typedef {import("./lane-wait-os.mjs").RunResult} RunResult
 * @typedef {{ run: (cmd: string, args: string[], opts?: { timeoutMs?: number }) => Promise<RunResult>,
 *   sleep: (ms: number) => Promise<void>, now: () => Date, print: (line: string) => void }} Deps
 * @typedef {{ campaign: string, target: string, runDir: string }} Run
 * @typedef {import("./lane-wait-os.mjs").FileRead} FileRead
 */

export const WAIT_FILE = "WAIT.json";
export const LOG_FILE = "lane-wait.log";
// The lane launch command, one line, in the installation (not in any file a lane writes):
// controller-skills/lane-restart/SKILL.md §3 copies it from the same file.
export const LAUNCH_FILE = join("bindings", "team", "lane-launch.txt");
const LAUNCH_MAX_BYTES = 1024;
export const KICKOFF_MAX_BYTES = 16384;
export const MIN_INTERVAL_S = 30;
const WAIT_MAX_BYTES = 16384;
const RUN_MD_MAX_BYTES = 2 * 1024 * 1024;
const EXIT_MATCH = "Resume this session with"; // what Claude Code prints after /exit

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PANE = /^w[0-9A-Za-z]+:p[0-9A-Za-z]+$/;
const AGENT = /^[a-z][a-z0-9_-]{0,31}$/; // Herdr's agent-name rule
const ORG = /^https:\/\/dev\.azure\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,49}$/;
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const ENVIRONMENT = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/;
// A file directly in the run directory: no "/", no dotfile. A subdirectory could be swapped for a
// link between a containment check and the open, so none is allowed.
const KICKOFF_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-](\d{2}):(\d{2}))$/;
// C0 controls except tab and newline, DEL, and C1 controls (0x9b is an 8-bit CSI to a terminal).
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

const TOP_FIELDS = ["version", "campaign", "target", "item", "pane", "agent", "endingSession", "kickoff", "condition"];
/** @type {Record<Condition["kind"], { required: string[], optional: string[] }>} */
const CONDITION_FIELDS = {
  "ado-build": { required: ["kind", "org", "project", "runId"], optional: [] },
  "ado-release": { required: ["kind", "org", "project", "releaseId"], optional: ["environment"] },
  time: { required: ["kind", "notBefore"], optional: [] },
};

// Azure DevOps enums (Build status/result, Release status, ReleaseEnvironment status).
const BUILD_STATUS = new Set(["none", "notStarted", "inProgress", "cancelling", "postponed", "completed"]);
const BUILD_RESULT = new Set(["succeeded", "partiallySucceeded", "failed", "canceled"]);
const RELEASE_STATUS = new Set(["undefined", "draft", "active", "abandoned"]);
const ENV_OPEN = new Set(["undefined", "notStarted", "inProgress", "queued", "scheduled"]);
const ENV_DONE = new Set(["succeeded", "partiallySucceeded", "rejected", "canceled"]);

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
// The value at a path of object keys in parsed JSON, or undefined.
/** @param {unknown} v @param {string[]} keys @returns {unknown} */
const dig = (v, ...keys) => keys.reduce((at, key) => (isObject(at) ? at[key] : undefined), v);
/** @param {unknown} v @returns {string | null} */
const str = (v) => (typeof v === "string" ? v : null);
/** @param {Set<string>} set @param {unknown} v @returns {v is string} */
const oneOf = (set, v) => typeof v === "string" && set.has(v);
/** @param {unknown} v @returns {v is number} */
const positiveId = (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
/** @param {string} text @returns {unknown} */
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
/** @param {unknown} v */
const short = (v) => String(v).slice(0, 8);
// Values from a wait file or a tool reply appear in messages only when they are plain words.
/** @param {unknown} v */
const show = (v) => (typeof v === "string" && /^[A-Za-z0-9 ._:\/()-]{0,64}$/.test(v) ? `"${v}"` : "(a value not shown)");
/** @param {string} text */
const oneLine = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").slice(0, 600);
/** @param {string} name */
const dirName = (name) => (NAME.test(name) ? name : "(a directory name not shown)");
/** @param {{ campaign: string, target: string }} run */
const runName = (run) => `${dirName(run.campaign)}/${dirName(run.target)}`;
/** @param {Date} date */
const stamp = (date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

// ------------------------------------------------------------------ the wait file

/** @param {Record<string, unknown>} obj @param {string[]} required @param {string[]} optional */
function fieldError(obj, required, optional) {
  for (const key of Object.keys(obj)) {
    if (!required.includes(key) && !optional.includes(key)) return `unknown field ${show(key)}`;
  }
  for (const key of required) if (!Object.hasOwn(obj, key)) return `missing field ${show(key)}`;
  return null;
}

/** @param {unknown} s @returns {s is string} */
function validInstant(s) {
  const m = typeof s === "string" ? INSTANT.exec(s) : null;
  if (!m) return false;
  const [y, mo, d, h, mi, se, oh, om] = m.slice(1).map((x) => Number(x ?? 0));
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return mo >= 1 && mo <= 12 && d >= 1 && d <= days && h <= 23 && mi <= 59 && se <= 59 && oh <= 23 && om <= 59;
}

// Build a Condition from parsed JSON, field by field, so the type checker sees every field.
/** @param {unknown} c @returns {{ ok: true, condition: Condition } | { ok: false, error: string }} */
function parseCondition(c) {
  if (!isObject(c)) return { ok: false, error: "condition must be an object" };
  const kind = c.kind;
  if (kind !== "ado-build" && kind !== "ado-release" && kind !== "time") return { ok: false, error: `unknown condition kind ${show(kind)}` };
  const bad = fieldError(c, CONDITION_FIELDS[kind].required, CONDITION_FIELDS[kind].optional);
  if (bad) return { ok: false, error: `condition: ${bad}` };
  if (kind === "time") {
    const notBefore = c.notBefore;
    if (!validInstant(notBefore)) return { ok: false, error: "condition.notBefore must be an ISO 8601 time with Z or an offset" };
    return { ok: true, condition: { kind, notBefore } };
  }
  const { org, project } = c;
  if (typeof org !== "string" || !ORG.test(org)) return { ok: false, error: "condition.org must be https://dev.azure.com/<organization>" };
  if (typeof project !== "string" || !PROJECT.test(project)) return { ok: false, error: "condition.project is not a project name" };
  if (kind === "ado-build") {
    const runId = c.runId;
    if (!positiveId(runId)) return { ok: false, error: "condition.runId must be a positive integer" };
    return { ok: true, condition: { kind, org, project, runId } };
  }
  const { releaseId, environment } = c;
  if (!positiveId(releaseId)) return { ok: false, error: "condition.releaseId must be a positive integer" };
  if (environment === undefined) return { ok: true, condition: { kind, org, project, releaseId } };
  if (typeof environment !== "string" || !ENVIRONMENT.test(environment)) return { ok: false, error: "condition.environment is not an environment name" };
  return { ok: true, condition: { kind, org, project, releaseId, environment } };
}

// Strict check of a wait file's text against the run directory it was found in.
/** @param {string} text @param {{ campaign: string, target: string }} where
 *  @returns {{ ok: true, wait: Wait } | { ok: false, error: string }} */
export function parseWait(text, { campaign, target }) {
  if (!NAME.test(campaign)) return { ok: false, error: "campaign directory name must be lower-case letters, digits, '.', '-' or '_'" };
  if (!AGENT.test(`lane-${target}`)) {
    return { ok: false, error: `target ${show(target)} cannot form a Herdr agent name lane-<target>, so it cannot register a wait` };
  }
  const data = parseJson(text);
  if (data === undefined) return { ok: false, error: "not valid JSON" };
  if (!isObject(data)) return { ok: false, error: "not a JSON object" };
  const bad = fieldError(data, TOP_FIELDS, []);
  if (bad) return { ok: false, error: bad };
  if (data.version !== 1) return { ok: false, error: "version must be 1" };
  if (data.campaign !== campaign) return { ok: false, error: `campaign is not this directory's ${show(campaign)}` };
  if (data.target !== target) return { ok: false, error: `target is not this directory's ${show(target)}` };
  const { item, pane, endingSession, kickoff } = data;
  const agent = `lane-${target}`;
  if (typeof item !== "string" || !UUID.test(item)) return { ok: false, error: "item must be the ledger item's full id" };
  if (typeof pane !== "string" || !PANE.test(pane)) return { ok: false, error: "pane must be a Herdr pane id like w1:p2" };
  if (data.agent !== agent) return { ok: false, error: `agent must be ${show(agent)}` };
  if (typeof endingSession !== "string" || !UUID.test(endingSession)) {
    return { ok: false, error: "endingSession must be the ending session's full id" };
  }
  if (typeof kickoff !== "string" || !KICKOFF_NAME.test(kickoff)) {
    return { ok: false, error: "kickoff must be a file name in the run directory" };
  }
  const cond = parseCondition(data.condition);
  if (!cond.ok) return cond;
  return { ok: true, wait: { version: 1, campaign, target, item, pane, agent, endingSession, kickoff, condition: cond.condition } };
}

// The kickoff must be a plain text file in the run directory, small, without control characters.
/** @param {string} runDir @param {string} name @returns {FileRead} */
export function readKickoff(runDir, name) {
  const read = readRegular(join(runDir, name), KICKOFF_MAX_BYTES);
  if (!read.ok) return { ...read, reason: read.missing ? `kickoff ${name} not found` : `kickoff ${name} ${read.reason}` };
  if (CONTROL.test(read.text)) return { ok: false, missing: false, reason: `kickoff ${name} holds control characters` };
  if (!read.text.trim()) return { ok: false, missing: false, reason: `kickoff ${name} is empty` };
  return { ...read, text: read.text.trim() };
}

// A WAIT.done-* record with the same bytes means this wait was consumed already (and came back,
// for example from git).
/** @param {string} runDir @param {string} text */
function doneRecordFor(runDir, text) {
  for (const name of readdirSync(runDir).filter((n) => n.startsWith("WAIT.done-")).sort()) {
    const read = readRegular(join(runDir, name), WAIT_MAX_BYTES);
    if (read.ok && read.text === text) return name;
  }
  return null;
}

// RUN.md keeps exactly one RESUME HERE section; it must name the session the wait file says ended.
/** @param {string} runMd @param {string} session */
export function resumeNamesSession(runMd, session) {
  const lines = runMd.split("\n");
  const heads = lines.flatMap((line, i) => (/^## RESUME HERE\b/.test(line) ? [i] : []));
  if (heads.length !== 1) return false;
  let end = lines.length;
  for (let j = heads[0] + 1; j < lines.length; j++) if (/^## /.test(lines[j])) { end = j; break; }
  return lines.slice(heads[0], end).join("\n").includes(session);
}

// ------------------------------------------------------------------ tool replies
// Each command's JSON reply is parsed here, once, into the projection its consumers read.

/**
 * @typedef {{ error: string, code: string | null }} ToolError
 * @typedef {{ id: number | null, status: string | null, result: string | null }} BuildReply
 * @typedef {{ name: string | null, status: string | null }} EnvironmentReply
 * @typedef {{ id: number | null, status: string | null, environments: EnvironmentReply[] | null }} ReleaseReply
 * @typedef {{ kind: string, session: string | null, status: string | null }} AgentInPane
 * @typedef {{ paneId: string | null, label: string | null, cwd: string | null, agent: AgentInPane | null }} PaneReply
 * @typedef {{ shellPid: number | null, foregroundGroup: number | null, foreground: string[] }} ProcessReply
 * @typedef {AgentInPane & { paneId: string | null }} AgentReply
 */

/** @param {unknown} v @returns {number | null} */
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** @param {string[]} args @param {Pick<Deps, "run">} deps @returns {Promise<{ value: Record<string, unknown> } | ToolError>} */
async function azObject(args, deps) {
  const r = await deps.run("az", [...args, "-o", "json"], { timeoutMs: 120000 });
  if (r.code !== 0) {
    const first = (r.stderr || "").split("\n").find((line) => line.trim()) ?? "";
    return { error: `az exited ${r.code}: ${oneLine(first.trim()).slice(0, 200)}`, code: null };
  }
  const value = parseJson(r.stdout);
  if (value === undefined) return { error: "az printed no JSON", code: null };
  return isObject(value) ? { value } : { error: "az printed JSON that is not an object", code: null };
}

/** @param {BuildCondition} c @param {Pick<Deps, "run">} deps @returns {Promise<BuildReply | ToolError>} */
async function azRunShow(c, deps) {
  const r = await azObject(["pipelines", "runs", "show", "--id", String(c.runId), "--org", c.org, "--project", c.project], deps);
  if ("error" in r) return r;
  return { id: num(r.value.id), status: str(r.value.status), result: str(r.value.result) };
}

/** @param {ReleaseCondition} c @param {Pick<Deps, "run">} deps @returns {Promise<ReleaseReply | ToolError>} */
async function azReleaseShow(c, deps) {
  const r = await azObject(["pipelines", "release", "show", "--id", String(c.releaseId), "--org", c.org, "--project", c.project], deps);
  if ("error" in r) return r;
  const envs = r.value.environments;
  return {
    id: num(r.value.id),
    status: str(r.value.status),
    environments: Array.isArray(envs) ? envs.map((e) => ({ name: str(dig(e, "name")), status: str(dig(e, "status")) })) : null,
  };
}

/** @param {string} stderr */
function herdrErrorCode(stderr) {
  return str(dig(parseJson(stderr), "error", "code"));
}

/** @param {string[]} args @param {Pick<Deps, "run">} deps @param {number} [timeoutMs]
 *  @returns {Promise<{ value: unknown } | ToolError>} */
async function herdrJson(args, deps, timeoutMs = 60000) {
  const r = await deps.run("herdr", args, { timeoutMs });
  if (r.code !== 0) {
    const code = herdrErrorCode(r.stderr);
    return { error: code ?? `herdr exited ${r.code}`, code };
  }
  const value = parseJson(r.stdout);
  return value === undefined ? { error: "herdr printed no JSON", code: null } : { value };
}

/** @param {unknown} a @returns {AgentInPane | null} */
const agentInPane = (a) =>
  isObject(a) && a.agent != null ? { kind: String(a.agent), session: str(dig(a, "agent_session", "value")), status: str(a.agent_status) } : null;

/** @param {string} pane @param {Pick<Deps, "run">} deps @returns {Promise<PaneReply | ToolError>} */
async function herdrPaneGet(pane, deps) {
  const got = await herdrJson(["pane", "get", pane], deps);
  if ("error" in got) return got;
  const p = dig(got.value, "result", "pane");
  if (!isObject(p)) return { error: "unexpected pane get reply", code: null };
  return { paneId: str(p.pane_id), label: str(p.label), cwd: str(p.foreground_cwd), agent: agentInPane(p) };
}

/** @param {string} pane @param {Pick<Deps, "run">} deps @returns {Promise<ProcessReply | ToolError>} */
async function herdrProcessInfo(pane, deps) {
  const got = await herdrJson(["pane", "process-info", "--pane", pane], deps);
  if ("error" in got) return got;
  const pi = dig(got.value, "result", "process_info");
  if (!isObject(pi)) return { error: "unexpected process-info reply", code: null };
  const procs = Array.isArray(pi.foreground_processes) ? pi.foreground_processes : [];
  return {
    shellPid: num(pi.shell_pid),
    foregroundGroup: num(pi.foreground_process_group_id),
    foreground: procs.map((x) => str(dig(x, "name"))).filter((x) => x !== null),
  };
}

// `agent wait` (the next settled state) or `agent get` (the state now) for the pane's agent.
/** @param {"wait" | "get"} verb @param {string} pane @param {Pick<Deps, "run">} deps @returns {Promise<AgentReply | ToolError>} */
async function herdrAgent(verb, pane, deps) {
  const got = verb === "wait"
    ? await herdrJson(["agent", "wait", pane, "--timeout", "30000"], deps, 45000)
    : await herdrJson(["agent", "get", pane], deps);
  if ("error" in got) return got;
  const a = dig(got.value, "result", "agent");
  const inPane = agentInPane(a);
  return inPane ? { ...inPane, paneId: str(dig(a, "pane_id")) } : { error: "no agent in the reply", code: null };
}

// ------------------------------------------------------------------ conditions

/** @param {BuildCondition} c @param {Pick<Deps, "run">} deps @returns {Promise<ConditionState>} */
async function buildState(c, deps) {
  const r = await azRunShow(c, deps);
  if ("error" in r) return { state: "error", error: r.error };
  if (r.id !== c.runId) return { state: "error", error: `az returned another run than ${c.runId}` };
  if (!oneOf(BUILD_STATUS, r.status)) return { state: "error", error: `build ${c.runId} has unknown status ${show(r.status)}` };
  if (r.status !== "completed") return { state: "open", detail: `build ${c.runId} ${r.status}` };
  if (!oneOf(BUILD_RESULT, r.result)) return { state: "error", error: `build ${c.runId} completed with unknown result ${show(r.result)}` };
  return { state: "over", outcome: `Azure DevOps build ${c.runId} completed: ${r.result}` };
}

/** @param {ReleaseCondition} c @param {Pick<Deps, "run">} deps @returns {Promise<ConditionState>} */
async function releaseState(c, deps) {
  const r = await azReleaseShow(c, deps);
  if ("error" in r) return { state: "error", error: r.error };
  if (r.id !== c.releaseId) return { state: "error", error: `az returned another release than ${c.releaseId}` };
  if (!oneOf(RELEASE_STATUS, r.status)) return { state: "error", error: `release ${c.releaseId} has unknown status ${show(r.status)}` };
  if (!r.environments) return { state: "error", error: `release ${c.releaseId} has no environments list` };
  const named = c.environment !== undefined;
  const matches = named ? r.environments.filter((e) => e.name === c.environment) : r.environments;
  if (matches.length !== 1) {
    return {
      state: "error",
      error: named
        ? `release ${c.releaseId} has ${matches.length} environments named ${show(c.environment)}`
        : `release ${c.releaseId} has ${r.environments.length} environments; the wait file must name one`,
    };
  }
  const envStatus = matches[0].status;
  const which = named ? `environment ${show(c.environment)}` : "its only environment";
  if (oneOf(ENV_DONE, envStatus)) return { state: "over", outcome: `Azure DevOps release ${c.releaseId}, ${which}: ${envStatus}` };
  if (!oneOf(ENV_OPEN, envStatus)) return { state: "error", error: `release ${c.releaseId} ${which} has unknown status ${show(envStatus)}` };
  if (r.status === "abandoned") return { state: "over", outcome: `Azure DevOps release ${c.releaseId} abandoned; ${which} stayed ${envStatus}` };
  return { state: "open", detail: `release ${c.releaseId} ${which} ${envStatus}` };
}

// Anything not clearly finished, including every error, is not over.
/** @param {Condition} condition @param {Pick<Deps, "run" | "now">} deps @returns {Promise<ConditionState>} */
export async function conditionState(condition, deps) {
  switch (condition.kind) {
    case "time":
      return deps.now().getTime() >= Date.parse(condition.notBefore)
        ? { state: "over", outcome: `time ${condition.notBefore} reached` }
        : { state: "open", detail: `not before ${condition.notBefore}` };
    case "ado-build":
      return buildState(condition, deps);
    case "ado-release":
      return releaseState(condition, deps);
  }
}

// ------------------------------------------------------------------ the pane (herdr-relaunch.md)

/** @param {string} pane @param {Deps} deps @returns {Promise<PaneView>} */
export async function inspectPane(pane, deps) {
  const got = await herdrPaneGet(pane, deps);
  if ("error" in got) return { state: got.code === "pane_not_found" ? "missing" : "error", reason: got.error };
  if (got.paneId !== pane) return { state: "error", reason: "unexpected pane get reply" };
  const base = { label: got.label, cwd: got.cwd };
  if (got.agent) return { ...base, state: "agent", kind: got.agent.kind, session: got.agent.session, status: got.agent.status ?? "unknown" };
  const info = await herdrProcessInfo(pane, deps);
  if ("error" in info) return { state: "error", reason: info.error };
  if (info.shellPid === null) return { state: "error", reason: "unexpected process-info reply" };
  if (info.foregroundGroup !== info.shellPid) return { ...base, state: "busy", foreground: info.foreground.map(show).join(",") || "an unknown process" };
  return { ...base, state: "shell" };
}

/** @param {string | null} a @param {string} b */
function samePath(a, b) {
  try {
    return typeof a === "string" && realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** @param {string} reason @returns {Verdict} */
const refuse = (reason) => ({ action: "refuse", reason });

// Rule 0 (herdr-relaunch.md): act only on a shell prompt in the workspace, or on the ending
// session itself when it is idle or done.
/** @param {PaneView} view @param {Wait} wait @param {string} workspace @returns {Verdict} */
export function paneVerdict(view, wait, workspace) {
  if (view.state === "missing") return refuse(`pane ${wait.pane} not found`);
  if (view.state === "error") return refuse(`pane ${wait.pane} unreadable: ${view.reason}`);
  const label = `${wait.agent} (${wait.pane})`;
  if (view.label !== label) return refuse(`pane ${wait.pane} is labelled ${show(view.label)}, not "${label}"`);
  if (view.state === "busy") return refuse(`pane ${wait.pane} runs ${view.foreground}, not a shell prompt`);
  if (view.state === "shell") {
    return samePath(view.cwd, workspace) ? { action: "launch" } : refuse(`pane ${wait.pane} shell is in ${show(view.cwd)}, not ${workspace}`);
  }
  if (view.kind !== "claude") return refuse(`pane ${wait.pane} hosts ${show(view.kind)}, not claude`);
  if (view.session !== wait.endingSession) {
    return refuse(`stale wait: pane ${wait.pane} hosts session ${short(view.session)}, not the ending session ${short(wait.endingSession)}`);
  }
  if (view.status === "idle" || view.status === "done") return { action: "exit" };
  return refuse(`session ${short(view.session)} is ${show(view.status)}; not touched`);
}

// herdr-relaunch.md §1: bring the pane to a shell prompt in the workspace, typing /exit to the
// ending session when it is idle or done. `typed` says whether anything reached the pane.
/** @param {Wait} wait @param {string} workspace @param {Deps} deps
 *  @returns {Promise<{ ok: true } | { ok: false, typed: boolean, reason: string }>} */
async function clearPane(wait, workspace, deps) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const verdict = paneVerdict(await inspectPane(wait.pane, deps), wait, workspace);
    if (verdict.action === "launch") return { ok: true };
    if (verdict.action === "refuse") {
      return { ok: false, typed: attempt > 0, reason: attempt > 0 ? `after /exit: ${verdict.reason}` : verdict.reason };
    }
    if (attempt > 0) await deps.run("herdr", ["agent", "send-keys", wait.pane, "escape"]);
    await deps.run("herdr", ["agent", "prompt", wait.pane, "/exit"]);
    const out = await deps.run("herdr", ["pane", "wait-output", wait.pane, "--match", EXIT_MATCH, "--timeout", "30000"], { timeoutMs: 45000 });
    if (out.code !== 0) await deps.sleep(6000);
    // The agent can leave Herdr's view a moment before the shell is back in the foreground.
    for (let poll = 0; poll < 5 && (await inspectPane(wait.pane, deps)).state !== "shell"; poll++) await deps.sleep(2000);
  }
  const last = paneVerdict(await inspectPane(wait.pane, deps), wait, workspace);
  if (last.action === "launch") return { ok: true };
  return { ok: false, typed: true, reason: `the session did not close after /exit twice (${last.action === "refuse" ? last.reason : "still open"})` };
}

/** @param {string} pane @param {Deps} deps @returns {Promise<{ kind: string, session: string } | null>} */
async function newAgent(pane, deps) {
  for (let i = 0; i < 4; i++) {
    if (i > 0) await deps.sleep(5000);
    const a = await herdrAgent("wait", pane, deps);
    if (!("error" in a) && a.paneId === pane && a.session !== null) return { kind: a.kind, session: a.session };
  }
  return null;
}

/**
 * The lane launch command from <install>/bindings/team/lane-launch.txt: one line of at most
 * LAUNCH_MAX_BYTES, no control characters, a regular file. Throws when it is missing or invalid,
 * so a watcher never starts without the installation's own command.
 * @param {string} install @returns {string}
 */
export function readLaunchCommand(install) {
  const path = join(install, LAUNCH_FILE);
  const read = readRegular(path, LAUNCH_MAX_BYTES);
  if (!read.ok) throw new Error(read.missing ? `no lane launch command: write it, one line, to ${path}` : `${path} ${read.reason}`);
  const command = read.text.replace(/\r?\n$/, "");
  if (!command.trim() || command.includes("\n") || CONTROL.test(command)) {
    throw new Error(`${path} must hold one line, the lane launch command, with no control characters`);
  }
  return command;
}

// herdr-relaunch.md §1-§2. "refused": nothing was typed. "failed": something was typed and no
// new session came up. "launched": a new session whose id differs from the ending one.
/** @param {Wait} wait @param {string} workspace @param {string} launch @param {Deps} deps @returns {Promise<Relaunch>} */
export async function relaunch(wait, workspace, launch, deps) {
  const cleared = await clearPane(wait, workspace, deps);
  if (!cleared.ok) return { stage: cleared.typed ? "failed" : "refused", reason: cleared.reason };
  const ran = await deps.run("herdr", ["pane", "run", wait.pane, launch]);
  if (ran.code !== 0) return { stage: "failed", reason: `herdr pane run exited ${ran.code}` };
  await deps.sleep(20000);
  const agent = await newAgent(wait.pane, deps);
  if (!agent) return { stage: "failed", reason: "no session appeared in the pane after the launch" };
  if (agent.session === wait.endingSession) {
    return { stage: "failed", reason: `new session id equals the ending one (${short(agent.session)}): the launch text went into the old session` };
  }
  if (agent.kind !== "claude") return { stage: "failed", reason: `pane now hosts ${show(agent.kind)}, not claude` };
  return { stage: "launched", session: agent.session };
}

/** @param {string} pane @param {Deps} deps @returns {Promise<{ session: string | null, status: string }>} */
async function agentNow(pane, deps) {
  const a = await herdrAgent("get", pane, deps);
  return "error" in a ? { session: null, status: a.error } : { session: a.session, status: a.status ?? "unknown" };
}

// herdr-relaunch.md §3-§4: name the new session, send the kickoff, read its status back.
// "working" means the lane took the kickoff; so does "finished", where the prompt call succeeded and
// the same new session already ended its turn (a short kickoff). The kickoff is only sent to an idle or
// done session, and from those states herdr 0.9.1's `agent prompt --wait` exits 0 only after it has
// observed working or blocked (otherwise agent_prompt_stalled; see `herdr agent prompt --help`), so
// exit 0 is herdr's own evidence that the session took the prompt. Known limit (waits.md): a prompt
// someone else sends the new session between the status read and this call can be the turn herdr saw,
// for `working` and `finished` alike. Anything else is the controller's.
/** @param {Wait} wait @param {string} session @param {string} text @param {Deps} deps */
async function sendKickoff(wait, session, text, deps) {
  const renames = [
    await deps.run("herdr", ["agent", "rename", wait.pane, wait.agent]),
    await deps.run("herdr", ["pane", "rename", wait.pane, `${wait.agent} (${wait.pane})`]),
  ];
  const renamed = renames.every((r) => r.code === 0) ? "" : "; rename failed";
  const before = await agentNow(wait.pane, deps);
  if (before.session !== session || !["idle", "done"].includes(before.status)) {
    return `NOT SENT (session ${short(before.session)} is ${show(before.status)})${renamed}`;
  }
  const sent = await deps.run("herdr", ["agent", "prompt", wait.pane, text, "--wait", "--timeout", "60000"], { timeoutMs: 75000 });
  // --wait ends in "timeout" when the lane is still working after 60 s, which is the good case.
  const problem = sent.code === 0 ? null : herdrErrorCode(sent.stderr) ?? `exit ${sent.code}`;
  const after = await agentNow(wait.pane, deps);
  if ((problem === null || problem === "timeout") && after.status === "working") return `working${renamed}`;
  if (after.status === "blocked") return `blocked (a permission prompt in the new session)${renamed}`;
  if (problem === null && after.session === session && ["idle", "done"].includes(after.status)) {
    return `finished (the lane took the kickoff and ended its turn; status ${after.status})${renamed}`;
  }
  return `NOT CONFIRMED (${problem ? `${problem}; ` : ""}status ${show(after.status).replace(/"/g, "")})${renamed}`;
}

// ------------------------------------------------------------------ the watcher

// Shared by every watcher in this process: the turns on each installation's panes, and the claim
// files being acted on. Across processes, acquireLock keeps a single watcher.
/** @type {Map<string, Promise<unknown>>} */
const paneTurns = new Map();
/** @type {Set<string>} */
const activeClaims = new Set();

/** @param {string} install @param {string} pane @param {() => Promise<void>} fn */
function inPaneTurn(install, pane, fn) {
  const key = `${install}\n${pane}`;
  const turn = (paneTurns.get(key) ?? Promise.resolve()).then(fn);
  const tail = turn.catch(() => {});
  paneTurns.set(key, tail);
  tail.then(() => {
    if (paneTurns.get(key) === tail) paneTurns.delete(key);
  });
  return turn;
}

/**
 * One watcher per installation (acquireLock). Lanes are handled in parallel; waits that name the
 * same pane take turns. In `loop` mode a run directory's state is printed when it changes, each log event
 * is written once per wait file, and a wait whose launch failed is not retried by this process
 * until the wait file changes.
 * @param {{ install: string, deps: Deps, loop?: boolean }} options
 */
export function createWatcher({ install, deps, loop = false }) {
  const realInstall = realpathSync(install);
  const launch = readLaunchCommand(install);
  const workspace = dirname(realInstall);
  /** @type {Map<string, string>} */
  const printed = new Map();
  /** @type {Map<string, string>} */
  const logged = new Map();
  /** @type {Map<string, string>} */
  const failed = new Map();

  /**
   * Print a line for this run, and append it to the campaign log when `log` is set. `key`
   * groups messages that count as one event (an az error is one event whatever its text).
   * @param {Run} run @param {string} kind @param {string} message
   * `logSlot` dedupes the log apart from `slot`, which also tracks what the console last printed.
   * @param {{ log?: boolean, slot?: string, logSlot?: string, key?: string, digest?: string }} [opts]
   */
  function report(run, kind, message, { log = false, slot = "wait", logSlot = slot, key = message, digest = "" } = {}) {
    const line = oneLine(`${deps.now().toISOString()} ${runName(run)} ${kind} ${message}`);
    const id = `${run.runDir}|${slot}`;
    const logId = `${run.runDir}|${logSlot}`;
    if (!loop || printed.get(id) !== `${kind} ${message}`) {
      printed.set(id, `${kind} ${message}`);
      deps.print(line);
    }
    if (!log || (loop && logged.get(logId) === `${digest} ${kind} ${key}`)) return;
    try {
      appendLine(join(install, "campaigns", run.campaign, LOG_FILE), line);
      // Only a line that reached the log counts as logged, so a failed append is retried next pass.
      logged.set(logId, `${digest} ${kind} ${key}`);
    } catch (e) {
      deps.print(`${line} [${LOG_FILE} not written: ${/** @type {Error} */ (e).message}]`);
    }
  }

  // With one watcher process, a claim file nobody in this process is acting on was left by a
  // watcher that stopped mid-relaunch.
  /** @param {Run} run */
  function checkClaims(run) {
    for (const name of readdirSync(run.runDir)) {
      if (!name.startsWith("WAIT.claimed-")) continue;
      if (activeClaims.has(join(run.runDir, name))) report(run, "in-progress", `${name}: this watcher is relaunching the lane`, { slot: name });
      else report(run, "stale-claim", `${name}: a watcher stopped mid-relaunch; check the pane and RUN.md by hand, then rename it to WAIT.cancelled-<UTC>.json`, { slot: name, log: true });
    }
  }

  /** @param {Run} run */
  async function processRun(run) {
    checkClaims(run);
    const read = readRegular(join(run.runDir, WAIT_FILE), WAIT_MAX_BYTES);
    if (!read.ok) {
      if (!read.missing) return report(run, "invalid", `${WAIT_FILE} ${read.reason}`, { log: true });
      for (const slot of ["wait", "waiting"]) {
        printed.delete(`${run.runDir}|${slot}`);
        logged.delete(`${run.runDir}|${slot}`);
      }
      return;
    }
    const text = read.text;
    const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
    const parsed = parseWait(text, run);
    if (!parsed.ok) return report(run, "invalid", parsed.error, { log: true, digest });
    const wait = parsed.wait;
    const kickoff = readKickoff(run.runDir, wait.kickoff);
    if (!kickoff.ok) return report(run, "invalid", kickoff.reason, { log: true, digest });
    const done = doneRecordFor(run.runDir, text);
    if (done) return report(run, "stale", `this wait was already done (${done}); retire WAIT.json`, { log: true, digest });
    if (failed.get(run.runDir) === digest) {
      return report(run, "held", "its launch failed earlier in this watcher; not retried until WAIT.json changes or the watcher restarts", { log: true, digest });
    }
    // The lane writes WAIT.json last; a RUN.md or kickoff written after it belongs to a later session.
    const runMd = readRegular(join(run.runDir, "RUN.md"), RUN_MD_MAX_BYTES);
    if (!runMd.ok) return report(run, "stale", `RUN.md ${runMd.missing ? "is missing" : runMd.reason}`, { log: true, digest });
    for (const [name, file] of /** @type {const} */ ([["RUN.md", runMd], [wait.kickoff, kickoff]])) {
      if (file.mtimeMs > read.mtimeMs) {
        return report(run, "stale", `${name} changed after WAIT.json was written: a later session owns this target; retire the wait or have the lane register it again`, { log: true, digest });
      }
    }
    if (!resumeNamesSession(runMd.text, wait.endingSession)) {
      return report(run, "stale", `RUN.md has no single RESUME HERE naming session ${wait.endingSession}`, { log: true, digest });
    }
    const cond = await conditionState(wait.condition, deps);
    if (cond.state === "error") return report(run, "condition-error", cond.error, { log: true, key: "", digest });
    // Logged once per wait file in a loop, so the log shows a registered wait before it ends. Its own
    // log slot keeps it from resetting the once-only logging of errors and refusals for the same wait;
    // the console still prints each change of state.
    if (cond.state === "open") {
      // The condition read can take seconds; announce only a wait that is still the registered one.
      const again = readRegular(join(run.runDir, WAIT_FILE), WAIT_MAX_BYTES);
      if (!again.ok || createHash("sha256").update(again.text).digest("hex").slice(0, 16) !== digest) return;
      return report(run, "waiting", cond.detail, { log: true, logSlot: "waiting", key: "", digest });
    }
    const outcome = cond.outcome;
    await inPaneTurn(realInstall, wait.pane, () => claimAndAct(run, { wait, text, digest, kickoffText: kickoff.text, outcome }));
  }

  /**
   * Everything from the claim on: relaunch, then a done record, or the wait file put back.
   * @param {Run} run
   * @param {{ wait: Wait, text: string, digest: string, kickoffText: string, outcome: string }} w
   */
  async function claimAndAct(run, { wait, text, digest, kickoffText, outcome }) {
    const pre = paneVerdict(await inspectPane(wait.pane, deps), wait, workspace);
    if (pre.action === "refuse") return report(run, "refused", `${outcome}; ${pre.reason}`, { log: true, digest });
    // Claim: only one rename of WAIT.json can succeed, so only one pass acts on it.
    const claimed = join(run.runDir, `WAIT.claimed-${stamp(deps.now())}-${randomUUID().slice(0, 8)}.json`);
    try {
      renameSync(join(run.runDir, WAIT_FILE), claimed);
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return;
      throw e;
    }
    activeClaims.add(claimed);
    try {
      await act(run, { wait, text, digest, kickoffText, outcome, claimed });
    } finally {
      activeClaims.delete(claimed);
    }
  }

  /**
   * @param {Run} run
   * @param {{ wait: Wait, text: string, digest: string, kickoffText: string, outcome: string, claimed: string }} w
   */
  async function act(run, { wait, text, digest, kickoffText, outcome, claimed }) {
    const again = readRegular(claimed, WAIT_MAX_BYTES);
    if (!again.ok || again.text !== text) {
      return report(run, "changed", `WAIT.json changed while it was checked; left as ${restore(claimed, run.runDir)} for the next pass`);
    }
    /** @type {Relaunch} */
    let result;
    try {
      result = await relaunch(wait, workspace, launch, deps);
    } catch (e) {
      result = { stage: "failed", reason: `watcher error: ${/** @type {Error} */ (e).message}` };
    }
    if (result.stage !== "launched") {
      const back = restore(claimed, run.runDir);
      if (result.stage === "refused") return report(run, "refused", `${outcome}; ${result.reason}; nothing typed; wait file ${back}`, { log: true, digest });
      failed.set(run.runDir, digest);
      return report(run, "launch-failed", `${outcome}; ${result.reason}; wait file left as ${back}`, { log: true, digest });
    }
    failed.delete(run.runDir);
    let record;
    try {
      record = moveNoClobber(claimed, run.runDir, `WAIT.done-${stamp(deps.now())}`);
    } catch (e) {
      record = `not kept (claim file gone: ${/** @type {NodeJS.ErrnoException} */ (e).code ?? "error"})`;
    }
    report(run, "launched", `${outcome}; session ${short(wait.endingSession)} -> ${result.session}; kickoff next; record ${record}`, { log: true, slot: claimed });
    const prompt = `${kickoffText}\n\nWait over (lane-wait watcher, ${deps.now().toISOString()}): ${outcome}. Wait record: ${record} in this target's run directory.`;
    let kickoff;
    try {
      kickoff = await sendKickoff(wait, result.session, prompt, deps);
    } catch (e) {
      kickoff = `NOT CONFIRMED (watcher error: ${/** @type {Error} */ (e).message})`;
    }
    report(run, "kickoff", `${kickoff}; session ${result.session}`, { log: true, slot: claimed });
  }

  // Put the claimed file back as WAIT.json, or keep it as WAIT.failed-* if a new WAIT.json exists.
  /** @param {string} claimed @param {string} runDir */
  function restore(claimed, runDir) {
    try {
      linkSync(claimed, join(runDir, WAIT_FILE));
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
      return moveNoClobber(claimed, runDir, `WAIT.failed-${stamp(deps.now())}`);
    }
    unlinkSync(claimed);
    return WAIT_FILE;
  }

  async function checkOnce() {
    const campaigns = join(install, "campaigns");
    /** @type {Run[]} */
    const runs = realDirs(campaigns).flatMap((campaign) =>
      realDirs(join(campaigns, campaign)).map((target) => ({ campaign, target, runDir: join(campaigns, campaign, target) })));
    await Promise.all(runs.map((run) =>
      processRun(run).catch((e) => report(run, "error", `watcher error: ${/** @type {Error} */ (e).message}`, { log: true }))));
  }

  return { checkOnce };
}

/** @returns {Deps} */
export function defaultDeps() {
  return {
    run: runProgram,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
    print: (line) => console.log(line),
  };
}

const USAGE = "usage: lane-wait.mjs check [--install <dir>] | lane-wait.mjs loop --interval <seconds> [--install <dir>]";

/** @param {string[]} argv @param {Record<string, string | undefined>} env */
export function parseArgs(argv, env) {
  const [command, ...rest] = argv;
  if (command !== "check" && command !== "loop") throw new Error(USAGE);
  let install = env.FLEET_INSTALL;
  let interval = null;
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) throw new Error(USAGE);
    if (flag === "--install") install = value;
    else if (flag === "--interval" && command === "loop") interval = Number(value);
    else throw new Error(USAGE);
  }
  if (command === "loop" && !(Number.isInteger(interval) && Number(interval) >= MIN_INTERVAL_S)) {
    throw new Error(`loop needs --interval <seconds>, an integer of at least ${MIN_INTERVAL_S}`);
  }
  if (!install) throw new Error("set FLEET_INSTALL or pass --install <dir>");
  try {
    if (!lstatSync(join(install, "campaigns")).isDirectory()) throw new Error();
  } catch {
    throw new Error(`no campaigns/ directory under ${install}`);
  }
  return { command, install, interval };
}

/** @param {string[]} argv */
async function main(argv) {
  const { command, install, interval } = parseArgs(argv, process.env);
  const deps = defaultDeps();
  const lock = acquireLock(install);
  process.on("exit", lock.release);
  const stopIfLost = () => {
    const why = lock.lost();
    if (why) {
      console.error(why);
      process.exit(1);
    }
  };
  // Create both output streams now: once the terminal hangs up, creating one blocks for good on
  // the dead tty. Writes to a dead terminal fail; the log file still gets every event.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  const watcher = createWatcher({ install, deps, loop: command === "loop" });
  // A signal between passes stops at once; during a pass, the pass finishes first, so a relaunch
  // is never cut between the launch and its log lines. A second signal stops at once.
  let inPass = false;
  let stopping = false;
  for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) {
    process.on(signal, () => {
      if (signal === "SIGHUP") deps.print = () => {}; // the terminal is gone
      if (!inPass) process.exit(0); // between passes: a clean stop
      if (stopping) process.exit(128 + osConstants.signals[signal]); // a second signal: stop now
      stopping = true;
      deps.print(`lane-wait: ${signal}, stopping after this pass (send it again to stop now)`);
    });
  }
  if (command === "loop") deps.print(`${deps.now().toISOString()} lane-wait watching ${join(install, "campaigns")} every ${interval} s`);
  for (;;) {
    stopIfLost();
    inPass = true;
    try {
      await watcher.checkOnce();
    } catch (e) {
      deps.print(`${deps.now().toISOString()} lane-wait pass failed: ${/** @type {Error} */ (e).message}`);
    }
    inPass = false;
    if (stopping || command === "check") return;
    for (let waited = 0; waited < Number(interval); waited++) {
      await deps.sleep(1000);
      stopIfLost();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
