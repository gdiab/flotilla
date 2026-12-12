#!/usr/bin/env node
// redact-file: copy one file to another with the redaction patterns applied, the same patterns
// the ledger applies to free text. Prints only counts as JSON, never file content, so a session
// can copy a large or secret-bearing file (an external reviewer's output or log) into evidence
// without reading it. It replaces an existing output: a retry copies to the same path.
//   node redact-file.mjs --redact <patterns.json> <in> <out>
import { readFileSync, writeFileSync } from "node:fs";
import { parsePatterns, redactString } from "./redact.mjs";

try {
  const argv = process.argv.slice(2);
  if (argv.length !== 4 || argv[0] !== "--redact") throw new Error("usage: redact-file.mjs --redact <patterns.json> <in> <out>");
  const [, patternsPath, input, output] = argv;
  const patterns = parsePatterns(readFileSync(patternsPath, "utf8"));
  if (!patterns.length) throw new Error("--redact holds no patterns");
  const text = readFileSync(input, "utf8");
  // Line by line with the ledger's own string redaction: a line with no match is copied byte for
  // byte; a matching line that holds JSON-escaped slashes (`\/`) is matched, and written, in its
  // unescaped form, so a credential the escapes split is not left half visible.
  const marks = (s) => (s.match(/\[REDACTED:/g) ?? []).length;
  const out = text.split("\n").map((line) => redactString(line, patterns)).join("\n");
  writeFileSync(output, out);
  console.log(JSON.stringify({ bytesIn: Buffer.byteLength(text), bytesOut: Buffer.byteLength(out), redactions: marks(out) - marks(text) }));
} catch (e) {
  console.error(`${e.name}: ${e.message}`);
  process.exit(1);
}
