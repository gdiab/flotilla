// adapters/ledger-sqlite/test/schema-conformance.test.mjs
// schema.sql must stay inside the portable subset core/ledger.md documents, so a new backend is a port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SQL = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const TYPES = new Set(["TEXT", "INTEGER"]);
const CONSTRAINTS = [/^PRIMARY KEY\b/, /^NOT NULL\b/, /^UNIQUE\b/, /^DEFAULT -?\d+\b/];
const COMMON = ["id", "idem", "seq", "by_id", "by_kind", "at"];
const BOUNDED_KEYS = new Set(["id", "idem", "name"]);

function parse(sql) {
  const statements = sql.split(";").map((s) => s.trim()).filter(Boolean);
  return statements.map((stmt) => {
    const m = stmt.match(/^CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*)\)$/);
    assert.ok(m, `only CREATE TABLE statements are allowed: ${stmt.slice(0, 60)}`);
    const columns = m[2].split(",").map((c) => c.trim().replace(/\s+/g, " ")).map((def) => {
      const [name, type, ...rest] = def.split(" ");
      return { name, type, rest: rest.join(" ") };
    });
    return { table: m[1], columns };
  });
}

const tables = parse(SQL);

test("schema.sql has only CREATE TABLE statements for the five tables and the counter", () => {
  assert.deepEqual(tables.map((t) => t.table).sort(), ["attests", "claims", "counters", "deps", "gates", "items"]);
});

test("every column type is TEXT or INTEGER and every constraint is in the portable set", () => {
  for (const { table, columns } of tables) {
    for (const { name, type, rest } of columns) {
      assert.ok(/^\w+$/.test(name), `${table}: bad column name ${name}`);
      assert.ok(TYPES.has(type), `${table}.${name}: type ${type} is not TEXT or INTEGER`);
      let left = rest;
      while (left) {
        const re = CONSTRAINTS.find((r) => r.test(left));
        assert.ok(re, `${table}.${name}: constraint "${left}" is outside PRIMARY KEY, NOT NULL, UNIQUE, DEFAULT <int>`);
        left = left.replace(re, "").trim();
      }
    }
  }
});

test("every record table carries id, idem, seq, by_id, by_kind, at", () => {
  for (const { table, columns } of tables.filter((t) => t.table !== "counters")) {
    const names = new Set(columns.map((c) => c.name));
    for (const c of COMMON) assert.ok(names.has(c), `${table} lacks ${c}`);
    assert.equal(columns.find((c) => c.name === "seq").type, "INTEGER");
  }
});

test("primary and unique keys sit only on bounded columns", () => {
  for (const { table, columns } of tables) {
    for (const { name, rest } of columns) {
      if (/PRIMARY KEY|UNIQUE/.test(rest)) assert.ok(BOUNDED_KEYS.has(name), `${table}.${name} is a key but not a bounded column`);
    }
  }
});
