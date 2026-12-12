// adapters/ledger-sqlite/ledger.mjs
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import { redactValue, redactString } from "./redact.mjs";

export class ClaimConflict extends Error {}
export class HumanRequired extends Error {}
export class NotFound extends Error {}
export class AlreadyResolved extends Error {}
export const GATE_KINDS = ["scope", "repo-write", "publish", "communicate", "shared-env", "merge"];
// Human decisions about an item itself, stored as resolve rows with no open gate; never exit gates.
const ITEM_DECISIONS = ["close", "accept"];
// A withdraw closes a gate instance without answering it: stored as a resolve row with this
// decision, it ends the wait but never counts as an approval or a reject.
export const WITHDRAW = "withdraw";
const RESOLVE_DECISIONS = ["approve", "reject", WITHDRAW];

const SCHEMA = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
const TABLES = ["items", "deps", "claims", "attests", "gates"];

function ident(by, { allowDelegate = false } = {}) {
  const kinds = allowDelegate ? ["agent", "session", "human", "delegate"] : ["agent", "session", "human"];
  if (!by || typeof by.id !== "string" || !kinds.includes(by.kind)) {
    throw new TypeError(`by must be { id, kind: ${kinds.join("|")} }`);
  }
  return by;
}

/** Gate kinds only a human may resolve, delegation or not. */
export const HUMAN_ONLY_GATE_KINDS = ["merge", "scope"];
/** A gate whose question marks it Tier G (gates binding, test-write tiers) is human-only too. */
const TIER_G = /\bTier G\b/i;
/** Where a delegated resolve records its citation (the resolve row's otherwise unused question column). */
export const DELEGATION_PREFIX = "delegation: ";

export class DelegationRefused extends Error {}

