// adapters/ledger-sqlite/test/withdraw.test.mjs
// T6: `gate` refuses an empty question; a gate with no answer can be withdrawn by a human or its
// opener, and a withdraw never counts as an approval or a reject.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { openLedger, HumanRequired, AlreadyResolved, NotFound } from "../ledger.mjs";

const agent = { id: "worker", kind: "agent" };
const checker = { id: "checker", kind: "agent" };
const s1 = { id: "sess-1", kind: "session" };
const s2 = { id: "sess-2", kind: "session" };
const human = { id: "owner", kind: "human" };

function verifiedItem({ exitGates = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const L = openLedger({ path: ":memory:", workspaceRoot: root });
  const item = L.create({ idem: "i", title: "release", campaign: "c", target: "x", phase: "6-release", exitGates, by: agent }).id;
  writeFileSync(join(root, "e.txt"), "");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  return { L, item, root };
}

const gateRows = (L, item) => L.history(item).filter((r) => r.table === "gates");

// --- T6a: empty question ---

test("gate refuses an empty, whitespace-only or missing question; nothing is stored", () => {
  const { L, item } = verifiedItem();
  for (const question of ["", "   ", "\n\t ", undefined, null]) {
    assert.throws(() => L.gate({ idem: `g-${String(question)}`, item, gateKind: "publish", question, by: s1 }), /question is required/);
  }
  assert.deepEqual(gateRows(L, item), []);
  assert.equal(L.status(item), "verified");
});

test("CLI: gate --question with an empty or blank value exits 1 with a clear error", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-cli-"));
  const db = join(dir, "l.db");
  const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));
  const run = (...a) => JSON.parse(execFileSync("node", [cli, ...a, "--db", db, "--root", dir], { encoding: "utf8" }));
  const runErr = (...a) => { try { execFileSync("node", [cli, ...a, "--db", db, "--root", dir], { encoding: "utf8", stdio: "pipe" }); return ""; } catch (e) { return String(e.stderr); } };
  const s = ["--by-id", "s", "--by-kind", "session"];
  const item = run("create", "--idem", "i", "--title", "t", "--campaign", "c", "--target", "x", "--phase", "p", ...s).id;
  assert.match(runErr("gate", "--idem", "g0", "--item", item, "--gate-kind", "scope", "--question", "", ...s), /^TypeError: question is required/);
  assert.match(runErr("gate", "--idem", "g1", "--item", item, "--gate-kind", "scope", "--question", "   ", ...s), /^TypeError: question is required/);
  assert.deepEqual(run("waiting"), []);
  assert.equal(run("status", "--item", item).status, "open");
});

// --- T6b: withdraw ---

test("the opener withdraws an unanswered gate: it stops waiting and the item returns to its prior status", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  assert.equal(L.status(item), "waiting:publish");
  const w = L.withdraw({ idem: "w1", gate: g.gateId, reason: "duplicate of an open gate", by: s1 });
  assert.ok(w.id);
  assert.equal(L.status(item), "verified");
  assert.deepEqual(L.waitingGates({ campaign: "c" }), []);
  const row = gateRows(L, item).find((r) => r.kind === "resolve");
  assert.equal(row.decision, "withdraw");
  assert.equal(row.ref, g.gateId);
  assert.equal(row.gate_kind, "publish");
  assert.equal(row.quoted_approval, "duplicate of an open gate");
  assert.deepEqual([row.by_id, row.by_kind], ["sess-1", "session"]);
});

test("a human withdraws a gate someone else opened", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "scope", question: "scope?", by: s1 });
  L.withdraw({ idem: "w1", gate: g.gateId, reason: "Owner: opened by mistake", by: human });
  assert.equal(L.status(item), "verified");
});

test("anyone else (another session, an agent, a delegate) cannot withdraw; the gate stays open", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  assert.throws(() => L.withdraw({ idem: "w1", gate: g.gateId, reason: "x", by: s2 }), HumanRequired);
  assert.throws(() => L.withdraw({ idem: "w2", gate: g.gateId, reason: "x", by: agent }), HumanRequired);
  // Same id, different kind is not the opener.
  assert.throws(() => L.withdraw({ idem: "w3", gate: g.gateId, reason: "x", by: { id: "sess-1", kind: "agent" } }), HumanRequired);
  assert.throws(() => L.withdraw({ idem: "w4", gate: g.gateId, reason: "x", by: { id: "controller", kind: "delegate" } }), HumanRequired);
  assert.equal(L.status(item), "waiting:publish");
  assert.equal(gateRows(L, item).filter((r) => r.kind === "resolve").length, 0);
});

