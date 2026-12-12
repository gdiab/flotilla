// adapters/ledger-sqlite/test/delegate.test.mjs
// Delegated resolve: the controller decides a gate under a delegation the gates binding grants
// Human-only gates (merge, scope, Tier G) refuse it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openLedger, HumanRequired, DelegationRefused, DELEGATION_PREFIX } from "../ledger.mjs";

const agent = { id: "worker", kind: "agent" };
const checker = { id: "checker", kind: "agent" };
const s1 = { id: "sess-1", kind: "session" };
const human = { id: "owner", kind: "human" };
const controller = { id: "controller", kind: "delegate" };
const SECTION = "Rung 1: test-write approval tiers";

function setup({ exitGates = ["communicate"], question = "send the draft?", gateKind } = {}) {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  writeFileSync(join(root, "e.txt"), "");
  const L = openLedger({ path: ":memory:", workspaceRoot: root, delegations: [SECTION, "Rung 1 delegations"] });
  const item = L.create({ idem: "i", title: "x", campaign: "c", target: "gamma", phase: "8-qa-parity", exitGates, by: s1 }).id;
  L.claim({ idem: "k", item, agent: "w", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: ["e.txt"], session: "sess-1", by: s1 });
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass" }, evidence: ["e.txt"], by: checker });
  const g = L.gate({ idem: "g1", item, gateKind: gateKind ?? exitGates[0], question, by: s1 });
  return { L, item, gate: g.gateId };
}

test("a delegate resolves a gate when it cites a delegation the binding grants; the item verifies", () => {
  const { L, item, gate } = setup();
  const r = L.resolve({ idem: "r1", gate, decision: "approve", quotedApproval: "controller: Tier C, all items hold", delegation: SECTION, by: controller });
  assert.equal(L.status(item), "verified");
  const row = L.history(item).find((x) => x.id === r.id);
  assert.equal(row.by_kind, "delegate");
  assert.equal(row.by_id, "controller");
  assert.equal(row.question, DELEGATION_PREFIX + SECTION);
});

test("a delegate without a citation, or citing a section the binding lacks, is refused; the gate stays open", () => {
  const { L, item, gate } = setup();
  assert.throws(() => L.resolve({ idem: "r1", gate, decision: "approve", quotedApproval: "ok", by: controller }), DelegationRefused);
  assert.throws(() => L.resolve({ idem: "r2", gate, decision: "approve", quotedApproval: "ok", delegation: "Rung 9: anything goes", by: controller }), DelegationRefused);
  assert.equal(L.status(item), "waiting:communicate");
});

test("merge and scope gates refuse a delegate even with a valid citation", () => {
  for (const kind of ["merge", "scope"]) {
    const { L, item, gate } = setup({ exitGates: [kind] });
    assert.throws(() => L.resolve({ idem: "r1", gate, decision: "approve", quotedApproval: "ok", delegation: SECTION, by: controller }), HumanRequired);
    assert.equal(L.status(item), `waiting:${kind}`);
    L.resolve({ idem: "r2", gate, decision: "approve", quotedApproval: "approve", by: human });
    assert.equal(L.status(item), "verified");
  }
});

test("a gate whose question is marked Tier G refuses a delegate", () => {
  const { L, item, gate } = setup({ question: "Approve the write plan (Tier G: changes shared reference data)?" });
  assert.throws(() => L.resolve({ idem: "r1", gate, decision: "approve", quotedApproval: "ok", delegation: SECTION, by: controller }), HumanRequired);
  assert.equal(L.status(item), "waiting:communicate");
});

test("agents and sessions still cannot resolve; a human cannot pass a delegation", () => {
  const { L, gate } = setup();
  assert.throws(() => L.resolve({ idem: "r1", gate, decision: "approve", quotedApproval: "ok", delegation: SECTION, by: agent }), HumanRequired);
  assert.throws(() => L.resolve({ idem: "r2", gate, decision: "approve", quotedApproval: "ok", delegation: SECTION, by: s1 }), HumanRequired);
  assert.throws(() => L.resolve({ idem: "r3", gate, decision: "approve", quotedApproval: "ok", delegation: SECTION, by: human }), TypeError);
});