export function openLedger({ path, workspaceRoot, now = () => new Date(), redactPatterns = [], delegations = [] }) {
  // Section headings of the gates binding that grant a delegation; a delegated resolve must cite one of them.
  const delegationSections = new Set(delegations.map((s) => String(s).trim()));
  const db = new DatabaseSync(path);
  // Adapter configuration for the SQLite backend, not part of the record shape:
  // wait for another process's write lock instead of failing with SQLITE_BUSY.
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(SCHEMA);
  db.exec("INSERT OR IGNORE INTO counters (name, n) VALUES ('seq', 0)");
  const iso = () => now().toISOString();
  const byIdem = (table, idem) => db.prepare(`SELECT * FROM ${table} WHERE idem = ?`).get(idem);
  const rowsFor = (table, item) => db.prepare(`SELECT * FROM ${table} WHERE item = ? ORDER BY seq`).all(item);

  function nextSeq() {
    db.exec("UPDATE counters SET n = n + 1 WHERE name = 'seq'");
    return db.prepare("SELECT n FROM counters WHERE name = 'seq'").get().n;
  }

  function create({ idem, title, campaign, target, phase, requiresReview = false, exitGates = [], blockedBy = [], discoveredFrom = null, proposed = false, by }) {
    ident(by);
    for (const k of exitGates) if (!GATE_KINDS.includes(k)) throw new TypeError(`bad exit gate ${k}`);
    const id = randomUUID();
    const at = iso();
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("items", idem);
      if (existing) { db.exec("ROLLBACK"); return { id: existing.id, created: false }; }
      // A dependency on a missing item would make every later ready() throw; refuse it up front.
      const exists = db.prepare(`SELECT 1 FROM items WHERE id = ?`);
      for (const dep of blockedBy) if (!exists.get(dep)) throw new NotFound(dep);
      db.prepare(`INSERT INTO items (id, idem, title, campaign, target, phase, requires_review, exit_gates, discovered_from, proposed, by_id, by_kind, at, seq)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, idem, title, campaign, target, phase, requiresReview ? 1 : 0, exitGates.length ? exitGates.join(",") : null,
          discoveredFrom, proposed ? 1 : 0, by.id, by.kind, at, nextSeq());
      for (const dep of blockedBy) {
        db.prepare(`INSERT INTO deps (id, idem, item, blocked_by, by_id, by_kind, at, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), `${idem}:dep:${dep}`, id, dep, by.id, by.kind, at, nextSeq());
      }
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    return { id, created: true };
  }

  // Append a dependency to an existing item: `item` stays blocked until `blockedBy` is verified.
  function addDependency({ idem, item, blockedBy, by }) {
    ident(by);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("deps", idem);
      if (existing) { db.exec("ROLLBACK"); return { id: existing.id, created: false }; }
      const exists = db.prepare(`SELECT 1 FROM items WHERE id = ?`);
      for (const id of [item, blockedBy]) if (!exists.get(id)) throw new NotFound(id);
      if (item === blockedBy) throw new Error("dependency cycle");
      // A cycle exists if item is already reachable from blockedBy along blocked_by edges.
      const edges = db.prepare(`SELECT blocked_by FROM deps WHERE item = ?`);
      const seen = new Set();
      const stack = [blockedBy];
      while (stack.length) {
        const at = stack.pop();
        if (at === item) throw new Error("dependency cycle");
        if (seen.has(at)) continue;
        seen.add(at);
        for (const { blocked_by } of edges.all(at)) stack.push(blocked_by);
      }
      const id = randomUUID();
      db.prepare(`INSERT INTO deps (id, idem, item, blocked_by, by_id, by_kind, at, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, idem, item, blockedBy, by.id, by.kind, iso(), nextSeq());
      db.exec("COMMIT");
      return { id, created: true };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function history(item) {
    const own = db.prepare(`SELECT * FROM items WHERE id = ?`).get(item);
    if (!own) throw new NotFound(item);
    const rows = [{ table: "items", ...own }];
    for (const t of TABLES.slice(1)) for (const r of rowsFor(t, item)) rows.push({ table: t, ...r });
    rows.sort((a, b) => a.seq - b.seq);
    return rows;
  }

  function claimState(item) {
    // Latest claim row with its latest renew and whether released.
    const rows = rowsFor("claims", item);
    const claims = rows.filter((r) => r.kind === "claim");
    if (!claims.length) return null;
    const last = claims[claims.length - 1];
    let leaseUntil = last.lease_until;
    let released = false;
    for (const r of rows) {
      if (r.ref !== last.id) continue;
      if (r.kind === "renew") leaseUntil = r.lease_until;
      if (r.kind === "release") released = true;
    }
    return { claimId: last.id, agent: last.agent, session: last.session, worktree: last.worktree, leaseUntil, released };
  }

  function liveClaim(item) {
    const c = claimState(item);
    if (!c || c.released) return null;
    if (c.leaseUntil <= iso()) return null;
    return { claimId: c.claimId, session: c.session, agent: c.agent, worktree: c.worktree, leaseUntil: c.leaseUntil };
  }

  function expiredClaims(session) {
    const now = iso();
    const items = db.prepare(`SELECT DISTINCT item FROM claims WHERE session = ? AND kind = 'claim'`).all(session);
    const out = [];
    for (const { item } of items) {
      const c = claimState(item);
      if (c && !c.released && c.session === session && c.leaseUntil <= now) out.push({ item, claimId: c.claimId, leaseUntil: c.leaseUntil });
    }
    return out;
  }

  const leaseFrom = (minutes) => new Date(now().getTime() + minutes * 60_000).toISOString();

  function claim({ idem, item, agent, session, worktree, leaseMinutes = 30, by }) {
    ident(by);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("claims", idem);
      if (existing) { db.exec("ROLLBACK"); return { claimId: existing.id, leaseUntil: existing.lease_until }; }
      if (liveClaim(item)) throw new ClaimConflict(`live claim on ${item}`);
      const id = randomUUID();
      const leaseUntil = leaseFrom(leaseMinutes);
      db.prepare(`INSERT INTO claims (id, idem, item, kind, ref, agent, session, worktree, lease_until, by_id, by_kind, at, seq)
                  VALUES (?, ?, ?, 'claim', NULL, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, idem, item, agent, session, worktree, leaseUntil, by.id, by.kind, iso(), nextSeq());
      db.exec("COMMIT");
      return { claimId: id, leaseUntil };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function renew({ idem, item, session, leaseMinutes = 30, by }) {
    ident(by);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("claims", idem);
      if (existing) { db.exec("ROLLBACK"); return { claimId: existing.ref, leaseUntil: existing.lease_until }; }
      const live = liveClaim(item);
      if (!live || live.session !== session) throw new ClaimConflict(`no live claim held by ${session} on ${item}`);
      const leaseUntil = leaseFrom(leaseMinutes);
      db.prepare(`INSERT INTO claims (id, idem, item, kind, ref, agent, session, worktree, lease_until, by_id, by_kind, at, seq)
                  VALUES (?, ?, ?, 'renew', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), idem, item, live.claimId, live.agent, session, live.worktree, leaseUntil, by.id, by.kind, iso(), nextSeq());
      db.exec("COMMIT");
      return { claimId: live.claimId, leaseUntil };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function release({ idem, item, session, by }) {
    ident(by);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("claims", idem);
      if (existing) { db.exec("ROLLBACK"); return { claimId: existing.ref }; }
      const c = claimState(item);
      if (!c || c.released || c.session !== session) throw new ClaimConflict(`no claim held by ${session} on ${item}`);
      db.prepare(`INSERT INTO claims (id, idem, item, kind, ref, agent, session, worktree, lease_until, by_id, by_kind, at, seq)
                  VALUES (?, ?, ?, 'release', ?, ?, ?, ?, NULL, ?, ?, ?, ?)`)
        .run(randomUUID(), idem, item, c.claimId, c.agent, session, c.worktree, by.id, by.kind, iso(), nextSeq());
      db.exec("COMMIT");
      return { claimId: c.claimId };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function attest({ idem, item, kind, body, evidence = [], session = null, by }) {
    ident(by);
    if (!["progress", "completion", "verdict", "surrender"].includes(kind)) throw new TypeError(`bad attest kind ${kind}`);
    // A verdict status() cannot read is refused, not stored silently (a {"verdict":"pass"} body hid a
    // checker pass for 10 days behind an open gate).
    if (kind === "verdict" && (typeof body?.role !== "string" || !["pass", "fail"].includes(body?.result)))
      throw new TypeError("verdict body needs role and result pass|fail");
    // The holder is the explicit session, or the session identity writing the attest. Records an
    // independent role files (an agent's verdict) have no holder and are never stale.
    const holder = session ?? (by.kind === "session" ? by.id : null);
    if (kind === "completion" && !holder) throw new TypeError("completion attests need a holder session");
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("attests", idem);
      if (existing) { db.exec("ROLLBACK"); return { id: existing.id, staleClaim: existing.stale_claim === 1 }; }
      let stale = false;
      if (holder) {
        const live = liveClaim(item);
        stale = !live || live.session !== holder;
      }
      const id = randomUUID();
      db.prepare(`INSERT INTO attests (id, idem, item, kind, body, evidence, stale_claim, by_id, by_kind, at, seq)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, idem, item, kind, JSON.stringify(redactValue(body ?? {}, redactPatterns)), JSON.stringify(evidence), stale ? 1 : 0, by.id, by.kind, iso(), nextSeq());
      db.exec("COMMIT");
      return { id, staleClaim: stale };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function openGates(item) {
    const rows = rowsFor("gates", item);
    const resolved = new Set(rows.filter((r) => r.kind === "resolve").map((r) => r.ref));
    return rows.filter((r) => r.kind === "open" && !resolved.has(r.id));
  }

  function status(item) {
    const own = db.prepare(`SELECT * FROM items WHERE id = ?`).get(item);
    if (!own) throw new NotFound(item);
    if (own.proposed && !accepted(item)) return "proposed";
    const attests = rowsFor("attests", item).filter((r) => !r.stale_claim);
    const last = attests[attests.length - 1];
    const gateRows = rowsFor("gates", item);
    if (gateRows.some((r) => r.kind === "resolve" && r.gate_kind === "close" && r.decision === "approve")) return "closed";
    const waiting = openGates(item);
    if (waiting.length) return `waiting:${waiting[0].gate_kind}`;
    if (last && last.kind === "surrender") return "surrendered";
    for (const d of rowsFor("deps", item)) {
      const s = status(d.blocked_by);
      if (s !== "verified" && s !== "closed") return "blocked";
    }
    const completions = attests.filter((r) => r.kind === "completion");
    if (!completions.length) return liveClaim(item) ? "claimed" : "open";
    const v = assess(own, attests, gateRows);
    if (v.checksOk && !v.rejected && !v.pending.length) return "verified";
    return "attested";
  }

  // The verification terms for an item with at least one (non-stale) completion.
  function assess(own, attests, gateRows) {
    const done = attests.filter((r) => r.kind === "completion").at(-1);
    // Gate decisions count per gate kind, and only when newer than the latest completion.
    // A reject of one kind stands until new work supersedes it; approving another kind never clears it.
    // A withdraw answered nothing, so it neither approves nor masks an earlier reject of its kind.
    const resolves = gateRows.filter((r) => r.kind === "resolve" && !ITEM_DECISIONS.includes(r.gate_kind) && r.decision !== WITHDRAW && r.seq > done.seq);
    const latestByKind = new Map();
    for (const r of resolves) latestByKind.set(r.gate_kind, r);
    const rejected = [...latestByKind.values()].some((r) => r.decision === "reject");
    // Every exit gate the phase declared needs a human approval after the latest completion.
    const declared = own.exit_gates ? own.exit_gates.split(",") : [];
    const pending = declared.filter((k) => !resolves.some((r) => r.gate_kind === k && r.decision === "approve"));
    const evidence = JSON.parse(done.evidence);
    const allExist = evidence.every((p) => existsSync(resolvePath(workspaceRoot, p)));
    const after = attests.filter((r) => r.kind === "verdict" && r.seq > done.seq).map((r) => ({ ...r, body: JSON.parse(r.body), evidence: JSON.parse(r.evidence) }));
    const lastVerdict = (role) => after.filter((r) => r.body.role === role).at(-1);
    // A verdict counts only when every evidence path it lists exists, like a completion: a pass that
    // cites a checks file never written is not a pass (seen in an early smoke run).
    const passed = (v) => v?.body.result === "pass" && v.evidence.every((p) => existsSync(resolvePath(workspaceRoot, p)));
    const checkerOk = passed(lastVerdict("checker"));
    const reviewerOk = !own.requires_review || passed(lastVerdict("reviewer"));
    return { checksOk: allExist && checkerOk && reviewerOk, rejected, pending };
  }

  // Declared exit gates (in declared order) still owed an approval, for an item whose work is done:
  // it is attested (so it has a completion and no gate is open), every check passes, and no gate kind
  // was rejected since the completion. The orchestrator opens the first of these next; [] otherwise.
  function pendingGates(item) {
    if (status(item) !== "attested") return [];
    const own = db.prepare(`SELECT * FROM items WHERE id = ?`).get(item);
    const v = assess(own, rowsFor("attests", item).filter((r) => !r.stale_claim), rowsFor("gates", item));
    return v.checksOk && !v.rejected ? v.pending : [];
  }

  const INS_GATE = `INSERT INTO gates (id, idem, item, kind, ref, gate_kind, question, decision, quoted_approval, by_id, by_kind, at, seq)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  // All gate events share one idem namespace. A repeated idem replays only the same event (same
  // operation, target and identity); anything else is refused, never answered with another row.
  function replayOf(existing, expect) {
    for (const [col, v] of Object.entries(expect)) {
      if (existing[col] !== v) throw new Error("this idem is already used by a different gate event");
    }
    return existing;
  }

  function gate({ idem, item, gateKind, question, by }) {
    ident(by);
    if (!GATE_KINDS.includes(gateKind)) throw new TypeError(`bad gateKind ${gateKind}`);
    // An empty gate asks the human nothing; it could only be closed with a recorded reject (T6).
    if (typeof question !== "string" || !question.trim()) throw new TypeError("question is required (a gate with no question asks nothing)");
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("gates", idem);
      if (existing) {
        replayOf(existing, { kind: "open", item, gate_kind: gateKind, question: redactString(question, redactPatterns), by_id: by.id, by_kind: by.kind });
        db.exec("ROLLBACK"); return { gateId: existing.id, openedAt: existing.at };
      }
      const id = randomUUID();
      const at = iso();
      db.prepare(INS_GATE).run(id, idem, item, "open", null, gateKind, redactString(question, redactPatterns), null, null, by.id, by.kind, at, nextSeq());
      const live = liveClaim(item);
      if (live) {
        db.prepare(`INSERT INTO claims (id, idem, item, kind, ref, agent, session, worktree, lease_until, by_id, by_kind, at, seq)
                    VALUES (?, ?, ?, 'release', ?, ?, ?, ?, NULL, ?, ?, ?, ?)`)
          .run(randomUUID(), `${idem}:release`, item, live.claimId, live.agent, live.session, live.worktree, by.id, by.kind, iso(), nextSeq());
      }
      db.exec("COMMIT");
      // openedAt is the stored time; the gate log copies it, never a typed time (T7).
      return { gateId: id, openedAt: at };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function resolve({ idem, gate: gateId, decision, quotedApproval, delegation, by }) {
    ident(by, { allowDelegate: true });
    if (by.kind !== "human" && by.kind !== "delegate") throw new HumanRequired("only a human, or a delegate under a binding delegation, resolves a gate");
    if (by.kind === "delegate") {
      const cited = String(delegation ?? "").trim();
      if (!cited) throw new DelegationRefused("a delegated resolve must cite the delegation (a section of the gates binding)");
      if (!delegationSections.has(cited)) throw new DelegationRefused(`no section "${cited}" in the gates binding`);
    } else if (delegation !== undefined && delegation !== null) {
      throw new TypeError("delegation is only for a delegated resolve");
    }
    if (!["approve", "reject"].includes(decision)) throw new TypeError(`bad decision ${decision}`);
    if (!quotedApproval || !quotedApproval.trim()) throw new TypeError("quotedApproval is required");
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("gates", idem);
      if (existing) {
        replayOf(existing, { kind: "resolve", ref: gateId, decision, quoted_approval: redactString(quotedApproval, redactPatterns),
          question: by.kind === "delegate" ? DELEGATION_PREFIX + String(delegation).trim() : null, by_id: by.id, by_kind: by.kind });
        db.exec("ROLLBACK"); return { id: existing.id, at: existing.at };
      }
      const open = db.prepare(`SELECT * FROM gates WHERE id = ? AND kind = 'open'`).get(gateId);
      if (!open) throw new NotFound(gateId);
      if (db.prepare(`SELECT 1 FROM gates WHERE kind = 'resolve' AND ref = ?`).get(gateId)) throw new AlreadyResolved(gateId);
      if (by.kind === "delegate" && (HUMAN_ONLY_GATE_KINDS.includes(open.gate_kind) || TIER_G.test(open.question ?? ""))) {
        throw new HumanRequired(`a ${open.gate_kind} gate${TIER_G.test(open.question ?? "") ? " marked Tier G" : ""} is human-only; a delegation does not cover it`);
      }
      const id = randomUUID();
      const citation = by.kind === "delegate" ? DELEGATION_PREFIX + String(delegation).trim() : null;
      const at = iso();
      db.prepare(INS_GATE).run(id, idem, open.item, "resolve", gateId, open.gate_kind, citation, decision, redactString(quotedApproval, redactPatterns), by.id, by.kind, at, nextSeq());
      db.exec("COMMIT");
      return { id, at };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  // Withdraw a gate nobody has answered (opened by mistake, a duplicate, the wrong question). Only a
  // human or the gate's opener (same by_id and by_kind as the open row) may; never a delegate. The
  // gate stops waiting and the item's status is computed as if it had never opened: a declared
  // exit gate stays owed, an earlier reject still stands. One withdraw or one answer per instance.
  function withdraw({ idem, gate: gateId, reason, by }) {
    ident(by, { allowDelegate: true });
    if (by.kind === "delegate") throw new HumanRequired("a delegate cannot withdraw a gate; a human or the gate's opener does");
    if (typeof reason !== "string" || !reason.trim()) throw new TypeError("reason is required");
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("gates", idem);
      if (existing) {
        replayOf(existing, { kind: "resolve", ref: gateId, decision: WITHDRAW, quoted_approval: redactString(reason, redactPatterns), by_id: by.id, by_kind: by.kind });
        db.exec("ROLLBACK"); return { id: existing.id, at: existing.at };
      }
      const open = db.prepare(`SELECT * FROM gates WHERE id = ? AND kind = 'open'`).get(gateId);
      if (!open) throw new NotFound(gateId);
      if (db.prepare(`SELECT 1 FROM gates WHERE kind = 'resolve' AND ref = ?`).get(gateId)) throw new AlreadyResolved(gateId);
      const opener = by.id === open.by_id && by.kind === open.by_kind;
      if (by.kind !== "human" && !opener) throw new HumanRequired("only a human or the gate's opener withdraws a gate");
      const id = randomUUID();
      const at = iso();
      db.prepare(INS_GATE).run(id, idem, open.item, "resolve", gateId, open.gate_kind, null, WITHDRAW, redactString(reason, redactPatterns), by.id, by.kind, at, nextSeq());
      db.exec("COMMIT");
      return { id, at };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function close({ idem, item, by }) {
    ident(by);
    if (by.kind !== "human") throw new HumanRequired("only a human closes an item");
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("gates", idem);
      if (existing) {
        replayOf(existing, { kind: "resolve", ref: null, gate_kind: "close", decision: "approve", item, by_id: by.id, by_kind: by.kind });
        db.exec("ROLLBACK"); return { id: existing.id };
      }
      if (status(item) !== "verified") throw new Error(`cannot close ${item}: status is ${status(item)}`);
      const id = randomUUID();
      db.prepare(INS_GATE).run(id, idem, item, "resolve", null, "close", null, "approve", "closed", by.id, by.kind, iso(), nextSeq());
      db.exec("COMMIT");
      return { id };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  // Human triage of a proposed item: the human's own words take it out of `proposed`, after which
  // it is an ordinary item (open, blocked, claimed, ... verified). Stored like `close`, as a resolve
  // row with gate_kind "accept": quoted_approval holds the human's words verbatim, question holds
  // where and when they were typed (a relayed answer names the source session and timestamp).
  function accepted(item) {
    return rowsFor("gates", item).some((r) => r.kind === "resolve" && r.gate_kind === "accept" && r.decision === "approve");
  }

  function accept({ idem, item, quotedApproval, source, by }) {
    ident(by);
    if (by.kind !== "human") throw new HumanRequired("only a human accepts a proposed item");
    if (!quotedApproval || !quotedApproval.trim()) throw new TypeError("quotedApproval is required");
    if (!source || !source.trim()) throw new TypeError("source is required (where and when the human typed the words)");
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = byIdem("gates", idem);
      if (existing) {
        replayOf(existing, { kind: "resolve", ref: null, gate_kind: "accept", decision: "approve", item, quoted_approval: redactString(quotedApproval, redactPatterns),
          question: redactString(source, redactPatterns), by_id: by.id, by_kind: by.kind });
        db.exec("ROLLBACK"); return { id: existing.id };
      }
      const own = db.prepare(`SELECT proposed FROM items WHERE id = ?`).get(item);
      if (!own) throw new NotFound(item);
      if (!own.proposed) throw new Error(`cannot accept ${item}: it was not filed proposed`);
      if (accepted(item)) throw new Error(`cannot accept ${item}: already accepted`);
      const id = randomUUID();
      db.prepare(INS_GATE).run(id, idem, item, "resolve", null, "accept", redactString(source, redactPatterns), "approve",
        redactString(quotedApproval, redactPatterns), by.id, by.kind, iso(), nextSeq());
      db.exec("COMMIT");
      return { id };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  function ready({ campaign } = {}) {
    const rows = campaign
      ? db.prepare(`SELECT id, title, campaign, target, phase FROM items WHERE campaign = ? ORDER BY seq`).all(campaign)
      : db.prepare(`SELECT id, title, campaign, target, phase FROM items ORDER BY seq`).all();
    return rows.filter((r) => status(r.id) === "open");
  }

  // Work that stopped short of verified and that nobody holds: a rejected gate or a failed check
  // leaves an item attested, a surrender leaves it surrendered; neither shows in ready().
  function rework({ campaign } = {}) {
    const rows = campaign
      ? db.prepare(`SELECT id, title, campaign, target, phase FROM items WHERE campaign = ? ORDER BY seq`).all(campaign)
      : db.prepare(`SELECT id, title, campaign, target, phase FROM items ORDER BY seq`).all();
    const out = [];
    for (const r of rows) {
      const s = status(r.id);
      // An attested item that only owes its next declared gate waits for that gate, not for rework.
      if ((s === "attested" || s === "surrendered") && !liveClaim(r.id) && !pendingGates(r.id).length) out.push({ ...r, status: s });
    }
    return out;
  }

  // Items owing their next declared gate, for cold recovery (a crash after an approval and before
  // the next gate opened leaves the item in neither ready, rework nor waiting).
  function gatesOwed({ campaign } = {}) {
    const rows = campaign
      ? db.prepare(`SELECT id, title, campaign, target, phase FROM items WHERE campaign = ? ORDER BY seq`).all(campaign)
      : db.prepare(`SELECT id, title, campaign, target, phase FROM items ORDER BY seq`).all();
    const out = [];
    for (const r of rows) { const pending = pendingGates(r.id); if (pending.length) out.push({ ...r, pending }); }
    return out;
  }

  function waitingGates({ campaign } = {}) {
    const items = campaign
      ? db.prepare(`SELECT id FROM items WHERE campaign = ? ORDER BY seq`).all(campaign)
      : db.prepare(`SELECT id FROM items ORDER BY seq`).all();
    const out = [];
    for (const { id } of items) for (const g of openGates(id)) out.push({ gateId: g.id, item: id, gateKind: g.gate_kind, question: g.question, openedAt: g.at });
    return out;
  }

  // All five reads run in one read transaction, so the export is a single snapshot: a row written
  // by another process between two table reads can never appear without the rows it refers to.
  function exportJsonl() {
    const lines = [];
    db.exec("BEGIN");
    try {
      for (const t of TABLES) for (const r of db.prepare(`SELECT * FROM ${t} ORDER BY seq`).all()) lines.push(JSON.stringify({ table: t, ...r }));
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    return lines.join("\n") + "\n";
  }

  const columnsOf = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const REFS = { deps: ["item", "blocked_by"], claims: ["item"], attests: ["item"], gates: ["item"] };

  // Import validates every record before any is kept; one bad line throws and rolls back the lot.
  // Errors name the line, never its content.
  function importJsonl(text) {
    let inserted = 0, skipped = 0, maxSeq = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      const records = [];
      const lines = text.split("\n");
      for (let n = 0; n < lines.length; n++) {
        const line = lines[n];
        if (!line.trim()) continue;
        let parsed;
        // Never echo the line: JSON.parse's message quotes the input, which may hold a secret.
        try { parsed = JSON.parse(line); } catch { throw new SyntaxError(`import line ${n + 1} is not valid JSON`); }
        const { table, ...row } = parsed;
        if (!TABLES.includes(table)) throw new TypeError(`import line ${n + 1}: unknown table`);
        const known = columnsOf(table);
        if (Object.keys(row).some((c) => !known.has(c))) throw new TypeError(`import line ${n + 1}: unknown column for ${table}`);
        if (!Number.isInteger(row.seq)) throw new TypeError(`import line ${n + 1}: seq must be an integer`);
        // close and accept are item decisions: always an approve with no gate reference.
        if (table === "gates" && row.kind === "resolve" && ITEM_DECISIONS.includes(row.gate_kind) && (row.decision !== "approve" || row.ref != null)) {
          throw new TypeError(`import line ${n + 1}: a ${row.gate_kind} row must be an approve with no ref`);
        }
        if (table === "gates" && row.kind === "resolve" && !RESOLVE_DECISIONS.includes(row.decision)) {
          throw new TypeError(`import line ${n + 1}: a resolve decision must be ${RESOLVE_DECISIONS.join(" | ")}`);
        }
        if (table === "gates" && row.kind === "resolve" && row.decision === WITHDRAW) {
          // A human's withdraw passes here; an opener's is checked against its open row below.
          if (row.by_kind !== "human" && row.by_kind !== "session" && row.by_kind !== "agent") {
            throw new HumanRequired(`import line ${n + 1}: a withdraw must be by a human or the gate's opener`);
          }
        } else if (table === "gates" && row.kind === "resolve" && row.by_kind !== "human") {
          const delegated = row.by_kind === "delegate" && typeof row.question === "string" && row.question.startsWith(DELEGATION_PREFIX)
            && !HUMAN_ONLY_GATE_KINDS.includes(row.gate_kind) && !["close", "accept"].includes(row.gate_kind);
          if (!delegated) throw new HumanRequired(`import line ${n + 1}: a resolve must be by a human, or a delegate citing a delegation`);
        }
        records.push({ n: n + 1, table, row });
      }
      // A duplicate id or idem would be validated here and then skipped or collide on insert.
      const seenKeys = new Set();
      for (const { n, table, row } of records) {
        for (const col of ["id", "idem"]) {
          const key = `${table}\0${col}\0${row[col]}`;
          if (seenKeys.has(key)) throw new TypeError(`import line ${n}: duplicate ${col} in ${table}`);
          seenKeys.add(key);
        }
      }
      const importedItems = new Set(records.filter((r) => r.table === "items").map((r) => r.row.id));
      const itemExists = db.prepare(`SELECT 1 FROM items WHERE id = ?`);
      for (const { n, table, row } of records) {
        for (const col of REFS[table] ?? []) {
          if (!importedItems.has(row[col]) && !itemExists.get(row[col])) throw new NotFound(`import line ${n}: ${col} refers to an item not in the import or the ledger`);
        }
      }
      // A withdraw refers to an open gate of the same item and kind, and is by a human or that
      // gate's opener. Each gate instance takes at most one resolve (answer or withdraw), as live.
      // Only open rows that will be inserted count; one whose idem the ledger already holds is skipped.
      const importedOpens = new Map(records.filter((r) => r.table === "gates" && r.row.kind === "open" && !byIdem("gates", r.row.idem)).map((r) => [r.row.id, r.row]));
      const ledgerOpen = db.prepare(`SELECT * FROM gates WHERE id = ? AND kind = 'open'`);
      const ledgerResolved = db.prepare(`SELECT 1 FROM gates WHERE kind = 'resolve' AND ref = ?`);
      const resolvedRefs = new Set();
      for (const { n, table, row } of records) {
        if (table !== "gates" || row.kind !== "resolve" || row.ref === null || row.ref === undefined) {
          if (table === "gates" && row.kind === "resolve" && row.decision === WITHDRAW) throw new NotFound(`import line ${n}: a withdraw must refer to an open gate`);
          continue;
        }
        if (byIdem("gates", row.idem)) continue; // already in the ledger: skipped below, as before
        if (resolvedRefs.has(row.ref) || ledgerResolved.get(row.ref)) throw new AlreadyResolved(`import line ${n}: a gate instance takes one resolve`);
        resolvedRefs.add(row.ref);
        if (row.decision !== WITHDRAW) continue;
        // A gate already in the ledger wins: an imported row with its idem is skipped, not kept.
        const open = ledgerOpen.get(row.ref) ?? importedOpens.get(row.ref);
        if (!open || open.item !== row.item || open.gate_kind !== row.gate_kind) throw new NotFound(`import line ${n}: a withdraw must refer to an open gate of its item and kind`);
        if (row.by_kind !== "human" && (open.by_id !== row.by_id || open.by_kind !== row.by_kind)) {
          throw new HumanRequired(`import line ${n}: a withdraw must be by a human or the gate's opener`);
        }
      }
      for (const { table, row } of records) {
        if (row.seq > maxSeq) maxSeq = row.seq;
        if (byIdem(table, row.idem)) { skipped++; continue; }
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => row[c]));
        inserted++;
      }
      // Keep later local writes from colliding with imported seq values.
      db.prepare("UPDATE counters SET n = ? WHERE name = 'seq' AND n < ?").run(maxSeq, maxSeq);
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    return { inserted, skipped };
  }

  const api = { db, exportJsonl, importJsonl, create, addDependency, history, claim, renew, release, liveClaim, expiredClaims, attest, gate, resolve, withdraw, close, accept, ready, rework, pendingGates, gatesOwed, waitingGates, status, _openGates: openGates, _claimState: claimState, _nextSeq: nextSeq, _iso: iso, _byIdem: byIdem, _rowsFor: rowsFor, _ident: ident, _workspaceRoot: workspaceRoot, _existsSync: existsSync, _resolvePath: resolvePath, _uuid: randomUUID };
  return api;
}
