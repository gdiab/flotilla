// test/no-specifics.mjs
// Repository-wide check, run by `npm run check:repo` and the test suite. Two kinds of rule:
//
// - SHAPES below: values that identify a person's machine or mailbox without naming anyone (an
//   e-mail address, a home directory, an IPv4 address). Checked wherever terms are, except
//   commit author and committer fields.
// - Private terms: names a project must not mention (a client, its systems, people, hosts). They
//   are never stored in this repository, because a public list, even hashed, confirms a guess.
//   Point FLOTILLA_PRIVATE_TERMS at a plain-text file of your own, one term per line (# starts a
//   comment). A term matches as a run of whole words, any case, any separators, across line
//   breaks; a term of six or more letters and digits also matches inside a longer word
//   ("Acmecorp" in "AcmecorpApi", across separators and line breaks too). Checked in every file,
//   path and symbolic-link target on disk, every file version and path in the history reachable
//   from any ref, and every commit's author, committer and message. Without the variable the
//   check says that it skipped them. Encoded text (base64, say) is not decoded; a binary file is
//   reported for a person to look at.
//
// Secrets are gitleaks' job (README, "Before publishing"); this check does not look for them.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SKIP_DIRS = new Set([".git", "node_modules"]);
const MIN_INFIX = 6;

/** @typedef {{ name: string, re: RegExp }} Shape */
/** @typedef {{ term: string, words: string[], compact: string }} Term */

/** @type {Shape[]} */
export const SHAPES = [
  { name: "e-mail address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/ },
  { name: "home directory", re: /(?:\/(?:Users|home)\/(?!user\b)|[A-Za-z]:\\Users\\)[A-Za-z0-9._-]+/ },
  { name: "IPv4 address", re: /(?<![\d.])(?!127\.0\.0\.1(?![\d.]))(?!0\.0\.0\.0(?![\d.]))(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\d.])/ },
];

/** @param {string} text @returns {string[]} */
const words = (text) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Parse a private term file. @param {string} text @returns {Term[]} */
export function parseTerms(text) {
  return text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    .map((term) => ({ term, words: words(term), compact: words(term).join("") }))
    .filter((t) => t.words.length > 0);
}

/**
 * Every place in `text` a term or a shape occurs, as "<line>: <what>". A term's own text is never
 * printed, so the report can be shared; the line says where to look.
 * @param {string} text @param {Term[]} terms @param {Shape[]} shapes
 */
export function findIn(text, terms, shapes) {
  /** @type {string[]} */
  const hits = [];
  const lines = text.split("\n");
  // The word stream of the whole text, with the line each word is on, so a term split across a
  // line break still matches. `compact` is the same stream with no separators, for infix matches.
  /** @type {{ w: string, line: number }[]} */
  const stream = lines.flatMap((line, i) => words(line).map((w) => ({ w, line: i + 1 })));
  const compact = stream.map((s) => s.w).join("");
  const lineAt = stream.flatMap((s) => Array(s.w.length).fill(s.line));
  terms.forEach((t, n) => {
    /** @type {Set<number>} */
    const at = new Set();
    for (let i = 0; i + t.words.length <= stream.length; i++) {
      if (t.words.every((w, k) => stream[i + k].w === w)) at.add(stream[i].line);
    }
    if (t.compact.length >= MIN_INFIX) {
      for (let i = compact.indexOf(t.compact); i !== -1; i = compact.indexOf(t.compact, i + 1)) at.add(lineAt[i]);
    }
    for (const line of [...at].sort((a, b) => a - b)) hits.push(`${line}: private term #${n + 1}`);
  });
  lines.forEach((line, i) => { for (const { name, re } of shapes) if (re.test(line)) hits.push(`${i + 1}: ${name}`); });
  return hits;
}

/**
 * Scan a file's bytes. A file with a NUL byte is binary: it is reported, not decoded, so a person
 * looks at it before it is published.
 * @param {string} label @param {Buffer} bytes @param {Term[]} terms @param {Shape[]} shapes
 */
function scanBytes(label, bytes, terms, shapes) {
  if (bytes.includes(0)) return [`${label}: binary file, not scanned: review it by hand`];
  return findIn(bytes.toString("utf8"), terms, shapes).map((h) => `${label}:${h}`);
}

/** @param {string} label @param {string} path @param {Term[]} terms @param {Shape[]} shapes */
const scanPath = (label, path, terms, shapes) => findIn(path, terms, shapes).map((h) => `${label}: path ${h.replace(/^1: /, "")}`);

