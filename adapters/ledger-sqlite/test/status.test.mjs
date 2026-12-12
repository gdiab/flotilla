// adapters/ledger-sqlite/test/status.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger } from "../ledger.mjs";

const agent = { id: "worker", kind: "agent" };
const checker = { id: "checker", kind: "agent" };
const reviewer = { id: "reviewer", kind: "agent" };
const s1 = { id: "sess-1", kind: "session" };

function fresh({ requiresReview = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const clock = { t: "2026-01-05T10:00:00Z" };
  const L = openLedger({ path: ":memory:", workspaceRoot: root, now: () => new Date(clock.t) });
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", requiresReview, by: agent }).id;
  return { L, item, root, clock };
}

test("open → claimed → attested → verified", () => {
  const { L, item, root } = fresh();
  assert.equal(L.status(item), "open");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  assert.equal(L.status(item), "claimed");
  writeFileSync(join(root, "evidence.txt"), "ok");
  L.attest({ idem: "a1", item, kind: "completion", body: { summary: "done" }, evidence: ["evidence.txt"], session: "sess-1", by: s1 });
  assert.equal(L.status(item), "attested");
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass", summary: "all checks" }, by: checker });
  assert.equal(L.status(item), "verified");
});

test("a completion whose evidence path is missing never verifies", () => {
  const { L, item } = fresh();
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["does-not-exist.txt"], session: "sess-1", by: s1 });
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.equal(L.status(item), "attested");
});

test("requires_review needs a reviewer pass after the completion", () => {
  const { L, item, root } = fresh({ requiresReview: true });
  writeFileSync(join(root, "e.txt"), "");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.equal(L.status(item), "attested");
  L.attest({ idem: "a3", item, kind: "verdict", body: { role: "reviewer", result: "fail", summary: "sev-high" }, by: reviewer });
  assert.equal(L.status(item), "attested");
  L.attest({ idem: "a4", item, kind: "verdict", body: { role: "reviewer", result: "pass" }, by: reviewer });
  assert.equal(L.status(item), "verified");
});

test("a verdict counts only when the evidence it lists exists", () => {
  const { L, item, root } = fresh();
  writeFileSync(join(root, "e.txt"), "");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, evidence: ["checks.md"], by: checker });
  assert.equal(L.status(item), "attested", "a pass citing a file that is not on disk does not verify");
  assert.deepEqual(L.pendingGates(item), []);
  writeFileSync(join(root, "checks.md"), "| check | pass |");
  assert.equal(L.status(item), "verified");
});

test("an attest from an expired holder is stored as stale_claim", () => {
  const { L, item, clock } = fresh();
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  clock.t = "2026-01-05T11:00:00Z";
  const r = L.attest({ idem: "a1", item, kind: "progress", body: { note: "late" }, session: "sess-1", by: s1 });
  assert.equal(r.staleClaim, true);
  assert.equal(L.history(item).find((x) => x.table === "attests").stale_claim, 1);
});

test("surrender and blocked", () => {
  const { L, item } = fresh();
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "s", item, kind: "surrender", body: { reason: "needs a decision" }, session: "sess-1", by: s1 });
  assert.equal(L.status(item), "surrendered");
  const dep = L.create({ idem: "dep", title: "decision", campaign: "c", target: "x", phase: "0", by: agent }).id;
  const blocked = L.create({ idem: "b", title: "later", campaign: "c", target: "x", phase: "3", blockedBy: [dep], by: agent }).id;
  assert.equal(L.status(blocked), "blocked");
});

test("a completion from an expired holder with no explicit session is stale and never verifies", () => {
  const { L, item, root, clock } = fresh();
  writeFileSync(join(root, "e.txt"), "");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  clock.t = "2026-01-05T11:00:00Z";
  L.claim({ idem: "k2", item, agent: "worker", session: "sess-2", worktree: "/w2", by: { id: "sess-2", kind: "session" } });
  const r = L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], by: s1 });
  assert.equal(r.staleClaim, true, "the holder is derived from the session identity");
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.equal(L.status(item), "claimed", "the stale completion is ignored; sess-2 holds the item");
});

test("a completion by an agent with no session throws", () => {
  const { L, item } = fresh();
  assert.throws(() => L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: [], by: agent }), /completion attests need a holder session/);
  assert.equal(L.history(item).filter((r) => r.table === "attests").length, 0);
});

test("a verdict by an agent is never stale, whoever holds the claim", () => {
  const { L, item, clock } = fresh();
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  clock.t = "2026-01-05T11:00:00Z";
  const r = L.attest({ idem: "v", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.equal(r.staleClaim, false);
});

test("rework lists surrendered and failed-check items with no live claim; ready does not", () => {
  const { L, item, clock } = fresh();
  const other = L.create({ idem: "o", title: "o", campaign: "c", target: "y", phase: "p", by: agent }).id;
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "s", item, kind: "surrender", body: { reason: "needs a decision" }, by: s1 });
  assert.deepEqual(L.rework({ campaign: "c" }), [], "still held until released");
  L.release({ idem: "rel", item, session: "sess-1", by: s1 });
  L.claim({ idem: "k2", item: other, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "c", item: other, kind: "completion", body: {}, evidence: ["missing.txt"], by: s1 });
  clock.t = "2026-01-05T11:00:00Z";
  assert.deepEqual(L.rework({ campaign: "c" }).map((r) => [r.id, r.status]), [[item, "surrendered"], [other, "attested"]]);
  assert.deepEqual(L.ready({ campaign: "c" }), []);
  assert.deepEqual(L.rework({ campaign: "elsewhere" }), []);
});

// A checker pass filed as {"verdict":"pass"} was stored, never counted, and hidden
// for 10 days behind an open gate. The ledger now refuses a verdict body status() cannot read.
test("a verdict without role and result pass|fail is refused and nothing is stored", () => {
  const { L, item, root } = fresh();
  writeFileSync(join(root, "e.txt"), "");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  const before = L.history(item).filter((r) => r.table === "attests").length;
  for (const [idem, body] of [["b1", { role: "checker", verdict: "pass" }], ["b2", { result: "pass" }], ["b3", { role: "checker", result: "PASS" }], ["b4", undefined]]) {
    assert.throws(() => L.attest({ idem, item, kind: "verdict", body, by: checker }), TypeError);
  }
  assert.equal(L.history(item).filter((r) => r.table === "attests").length, before);
  assert.equal(L.status(item), "attested");
});

test("a verdict with role and result pass is stored and counts", () => {
  const { L, item, root } = fresh();
  writeFileSync(join(root, "e.txt"), "");
  L.claim({ idem: "k", item, agent: "worker", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  const r = L.attest({ idem: "v", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  assert.ok(r.id);
  assert.equal(L.status(item), "verified");
});
