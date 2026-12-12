#!/usr/bin/env node
// fleet-ledger: thin CLI over ledger.mjs. Prints JSON. Exit 1 with the error message on stderr.
// Error messages never echo argument values: a mistyped flag or bad JSON may hold a secret.
import { readFileSync } from "node:fs";
import { openLedger } from "./ledger.mjs";
import { parsePatterns } from "./redact.mjs";

try {
  const [op, ...rest] = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith("--")) throw new Error(`expected --flag at argument ${i + 2}`);
    if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) throw new Error(`${rest[i]} needs a value`);
    args[rest[i].slice(2)] = rest[i + 1];
  }
  const need = (k) => { if (args[k] === undefined) throw new Error(`--${k} is required`); return args[k]; };
  const by = args["by-id"] ? { id: args["by-id"], kind: need("by-kind") } : undefined;
  const parse = (flag, text) => { try { return JSON.parse(text); } catch { throw new SyntaxError(`--${flag} is not valid JSON`); } };
  // --<k> <json>, or --<k>-file <path> (`-` reads stdin) so a secret-bearing value need not pass through argv.
  const json = (k, d) => {
    if (args[`${k}-file`] !== undefined) {
      const f = args[`${k}-file`];
      return parse(k, readFileSync(f === "-" ? 0 : f, "utf8"));
    }
    return args[k] === undefined ? d : parse(k, args[k]);
  };

  // --redact <file.json>: JSON array of { name, regex, flags }; openLedger applies it to attest
  // bodies, gate questions and quoted approvals before they are stored.
  const redactPatterns = args.redact === undefined ? undefined : parsePatterns(readFileSync(args.redact, "utf8"));
  // --gates <gates binding .md>: its section headings are the delegations a delegated resolve may cite.
  const delegations = args.gates === undefined ? [] : readFileSync(args.gates, "utf8").split("\n")
    .filter((l) => /^#{1,6}\s/.test(l)).map((l) => l.replace(/^#{1,6}\s+/, "").trim());
  if (args.delegation !== undefined && args.gates === undefined) throw new Error("--delegation needs --gates <gates binding file>");
  const L = openLedger({ path: need("db"), workspaceRoot: need("root"), redactPatterns, delegations });
  const ops = {
    create: () => L.create({ idem: need("idem"), title: need("title"), campaign: need("campaign"), target: need("target"), phase: need("phase"),
      requiresReview: args["requires-review"] === "true",
      exitGates: args["exit-gates"] ? args["exit-gates"].split(",").map((k) => k.trim()).filter(Boolean) : [], blockedBy: json("blocked-by", []), discoveredFrom: args["discovered-from"] ?? null,
      proposed: args.proposed === "true", by }),
    dep: () => L.addDependency({ idem: need("idem"), item: need("item"), blockedBy: need("blocked-by"), by }),
    ready: () => L.ready({ campaign: args.campaign }),
    rework: () => L.rework({ campaign: args.campaign }),
    // --item <id>: that item's owed gates; otherwise every item owing one (optionally --campaign).
    pending: () => (args.item !== undefined ? { item: args.item, pending: L.pendingGates(args.item) } : L.gatesOwed({ campaign: args.campaign })),
    claim: () => L.claim({ idem: need("idem"), item: need("item"), agent: need("agent"), session: need("session"), worktree: need("worktree"), leaseMinutes: Number(args.lease ?? 30), by }),
    renew: () => L.renew({ idem: need("idem"), item: need("item"), session: need("session"), leaseMinutes: Number(args.lease ?? 30), by }),
    release: () => L.release({ idem: need("idem"), item: need("item"), session: need("session"), by }),
    attest: () => L.attest({ idem: need("idem"), item: need("item"), kind: need("kind"), body: json("body", {}), evidence: json("evidence", []), session: args.session ?? null, by }),
    gate: () => L.gate({ idem: need("idem"), item: need("item"), gateKind: need("gate-kind"), question: need("question"), by }),
    resolve: () => L.resolve({ idem: need("idem"), gate: need("gate"), decision: need("decision"), quotedApproval: need("quoted"), delegation: args.delegation, by }),
    withdraw: () => L.withdraw({ idem: need("idem"), gate: need("gate"), reason: need("reason"), by }),
    close: () => L.close({ idem: need("idem"), item: need("item"), by }),
    accept: () => L.accept({ idem: need("idem"), item: need("item"), quotedApproval: need("quoted"), source: need("source"), by }),
    history: () => L.history(need("item")),
    status: () => ({ item: need("item"), status: L.status(args.item) }),
    waiting: () => L.waitingGates({ campaign: args.campaign }),
    expired: () => L.expiredClaims(need("session")),
    export: () => { process.stdout.write(L.exportJsonl()); return null; },
    import: () => L.importJsonl(readFileSync(need("file"), "utf8")),
  };
  if (!ops[op]) throw new Error(`unknown op; one of ${Object.keys(ops).join(" ")}`);
  const out = ops[op]();
  if (out !== null) process.stdout.write(JSON.stringify(out) + "\n");
} catch (e) {
  process.stderr.write(`${e.constructor.name}: ${e.message}\n`);
  process.exit(1);
}
