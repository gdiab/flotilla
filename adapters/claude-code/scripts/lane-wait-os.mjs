// @ts-check
// The lane-wait watcher's contact with the operating system: files lanes can write, the
// one-watcher lock, and running a tool. Everything here is policy-free; lane-wait.mjs decides.
import { spawn } from "node:child_process";
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readSync, readdirSync, unlinkSync, writeSync,
} from "node:fs";
import { join } from "node:path";

/**
 * @typedef {{ ok: true, text: string, mtimeMs: number } | { ok: false, missing: boolean, reason: string }} FileRead
 * @typedef {{ code: number, stdout: string, stderr: string }} RunResult
 */

// ------------------------------------------------------------------ files the lane can write
// Everything under campaigns/ is writable by lanes, so every file is opened without following a
// symbolic link and without blocking, and must be a regular file with a single link.

/** @param {string} path @param {number} maxBytes @returns {FileRead} */
export function readRegular(path, maxBytes) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    return { ok: false, missing: code === "ENOENT", reason: code === "ELOOP" ? "is a symbolic link" : `cannot be opened (${code})` };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, missing: false, reason: "is not a regular file" };
    if (st.nlink !== 1) return { ok: false, missing: false, reason: "has more than one hard link" };
    const buf = Buffer.alloc(maxBytes + 1);
    let size = 0;
    for (let n; size <= maxBytes && (n = readSync(fd, buf, size, buf.length - size, null)) > 0;) size += n;
    if (size > maxBytes) return { ok: false, missing: false, reason: `is over ${maxBytes} bytes` };
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, size));
    } catch {
      return { ok: false, missing: false, reason: "is not UTF-8 text" };
    }
    return { ok: true, text, mtimeMs: st.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/** @param {string} path @param {string} line */
export function appendLine(path, line) {
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(path, flags, 0o644);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new Error("is not a regular file with a single link");
    writeSync(fd, `${line}\n`);
  } finally {
    closeSync(fd);
  }
}

// Move src to <dir>/<base>.json (or <base>-2.json, ...) without ever replacing a file.
/** @param {string} src @param {string} dir @param {string} base */
export function moveNoClobber(src, dir, base) {
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}.json` : `${base}-${n}.json`;
    try {
      linkSync(src, join(dir, name));
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === "EEXIST") continue;
      throw e;
    }
    unlinkSync(src);
    return name;
  }
}

// Every directory but dotfiles; names are checked where they are used (parseWait, runName).
/** @param {string} dir */
export function realDirs(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((name) => {
    try {
      return !name.startsWith(".") && lstatSync(join(dir, name)).isDirectory();
    } catch {
      return false; // gone since the listing (a database journal, say)
    }
  }).sort();
}

// <sys/fcntl.h> on macOS: open(2) takes an exclusive flock on what it opens. The lock is on the
// campaigns directory itself, which no checkout or cleanup replaces while campaigns live in it;
// the kernel drops it when the descriptor closes or the process dies, so it is never stale.
const O_EXLOCK = 0x20;

/**
 * Take the installation's watcher lock, so that two watcher processes (a loop and a check by
 * hand, say) never act at once. `lost()` says when the campaigns path no longer names the locked
 * directory (it was moved or replaced, by a checkout say): a second watcher could then lock the
 * new one, so the holder must stop.
 * @param {string} install @returns {{ release: () => void, lost: () => string | null }}
 */
export function acquireLock(install) {
  if (process.platform !== "darwin") throw new Error("the lane-wait lock uses O_EXLOCK, which needs macOS");
  const dir = join(install, "campaigns");
  let fd;
  try {
    fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_EXLOCK);
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if (code === "EAGAIN" || code === "EWOULDBLOCK") throw new Error(`another lane-wait watcher holds the lock on ${dir}; stop it first`);
    throw new Error(`${dir} cannot be locked (${code})`);
  }
  const locked = fstatSync(fd);
  return {
    release: () => closeSync(fd),
    lost: () => {
      let now;
      try {
        now = lstatSync(dir);
      } catch {
        return `the campaigns directory ${dir} is gone; start the watcher again`;
      }
      return now.dev === locked.dev && now.ino === locked.ino ? null : `the campaigns directory ${dir} was replaced while the watcher ran; start it again`;
    },
  };
}

export const OUTPUT_MAX_BYTES = 32 * 1024 * 1024;

// Run a program without a shell, so nothing in its arguments is expanded here. The child gets its
// own process group: ctrl+c in the watcher's pane reaches only the watcher, which finishes its
// pass (main). At the timeout the group gets SIGTERM, then SIGKILL; the call returns at most a
// second after the timeout, and a moment after the child exits even if a grandchild keeps a pipe.
/** @param {string} cmd @param {string[]} args @param {{ timeoutMs?: number }} [opts] @returns {Promise<RunResult>} */
export function runProgram(cmd, args, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    /** @type {Buffer[]} */ const out = [];
    /** @type {Buffer[]} */ const err = [];
    let size = 0;
    let exited = false;
    /** @type {string | null} */
    let stopReason = null; // set when the watcher stops the call: a timeout or too much output
    /** @type {NodeJS.Timeout[]} */ const timers = [];
    const child = spawn(cmd, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    /** @param {number | null} code @param {string} [note] */
    const settle = (code, note) => {
      timers.forEach(clearTimeout);
      child.stdout.destroy();
      child.stderr.destroy();
      const stderr = Buffer.concat(err).toString("utf8");
      resolve(stopReason
        ? { code: 124, stdout: "", stderr: stopReason }
        : { code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: stderr || note || "" });
    };
    // Signal the child's group: before its leader exits, at the exit itself (synchronously in the
    // reap callback), or within the 200 ms after it while a grandchild keeps the group alive.
    /** @param {NodeJS.Signals} signal */
    const signalGroup = (signal) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch { /* already gone */ }
    };
    /** @param {string} reason */
    const stop = (reason) => {
      if (stopReason) return;
      stopReason = reason;
      signalGroup("SIGTERM");
      timers.push(setTimeout(() => !exited && signalGroup("SIGKILL"), 500), setTimeout(() => settle(null), 1000));
    };
    timers.push(setTimeout(() => !exited && stop(`timed out after ${timeoutMs} ms`), timeoutMs));
    /** @param {Buffer[]} chunks */
    const collect = (chunks) => (/** @type {Buffer} */ d) => {
      size += d.length;
      if (size <= OUTPUT_MAX_BYTES) chunks.push(d);
      else stop(`output over ${OUTPUT_MAX_BYTES} bytes`);
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    child.on("error", (e) => settle(1, e.message));
    child.on("exit", (code, signal) => {
      if (stopReason) signalGroup("SIGKILL"); // members that ignored SIGTERM, while the group id is still theirs
      exited = true;
      // Output still in the pipes arrives before "close"; a grandchild holding a pipe gets 200 ms.
      timers.push(setTimeout(() => settle(code, signal ? `stopped by ${signal}` : undefined), 200));
    });
    child.on("close", (code, signal) => settle(code, signal ? `stopped by ${signal}` : undefined));
  });
}
