// redact-file copies a file with the ledger's redaction applied and prints only counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = new URL("../redact-file.mjs", import.meta.url).pathname;
const SECRET = "SharedAccessKey=abc123+/=";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "redact-file-"));
  const patterns = join(dir, "redaction.json");
  writeFileSync(patterns, JSON.stringify([{ name: "sb-key", regex: "SharedAccessKey=([A-Za-z0-9+/=%]+)" }]));
  const input = join(dir, "in.txt");
  writeFileSync(input, `line one\nconn: ${SECRET}\n`);
  return { dir, patterns, input, output: join(dir, "out.txt") };
}
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

test("writes the redacted copy and prints counts, never content", () => {
  const { patterns, input, output } = setup();
  const r = run("--redact", patterns, input, output);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(output, "utf8"), "line one\nconn: SharedAccessKey=[REDACTED:sb-key]\n");
  const counts = JSON.parse(r.stdout);
  assert.equal(counts.redactions, 1);
  assert.equal(counts.bytesIn, Buffer.byteLength(readFileSync(input, "utf8")));
  assert.doesNotMatch(r.stdout + r.stderr, /abc123|line one/);
});

test("copies lines without a match byte for byte; redacts a credential escaped slashes split", () => {
  const { dir, patterns, output } = setup();
  const input = join(dir, "escaped.txt");
  writeFileSync(input, ["route: \\/api\\/v1  SharedAccessKey=abc123", "path \\/x\\/y", "conn: SharedAccessKey=ab\\/cd+ef="].join("\n"));
  const r = run("--redact", patterns, input, output);
  assert.equal(r.status, 0, r.stderr);
  const lines = readFileSync(output, "utf8").split("\n");
  assert.equal(lines[0], "route: /api/v1  SharedAccessKey=[REDACTED:sb-key]");
  assert.equal(lines[1], "path \\/x\\/y");
  assert.doesNotMatch(lines[2], /ab|cd|ef=/);
  assert.match(lines[2], /REDACTED:sb-key/);
});

test("a retry replaces an earlier copy at the same path", () => {
  const { patterns, input, output } = setup();
  writeFileSync(output, "earlier copy");
  const r = run("--redact", patterns, input, output);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(output, "utf8"), "line one\nconn: SharedAccessKey=[REDACTED:sb-key]\n");
});

test("refuses bad or empty patterns without echoing them", () => {
  const { dir, input, output } = setup();
  const bad = join(dir, "bad.json");
  writeFileSync(bad, `not json ${SECRET}`);
  const r = run("--redact", bad, input, output);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /abc123/);
  const empty = join(dir, "empty.json");
  writeFileSync(empty, "[]");
  assert.equal(run("--redact", empty, input, output).status, 1);
});
