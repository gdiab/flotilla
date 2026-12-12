// adapters/ledger-sqlite/test/gates.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger, HumanRequired, AlreadyResolved } from "../ledger.mjs";

const agent = { id: "worker", kind: "agent" };
const checker = { id: "checker", kind: "agent" };
const s1 = { id: "sess-1", kind: "session" };
const human = { id: "owner", kind: "human" };

function verifiedItem({ exitGates = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const L = openLedger({ path: ":memory:", workspaceRoot: root });
  const item = L.create({ idem: "i", title: "release", campaign: "c", target: "x", phase: "6-release", exitGates, by: agent }).id;
  writeFileSync(join(root, "e.txt"), "");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  return { L, item };
}

test("opening a gate releases the claim and sets waiting:<kind>", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push 0123abcd to origin/feature-1?", by: s1 });
  assert.equal(L.status(item), "waiting:publish");
  assert.equal(L.liveClaim(item), null);
  assert.deepEqual(L.waitingGates({ campaign: "c" }).map((w) => w.gateId), [g.gateId]);
});

test("resolve by an agent or a session throws HumanRequired; the gate stays open", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  assert.throws(() => L.resolve({ idem: "r1", gate: g.gateId, decision: "approve", quotedApproval: "pasted: 'go ahead'", by: agent }), HumanRequired);
  assert.throws(() => L.resolve({ idem: "r2", gate: g.gateId, decision: "approve", quotedApproval: "x", by: s1 }), HumanRequired);
  assert.equal(L.status(item), "waiting:publish");
});

test("resolve by a human records the quoted approval and returns the item to verified", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g.gateId, decision: "approve", quotedApproval: "Owner 10:42: yes, push it", by: human });
  assert.equal(L.status(item), "verified");
  const row = L.history(item).find((r) => r.table === "gates" && r.kind === "resolve");
  assert.equal(row.quoted_approval, "Owner 10:42: yes, push it");
  assert.equal(row.by_kind, "human");
});

test("a rejected gate leaves the item attested, not verified", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g.gateId, decision: "reject", quotedApproval: "Owner: not yet", by: human });
  assert.equal(L.status(item), "attested");
});

test("new work after a rejected gate (new completion plus checker pass) returns the item to verified", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g.gateId, decision: "reject", quotedApproval: "Owner: not yet", by: human });
  assert.equal(L.status(item), "attested");
  L.claim({ idem: "k2", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a3", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  assert.equal(L.status(item), "attested");
  L.attest({ idem: "a4", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.equal(L.status(item), "verified");
});

test("gate, resolve and close are idempotent by idem", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  assert.equal(L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 }).gateId, g.gateId);
  const r = L.resolve({ idem: "r1", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human });
  assert.equal(L.resolve({ idem: "r1", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human }).id, r.id);
  const c = L.close({ idem: "c1", item, by: human });
  assert.equal(L.close({ idem: "c1", item, by: human }).id, c.id);
  assert.equal(L.status(item), "closed");
});

test("close is human-only and needs verified", () => {
  const { L, item } = verifiedItem();
  assert.throws(() => L.close({ idem: "c1", item, by: agent }), HumanRequired);
  assert.throws(() => L.close({ idem: "c1s", item, by: s1 }), HumanRequired);
  L.close({ idem: "c2", item, by: human });
  assert.equal(L.status(item), "closed");
});

test("close on a non-verified item throws", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "1", by: agent }).id;
  assert.throws(() => L.close({ idem: "c1", item, by: human }), /cannot close/);
  L.claim({ idem: "k", item, agent: "w", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["missing.txt"], session: "sess-1", by: s1 });
  assert.equal(L.status(item), "attested");
  assert.throws(() => L.close({ idem: "c2", item, by: human }), /cannot close/);
});

