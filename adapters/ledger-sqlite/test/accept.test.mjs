// adapters/ledger-sqlite/test/accept.test.mjs
// accept: human triage of a proposed item (a lane filed an item `proposed` and nothing took it out of
// triage, so it blocked a later phase forever).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger, HumanRequired, NotFound } from "../ledger.mjs";

const agent = { id: "worker", kind: "agent" };
const checker = { id: "checker", kind: "agent" };
const s1 = { id: "sess-1", kind: "session" };
const human = { id: "owner", kind: "human" };
const SRC = "session 00000000 at 2026-01-01T00:00:00.000Z";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  writeFileSync(join(root, "e.txt"), "");
  const L = openLedger({ path: ":memory:", workspaceRoot: root });
  const twin = L.create({ idem: "t", title: "twin exists", campaign: "c", target: "gamma", phase: "twin-dev", proposed: true, by: s1 }).id;
  const verify = L.create({ idem: "v", title: "verify", campaign: "c", target: "gamma", phase: "7-verify", blockedBy: [twin], by: s1 }).id;
  return { L, twin, verify };
}

function finish(L, item, idemPrefix) {
  L.claim({ idem: `${idemPrefix}k`, item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: `${idemPrefix}c`, item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  L.attest({ idem: `${idemPrefix}v`, item, kind: "verdict", body: { role: "checker", result: "pass" }, evidence: ["e.txt"], by: checker });
}

test("a proposed item stays proposed, even when completed and checked, and blocks its dependents", () => {
  const { L, twin, verify } = setup();
  finish(L, twin, "t");
  assert.equal(L.status(twin), "proposed");
  assert.equal(L.status(verify), "blocked");
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), []);
});

test("accept by an agent or a session throws HumanRequired and changes nothing", () => {
  const { L, twin } = setup();
  assert.throws(() => L.accept({ idem: "a1", item: twin, quotedApproval: "accept the twin item", source: SRC, by: agent }), HumanRequired);
  assert.throws(() => L.accept({ idem: "a2", item: twin, quotedApproval: "accept the twin item", source: SRC, by: s1 }), HumanRequired);
  assert.equal(L.status(twin), "proposed");
});

test("accept needs the quoted words and their source", () => {
  const { L, twin } = setup();
  assert.throws(() => L.accept({ idem: "a1", item: twin, quotedApproval: " ", source: SRC, by: human }), TypeError);
  assert.throws(() => L.accept({ idem: "a2", item: twin, quotedApproval: "accept the twin item", source: "", by: human }), TypeError);
  assert.equal(L.status(twin), "proposed");
});

test("an accepted proposed item is an ordinary item: open, then verified, and it unblocks dependents", () => {
  const { L, twin, verify } = setup();
  const a = L.accept({ idem: "a1", item: twin, quotedApproval: "approve, sent as a thread reply; accept the twin item", source: SRC, by: human });
  assert.equal(L.status(twin), "open");
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), [twin]);
  finish(L, twin, "t");
  assert.equal(L.status(twin), "verified");
  assert.equal(L.status(verify), "open");
  const row = L.history(twin).find((r) => r.id === a.id);
  assert.equal(row.table, "gates");
  assert.equal(row.kind, "resolve");
  assert.equal(row.gate_kind, "accept");
  assert.equal(row.decision, "approve");
  assert.equal(row.quoted_approval, "approve, sent as a thread reply; accept the twin item");
  assert.equal(row.question, SRC);
  assert.equal(row.by_kind, "human");
});

test("work attested before the accept still counts after it (the accept changes triage, not the record)", () => {
  const { L, twin } = setup();
  finish(L, twin, "t");
  L.accept({ idem: "a1", item: twin, quotedApproval: "accept the twin item", source: SRC, by: human });
  assert.equal(L.status(twin), "verified");
});

test("an accept is not an exit-gate approval: a declared gate is still owed", () => {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  writeFileSync(join(root, "e.txt"), "");
  const L = openLedger({ path: ":memory:", workspaceRoot: root });
  const item = L.create({ idem: "p", title: "x", campaign: "c", target: "gamma", phase: "extra", exitGates: ["communicate"], proposed: true, by: s1 }).id;
  L.accept({ idem: "a1", item, quotedApproval: "accept it", source: SRC, by: human });
  finish(L, item, "p");
  assert.equal(L.status(item), "attested");
  assert.deepEqual(L.pendingGates(item), ["communicate"]);
});

test("accept is idempotent by idem, refuses a second accept, a non-proposed item and an unknown item", () => {
  const { L, twin, verify } = setup();
  const a = L.accept({ idem: "a1", item: twin, quotedApproval: "accept the twin item", source: SRC, by: human });
  assert.equal(L.accept({ idem: "a1", item: twin, quotedApproval: "accept the twin item", source: SRC, by: human }).id, a.id);
  assert.throws(() => L.accept({ idem: "a2", item: twin, quotedApproval: "again", source: SRC, by: human }), /already accepted/);
  assert.throws(() => L.accept({ idem: "a3", item: verify, quotedApproval: "x", source: SRC, by: human }), /not filed proposed/);
  assert.throws(() => L.accept({ idem: "a4", item: "nope", quotedApproval: "x", source: SRC, by: human }), NotFound);
});

test("accept text is redacted and survives export/import", () => {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const redactPatterns = [{ name: "sql-password", regex: /(?:Password|Pwd)=([^;\s"']+)/g }];
  const L = openLedger({ path: ":memory:", workspaceRoot: root, redactPatterns });
  const item = L.create({ idem: "p", title: "x", campaign: "c", target: "gamma", phase: "extra", proposed: true, by: s1 }).id;
  L.accept({ idem: "a1", item, quotedApproval: "ok Password=hunter2;", source: SRC, by: human });
  const row = L.history(item).find((r) => r.gate_kind === "accept");
  assert.doesNotMatch(row.quoted_approval, /hunter2/);
  const M = openLedger({ path: ":memory:", workspaceRoot: root });
  M.importJsonl(L.exportJsonl());
  assert.equal(M.status(item), "open");
});
