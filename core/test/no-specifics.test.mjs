import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanCore } from "./no-specifics.mjs";

test("core/ has no stack, tracker, harness or model names", () => {
  const hits = scanCore(new URL("../", import.meta.url).pathname);
  assert.deepEqual(hits, [], "forbidden terms found:\n" + hits.join("\n"));
});

test("scanCore reports a forbidden term in any file, with file and line", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-specifics-"));
  try {
    const file = join(dir, "notes.json");
    writeFileSync(file, "{}\n\"tracker\": \"Jira\"\n");
    const hits = scanCore(dir);
    assert.equal(hits.length, 1, "hits:\n" + hits.join("\n"));
    assert.ok(hits[0].startsWith(`${file}:2: `), hits[0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scanCore skips only core/test/, not nested test directories", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-specifics-"));
  try {
    mkdirSync(join(dir, "test"));
    writeFileSync(join(dir, "test", "fixture.md"), "Jira\n");
    assert.deepEqual(scanCore(dir), []);

    mkdirSync(join(dir, "sub", "test"), { recursive: true });
    const nested = join(dir, "sub", "test", "fixture.md");
    writeFileSync(nested, "Jira\n");
    const hits = scanCore(dir);
    assert.equal(hits.length, 1, "hits:\n" + hits.join("\n"));
    assert.ok(hits[0].startsWith(`${nested}:1: `), hits[0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