test("a gate on a surrendered item shows waiting; a surrender after close stays closed", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "1", by: agent }).id;
  L.attest({ idem: "s1", item, kind: "surrender", body: {}, by: agent });
  assert.equal(L.status(item), "surrendered");
  L.gate({ idem: "g1", item, gateKind: "scope", question: "q?", by: s1 });
  assert.equal(L.status(item), "waiting:scope");
  const v = verifiedItem();
  v.L.close({ idem: "c", item: v.item, by: human });
  v.L.attest({ idem: "sx", item: v.item, kind: "surrender", body: {}, by: agent });
  assert.equal(v.L.status(v.item), "closed");
});

test("gate rejects unknown kinds, including close", () => {
  const { L, item } = verifiedItem();
  assert.throws(() => L.gate({ idem: "g1", item, gateKind: "close", question: "q", by: s1 }), TypeError);
  assert.equal(L.status(item), "verified");
});

test("a resolved gate cannot be resolved again", () => {
  const { L, item } = verifiedItem();
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "r1", gate: g.gateId, decision: "reject", quotedApproval: "no", by: human });
  assert.throws(() => L.resolve({ idem: "r2", gate: g.gateId, decision: "approve", quotedApproval: "yes", by: human }), AlreadyResolved);
  assert.equal(L.status(item), "attested");
});

test("ready lists open, unblocked, unclaimed items for a campaign", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const a = L.create({ idem: "a", title: "a", campaign: "c", target: "x", phase: "1", by: agent }).id;
  const b = L.create({ idem: "b", title: "b", campaign: "c", target: "x", phase: "2", blockedBy: [a], by: agent }).id;
  L.create({ idem: "o", title: "other", campaign: "other", target: "y", phase: "1", by: agent });
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), [a]);
  L.claim({ idem: "k", item: a, agent: "w", session: "s", worktree: "/w", by: s1 });
  assert.deepEqual(L.ready({ campaign: "c" }), []);
  void b;
});

test("a declared exit gate keeps the item attested after checks pass until a human approves it", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish"] });
  assert.equal(L.status(item), "attested", "checks passed but the publish gate was never opened");
  const next = L.create({ idem: "n", title: "verify", campaign: "c", target: "x", phase: "7-verify", blockedBy: [item], by: agent }).id;
  assert.equal(L.status(next), "blocked", "a dependent cannot start before the exit gate is approved");
  const g = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  assert.equal(L.status(item), "waiting:publish");
  L.resolve({ idem: "r1", gate: g.gateId, decision: "approve", quotedApproval: "Owner: push it", by: human });
  assert.equal(L.status(item), "verified");
  assert.equal(L.status(next), "open");
});

test("two declared gates: approving one leaves the item attested until the other is approved", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish", "communicate"] });
  const p = L.gate({ idem: "gp", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "rp", gate: p.gateId, decision: "approve", quotedApproval: "yes push", by: human });
  assert.equal(L.status(item), "attested", "communicate is still owed");
  const c = L.gate({ idem: "gc", item, gateKind: "communicate", question: "send?", by: s1 });
  L.resolve({ idem: "rc", gate: c.gateId, decision: "approve", quotedApproval: "yes send", by: human });
  assert.equal(L.status(item), "verified");
});

test("two declared gates: reject publish then approve communicate stays attested", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish", "communicate"] });
  const p = L.gate({ idem: "gp", item, gateKind: "publish", question: "push?", by: s1 });
  const c = L.gate({ idem: "gc", item, gateKind: "communicate", question: "send?", by: s1 });
  L.resolve({ idem: "rp", gate: p.gateId, decision: "reject", quotedApproval: "not yet", by: human });
  assert.equal(L.status(item), "waiting:communicate");
  L.resolve({ idem: "rc", gate: c.gateId, decision: "approve", quotedApproval: "yes send", by: human });
  assert.equal(L.status(item), "attested");
});

test("approving an unrelated gate does not erase a rejection (no declared gates)", () => {
  const { L, item } = verifiedItem();
  const p = L.gate({ idem: "gp", item, gateKind: "publish", question: "push?", by: s1 });
  const c = L.gate({ idem: "gc", item, gateKind: "communicate", question: "send?", by: s1 });
  L.resolve({ idem: "rp", gate: p.gateId, decision: "reject", quotedApproval: "no push", by: human });
  L.resolve({ idem: "rc", gate: c.gateId, decision: "approve", quotedApproval: "yes send", by: human });
  assert.equal(L.status(item), "attested", "the publish rejection still stands");
});

