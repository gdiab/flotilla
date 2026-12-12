// adapters/claude-code/test/context-tokens.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findTranscript, lastContextTokens } from "../scripts/context-tokens.mjs";

const script = fileURLToPath(new URL("../scripts/context-tokens.mjs", import.meta.url));
const call = (usage, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", message: { model, usage } });

test("sums input, cache read, cache write and output of the last model call", () => {
  const log = [
    call({ input_tokens: 1, cache_read_input_tokens: 10 }),
    call({ input_tokens: 2, cache_read_input_tokens: 300, cache_creation_input_tokens: 40, output_tokens: 1000 }),
  ].join("\n");
  assert.equal(lastContextTokens(log), 1342);
});

test("skips records whose usage is empty, not an object, or not non-negative integer counts", () => {
  const log = [
    call({ input_tokens: 9 }),
    call({}),
    call({ input_tokens: "2", cache_read_input_tokens: "x" }),
    call({ input_tokens: true }),
    call({ input_tokens: 200001, output_tokens: -2 }),
    call({ input_tokens: 1.5 }),
    call({ input_tokens: 1e308, output_tokens: 1e308 }),
    call({ input_tokens: { valueOf: 0, toString: 0 } }),
    "null",
    JSON.stringify({ type: "assistant", message: { usage: 3 } }),
  ].join("\n");
  assert.equal(lastContextTokens(log), 9);
});

test("an explicit zero usage is the last call, not a reason to look further back", () => {
  const log = [call({ input_tokens: 250001 }), call({ input_tokens: 0, output_tokens: 0 })].join("\n");
  assert.equal(lastContextTokens(log), 0);
});

test("skips limit messages, other entries and a half-written last line", () => {
  const log = [
    call({ input_tokens: 5 }),
    call({ input_tokens: 0 }, "<synthetic>"),
    JSON.stringify({ type: "user", message: { content: "hi" } }),
    '{"type":"assistant","mess',
  ].join("\n");
  assert.equal(lastContextTokens(log), 5);
});

test("returns null when no model call exists", () => {
  assert.equal(lastContextTokens(JSON.stringify({ type: "user" })), null);
  assert.equal(lastContextTokens(""), null);
  assert.equal(lastContextTokens("  \n\n"), null);
});

test("finds the transcript in any project and prints the number", () => {
  const dir = mkdtempSync(join(tmpdir(), "ctx-"));
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  mkdirSync(join(dir, "projects", "b"), { recursive: true });
  writeFileSync(join(dir, "projects", "b", "s1.jsonl"), call({ input_tokens: 7 }) + "\n");
  assert.equal(findTranscript("s1", dir), join(dir, "projects", "b", "s1.jsonl"));
  assert.equal(findTranscript("nope", dir), null);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir };
  assert.equal(execFileSync("node", [script, "s1"], { env, encoding: "utf8" }).trim(), "7");
  assert.equal(spawnSync("node", [script, "nope"], { env }).status, 1);
});
