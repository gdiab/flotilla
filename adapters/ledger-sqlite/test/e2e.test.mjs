// adapters/ledger-sqlite/test/e2e.test.mjs
// One target through: intake (scope gate) → change → checks → review → release (publish gate) → resume in a new session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger, AlreadyResolved } from "../ledger.mjs";

const human = { id: "owner", kind: "human" };
const s1 = { id: "sess-1", kind: "session" };
const s2 = { id: "sess-2", kind: "session" };
const checker = { id: "checker", kind: "agent" };
const reviewer = { id: "reviewer", kind: "agent" };

test("a target survives a session boundary and a gate", () => {
  const root = mkdtempSync(join(tmpdir(), "fleet-e2e-"));
  mkdirSync(join(root, "evidence"));
  const dbPath = join(root, "ledger.db");
  const clock = { t: "2026-01-05T09:00:00Z" };
  const now = () => new Date(clock.t);

  // Session 1: bulk-create the phases, run intake, hit the scope gate.
  let L = openLedger({ path: dbPath, workspaceRoot: root, now });
  const seed = { id: "orchestrator", kind: "agent" };
  const intake = L.create({ idem: "t:0", title: "intake", campaign: "c", target: "t", phase: "0-intake", exitGates: ["scope"], by: seed }).id;
  const change = L.create({ idem: "t:3", title: "change", campaign: "c", target: "t", phase: "3-change", requiresReview: true, blockedBy: [intake], by: seed }).id;
  const release = L.create({ idem: "t:6", title: "release", campaign: "c", target: "t", phase: "6-release", exitGates: ["publish"], blockedBy: [change], by: seed }).id;
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), [intake]);

  L.claim({ idem: "k0", item: intake, agent: "worker", session: "sess-1", worktree: root, by: s1 });
  writeFileSync(join(root, "evidence", "scout.md"), "# scout");
  L.attest({ idem: "a0", item: intake, kind: "completion", body: {}, evidence: ["evidence/scout.md"], session: "sess-1", by: s1 });
  L.attest({ idem: "v0", item: intake, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  // A crash here, before the scope gate opens, must not let the change phase start.
  assert.equal(L.status(intake), "attested");
  assert.equal(L.status(change), "blocked");
  const g0 = L.gate({ idem: "g0", item: intake, gateKind: "scope", question: "package swap only, no retarget?", by: s1 });
  assert.equal(L.status(intake), "waiting:scope");
  assert.equal(L.status(change), "blocked");
  L.db.close();

  // Session 2, an hour later: recover from the ledger alone.
  clock.t = "2026-01-05T10:00:00Z";
  L = openLedger({ path: dbPath, workspaceRoot: root, now });
  assert.deepEqual(L.waitingGates().map((w) => w.gateId), [g0.gateId]);
  assert.equal(L.expiredClaims("sess-1").length, 0, "the gate released the claim; nothing is stale");
  L.resolve({ idem: "r0", gate: g0.gateId, decision: "approve", quotedApproval: "owner 10:01: yes, swap only", by: human });
  assert.equal(L.status(intake), "verified");
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), [change]);

  L.claim({ idem: "k3", item: change, agent: "worker", session: "sess-2", worktree: root, by: s2 });
  writeFileSync(join(root, "evidence", "change.md"), "# change");
  L.attest({ idem: "a3", item: change, kind: "completion", body: {}, evidence: ["evidence/change.md"], session: "sess-2", by: s2 });
  L.attest({ idem: "v3c", item: change, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  L.attest({ idem: "v3r1", item: change, kind: "verdict", body: { role: "reviewer", result: "fail", round: 1 }, by: reviewer });
  assert.equal(L.status(change), "attested");
  L.attest({ idem: "v3r2", item: change, kind: "verdict", body: { role: "reviewer", result: "pass", round: 2 }, by: reviewer });
  assert.equal(L.status(change), "verified");
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), [release]);

  // Publish gate cannot be approved by anything but a human; the orchestrator pastes nothing.
  L.claim({ idem: "k6", item: release, agent: "worker", session: "sess-2", worktree: root, by: s2 });
  L.attest({ idem: "a6", item: release, kind: "completion", body: {}, evidence: ["evidence/change.md"], session: "sess-2", by: s2 });
  L.attest({ idem: "v6", item: release, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  const g6 = L.gate({ idem: "g6", item: release, gateKind: "publish", question: "push the branch?", by: s2 });
  assert.throws(() => L.resolve({ idem: "r6x", gate: g6.gateId, decision: "approve", quotedApproval: "sure", by: s2 }));
  assert.equal(L.status(release), "waiting:publish");

  // The human rejects the publish gate; the item falls back to attested and the decision cannot be replayed.
  L.resolve({ idem: "r6n", gate: g6.gateId, decision: "reject", quotedApproval: "owner 10:30: not yet", by: human });
  assert.equal(L.status(release), "attested");
  assert.throws(() => L.resolve({ idem: "r6n2", gate: g6.gateId, decision: "approve", quotedApproval: "owner 10:31: ok", by: human }), AlreadyResolved);

  // Cold recovery: a new process finds the rejected item through rework(), not ready().
  L.db.close();
  L = openLedger({ path: dbPath, workspaceRoot: root, now });
  assert.deepEqual(L.rework({ campaign: "c" }).map((r) => [r.id, r.status]), [[release, "attested"]]);
  assert.deepEqual(L.ready({ campaign: "c" }), []);

  // Rework: sess-2 re-claims (the gate released it), files a new completion attest and checker pass pass the checks; a fresh publish gate is approved (which verifies the item) and the human closes.
  L.claim({ idem: "k6b", item: release, agent: "worker", session: "sess-2", worktree: root, by: s2 });
  assert.deepEqual(L.rework({ campaign: "c" }), [], "a held item is not offered as rework");
  L.attest({ idem: "a6b", item: release, kind: "completion", body: {}, evidence: ["evidence/change.md"], session: "sess-2", by: s2 });
  L.attest({ idem: "v6b", item: release, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.equal(L.status(release), "attested", "checks pass; the publish exit gate is still owed");
  const g7 = L.gate({ idem: "g7", item: release, gateKind: "publish", question: "push the branch now?", by: s2 });
  assert.equal(L.status(release), "waiting:publish");
  L.resolve({ idem: "r7", gate: g7.gateId, decision: "approve", quotedApproval: "owner 10:45: push it", by: human });
  assert.equal(L.status(release), "verified");
  L.close({ idem: "c6", item: release, by: human });
  assert.equal(L.status(release), "closed");

  // The JSONL export carries the whole story.
  const lines = L.exportJsonl().trim().split("\n");
  assert.ok(lines.length >= 20);
  assert.ok(lines.some((l) => l.includes('"quoted_approval":"owner 10:01: yes, swap only"')));

  // The export is portable: a fresh in-memory ledger reproduces the statuses.
  const M = openLedger({ path: ":memory:", workspaceRoot: root, now });
  M.importJsonl(L.exportJsonl());
  assert.equal(M.status(release), "closed");
  assert.equal(M.status(change), "verified");
});