test("withdraw needs a reason and an existing open gate", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  for (const reason of ["", "  ", undefined]) assert.throws(() => L.withdraw({ idem: `w-${String(reason)}`, gate: g.gateId, reason, by: s1 }), /reason is required/);
  assert.throws(() => L.withdraw({ idem: "w9", gate: "no-such-gate", reason: "x", by: human }), NotFound);
  assert.equal(L.status(item), "waiting:publish");
});

test("a gate cannot be withdrawn twice, after it was answered, or answered after it was withdrawn", () => {
  const { L, item } = verifiedItem();
  const g1 = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.withdraw({ idem: "w1", gate: g1.gateId, reason: "dup", by: s1 });
  assert.throws(() => L.withdraw({ idem: "w2", gate: g1.gateId, reason: "dup again", by: human }), AlreadyResolved);
  assert.throws(() => L.resolve({ idem: "r1", gate: g1.gateId, decision: "approve", quotedApproval: "yes", by: human }), AlreadyResolved);
  const g2 = L.gate({ idem: "g2", item, gateKind: "publish", question: "push now?", by: s1 });
  L.resolve({ idem: "r2", gate: g2.gateId, decision: "reject", quotedApproval: "no", by: human });
  assert.throws(() => L.withdraw({ idem: "w3", gate: g2.gateId, reason: "undo the reject", by: s1 }), AlreadyResolved);
  assert.throws(() => L.withdraw({ idem: "w4", gate: g2.gateId, reason: "undo the reject", by: human }), AlreadyResolved);
  assert.equal(L.status(item), "attested", "the reject still stands");
});

test("withdraw is idempotent by idem", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  const a = L.withdraw({ idem: "w1", gate: g.gateId, reason: "dup", by: s1 });
  assert.equal(L.withdraw({ idem: "w1", gate: g.gateId, reason: "dup", by: s1 }).id, a.id);
  assert.equal(gateRows(L, item).filter((r) => r.kind === "resolve").length, 1);
});

test("withdraw is not an approval: a declared exit gate stays owed and the item stays attested", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish"] });
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.withdraw({ idem: "w1", gate: g.gateId, reason: "wrong question", by: s1 });
  assert.equal(L.status(item), "attested");
  assert.deepEqual(L.pendingGates(item), ["publish"]);
  assert.deepEqual(L.gatesOwed({ campaign: "c" }).map((r) => r.id), [item]);
  assert.deepEqual(L.rework({ campaign: "c" }), [], "an owed gate is not rework");
  // A fresh gate instance can then be opened and approved.
  const g2 = L.gate({ idem: "g2", item, gateKind: "publish", question: "push 0123abcd?", by: s1 });
  L.resolve({ idem: "r2", gate: g2.gateId, decision: "approve", quotedApproval: "yes", by: human });
  assert.equal(L.status(item), "verified");
});

test("withdraw is not a reject: the item does not go to rework", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish", "communicate"] });
  const p = L.gate({ idem: "gp", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "rp", gate: p.gateId, decision: "approve", quotedApproval: "yes push", by: human });
  const c = L.gate({ idem: "gc", item, gateKind: "communicate", question: "send?", by: s1 });
  L.withdraw({ idem: "wc", gate: c.gateId, reason: "dup", by: s1 });
  assert.deepEqual(L.pendingGates(item), ["communicate"]);
  assert.deepEqual(L.rework({ campaign: "c" }), []);
  assert.equal(L.status(item), "attested");
});

test("a withdraw after a reject of the same kind does not clear the reject", () => {
  const { L, item } = verifiedItem();
  const g1 = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g1.gateId, decision: "reject", quotedApproval: "not yet", by: human });
  const g2 = L.gate({ idem: "g2", item, gateKind: "publish", question: "push now?", by: s1 });
  L.withdraw({ idem: "w2", gate: g2.gateId, reason: "dup", by: s1 });
  assert.equal(L.status(item), "attested", "the publish reject still stands");
  assert.deepEqual(L.rework({ campaign: "c" }).map((r) => r.id), [item]);
});

