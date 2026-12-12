// adapters/ledger-sqlite/test/export.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { openLedger, NotFound, HumanRequired } from "../ledger.mjs";

const agent = { id: "worker", kind: "agent" };
const s1 = { id: "sess-1", kind: "session" };
const checker = { id: "checker", kind: "agent" };

test("export then import into a fresh ledger reproduces every status", () => {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  writeFileSync(join(root, "e.txt"), "");
  const A = openLedger({ path: ":memory:", workspaceRoot: root });
  const item = A.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  A.claim({ idem: "k", item, agent: "w", session: "sess-1", worktree: "/w", by: s1 });
  A.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  A.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, by: checker });
  const text = A.exportJsonl();
  assert.equal(text.trim().split("\n").length, 4);
  const B = openLedger({ path: ":memory:", workspaceRoot: root });
  const r = B.importJsonl(text);
  assert.equal(r.inserted, 4);
  assert.equal(B.status(item), "verified");
  assert.deepEqual(B.importJsonl(text), { inserted: 0, skipped: 4 });
});

test("import restores the seq counter so later writes sort after imported rows", () => {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const A = openLedger({ path: ":memory:", workspaceRoot: root });
  A.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent });
  A.create({ idem: "j", title: "u", campaign: "c", target: "x", phase: "p", by: agent });
  const text = A.exportJsonl();
  const rows = text.trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(rows.every((r) => Number.isInteger(r.seq)));
  assert.ok(rows.every((r) => r.table !== "counters"));
  const maxSeq = Math.max(...rows.map((r) => r.seq));
  const B = openLedger({ path: ":memory:", workspaceRoot: root });
  B.importJsonl(text);
  const id = B.create({ idem: "k", title: "v", campaign: "c", target: "x", phase: "p", by: agent }).id;
  const created = B.history(id)[0];
  assert.ok(created.seq > maxSeq);
});

test("cli round trip: create, status, export", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-cli-"));
  const db = join(dir, "ledger.db");
  const cli = new URL("../cli.mjs", import.meta.url).pathname;
  const run = (...args) => JSON.parse(execFileSync("node", [cli, ...args, "--db", db, "--root", dir], { encoding: "utf8" }));
  const c = run("create", "--idem", "x", "--title", "hello", "--campaign", "c", "--target", "t", "--phase", "p", "--by-id", "scout", "--by-kind", "agent");
  assert.equal(c.created, true);
  assert.equal(run("status", "--item", c.id).status, "open");
  assert.equal(run("ready", "--campaign", "c").length, 1);
  const out = execFileSync("node", [cli, "export", "--db", db, "--root", dir], { encoding: "utf8" });
  assert.match(out, /"table":"items"/);
});

test("cli argument errors use the error contract", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-cli-"));
  const db = join(dir, "ledger.db");
  const cli = new URL("../cli.mjs", import.meta.url).pathname;
  const a = spawnSync("node", [cli, "create", "--by-id", "x", "--db", db, "--root", dir], { encoding: "utf8" });
  assert.equal(a.status, 1);
  assert.match(a.stderr, /^Error: --by-kind is required/);
  const b = spawnSync("node", [cli, "status", "--db", db, "--root", dir, "--item"], { encoding: "utf8" });
  assert.equal(b.status, 1);
  assert.match(b.stderr, /needs a value/);
});

function cliEnv() {
  const dir = mkdtempSync(join(tmpdir(), "fleet-cli-"));
  const db = join(dir, "ledger.db");
  const cli = new URL("../cli.mjs", import.meta.url).pathname;
  const redactFile = join(dir, "redaction.json");
  writeFileSync(redactFile, JSON.stringify([{ name: "url-key", regex: "[?&](?:key|token)=([^&\\s\"']+)", flags: "gi" }]));
  const run = (args, input) => spawnSync("node", [cli, ...args, "--db", db, "--root", dir], { encoding: "utf8", input });
  return { dir, run, redactFile };
}

test("cli: malformed --body never echoes its content on stderr", () => {
  const { run } = cliEnv();
  const c = JSON.parse(run(["create", "--idem", "x", "--title", "t", "--campaign", "c", "--target", "t", "--phase", "p", "--by-id", "a", "--by-kind", "agent"]).stdout);
  const r = run(["attest", "--idem", "a", "--item", c.id, "--kind", "progress", "--body", '{"conn":"Password=SUPERSECRET', "--by-id", "a", "--by-kind", "agent"]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "SyntaxError: --body is not valid JSON\n");
  assert.doesNotMatch(r.stderr + r.stdout, /SUPERSECRET/);
  const bad = run(["status", "SUPERSECRET", "x"]);
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stderr, /SUPERSECRET/);
});

test("cli: --body-file reads a file or stdin, and its bad JSON is not echoed either", () => {
  const { dir, run } = cliEnv();
  const c = JSON.parse(run(["create", "--idem", "x", "--title", "t", "--campaign", "c", "--target", "t", "--phase", "p", "--by-id", "a", "--by-kind", "agent"]).stdout);
  const f = join(dir, "body.json");
  writeFileSync(f, JSON.stringify({ note: "from file" }));
  assert.equal(run(["attest", "--idem", "a1", "--item", c.id, "--kind", "progress", "--body-file", f, "--by-id", "a", "--by-kind", "agent"]).status, 0);
  assert.equal(run(["attest", "--idem", "a2", "--item", c.id, "--kind", "progress", "--body-file", "-", "--by-id", "a", "--by-kind", "agent"], JSON.stringify({ note: "from stdin" })).status, 0);
  const bodies = JSON.parse(run(["history", "--item", c.id]).stdout).filter((r) => r.table === "attests").map((r) => JSON.parse(r.body).note);
  assert.deepEqual(bodies, ["from file", "from stdin"]);
  const bad = run(["attest", "--idem", "a3", "--item", c.id, "--kind", "progress", "--body-file", "-", "--by-id", "a", "--by-kind", "agent"], "{ key=SUPERSECRET");
  assert.equal(bad.stderr, "SyntaxError: --body is not valid JSON\n");
});

