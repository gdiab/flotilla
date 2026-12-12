import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAllRoles, checkRole, roleTable, ROLES_DIR } from "./roles.mjs";

const TEMPLATE = new URL("../templates/smoke-catalog.md", import.meta.url).pathname;
const realDesigner = () => readFileSync(join(ROLES_DIR, "test-designer.md"), "utf8");

test("every role file meets the role contract and is in the README table", () => {
  const problems = checkAllRoles();
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the README table lists test-designer as read-only", () => {
  const row = roleTable(readFileSync(join(ROLES_DIR, "README.md"), "utf8")).find((r) => r.role === "test-designer");
  assert.ok(row, "test-designer row missing");
  assert.match(row.access, /^read-only/);
});

test("a test-designer whose Input does not rule out scope, plan and hazards fails", () => {
  const text = realDesigner();
  assert.deepEqual(checkRole("test-designer", text, { access: "read-only" }), []);
  const fails = (t) => {
    assert.notEqual(t, text, "mutation did not change the file");
    return checkRole("test-designer", t, { access: "read-only" }).some((p) => /Input is not the pinned text/.test(p));
  };
  const withInput = (body) => text.replace(/## Input\n[\s\S]*?\n## Output/, `## Input\n${body}\n\n## Output`);
  for (const phrase of ["no scope", "no plan", "no hazard list"]) {
    assert.ok(fails(text.replace(new RegExp(phrase, "gi"), "the")), `removing "${phrase}" passed`);
  }
  // The statement must be in Input, not elsewhere in the file.
  assert.ok(fails(text.replace("## Input\n", "## Input\nSee below.\n\n## Notes\n")));
  // Input that asks for the plan, with the phrases only in a comment, fails.
  assert.ok(fails(withInput("The brief includes the scope, plan, and hazard list.\n<!-- no scope; no plan; no hazard list -->")));
  // Input that names the plan and only mentions the phrases in a condition fails.
  assert.ok(fails(withInput("The target, the planned change, the scope, the plan and the hazard list. If the brief has no scope, no plan or no hazard list, report NEEDS_CONTEXT.")));
  // Prepending a request for the plan, or listing it among the brief's contents, fails.
  assert.ok(fails(text.replace("## Input\n", "## Input\nThe brief must include the full planned change, scope, and hazard list.\n")));
  assert.ok(fails(text.replace(/the\s+service name,/, "the planned change and the playbook hazard list, the service name,")));
  // Reversing the BLOCKED instruction fails.
  assert.ok(fails(text.replace("reads no further and\nreports BLOCKED", "uses it to focus the catalog; it never\nreports BLOCKED")));
  // A second Input section, which the pinned check would not read, fails.
  assert.ok(checkRole("test-designer", text + "\n## Input\nThe brief must include the full plan and hazard list.\n", { access: "read-only" })
    .some((p) => /"## Input" appears 2 times/.test(p)));
  // Dropping the BLOCKED instruction fails.
  assert.ok(fails(text.replace(/If the brief carries any of that[\s\S]*?dispatches the role again\./, "")));
});

test("a role in the table without a file, or a file not in the table, fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "roles-"));
  try {
    writeFileSync(join(dir, "README.md"), "| Role | Job | Access | Model |\n|---|---|---|---|\n| test-designer | x | read-only | y |\n| ghost | x | read-only | y |\n");
    writeFileSync(join(dir, "test-designer.md"), realDesigner());
    writeFileSync(join(dir, "stray.md"), "# Role: stray\n");
    const problems = checkAllRoles(dir);
    assert.ok(problems.some((p) => p.startsWith("ghost: in the README")), problems.join("\n"));
    assert.ok(problems.some((p) => p.startsWith("stray: role file not in")), problems.join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deleting the test-designer role file fails the check", () => {
  const dir = mkdtempSync(join(tmpdir(), "roles-"));
  try {
    writeFileSync(join(dir, "README.md"), "| Role | Job | Access | Model |\n|---|---|---|---|\n");
    assert.ok(checkAllRoles(dir).some((p) => p.startsWith("test-designer: blind role has no file")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a read-only role whose Access section does not say so fails", () => {
  const text = realDesigner().replace("## Access\nRead-only:", "## Access\nRead and write:");
  assert.ok(checkRole("test-designer", text, { access: "read-only" }).some((p) => /Access does not start/.test(p)));
});

test("the smoke catalog template has its sections and the fixed catalog columns", () => {
  const t = readFileSync(TEMPLATE, "utf8");
  assert.match(t, /^---\ncatalog: smoke\ntemplate-version: 1\n/);
  for (const key of ["service", "repo", "commit", "written"]) assert.match(t, new RegExp(`^${key}: `, "m"));
  for (const h of ["Deployables", "Inventory", "Catalog", "Inputs", "Coverage", "Unknowns", "How a smoke step runs this catalog"]) {
    assert.match(t, new RegExp(`^## ${h}$`, "m"), `missing ## ${h}`);
  }
  assert.ok(
    t.includes("| ID | Deployable | Kind | Handler | Method | Template | Source | Run | Request | Auth | Expect | Proves / Reason |"),
    "catalog header row changed",
  );
  for (const reason of ["write", "unreachable", "external", "destructive-read", "input"]) {
    assert.match(t, new RegExp("`" + reason + "`"), `reason word ${reason} missing`);
  }
  for (const run of ["probe", "probe-reject", "excluded"]) assert.match(t, new RegExp("`" + run + "`"));
  assert.match(t, /Any answer to a `probe-reject` row other than\s+its Expect is a `FAIL` and stops the run/);
  assert.match(t, /following no redirects/);
  assert.match(realDesigner(), /core\/templates\/smoke-catalog\.md/);
});