test("a withdraw after an approve of the same kind does not clear the approve", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish"] });
  const g1 = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g1.gateId, decision: "approve", quotedApproval: "yes", by: human });
  assert.equal(L.status(item), "verified");
  const g2 = L.gate({ idem: "g2", item, gateKind: "publish", question: "push again?", by: s1 });
  L.withdraw({ idem: "w2", gate: g2.gateId, reason: "dup", by: s1 });
  assert.equal(L.status(item), "verified");
});

test("with two gates open, withdrawing one leaves the item waiting on the other", () => {
  const { L, item } = verifiedItem();
  const a = L.gate({ idem: "ga", item, gateKind: "publish", question: "push?", by: s1 });
  const b = L.gate({ idem: "gb", item, gateKind: "communicate", question: "send?", by: s1 });
  L.withdraw({ idem: "wa", gate: a.gateId, reason: "dup", by: s1 });
  assert.equal(L.status(item), "waiting:communicate");
  assert.deepEqual(L.waitingGates({ campaign: "c" }).map((w) => w.gateId), [b.gateId]);
});

test("withdraw redacts its reason", () => {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const L = openLedger({ path: ":memory:", workspaceRoot: root, redactPatterns: [{ name: "pat", regex: /ghp_[A-Za-z0-9]+/g }] });
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  const g = L.gate({ idem: "g", item, gateKind: "scope", question: "scope?", by: s1 });
  L.withdraw({ idem: "w", gate: g.gateId, reason: "token ghp_abc123 pasted by mistake", by: s1 });
  const row = gateRows(L, item).find((r) => r.kind === "resolve");
  assert.ok(!row.quoted_approval.includes("ghp_abc123"));
});

test("export then import keeps an opener's withdraw; import refuses a withdraw by anyone else", () => {
  const { L, item, root } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.withdraw({ idem: "w1", gate: g.gateId, reason: "dup", by: s1 });
  const jsonl = L.exportJsonl();
  const M = openLedger({ path: ":memory:", workspaceRoot: root });
  M.importJsonl(jsonl);
  assert.equal(M.status(item), "verified");
  // Forge the withdraw row as written by a different session.
  const forged = jsonl.split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .map((r) => (r.table === "gates" && r.decision === "withdraw" ? { ...r, by_id: "sess-2" } : r));
  const N = openLedger({ path: ":memory:", workspaceRoot: root });
  assert.throws(() => N.importJsonl(forged.map((r) => JSON.stringify(r)).join("\n")), HumanRequired);
  // A delegate's withdraw is refused even with a delegation citation.
  const forged2 = jsonl.split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .map((r) => (r.table === "gates" && r.decision === "withdraw" ? { ...r, by_id: "controller", by_kind: "delegate", question: "delegation: Anything" } : r));
  const P = openLedger({ path: ":memory:", workspaceRoot: root });
  assert.throws(() => P.importJsonl(forged2.map((r) => JSON.stringify(r)).join("\n")), HumanRequired);
});

test("import refuses an unknown resolve decision", () => {
  const { L, item, root } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human });
  const rows = L.exportJsonl().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const bad = rows.map((r) => (r.table === "gates" && r.kind === "resolve" ? { ...r, decision: "maybe" } : r));
  const M = openLedger({ path: ":memory:", workspaceRoot: root });
  assert.throws(() => M.importJsonl(bad.map((r) => JSON.stringify(r)).join("\n")), TypeError);
});