test("delegate identity is refused everywhere except resolve (close, accept, attest, claim, create)", () => {
  const { L, item } = setup();
  assert.throws(() => L.close({ idem: "c1", item, by: controller }), TypeError);
  assert.throws(() => L.attest({ idem: "a9", item, kind: "progress", body: {}, by: controller }), TypeError);
  assert.throws(() => L.create({ idem: "n1", title: "y", campaign: "c", target: "gamma", phase: "x", by: controller }), TypeError);
  const p = L.create({ idem: "p1", title: "z", campaign: "c", target: "gamma", phase: "extra", proposed: true, by: s1 }).id;
  assert.throws(() => L.accept({ idem: "ac", item: p, quotedApproval: "x", source: "y", by: controller }), TypeError);
});

test("a delegate reject sends the item to rework like a human reject", () => {
  const { L, item, gate } = setup();
  L.resolve({ idem: "r1", gate, decision: "reject", quotedApproval: "controller: Tier C item 3 fails (no dry run)", delegation: SECTION, by: controller });
  assert.equal(L.status(item), "attested");
  assert.deepEqual(L.rework({ campaign: "c" }).map((r) => r.id), [item]);
});

test("export/import keeps a delegated resolve; import refuses a delegate resolve without a citation or on a merge gate", () => {
  const { L, item, gate } = setup();
  L.resolve({ idem: "r1", gate, decision: "approve", quotedApproval: "ok", delegation: SECTION, by: controller });
  const text = L.exportJsonl();
  const M = openLedger({ path: ":memory:", workspaceRoot: mkdtempSync(join(tmpdir(), "fleet-")) });
  M.importJsonl(text);
  assert.equal(M.history(item).filter((r) => r.by_kind === "delegate").length, 1);
  const lines = text.trim().split("\n").map((l) => JSON.parse(l));
  const bad1 = lines.map((r) => (r.table === "gates" && r.by_kind === "delegate" ? { ...r, question: null } : r));
  const N = openLedger({ path: ":memory:", workspaceRoot: mkdtempSync(join(tmpdir(), "fleet-")) });
  assert.throws(() => N.importJsonl(bad1.map((r) => JSON.stringify(r)).join("\n")), HumanRequired);
  const bad2 = lines.map((r) => (r.table === "gates" ? { ...r, gate_kind: "merge" } : r));
  const O = openLedger({ path: ":memory:", workspaceRoot: mkdtempSync(join(tmpdir(), "fleet-")) });
  assert.throws(() => O.importJsonl(bad2.map((r) => JSON.stringify(r)).join("\n")), HumanRequired);
});

test("CLI: --delegation needs --gates; a heading in the gates file is accepted, a missing one refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-cli-"));
  const db = join(dir, "l.db");
  const gates = join(dir, "gates.md");
  writeFileSync(join(dir, "e.txt"), "");
  writeFileSync(gates, `# Gates\n\n## ${SECTION}\n\ntext\n`);
  const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));
  const run = (...a) => JSON.parse(execFileSync("node", [cli, ...a, "--db", db, "--root", dir], { encoding: "utf8" }));
  const runErr = (...a) => { try { execFileSync("node", [cli, ...a, "--db", db, "--root", dir], { encoding: "utf8", stdio: "pipe" }); return ""; } catch (e) { return String(e.stderr); } };
  const s = ["--by-id", "s", "--by-kind", "session"];
  const item = run("create", "--idem", "i", "--title", "t", "--campaign", "c", "--target", "x", "--phase", "p", "--exit-gates", "communicate", ...s).id;
  const g = run("gate", "--idem", "g", "--item", item, "--gate-kind", "communicate", "--question", "send?", ...s).gateId;
  const d = ["--by-id", "controller", "--by-kind", "delegate"];
  assert.match(runErr("resolve", "--idem", "r0", "--gate", g, "--decision", "approve", "--quoted", "ok", "--delegation", SECTION, ...d), /needs --gates/);
  assert.match(runErr("resolve", "--idem", "r1", "--gate", g, "--decision", "approve", "--quoted", "ok", "--delegation", "No such section", "--gates", gates, ...d), /DelegationRefused/);
  assert.ok(run("resolve", "--idem", "r2", "--gate", g, "--decision", "approve", "--quoted", "ok", "--delegation", SECTION, "--gates", gates, ...d).id);
});
