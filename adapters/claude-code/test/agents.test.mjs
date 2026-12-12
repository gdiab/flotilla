// Every core role has a plugin agent with the same name, the right tools and a
// dispatch entry in the fleet skill.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { roleFiles, roleTable, ROLES_DIR } from "../../../core/test/roles.mjs";

const AGENTS = new URL("../agents/", import.meta.url).pathname;
const SKILL = new URL("../skills/fleet/SKILL.md", import.meta.url).pathname;
const WRITE_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const NETWORK_TOOLS = ["WebFetch", "WebSearch"];

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, "no frontmatter");
  const out = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].replace(/^"|"$/g, "");
  }
  return out;
}
const tools = (fm) => fm.tools.split(",").map((t) => t.trim()).filter(Boolean);
const agent = (role) => readFileSync(join(AGENTS, `fleet-${role}.md`), "utf8");

test("one agent per core role, named fleet-<role>, pointing at its role file", () => {
  const roles = roleFiles();
  const agents = readdirSync(AGENTS).filter((f) => f.endsWith(".md")).map((f) => f.replace(/^fleet-|\.md$/g, "")).sort();
  assert.deepEqual(agents, roles);
  for (const role of roles) {
    const text = agent(role);
    assert.equal(frontmatter(text).name, `fleet-${role}`);
    assert.ok(text.includes(`core/roles/${role}.md`), `fleet-${role} does not name core/roles/${role}.md`);
  }
});

// Bash can still reach the network; that is bounded by the harness binding, not checked here.
test("read-only roles get no write tool; no-network roles get no web-fetch tool", () => {
  const table = roleTable(readFileSync(join(ROLES_DIR, "README.md"), "utf8"));
  const readOnly = table.filter((r) => r.access.startsWith("read-only"));
  assert.ok(readOnly.some((r) => r.role === "test-designer"), "test-designer is not read-only in the table");
  for (const { role, access } of readOnly) {
    const t = tools(frontmatter(agent(role)));
    for (const w of WRITE_TOOLS) assert.ok(!t.includes(w), `fleet-${role} has ${w}`);
    if (/no network/.test(access)) for (const n of NETWORK_TOOLS) assert.ok(!t.includes(n), `fleet-${role} has ${n}`);
  }
});

test("the fleet skill dispatches every role agent by its namespaced name", () => {
  const skill = readFileSync(SKILL, "utf8");
  for (const role of roleFiles()) {
    assert.ok(skill.includes(`flotilla:fleet-${role}\``), `SKILL.md does not name flotilla:fleet-${role}`);
  }
});
