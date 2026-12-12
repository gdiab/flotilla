// core/test/no-specifics.mjs
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

// core/ stays tool-neutral: no stack, tracker, cloud, harness or model names. The repository-wide
// check (test/no-specifics.mjs) also covers core/ for names of organisations, people and hosts.
export const FORBIDDEN = [
  /\.NET\b/, /\bJira\b/, /\bAzure\b/, /\bKudu\b/,
  /\bClaude\b/, /\bCodex\b/, /\bOpus\b/, /\bSonnet\b/, /\bHaiku\b/,
  /\bBeads\b/, /\bbd\b/, /\.claude\b/,
];

export function scanCore(coreDir) {
  const hits = [];
  const testDir = resolve(coreDir, "test");
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (resolve(p) !== testDir) walk(p);
        continue;
      }
      if (!statSync(p).isFile()) continue;
      const lines = readFileSync(p, "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const re of FORBIDDEN) if (re.test(line)) hits.push(`${p}:${i + 1}: ${re}`);
      });
    }
  };
  walk(coreDir);
  return hits;
}

if (process.argv[1] && process.argv[1].endsWith("no-specifics.mjs")) {
  const hits = scanCore(new URL("../", import.meta.url).pathname);
  if (hits.length) { console.error(hits.join("\n")); process.exit(1); }
  console.log("core/ clean");
}