/**
 * Scan every file, symbolic-link target and path under `root`, as it is on disk.
 * @param {string} root @param {{ terms: Term[], shapes?: Shape[] }} rules @returns {string[]}
 */
export function scanTree(root, { terms, shapes = SHAPES }) {
  /** @type {string[]} */
  const hits = [];
  /** @param {string} dir */
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const rel = relative(root, p).split(sep).join("/");
      const st = lstatSync(p);
      if (st.isDirectory() && SKIP_DIRS.has(name)) continue;
      hits.push(...scanPath(rel, rel, terms, shapes));
      if (st.isDirectory()) walk(p);
      else if (st.isSymbolicLink()) hits.push(...findIn(readlinkSync(p), terms, shapes).map((h) => `${rel}: link target ${h.replace(/^1: /, "")}`));
      else if (st.isFile()) hits.push(...scanBytes(rel, readFileSync(p), terms, shapes));
    }
  };
  walk(root);
  return hits;
}

/**
 * Scan the history reachable from any ref: every commit's author, committer and message (shapes
 * in the message only; the author's own e-mail is the commit's business), and every path and
 * file version (a symbolic link's blob is its target). A root that is not a git checkout (an
 * unpacked archive), or whose refs hold no commit, has no history; any git failure throws, so an
 * unread history is never reported clean.
 * @param {string} root @param {{ terms: Term[], shapes?: Shape[] }} rules @returns {string[]}
 */
export function scanHistory(root, { terms, shapes = SHAPES }) {
  if (!existsSync(join(root, ".git"))) return [];
  /** @param {string[]} args @param {string} [input] */
  const git = (args, input) => execFileSync("git", ["-C", root, ...args], { input, maxBuffer: 1 << 30 });
  if (!git(["rev-list", "--all", "--max-count=1"]).length) return []; // no ref holds a commit yet
  const log = git(["log", "--all", "-z", "--format=%H%x1f%an <%ae> %cn <%ce>%x1f%B"]).toString("utf8");
  const hits = log.split("\0").filter(Boolean).flatMap((entry) => {
    const [sha, people, message] = entry.replace(/^\n/, "").split("\x1f");
    return [
      ...findIn(people, terms, []).map((h) => `commit ${sha.slice(0, 12)} author/committer: ${h.replace(/^1: /, "")}`),
      ...findIn(message, terms, shapes).map((h) => `commit ${sha.slice(0, 12)} message line ${h}`),
    ];
  });
  // Every path any reachable commit added, changed or deleted, which is every path that ever
  // existed, independent of content (one blob can sit under several names).
  const paths = new Set(git(["log", "--all", "-m", "--no-renames", "--format=", "--name-only", "-z"]).toString("utf8").split("\0").filter(Boolean));
  for (const path of paths) hits.push(...scanPath(`history ${path}`, path, terms, shapes));
  // Every reachable blob's content, once per blob, read in one batch; labelled with one of its paths.
  /** @type {Map<string, string>} */
  const pathOf = new Map();
  for (const line of git(["rev-list", "--all", "--objects"]).toString("utf8").split("\n")) {
    const [sha, ...path] = line.split(" ");
    if (sha && path.length && !pathOf.has(sha)) pathOf.set(sha, path.join(" "));
  }
  const batch = git(["cat-file", "--batch"], [...pathOf.keys()].join("\n") + "\n");
  for (let at = 0; at < batch.length;) {
    const eol = batch.indexOf(10, at);
    const [sha, type, size] = batch.subarray(at, eol).toString("utf8").split(" ");
    const body = batch.subarray(eol + 1, eol + 1 + Number(size));
    at = eol + 1 + Number(size) + 1;
    if (type === "blob") hits.push(...scanBytes(`history ${pathOf.get(sha)} (${sha.slice(0, 12)})`, body, terms, shapes));
  }
  return hits;
}

/** @returns {{ hits: string[], termsChecked: boolean }} */
export function scanRepo(env = process.env) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const termsFile = env.FLOTILLA_PRIVATE_TERMS;
  const terms = termsFile ? parseTerms(readFileSync(termsFile, "utf8")) : [];
  return { hits: [...scanTree(root, { terms }), ...scanHistory(root, { terms })], termsChecked: Boolean(termsFile) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { hits, termsChecked } = scanRepo();
  if (hits.length) { console.error(hits.join("\n")); process.exit(1); }
  console.log(termsChecked ? "repository clean (shapes and private terms)" : "repository clean (shapes only; set FLOTILLA_PRIVATE_TERMS to check private terms too)");
}