test("CLI: withdraw by the opener; a second withdraw reports AlreadyResolved", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-cli-"));
  const db = join(dir, "l.db");
  const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));
  const run = (...a) => JSON.parse(execFileSync("node", [cli, ...a, "--db", db, "--root", dir], { encoding: "utf8" }));
  const runErr = (...a) => { try { execFileSync("node", [cli, ...a, "--db", db, "--root", dir], { encoding: "utf8", stdio: "pipe" }); return ""; } catch (e) { return String(e.stderr); } };
  const s = ["--by-id", "s", "--by-kind", "session"];
  const item = run("create", "--idem", "i", "--title", "t", "--campaign", "c", "--target", "x", "--phase", "p", ...s).id;
  const g = run("gate", "--idem", "g", "--item", item, "--gate-kind", "scope", "--question", "scope?", ...s).gateId;
  assert.match(runErr("withdraw", "--idem", "w0", "--gate", g, "--reason", "dup", "--by-id", "other", "--by-kind", "session"), /^HumanRequired/);
  assert.match(runErr("withdraw", "--idem", "w0b", "--gate", g, ...s), /--reason is required/);
  assert.ok(run("withdraw", "--idem", "w1", "--gate", g, "--reason", "dup", ...s).id);
  assert.deepEqual(run("waiting"), []);
  assert.equal(run("status", "--item", item).status, "open");
  assert.match(runErr("withdraw", "--idem", "w2", "--gate", g, "--reason", "dup", "--by-id", "owner", "--by-kind", "human"), /^AlreadyResolved/);
});

const lines = (jsonl) => jsonl.split("\n").filter(Boolean).map((l) => JSON.parse(l));
const toJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n");

test("import refuses a withdraw that names no open gate, or a different item or gate kind (a forged close)", () => {
  const { L, item, root } = verifiedItem();
  L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  const rows = lines(L.exportJsonl());
  const open = rows.find((r) => r.table === "gates" && r.kind === "open");
  const base = { table: "gates", kind: "resolve", question: null, decision: "withdraw", quoted_approval: "x", by_id: "owner", by_kind: "human", at: "2026-01-20T00:00:00.000Z" };
  const seq = Math.max(...rows.map((r) => r.seq)) + 1;
  const forgeries = [
    { ...base, id: "f1", idem: "f1", seq, item, ref: null, gate_kind: "close" },
    { ...base, id: "f2", idem: "f2", seq, item, ref: open.id, gate_kind: "close" },
    { ...base, id: "f3", idem: "f3", seq, item, ref: "no-such-gate", gate_kind: "publish" },
  ];
  for (const f of forgeries) {
    const M = openLedger({ path: ":memory:", workspaceRoot: root });
    assert.throws(() => M.importJsonl(toJsonl([...rows, f])), Error, f.id);
    assert.equal(M.exportJsonl().trim(), "", `${f.id}: nothing kept`);
  }
});

test("status reads only an approve close as closed", () => {
  // Import refuses such a row; this writes it straight to the store to check status on its own.
  const { L, item } = verifiedItem();
  L.db.prepare(`INSERT INTO gates (id, idem, item, kind, ref, gate_kind, question, decision, quoted_approval, by_id, by_kind, at, seq)
                VALUES ('c', 'c', ?, 'resolve', NULL, 'close', NULL, 'reject', 'no', 'owner', 'human', '2026-01-20T00:00:00.000Z', 999)`).run(item);
  assert.equal(L.status(item), "verified");
});

test("import refuses a second resolve of one gate instance: withdraw after answer, answer after withdraw, two withdraws", () => {
  const { L, item, root } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human });
  const answered = lines(L.exportJsonl());
  const seq = Math.max(...answered.map((r) => r.seq)) + 1;
  const extra = (decision, n) => ({ table: "gates", id: `x${n}`, idem: `x${n}`, item, kind: "resolve", ref: g.gateId, gate_kind: "publish", question: null, decision, quoted_approval: "x", by_id: "owner", by_kind: "human", at: "2026-01-20T00:00:00.000Z", seq: seq + n });
  for (const extraRows of [[extra("withdraw", 0)], [extra("withdraw", 0), extra("withdraw", 1)]]) {
    const M = openLedger({ path: ":memory:", workspaceRoot: root });
    assert.throws(() => M.importJsonl(toJsonl([...answered, ...extraRows])), AlreadyResolved);
  }
  const L2 = verifiedItem();
  const g2 = L2.L.gate({ idem: "g1", item: L2.item, gateKind: "publish", question: "push?", by: s1 });
  L2.L.withdraw({ idem: "w1", gate: g2.gateId, reason: "dup", by: s1 });
  const withdrawn = lines(L2.L.exportJsonl());
  const s2q = Math.max(...withdrawn.map((r) => r.seq)) + 1;
  const approve = { table: "gates", id: "y", idem: "y", item: L2.item, kind: "resolve", ref: g2.gateId, gate_kind: "publish", question: null, decision: "approve", quoted_approval: "yes", by_id: "owner", by_kind: "human", at: "2026-01-20T00:00:00.000Z", seq: s2q };
  const M = openLedger({ path: ":memory:", workspaceRoot: L2.root });
  assert.throws(() => M.importJsonl(toJsonl([...withdrawn, approve])), AlreadyResolved);
});

