#!/usr/bin/env node
// Print a Claude Code session's current context size in tokens: what the last model call read
// plus what it wrote, which is what the next call rereads. A session cannot see this number
// itself; core/orchestrator.md "Fresh sessions" compares it with the limit.
// Usage: context-tokens.mjs <session id>
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function findTranscript(sessionId, configDir) {
  const projects = join(configDir, "projects");
  if (!existsSync(projects)) return null;
  for (const project of readdirSync(projects)) {
    const path = join(projects, project, `${sessionId}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}

const MAX_TOKENS = 1e9; // far above any real context; a larger value is not a token count
const TOKEN_FIELDS = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"];

export function lastContextTokens(transcript) {
  const lines = transcript.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // a line still being written
    }
    const message = entry?.message;
    if (entry?.type !== "assistant" || !message?.usage || message.model === "<synthetic>") continue;
    const tokens = TOKEN_FIELDS.map((field) => message.usage[field] ?? 0);
    if (!Number.isInteger(message.usage.input_tokens)) continue; // not a usage record
    if (!tokens.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_TOKENS)) continue;
    return tokens.reduce((sum, n) => sum + n, 0);
  }
  return null;
}

function main([sessionId]) {
  if (!sessionId) throw new Error("usage: context-tokens.mjs <session id>");
  const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const path = findTranscript(sessionId, configDir);
  if (!path) throw new Error(`no transcript for session ${sessionId} under ${configDir}`);
  const tokens = lastContextTokens(readFileSync(path, "utf8"));
  if (tokens === null) throw new Error(`no model call in ${path}`);
  console.log(tokens);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
