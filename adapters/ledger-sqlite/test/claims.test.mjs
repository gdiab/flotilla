import { test } from "node:test";
import assert from "node:assert/strict";
import { openLedger, ClaimConflict } from "../ledger.mjs";

const agent = { id: "worker", kind: "agent" };
const s1 = { id: "sess-1", kind: "session" };
const s2 = { id: "sess-2", kind: "session" };

function fresh(clock) {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp", now: () => new Date(clock.t) });
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  return { L, item };
}

test("claim succeeds once; a second live claim throws ClaimConflict", () => {
  const clock = { t: "2026-01-05T10:00:00Z" };
  const { L, item } = fresh(clock);
  const a = L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  assert.equal(a.leaseUntil, "2026-01-05T10:30:00.000Z");
  assert.throws(() => L.claim({ idem: "k2", item, agent: "worker", session: "sess-2", worktree: "/w2", by: s2 }), ClaimConflict);
  assert.equal(L.liveClaim(item).session, "sess-1");
});

test("claim with the same idem returns the same claim", () => {
  const clock = { t: "2026-01-05T10:00:00Z" };
  const { L, item } = fresh(clock);
  const a = L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  const b = L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  assert.equal(a.claimId, b.claimId);
});

test("renew extends the lease from now", () => {
  const clock = { t: "2026-01-05T10:00:00Z" };
  const { L, item } = fresh(clock);
  L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  clock.t = "2026-01-05T10:20:00Z";
  const r = L.renew({ idem: "r1", item, session: "sess-1", by: s1 });
  assert.equal(r.leaseUntil, "2026-01-05T10:50:00.000Z");
});

test("an expired lease makes the item claimable; expiredClaims lists it for the old session", () => {
  const clock = { t: "2026-01-05T10:00:00Z" };
  const { L, item } = fresh(clock);
  const a = L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  clock.t = "2026-01-05T10:31:00Z";
  assert.equal(L.liveClaim(item), null);
  assert.deepEqual(L.expiredClaims("sess-1").map((c) => c.claimId), [a.claimId]);
  const b = L.claim({ idem: "k2", item, agent: "worker", session: "sess-2", worktree: "/w2", by: s2 });
  assert.notEqual(a.claimId, b.claimId);
  assert.equal(L.liveClaim(item).session, "sess-2");
  assert.deepEqual(L.expiredClaims("sess-1"), [], "only the latest claim counts; sess-1 was superseded");
});

test("release ends a claim", () => {
  const clock = { t: "2026-01-05T10:00:00Z" };
  const { L, item } = fresh(clock);
  L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  L.release({ idem: "rel", item, session: "sess-1", by: s1 });
  assert.equal(L.liveClaim(item), null);
  assert.equal(L.expiredClaims("sess-1").length, 0, "a released claim is not an expired one");
});

test("claim, renew, release at one fixed instant keep history order by seq", () => {
  const clock = { t: "2026-01-05T10:00:00Z" };
  const { L, item } = fresh(clock);
  L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  L.renew({ idem: "r1", item, session: "sess-1", by: s1 });
  L.release({ idem: "rel", item, session: "sess-1", by: s1 });
  const rows = L.history(item).filter((r) => r.table === "claims");
  assert.deepEqual(rows.map((r) => r.kind), ["claim", "renew", "release"]);
  assert.ok(rows[0].seq < rows[1].seq && rows[1].seq < rows[2].seq, "seq strictly increasing");
});

test("an idem retry after expiry and a reclaim returns the original claim and lease", () => {
  const clock = { t: "2026-01-05T10:00:00Z" };
  const { L, item } = fresh(clock);
  const a = L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  clock.t = "2026-01-05T10:31:00Z";
  const b = L.claim({ idem: "k2", item, agent: "worker", session: "sess-2", worktree: "/w2", by: s2 });
  const again = L.claim({ idem: "k1", item, agent: "worker", session: "sess-1", worktree: "/w1", by: s1 });
  assert.equal(again.claimId, a.claimId);
  assert.notEqual(again.claimId, b.claimId);
  assert.equal(again.leaseUntil, "2026-01-05T10:30:00.000Z");
});
