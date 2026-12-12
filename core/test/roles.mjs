// core/test/roles.mjs: the role contract every core/roles/<role>.md must meet.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ROLES_DIR = new URL("../roles/", import.meta.url).pathname;
export const REQUIRED_HEADINGS = ["Purpose", "Access", "Input", "Output", "Never", "Summary format"];

// Roles whose brief must not carry the planned change, with their Input
// section pinned word for word (HTML comments stripped, whitespace
// collapsed). Any surrounding text could reverse the statement's meaning
// (review rounds 1 and 2), so a change to the Input is a change here too.
export const BLIND_INPUTS = {
  "test-designer": [
    "A role brief with exactly six things: the repository path, the commit, the service name, the service's root paths in the repository (one per deployable), the path of the catalog template (`core/templates/smoke-catalog.md`), and the output path.",
    "The service name and root paths name the target, not the work.",
    "The brief carries no scope, no plan and no hazard list: nothing about the planned change, why the catalog is wanted, or what anyone expects to break.",
    "If the brief carries any of that, the test-designer reads no further and reports BLOCKED with the reason \"brief names the planned change\"; the orchestrator rewrites the brief and dispatches the role again.",
    "The orchestrator writes the brief and names the output in the service's catalog directory, `<install>/catalogs/<service>/<commit>/` (`brief.md`, or `brief-<k>.md` for a later dispatch, and `smoke-catalog.md`), never under a campaign, so no path names the work.",
    "A phase that needs the catalog copies it into its own evidence.",
  ].join(" "),
};
export const BLIND_ROLES = Object.keys(BLIND_INPUTS);
const prose = (s) => s.replace(/<!--[\s\S]*?-->/g, " ").replace(/\s+/g, " ");

// The roles table in core/roles/README.md: [{ role, access }].
export function roleTable(readme) {
  const rows = [];
  for (const line of readme.split("\n")) {
    const m = line.match(/^\|\s*([a-z][a-z-]*)\s*\|[^|]*\|\s*([^|]*?)\s*\|[^|]*\|\s*$/);
    if (m && m[1] !== "role") rows.push({ role: m[1], access: m[2] });
  }
  return rows;
}

// The body of one "## <heading>" section, or null when the heading is absent.
export function section(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

// Problems with one role file; an empty list means it meets the contract.
export function checkRole(role, text, { access = "", blind = BLIND_ROLES.includes(role) } = {}) {
  const problems = [];
  if (!text.startsWith(`# Role: ${role}\n`)) problems.push(`${role}: first line is not "# Role: ${role}"`);
  for (const h of REQUIRED_HEADINGS) {
    const n = text.split("\n").filter((l) => l.trim() === `## ${h}`).length;
    if (n === 0) problems.push(`${role}: missing "## ${h}"`);
    if (n > 1) problems.push(`${role}: "## ${h}" appears ${n} times`);
  }
  if (access.startsWith("read-only")) {
    const a = section(text, "Access") ?? "";
    if (!/^\s*Read-only\b/.test(a)) problems.push(`${role}: table says read-only but Access does not start "Read-only"`);
  }
  if (blind) {
    const input = prose(section(text, "Input") ?? "").trim();
    if (input !== BLIND_INPUTS[role]) problems.push(`${role}: Input is not the pinned text that rules out scope, plan and hazards`);
  }
  return problems;
}

export function roleFiles(dir = ROLES_DIR) {
  return readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").map((f) => f.slice(0, -3)).sort();
}

export function checkAllRoles(dir = ROLES_DIR) {
  const table = roleTable(readFileSync(join(dir, "README.md"), "utf8"));
  const problems = [];
  const listed = table.map((r) => r.role).sort();
  const files = roleFiles(dir);
  for (const r of files) if (!listed.includes(r)) problems.push(`${r}: role file not in the README roles table`);
  for (const r of listed) if (!files.includes(r)) problems.push(`${r}: in the README roles table but no ${r}.md`);
  for (const blind of BLIND_ROLES) if (!files.includes(blind)) problems.push(`${blind}: blind role has no file`);
  for (const { role, access } of table) {
    if (!files.includes(role)) continue;
    problems.push(...checkRole(role, readFileSync(join(dir, `${role}.md`), "utf8"), { access }));
  }
  return problems;
}