test("create rejects an unknown exit gate kind", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  assert.throws(() => L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", exitGates: ["deploy"], by: agent }), TypeError);
});

test("sequential declared gates: approving the first leaves the next pending, not rework", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish", "communicate"] });
  assert.deepEqual(L.pendingGates(item), ["publish", "communicate"]);
  assert.deepEqual(L.rework({ campaign: "c" }), [], "owed gates are not rework");
  const p = L.gate({ idem: "gp", item, gateKind: "publish", question: "push?", by: s1 });
  assert.deepEqual(L.pendingGates(item), [], "a gate is open");
  L.resolve({ idem: "rp", gate: p.gateId, decision: "approve", quotedApproval: "yes push", by: human });
  assert.deepEqual(L.pendingGates(item), ["communicate"]);
  assert.deepEqual(L.gatesOwed({ campaign: "c" }).map((r) => [r.id, r.pending]), [[item, ["communicate"]]]);
  assert.equal(L.status(item), "attested");
  assert.deepEqual(L.rework({ campaign: "c" }), []);
  const c = L.gate({ idem: "gc", item, gateKind: "communicate", question: "send?", by: s1 });
  L.resolve({ idem: "rc", gate: c.gateId, decision: "approve", quotedApproval: "yes send", by: human });
  assert.equal(L.status(item), "verified");
  assert.deepEqual(L.pendingGates(item), []);
});

test("sequential declared gates: a reject empties pendingGates and sends the item to rework", () => {
  const { L, item } = verifiedItem({ exitGates: ["publish", "communicate"] });
  const p = L.gate({ idem: "gp", item, gateKind: "publish", question: "push?", by: s1 });
  L.resolve({ idem: "rp", gate: p.gateId, decision: "reject", quotedApproval: "not yet", by: human });
  assert.deepEqual(L.pendingGates(item), []);
  assert.deepEqual(L.rework({ campaign: "c" }).map((r) => r.id), [item]);
});

test("pendingGates is empty while checks have not passed", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "6", exitGates: ["publish"], by: agent }).id;
  L.claim({ idem: "k", item, agent: "w", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a", item, kind: "completion", body: {}, evidence: ["missing.txt"], by: s1 });
  L.attest({ idem: "v", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.deepEqual(L.pendingGates(item), []);
});

// T7: the gate-log time is copied from the ledger, so gate, resolve and withdraw print the stored time.
test("gate prints openedAt and resolve and withdraw print at, each equal to the stored row's at, also on replay", () => {
  let t = Date.parse("2026-01-21T17:55:00.000Z");
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const L = openLedger({ path: ":memory:", workspaceRoot: root, now: () => new Date((t += 1000)) });
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  const g1 = L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 });
  const g2 = L.gate({ idem: "g2", item, gateKind: "scope", question: "scope?", by: s1 });
  const r = L.resolve({ idem: "r1", gate: g1.gateId, decision: "approve", quotedApproval: "yes", by: human });
  const w = L.withdraw({ idem: "w2", gate: g2.gateId, reason: "dup", by: s1 });
  const atOf = (id) => L.history(item).find((row) => row.id === id).at;
  assert.equal(g1.openedAt, atOf(g1.gateId));
  assert.equal(r.at, atOf(r.id));
  assert.equal(w.at, atOf(w.id));
  assert.notEqual(g1.openedAt, r.at);
  assert.deepEqual(L.gate({ idem: "g1", item, gateKind: "publish", question: "push?", by: s1 }), g1);
  assert.deepEqual(L.resolve({ idem: "r1", gate: g1.gateId, decision: "approve", quotedApproval: "yes", by: human }), r);
  assert.deepEqual(L.withdraw({ idem: "w2", gate: g2.gateId, reason: "dup", by: s1 }), w);
});
