import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger } from "../ledger.mjs";

const agent = { id: "orchestrator", kind: "agent" };

async function waitFor(paths, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!paths.every((p) => existsSync(p))) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${paths.join(", ")}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("two processes racing for one item: exactly one claim succeeds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-race-"));
  const db = join(dir, "ledger.db");
  const L = openLedger({ path: db, workspaceRoot: dir });
  const item = L.create({ idem: "i", title: "alpha 3-change", campaign: "upgrade", target: "alpha", phase: "3-change", by: agent }).id;
  L.db.close();

  // Each child opens the file, acknowledges with a ready file, spins until the start file appears,
  // then claims once. The parent writes the start file only after both children are ready.
  const child = join(dir, "child.mjs");
  writeFileSync(child, `
    import { openLedger, ClaimConflict } from ${JSON.stringify(new URL("../ledger.mjs", import.meta.url).href)};
    import { existsSync, writeFileSync } from "node:fs";
    const [,, db, dir, session, item] = process.argv;
    const L = openLedger({ path: db, workspaceRoot: dir });
    writeFileSync(dir + "/ready-" + session, "");
    const started = Date.now();
    while (!existsSync(dir + "/go")) {
      if (Date.now() - started > 10_000) { process.stdout.write("ERROR barrier timeout"); process.exit(1); }
    }
    try {
      const r = L.claim({ idem: "k-" + session, item, agent: "worker", session, worktree: dir + "/" + session, by: { id: session, kind: "session" } });
      process.stdout.write("WON " + r.claimId);
    } catch (e) {
      process.stdout.write(e instanceof ClaimConflict ? "LOST" : "ERROR " + e.message);
    }
  `);
  const { spawn } = await import("node:child_process");
  const kids = ["lane-alpha", "lane-beta"].map((s) => spawn("node", [child, db, dir, s, item], { stdio: ["ignore", "pipe", "inherit"] }));
  const outs = kids.map((k) => new Promise((res) => { let o = ""; k.stdout.on("data", (d) => (o += d)); k.on("close", () => res(o.trim())); }));
  await waitFor(["lane-alpha", "lane-beta"].map((s) => join(dir, `ready-${s}`)));
  writeFileSync(join(dir, "go"), "");
  const results = await Promise.all(outs);
  assert.equal(results.filter((r) => r.startsWith("WON")).length, 1, results.join(" | "));
  assert.equal(results.filter((r) => r === "LOST").length, 1, results.join(" | "));

  const M = openLedger({ path: db, workspaceRoot: dir });
  assert.equal(M.history(item).filter((r) => r.table === "claims" && r.kind === "claim").length, 1, "exactly one claim row");
});

test("two lanes claim two different targets of one campaign with no interference", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-lanes-"));
  const db = join(dir, "ledger.db");
  const A = openLedger({ path: db, workspaceRoot: dir });
  const idn = A.create({ idem: "idn", title: "alpha 1-inventory", campaign: "upgrade", target: "alpha", phase: "1-inventory", by: agent }).id;
  const prf = A.create({ idem: "prf", title: "beta 1-inventory", campaign: "upgrade", target: "beta", phase: "1-inventory", by: agent }).id;
  const B = openLedger({ path: db, workspaceRoot: dir });
  A.claim({ idem: "ka", item: idn, agent: "worker", session: "lane-alpha", worktree: dir + "/alpha", by: { id: "lane-alpha", kind: "session" } });
  B.claim({ idem: "kb", item: prf, agent: "worker", session: "lane-beta", worktree: dir + "/beta", by: { id: "lane-beta", kind: "session" } });
  assert.equal(A.liveClaim(prf).session, "lane-beta");
  assert.equal(B.liveClaim(idn).session, "lane-alpha");
  assert.deepEqual(A.ready({ campaign: "upgrade" }), []);
});
