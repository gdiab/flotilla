// adapters/ledger-sqlite/test/create.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger, NotFound } from "../ledger.mjs";

const agent = { id: "scout-1", kind: "agent" };

test("create files an item and history returns it", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const r = L.create({ idem: "c1", title: "inventory alpha", campaign: "upgrade", target: "alpha", phase: "1-inventory", by: agent });
  assert.equal(r.created, true);
  const h = L.history(r.id);
  assert.equal(h.length, 1);
  assert.equal(h[0].table, "items");
  assert.equal(h[0].title, "inventory alpha");
  assert.equal(h[0].by_id, "scout-1");
  assert.equal(h[0].by_kind, "agent");
});

test("create with the same idem is a no-op returning the original id", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const a = L.create({ idem: "same", title: "x", campaign: "c", target: "t", phase: "p", by: agent });
  const b = L.create({ idem: "same", title: "different title", campaign: "c", target: "t", phase: "p", by: agent });
  assert.equal(b.created, false);
  assert.equal(a.id, b.id);
  assert.equal(L.history(a.id).length, 1);
  assert.equal(L.history(a.id)[0].title, "x");
});

test("create with blockedBy writes deps rows", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const dep = L.create({ idem: "d", title: "ordering", campaign: "c", target: "beta", phase: "0-intake", by: agent });
  const it = L.create({ idem: "i", title: "swap beta", campaign: "c", target: "beta", phase: "3-change", blockedBy: [dep.id], by: agent });
  const deps = L.history(it.id).filter((r) => r.table === "deps");
  assert.equal(deps.length, 1);
  assert.equal(deps[0].blocked_by, dep.id);
  const all = L.history(it.id);
  assert.equal(all[0].table, "items");
  for (let i = 1; i < all.length; i++) assert.ok(all[i].seq > all[i - 1].seq);
});

test("a second process waits for the write lock instead of failing busy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-busy-"));
  const path = join(dir, "l.db");
  const A = openLedger({ path, workspaceRoot: "/tmp" });
  // The child opens the ledger first and acknowledges, so its wait can only be on the parent's lock.
  // It records when it saw the start signal and when its create returned.
  const script = `
    import { openLedger } from ${JSON.stringify(new URL("../ledger.mjs", import.meta.url).href)};
    import { existsSync, writeFileSync } from "node:fs";
    const dir = ${JSON.stringify(dir)};
    const L = openLedger({ path: ${JSON.stringify(path)}, workspaceRoot: "/tmp" });
    writeFileSync(dir + "/opened", "");
    const t0 = Date.now();
    while (!existsSync(dir + "/go")) if (Date.now() - t0 > 10_000) process.exit(2);
    const start = Date.now();
    L.create({ idem: "late", title: "late", campaign: "c", target: "t", phase: "p", by: { id: "child", kind: "agent" } });
    writeFileSync(dir + "/times", JSON.stringify({ start, done: Date.now() }));
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((res) => child.on("exit", res));
  const deadline = Date.now() + 10_000;
  while (!existsSync(join(dir, "opened"))) {
    assert.ok(Date.now() < deadline, "child never opened the ledger");
    await new Promise((r) => setTimeout(r, 10));
  }
  A.db.exec("BEGIN IMMEDIATE");
  writeFileSync(join(dir, "go"), "");
  const until = Date.now() + 400;
  while (Date.now() < until);
  const commitAt = Date.now();
  A.db.exec("COMMIT");
  assert.equal(await exited, 0, stderr);
  const { start, done } = JSON.parse(readFileSync(join(dir, "times"), "utf8"));
  assert.ok(start < commitAt, `the child began its write while the lock was held (start ${start}, commit ${commitAt})`);
  assert.ok(done >= commitAt, `the child's create completed only after COMMIT (done ${done}, commit ${commitAt})`);
  assert.equal(A.db.prepare("SELECT COUNT(*) AS n FROM items WHERE idem = 'late'").get().n, 1);
});

test("addDependency blocks an existing item until its new dependency verifies, and is idempotent", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const change = L.create({ idem: "c", title: "alpha 3-change", campaign: "c", target: "alpha", phase: "3-change", by: agent }).id;
  assert.equal(L.status(change), "open");
  const shared = L.create({ idem: "s", title: "shared 3-change", campaign: "c", target: "shared", phase: "3-change", by: agent }).id;
  const a = L.addDependency({ idem: "d1", item: change, blockedBy: shared, by: agent });
  assert.equal(a.created, true);
  assert.equal(L.status(change), "blocked");
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), [shared]);
  const again = L.addDependency({ idem: "d1", item: change, blockedBy: shared, by: agent });
  assert.deepEqual(again, { id: a.id, created: false });
  assert.equal(L.history(change).filter((r) => r.table === "deps").length, 1);
});

test("addDependency rejects missing items, self-dependencies and cycles", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const a = L.create({ idem: "a", title: "a", campaign: "c", target: "x", phase: "1", by: agent }).id;
  const b = L.create({ idem: "b", title: "b", campaign: "c", target: "x", phase: "2", blockedBy: [a], by: agent }).id;
  const c = L.create({ idem: "c", title: "c", campaign: "c", target: "x", phase: "3", blockedBy: [b], by: agent }).id;
  assert.throws(() => L.addDependency({ idem: "m", item: a, blockedBy: "missing", by: agent }), NotFound);
  assert.throws(() => L.addDependency({ idem: "m2", item: "missing", blockedBy: a, by: agent }), NotFound);
  assert.throws(() => L.addDependency({ idem: "self", item: a, blockedBy: a, by: agent }), /dependency cycle/);
  assert.throws(() => L.addDependency({ idem: "cyc", item: a, blockedBy: c, by: agent }), /dependency cycle/);
  assert.equal(L.history(a).filter((r) => r.table === "deps").length, 0);
  assert.equal(L.status(a), "open");
});

test("create with a missing blockedBy id throws NotFound and files nothing", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  const ok = L.create({ idem: "ok", title: "ok", campaign: "c", target: "x", phase: "1", by: agent }).id;
  assert.throws(() => L.create({ idem: "bad", title: "bad", campaign: "c", target: "x", phase: "2", blockedBy: [ok, "missing"], by: agent }), NotFound);
  assert.equal(L.db.prepare("SELECT COUNT(*) AS n FROM items").get().n, 1);
  assert.equal(L.db.prepare("SELECT COUNT(*) AS n FROM deps").get().n, 0);
  assert.deepEqual(L.ready({ campaign: "c" }).map((r) => r.id), [ok], "ready still lists valid work");
});
