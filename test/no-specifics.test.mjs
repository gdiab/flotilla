// test/no-specifics.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findIn, parseTerms, scanHistory, scanRepo, scanTree } from "./no-specifics.mjs";

test("the repository holds no forbidden shape, nor a private term when FLOTILLA_PRIVATE_TERMS is set", () => {
  const { hits } = scanRepo();
  assert.deepEqual(hits, [], "found:\n" + hits.join("\n"));
});

// The fixtures below use made-up terms, so this file names nothing a real list forbids.
const fixture = (files) => {
  const dir = mkdtempSync(join(tmpdir(), "no-specifics-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
};

test("a term matches as whole words in any case and separator, across a line break, and inside a word when long", () => {
  const terms = parseTerms("# a comment\n\nzorblax corp\nquux\nfrobnitzer\n");
  assert.equal(terms.length, 3);
  assert.deepEqual(findIn("see ZORBLAX_corp here", terms, []), ["1: private term #1"]);
  assert.deepEqual(findIn("ok zorblax\ncorp", terms, []), ["1: private term #1"]);
  assert.deepEqual(findIn("Quux-API and quuxes", terms, []), ["1: private term #2"], "a short term matches whole words only");
  assert.deepEqual(findIn("the FrobnitzerApi\nnew-frobnitzer", terms, []), ["1: private term #3", "2: private term #3"]);
  assert.deepEqual(findIn("nothing here", terms, []), []);
});

test("files and paths are scanned; a term's text never appears in the report", () => {
  const terms = parseTerms("quuxhost\n");
  const dir = fixture({ "a.md": "ok\non quuxhost now\n", "quuxhost/c.md": "fine\n" });
  try {
    const hits = scanTree(dir, { terms, shapes: [] });
    assert.deepEqual(hits, ["a.md:2: private term #1", "quuxhost: path private term #1", "quuxhost/c.md: path private term #1"]);
    assert.ok(hits.every((h) => !h.slice(h.indexOf(":")).includes("quuxhost")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("commit author, committer and message are scanned", () => {
  const dir = fixture({ "a.md": "x\n" });
  try {
    const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
    git("init", "-q");
    git("add", "a.md");
    git("-c", "user.name=Quux Person", "-c", `user.email=${["q", "example.org"].join("@")}`, "-c", "commit.gpgsign=false",
      "commit", "-q", "-m", "first\n\nmentions zorblax");
    const hits = scanHistory(dir, { terms: parseTerms("quux\nzorblax\n") });
    assert.equal(hits.length, 2, hits.join("\n"));
    assert.match(hits[0], /author\/committer: private term #1/);
    assert.match(hits[1], /message line 3: private term #2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shapes: e-mail, home directory and IPv4 are caught; placeholders, loopback and versions are not", () => {
  // Joined at run time, so this file holds none of the shapes it tests.
  const bad = [["mail someone", "example.org"].join("@"), ["path ", "Users", "someone", "x"].join("/"),
    ["C:", "Users", "someone"].join("\\"), ["host 10", 1, 2, 3].join(".")];
  const good = ["path /home/user/work", "loopback 127.0.0.1:9333", "version 1.2.3", "build 2026.01.15.1", "v1.2.3.4.5"];
  const dir = fixture({ "bad.md": bad.join("\n"), "good.md": good.join("\n") });
  try {
    assert.deepEqual(scanTree(dir, { terms: [] }), ["bad.md:1: e-mail address", "bad.md:2: home directory", "bad.md:3: home directory", "bad.md:4: IPv4 address"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without FLOTILLA_PRIVATE_TERMS the scan says it checked shapes only", () => {
  assert.equal(scanRepo({}).termsChecked, false);
});

test("an infix term matches across separators and a line break", () => {
  const terms = parseTerms("frobnitzer\n");
  assert.deepEqual(findIn("the frob-\nnitzer api", terms, []), ["1: private term #1"]);
});

test("symbolic-link targets are scanned and binary files are reported, not decoded", () => {
  const dir = fixture({ "bin.dat": "ok\0zorblax\n" });
  try {
    symlinkSync("../zorblax/x", join(dir, "link"));
    const hits = scanTree(dir, { terms: parseTerms("zorblax\n"), shapes: [] });
    assert.deepEqual(hits, ["bin.dat: binary file, not scanned: review it by hand", "link: link target private term #1"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("history: a file version and a path that are gone from the tree are still found", () => {
  const dir = fixture({ "a.md": "x\n" });
  try {
    const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=A", "-c", "user.email=a", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    git("init", "-q");
    assert.deepEqual(scanHistory(dir, { terms: parseTerms("zorblax\n") }), [], "no commit yet: nothing to scan, no error");
    writeFileSync(join(dir, "a.md"), "mentions zorblax\n");
    writeFileSync(join(dir, "zorblax.md"), "y\n");
    git("add", "-A");
    git("commit", "-q", "-m", "one");
    writeFileSync(join(dir, "a.md"), "clean\n");
    git("rm", "-q", "zorblax.md");
    git("commit", "-q", "-am", "two");
    assert.deepEqual(scanTree(dir, { terms: parseTerms("zorblax\n"), shapes: [] }), []);
    const hits = scanHistory(dir, { terms: parseTerms("zorblax\n"), shapes: [] });
    assert.ok(hits.some((h) => /^history a\.md \([0-9a-f]{12}\):1: private term #1$/.test(h)), hits.join("\n"));
    assert.ok(hits.includes("history zorblax.md: path private term #1"), hits.join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("history: a git failure throws instead of reading as a clean history", () => {
  const dir = fixture({ ".git": "gitdir: /nonexistent\n" });
  try {
    assert.throws(() => scanHistory(dir, { terms: [] }));
    assert.deepEqual(scanHistory(fixture({ "a.md": "x\n" }), { terms: [] }), [], "not a checkout: no history");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("history: a second name for identical content, and commits on a ref other than an unborn HEAD, are scanned", () => {
  const dir = fixture({ "a.md": "same\n" });
  try {
    const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=A", "-c", "user.email=a", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "zorblax.md"), "same\n");
    git("add", "-A");
    git("commit", "-q", "-m", "one");
    git("rm", "-q", "zorblax.md");
    git("commit", "-q", "-m", "two");
    git("checkout", "-q", "--orphan", "unborn");
    const hits = scanHistory(dir, { terms: parseTerms("zorblax\n"), shapes: [] });
    assert.ok(hits.includes("history zorblax.md: path private term #1"), hits.join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
