import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, redactValue, defaultPatterns } from "../redact.mjs";
import { openLedger } from "../ledger.mjs";

const sb = { name: "sb-key", regex: /SharedAccessKey=([A-Za-z0-9+/=%]+)/g };
const endpoint = { name: "sb-endpoint", regex: /Endpoint=sb:\/\/([^;\s"']+)/g };

test("replaces the value, keeps the setting name", () => {
  const out = redact("conn: Endpoint=sb://example-dev.servicebus.windows.net/;SharedAccessKeyName=x;SharedAccessKey=abc123+/=", [sb, endpoint]);
  assert.equal(out, "conn: Endpoint=sb://[REDACTED:sb-endpoint];SharedAccessKeyName=x;SharedAccessKey=[REDACTED:sb-key]");
});

test("still redacts when URL-encoded", () => {
  assert.match(redact("SharedAccessKey%3Dabc%2B123", [{ name: "sb-key", regex: /SharedAccessKey(?:=|%3D)([A-Za-z0-9+/=%]+)/g }]), /REDACTED:sb-key/);
});

test("redactValue: a value followed by a quote keeps the record valid JSON", () => {
  const body = { role: "checker", result: "pass", note: 'called https://x/api?key=SECRETVALUE"then" more', list: ["a?token=T0KEN\\"] };
  const text = JSON.stringify(redactValue(body, defaultPatterns()));
  const back = JSON.parse(text);
  assert.doesNotMatch(text, /SECRETVALUE|T0KEN/);
  assert.equal(back.note, 'called https://x/api?key=[REDACTED:url-key]"then" more');
  assert.equal(back.result, "pass");
});

test("redactValue: a JSON-escaped slash inside a value does not leave a credential suffix", () => {
  // The string itself holds escaped slashes, as text copied from a JSON log does.
  const raw = "Endpoint=sb:\\/\\/h.net\\/;SharedAccessKey=ab\\/cd+ef=";
  assert.ok(raw.includes("\\/"));
  const text = JSON.stringify(redactValue({ conn: raw }, [sb, endpoint]));
  assert.doesNotMatch(text, /cd\+ef|h\.net/);
  assert.equal(JSON.parse(text).conn, "Endpoint=sb://[REDACTED:sb-endpoint];SharedAccessKey=[REDACTED:sb-key]");
});

test("redactValue leaves strings with no match untouched, including escaped slashes", () => {
  const v = { p: "a\\/b", n: 3, ok: true, nil: null };
  assert.deepEqual(redactValue(v, [sb]), v);
});

test("default patterns catch a JWT and key= in a URL", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123_-";
  const out = redact(`bearer ${jwt} and https://x/api?code=1&key=SECRETVALUE&y=2`, defaultPatterns());
  assert.doesNotMatch(out, /eyJhbGci/);
  assert.doesNotMatch(out, /SECRETVALUE/);
  assert.match(out, /key=\[REDACTED:url-key\]&y=2/);
});

test("only the captured occurrence is replaced when the value also appears earlier in the match", () => {
  const out = redact("token=abc;abc", [{ name: "t", regex: /token=abc;(abc)/g }]);
  assert.equal(out, "token=abc;[REDACTED:t]");
});

test("attest bodies are redacted on write", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp", redactPatterns: [sb] });
  const agent = { id: "probe", kind: "agent" };
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  L.attest({ idem: "a", item, kind: "progress", body: { note: "SharedAccessKey=topsecret" }, by: agent });
  const row = L.history(item).find((r) => r.table === "attests");
  assert.doesNotMatch(row.body, /topsecret/);
});

test("a redacted attest body with a quote after the secret still parses in status()", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp", redactPatterns: defaultPatterns() });
  const agent = { id: "checker", kind: "agent" };
  const s1 = { id: "sess-1", kind: "session" };
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  L.claim({ idem: "k", item, agent: "w", session: "sess-1", worktree: "/w", by: s1 });
  L.attest({ idem: "a1", item, kind: "completion", body: {}, evidence: [], session: "sess-1", by: s1 });
  L.attest({ idem: "a2", item, kind: "verdict", body: { role: "checker", result: "pass", note: 'https://h/?key=SECRET"x' }, by: agent });
  assert.equal(L.status(item), "verified");
  const row = L.history(item).filter((r) => r.table === "attests").at(-1);
  assert.doesNotMatch(row.body, /SECRET/);
  assert.equal(JSON.parse(row.body).role, "checker");
});

test("a __proto__ key survives redaction as a data key through attest and history", () => {
  const L = openLedger({ path: ":memory:", workspaceRoot: "/tmp", redactPatterns: [sb] });
  const agent = { id: "probe", kind: "agent" };
  const item = L.create({ idem: "i", title: "t", campaign: "c", target: "x", phase: "p", by: agent }).id;
  L.attest({ idem: "a", item, kind: "progress", body: JSON.parse('{"__proto__":{"note":"evidence"},"ok":1}'), by: agent });
  const body = L.history(item).find((r) => r.table === "attests").body;
  assert.equal(body, '{"__proto__":{"note":"evidence"},"ok":1}');
  const back = JSON.parse(body);
  assert.deepEqual(Object.keys(back), ["__proto__", "ok"]);
  assert.equal(Object.getOwnPropertyDescriptor(back, "__proto__").value.note, "evidence");
});

test("parsePatterns compiles a pattern file and refuses a malformed one without echoing it", async () => {
  const { parsePatterns } = await import("../redact.mjs");
  const [p] = parsePatterns('[{ "name": "k", "regex": "key=(\\\\w+)" }]');
  assert.equal(p.name, "k");
  assert.equal(p.regex.flags, "g");
  for (const bad of ["not json SECRET", '{"name":"k"}', '[{"name":"k"}]', '[{"name":"k","regex":"("}]', '[{"name":"k","regex":"x","flags":1}]']) {
    assert.throws(() => parsePatterns(bad), (e) => e instanceof SyntaxError && !e.message.includes("SECRET"), bad);
  }
});