test("an idem reused from another gate event is refused, never replayed as a different operation", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g", item, gateKind: "scope", question: "scope?", by: s1 });
  assert.throws(() => L.withdraw({ idem: "g", gate: g.gateId, reason: "dup", by: s1 }), /idem .* already used/);
  assert.throws(() => L.resolve({ idem: "g", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human }), /idem .* already used/);
  assert.equal(L.status(item), "waiting:scope");
  const g2 = L.gate({ idem: "g2", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human });
  // Same idem, different gate or decision: refused, not a silent replay.
  assert.throws(() => L.resolve({ idem: "r", gate: g2.gateId, decision: "approve", quotedApproval: "yes", by: human }), /idem .* already used/);
  assert.throws(() => L.resolve({ idem: "r", gate: g.gateId, decision: "reject", quotedApproval: "no", by: human }), /idem .* already used/);
  assert.throws(() => L.withdraw({ idem: "r", gate: g2.gateId, reason: "dup", by: s1 }), /idem .* already used/);
  assert.throws(() => L.gate({ idem: "r", item, gateKind: "publish", question: "push?", by: s1 }), /idem .* already used/);
  L.withdraw({ idem: "w", gate: g2.gateId, reason: "dup", by: s1 });
  assert.throws(() => L.withdraw({ idem: "w", gate: g2.gateId, reason: "dup", by: human }), /idem .* already used/);
  assert.equal(L.status(item), "verified");
});

test("import refuses a session's withdraw row aimed at another item through its own gate", () => {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const L = openLedger({ path: ":memory:", workspaceRoot: root });
  const own = L.create({ idem: "own", title: "own", campaign: "c", target: "x", phase: "p", by: agent }).id;
  const victim = L.create({ idem: "v", title: "victim", campaign: "c", target: "x", phase: "p", exitGates: ["merge"], by: agent }).id;
  const g = L.gate({ idem: "g", item: own, gateKind: "scope", question: "scope?", by: s1 });
  const rows = lines(L.exportJsonl());
  const seq = Math.max(...rows.map((r) => r.seq)) + 1;
  for (const gate_kind of ["close", "scope"]) {
    const forged = { table: "gates", id: "f", idem: "f", item: victim, kind: "resolve", ref: g.gateId, gate_kind, question: null, decision: "withdraw", quoted_approval: "x", by_id: "sess-1", by_kind: "session", at: "2026-01-20T00:00:00.000Z", seq };
    const M = openLedger({ path: ":memory:", workspaceRoot: root });
    assert.throws(() => M.importJsonl(toJsonl([...rows, forged])), (e) => e instanceof NotFound || e instanceof TypeError, gate_kind);
    assert.equal(M.exportJsonl().trim(), "");
  }
});

test("import refuses a file with a duplicate id or idem (a withdraw cannot be checked against a row that is then skipped)", () => {
  const { L, item, root } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  const rows = lines(L.exportJsonl());
  const open = rows.find((r) => r.table === "gates" && r.kind === "open");
  const seq = Math.max(...rows.map((r) => r.seq)) + 1;
  const copy = { ...open, by_id: "mallory", seq };
  const w = { table: "gates", id: "w", idem: "w", item, kind: "resolve", ref: g.gateId, gate_kind: "publish", question: null, decision: "withdraw", quoted_approval: "x", by_id: "mallory", by_kind: "session", at: "2026-01-20T00:00:00.000Z", seq: seq + 1 };
  const M = openLedger({ path: ":memory:", workspaceRoot: root });
  assert.throws(() => M.importJsonl(toJsonl([...rows, copy, w])), /duplicate/);
  assert.equal(M.exportJsonl().trim(), "");
  // Into a ledger that already holds the real open row, the copy is still refused.
  const N = openLedger({ path: ":memory:", workspaceRoot: root });
  N.importJsonl(toJsonl(rows));
  assert.throws(() => N.importJsonl(toJsonl([{ ...copy, id: "other-id" }, { ...w, ref: g.gateId }])), HumanRequired);
  assert.equal(N.status(item), "waiting:publish");
});