test("cli: gate questions and quoted approvals are stored redacted, so export never shows the secret", () => {
  const { run, redactFile } = cliEnv();
  const c = JSON.parse(run(["create", "--idem", "x", "--title", "t", "--campaign", "c", "--target", "t", "--phase", "p", "--by-id", "a", "--by-kind", "agent", "--redact", redactFile]).stdout);
  const g = run(["gate", "--idem", "g", "--item", c.id, "--gate-kind", "publish", "--question", "deploy to https://app/x?key=SECRETKEY now?", "--by-id", "s", "--by-kind", "session", "--redact", redactFile]);
  assert.equal(g.status, 0, g.stderr);
  const gateId = JSON.parse(g.stdout).gateId;
  const r = run(["resolve", "--idem", "r", "--gate", gateId, "--decision", "approve", "--quoted", "yes use https://app/x?token=SECRETTOKEN", "--by-id", "owner", "--by-kind", "human", "--redact", redactFile]);
  assert.equal(r.status, 0, r.stderr);
  const waiting = run(["waiting", "--redact", redactFile]).stdout;
  const exported = run(["export"]).stdout;
  for (const text of [waiting, exported]) assert.doesNotMatch(text, /SECRETKEY|SECRETTOKEN/);
  assert.match(exported, /key=\[REDACTED:url-key\] now\?/);
  assert.match(exported, /token=\[REDACTED:url-key\]/);
});

test("import never echoes a malformed line", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  assert.throws(() => L.importJsonl('{"table":"items","title":"Password=SUPERSECRET'), (e) => e.message === "import line 1 is not valid JSON");
});

test("export reads all tables in one snapshot: a writer cannot commit between two table reads", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-snap-"));
  const path = join(dir, "ledger.db");
  const A = openLedger({ path, workspaceRoot: dir });
  A.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent });
  const B = openLedger({ path, workspaceRoot: dir });
  B.db.exec("PRAGMA busy_timeout = 0");
  // Interleave a second connection's write after the items read and before the claims read.
  const prepare = A.db.prepare.bind(A.db);
  let attempted = false, writeError = null;
  A.db.prepare = (sql) => {
    if (sql.includes("FROM claims") && !attempted) {
      attempted = true;
      try { B.create({ idem: "late", title: "late", campaign: "c", target: "x", phase: "p", by: agent }); } catch (e) { writeError = e; }
    }
    return prepare(sql);
  };
  const text = A.exportJsonl();
  A.db.prepare = prepare;
  assert.ok(attempted);
  assert.match(String(writeError?.message), /locked|busy/i, "the export's read transaction held the snapshot");
  assert.doesNotMatch(text, /"idem":"late"/);
  assert.equal(A.db.isTransaction, false, "the read transaction ended");
  B.create({ idem: "late", title: "late", campaign: "c", target: "x", phase: "p", by: agent });
});

function validExport() {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  const A = openLedger({ path: ":memory:", workspaceRoot: root });
  const item = A.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  A.claim({ idem: "k", item, agent: "w", session: "sess-1", worktree: "/w", by: s1 });
  return { root, rows: A.exportJsonl().trim().split("\n").map((l) => JSON.parse(l)) };
}
const toText = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

function assertImportRejected(rows, pattern) {
  const B = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  assert.throws(() => B.importJsonl(toText(rows)), pattern);
  assert.equal(B.db.prepare("SELECT COUNT(*) AS n FROM items").get().n, 0, "nothing kept");
  assert.equal(B.db.prepare("SELECT COUNT(*) AS n FROM claims").get().n, 0, "nothing kept");
}

test("import rejects an unknown column and rolls back", () => {
  const { rows } = validExport();
  rows[0].status = "verified";
  assertImportRejected(rows, /line 1: unknown column for items/);
});

test("import rejects a row without an integer seq", () => {
  const { rows } = validExport();
  delete rows[1].seq;
  assertImportRejected(rows, /line 2: seq must be an integer/);
});

test("import rejects a row whose item is in neither the import nor the ledger", () => {
  const { rows } = validExport();
  assertImportRejected(rows.filter((r) => r.table !== "items"), NotFound);
});

test("import rejects a gate resolve or close not authored by a human", () => {
  const { rows } = validExport();
  const item = rows[0].id;
  const close = { table: "gates", id: "g", idem: "g", item, kind: "resolve", ref: null, gate_kind: "close", question: null, decision: "approve", quoted_approval: "closed", by_id: "worker", by_kind: "agent", at: "2026-01-05T10:00:00.000Z", seq: 99 };
  assertImportRejected([...rows, close], HumanRequired);
  const B = openLedger({ path: ":memory:", workspaceRoot: "/tmp" });
  B.importJsonl(toText([...rows, { ...close, by_id: "owner", by_kind: "human" }]));
  assert.equal(B.status(item), "closed", "the same row by a human imports");
});