test("import refuses a close or accept row that is not an approve with no ref; close and accept replay only an approve", () => {
  const { L, item, root } = verifiedItem();
  const rows = lines(L.exportJsonl());
  const seq = Math.max(...rows.map((r) => r.seq)) + 1;
  const base = { table: "gates", kind: "resolve", ref: null, question: null, quoted_approval: "x", by_id: "owner", by_kind: "human", at: "2026-01-20T00:00:00.000Z", seq, item };
  for (const bad of [{ ...base, id: "c", idem: "c", gate_kind: "close", decision: "reject" }, { ...base, id: "a", idem: "a", gate_kind: "accept", decision: "withdraw" }, { ...base, id: "c2", idem: "c2", gate_kind: "close", decision: "approve", ref: "some-gate" }]) {
    const M = openLedger({ path: ":memory:", workspaceRoot: root });
    assert.throws(() => M.importJsonl(toJsonl([...rows, bad])), TypeError, bad.id);
  }
});

test("a repeated idem with a different question, quote, reason or source is refused, not replayed", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g", item, gateKind: "scope", question: "Original?", by: s1 });
  assert.deepEqual(L.gate({ idem: "g", item, gateKind: "scope", question: "Original?", by: s1 }), g, "an exact retry replays");
  assert.throws(() => L.gate({ idem: "g", item, gateKind: "scope", question: "Different?", by: s1 }), /idem .* already used/);
  const g2 = L.gate({ idem: "g2", item, gateKind: "publish", question: "push?", by: s1 });
  const r = L.resolve({ idem: "r", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human });
  assert.deepEqual(L.resolve({ idem: "r", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human }), r);
  assert.throws(() => L.resolve({ idem: "r", gate: g.gateId, decision: "approve", quotedApproval: "yes, go", by: human }), /idem .* already used/);
  const w = L.withdraw({ idem: "w", gate: g2.gateId, reason: "dup", by: s1 });
  assert.deepEqual(L.withdraw({ idem: "w", gate: g2.gateId, reason: "dup", by: s1 }), w);
  assert.throws(() => L.withdraw({ idem: "w", gate: g2.gateId, reason: "other", by: s1 }), /idem .* already used/);
  const p = L.create({ idem: "p", title: "p", campaign: "c", target: "x", phase: "zz", proposed: true, by: agent }).id;
  const a = L.accept({ idem: "acc", item: p, quotedApproval: "take it", source: "s 10:00", by: human });
  assert.deepEqual(L.accept({ idem: "acc", item: p, quotedApproval: "take it", source: "s 10:00", by: human }), a);
  assert.throws(() => L.accept({ idem: "acc", item: p, quotedApproval: "take it", source: "s 11:00", by: human }), /idem .* already used/);
});

test("import into a populated ledger refuses a withdraw that refers to an open row skipped for its existing idem", () => {
  const { L, item, root } = verifiedItem({ exitGates: ["merge"] });
  L.gate({ idem: "g", item, gateKind: "merge", question: "merge?", by: s1 });
  const rows = lines(L.exportJsonl());
  const open = rows.find((r) => r.table === "gates" && r.kind === "open");
  const N = openLedger({ path: ":memory:", workspaceRoot: root });
  N.importJsonl(toJsonl(rows));
  const seq = Math.max(...rows.map((r) => r.seq)) + 1;
  const phantom = { ...open, id: "phantom", by_id: "sess-9", seq };
  const w = { table: "gates", id: "W", idem: "W", item, kind: "resolve", ref: "phantom", gate_kind: "merge", question: null, decision: "withdraw", quoted_approval: "x", by_id: "sess-9", by_kind: "session", at: "2026-01-20T00:00:00.000Z", seq: seq + 1 };
  assert.throws(() => N.importJsonl(toJsonl([phantom, w])), NotFound);
  assert.equal(N.history(item).filter((r) => r.id === "W").length, 0);
  assert.equal(N.status(item), "waiting:merge");
});
