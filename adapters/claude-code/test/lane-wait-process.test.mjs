// adapters/claude-code/test/lane-wait-process.test.mjs
// The process side: the launch command, running tools, the CLI, signals and the lock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  script, osScript, makeInstall, logLines, pass, slowAz, azStarted, LAUNCH,
} from "./lane-wait-harness.mjs";
import { LAUNCH_FILE, defaultDeps, parseArgs, readLaunchCommand } from "../scripts/lane-wait.mjs";
import { acquireLock } from "../scripts/lane-wait-os.mjs";

test("the launch command is read from the installation, one line, or the watcher refuses to start", () => {
  const env = makeInstall({ wait: null });
  const file = join(env.install, LAUNCH_FILE);
  assert.equal(readLaunchCommand(env.install), LAUNCH);
  writeFileSync(file, `${LAUNCH}`);
  assert.equal(readLaunchCommand(env.install), LAUNCH, "a missing final newline is fine");
  for (const bad of ["", "\n", "a\nb\n", "a\u001b[2Jb\n"]) {
    writeFileSync(file, bad);
    assert.throws(() => readLaunchCommand(env.install), /one line/, JSON.stringify(bad));
  }
  rmSync(file);
  assert.throws(() => readLaunchCommand(env.install), /no lane launch command/);
  const r = spawnSync(process.execPath, [script, "check", "--install", env.install], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no lane launch command/);
  symlinkSync(join(env.ws, "elsewhere.txt"), file);
  assert.throws(() => readLaunchCommand(env.install), /symbolic link/);
});

test("commands run without a shell, so text reaches the program unexpanded", async () => {
  const literal = "$(echo expanded) `echo expanded` $HOME";
  const r = await defaultDeps().run(process.execPath, ["-e", "process.stdout.write(process.argv[1])", literal]);
  assert.deepEqual(r, { code: 0, stdout: literal, stderr: "" });
  const missing = await defaultDeps().run("lane-wait-no-such-program", []);
  assert.equal(missing.code, 1);
});

test("CLI: arguments are checked; check passes over an empty installation", () => {
  const env = makeInstall({ wait: null });
  assert.throws(() => parseArgs([], {}), /usage/);
  assert.throws(() => parseArgs(["loop", "--install", env.install], {}), /--interval/);
  assert.throws(() => parseArgs(["loop", "--interval", "5", "--install", env.install], {}), /at least 30/);
  assert.throws(() => parseArgs(["check", "--interval", "60", "--install", env.install], {}), /usage/);
  assert.throws(() => parseArgs(["check"], {}), /FLEET_INSTALL/);
  assert.throws(() => parseArgs(["check", "--install", env.ws], {}), /no campaigns/);
  assert.deepEqual(parseArgs(["loop", "--interval", "120"], { FLEET_INSTALL: env.install }), { command: "loop", install: env.install, interval: 120 });
  const r = spawnSync(process.execPath, [script, "check"], { env: { ...process.env, FLEET_INSTALL: env.install }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(spawnSync(process.execPath, [script, "loop"], { encoding: "utf8" }).status, 1);
});

test("loop stops on ctrl+c between passes", { timeout: 10000 }, async () => {
  const env = makeInstall({ wait: null });
  const child = spawn(process.execPath, [script, "loop", "--interval", "30", "--install", env.install], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  child.kill("SIGINT");
  const code = await new Promise((resolve) => child.once("close", (c) => resolve(c)));
  assert.equal(code, 0);
});

test("one watcher process per installation, held by the kernel and freed when it exits", { skip: process.platform !== "darwin" }, async () => {
  const env = makeInstall({ wait: null });
  writeFileSync(join(env.install, "campaigns", ".lane-wait.lock"), "999999999\n"); // a file left by an older version: not a lock
  const lock = acquireLock(env.install);
  try {
    assert.throws(() => acquireLock(env.install), /another lane-wait watcher holds the lock on .*campaigns/);
    const r = spawnSync(process.execPath, [script, "check", "--install", env.install], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /another lane-wait watcher/);
  } finally {
    lock.release();
  }
  acquireLock(env.install).release();
  // A holder killed outright frees the lock with it.
  const holder = spawn(process.execPath, ["-e", `import(${JSON.stringify(osScript)}).then((m) => { m.acquireLock(${JSON.stringify(env.install)}); console.log("held"); setInterval(() => {}, 1000); })`], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  assert.throws(() => acquireLock(env.install), /another lane-wait watcher/);
  holder.kill("SIGKILL");
  await new Promise((resolve) => holder.once("exit", resolve));
  acquireLock(env.install).release();
});

test("watchers starting together over an old lock file: exactly one holds it", { skip: process.platform !== "darwin", timeout: 60000 }, async () => {
  for (let trial = 0; trial < 6; trial++) {
    const env = makeInstall({ wait: null });
    writeFileSync(join(env.install, "campaigns", ".lane-wait.lock"), "999999999\n");
    const startAt = Date.now() + 700; // every starter spins until then, so they race for real
    // A holder keeps the lock until the test kills it, so a starter that is late still races it.
    const starters = Array.from({ length: 6 }, () => spawn(process.execPath, ["-e",
      `import(${JSON.stringify(osScript)}).then((m) => { while (Date.now() < ${startAt}) {} try { m.acquireLock(${JSON.stringify(env.install)}); console.log("HELD"); setInterval(() => {}, 1000); } catch { console.log("REFUSED"); } })`,
    ], { stdio: ["ignore", "pipe", "inherit"] }));
    try {
      const outputs = await Promise.all(starters.map((c) => new Promise((resolve) => {
        let out = "";
        c.stdout.on("data", (d) => {
          out += d;
          if (out.includes("\n")) resolve(out.trim());
        });
        c.once("close", () => resolve(out.trim()));
      })));
      assert.equal(outputs.filter((o) => o === "HELD").length, 1, `trial ${trial}: ${outputs.join(",")}`);
    } finally {
      for (const c of starters) c.kill("SIGKILL");
    }
  }
});

test("ctrl+c during a pass does not kill the pass's az read", { timeout: 20000 }, async () => {
  const env = makeInstall();
  const bin = slowAz(env.ws, 2);
  const child = spawn(process.execPath, [script, "loop", "--interval", "30", "--install", env.install], {
    detached: true, // its own process group, as a terminal runs a foreground job
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  await azStarted(bin); // a pass is in flight
  process.kill(-child.pid, "SIGINT"); // what the terminal sends on ctrl+c
  const code = await new Promise((resolve) => child.once("close", (c) => resolve(c)));
  assert.equal(code, 0, out);
  // The pass finished its az read: its only log line is the wait still open.
  const lines = logLines(env.install);
  assert.equal(lines.length, 1, out);
  assert.match(lines[0], /waiting build 101 inProgress/);
  assert.match(out, /waiting build 101 inProgress/);
});

test("a command's timeout bounds a child that ignores SIGTERM", { timeout: 15000 }, async () => {
  const t0 = Date.now();
  const r = await defaultDeps().run("sh", ["-c", "trap '' TERM; sleep 4; echo done"], { timeoutMs: 300 });
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  assert.deepEqual(r, { code: 124, stdout: "", stderr: "timed out after 300 ms" });
});

test("a call returns soon after its child exits, even if a grandchild in another group keeps the pipe", { timeout: 15000 }, async () => {
  const env = makeInstall({ wait: null });
  const parent = join(env.ws, "daemonize.mjs");
  writeFileSync(parent, `import { spawn } from "node:child_process"; spawn("/bin/sleep", ["4"], { detached: true, stdio: ["ignore", "inherit", "inherit"] }).unref(); console.log("parent exits");`);
  const t0 = Date.now();
  const r = await defaultDeps().run(process.execPath, [parent], { timeoutMs: 10000 });
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  assert.deepEqual(r, { code: 0, stdout: "parent exits\n", stderr: "" });
});

test("check mode finishes its pass on SIGINT or SIGTERM", { timeout: 20000 }, async () => {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const env = makeInstall();
    const bin = slowAz(env.ws, 2);
    const child = spawn(process.execPath, [script, "check", "--install", env.install], {
      detached: true,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    await azStarted(bin);
    process.kill(-child.pid, signal);
    const code = await new Promise((resolve) => child.once("close", (c) => resolve(c)));
    assert.equal(code, 0, `${signal}: ${out}`);
    assert.match(out, /waiting build 101 inProgress/, signal);
  }
});

test("removing or recreating files under campaigns/ (rm, git stash -u and pop) does not free the lock", { skip: process.platform !== "darwin", timeout: 30000 }, async () => {
  const env = makeInstall({ wait: null });
  const git = (...args) => execFileSync("git", ["-C", env.install, ...args], {
    encoding: "utf8", timeout: 10000,
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "init");
  const holder = spawn(process.execPath, ["-e", `import(${JSON.stringify(osScript)}).then((m) => { m.acquireLock(${JSON.stringify(env.install)}); console.log("held"); setInterval(() => {}, 1000); })`], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  try {
    const stray = join(env.install, "campaigns", ".lane-wait.lock");
    rmSync(stray, { force: true });
    writeFileSync(stray, "an old lock file\n");
    writeFileSync(join(env.install, "campaigns", "c1", "untracked.txt"), "x\n");
    git("stash", "push", "-u", "-q", "-m", "tidy");
    git("stash", "pop", "-q");
    assert.throws(() => acquireLock(env.install), /another lane-wait watcher holds the lock/);
  } finally {
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.once("exit", resolve));
  }
});

test("at a timeout, a grandchild that ignores SIGTERM is killed with the group", { timeout: 20000 }, async () => {
  const tag = `lanewaitleak${process.pid}`;
  const r = await defaultDeps().run("sh", ["-c", `(trap '' TERM; exec perl -e 'sleep 12' ${tag}) >/dev/null 2>&1 & wait`], { timeoutMs: 300 });
  assert.equal(r.code, 124);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  let alive = "";
  try {
    alive = execFileSync("pgrep", ["-f", tag], { encoding: "utf8", timeout: 5000 }).trim();
  } catch { /* none left */ }
  if (alive) execFileSync("pkill", ["-9", "-f", tag], { timeout: 5000 });
  assert.equal(alive, "", `grandchild ${alive} still running after the call returned`);
});

test("a second signal during a pass exits with 128 + the signal number", { timeout: 20000 }, async () => {
  const env = makeInstall();
  const bin = slowAz(env.ws, 3);
  const child = spawn(process.execPath, [script, "check", "--install", env.install], {
    detached: true, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: ["ignore", "pipe", "pipe"],
  });
  await azStarted(bin);
  process.kill(-child.pid, "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 200));
  process.kill(-child.pid, "SIGTERM");
  const code = await new Promise((resolve) => child.once("close", (c) => resolve(c)));
  assert.equal(code, 143);
});

test("output over the cap is reported as such, not as a timeout", { timeout: 20000 }, async () => {
  const r = await defaultDeps().run("sh", ["-c", "head -c 40000000 /dev/zero"], { timeoutMs: 10000 });
  assert.equal(r.code, 124);
  assert.match(r.stderr, /output over 33554432 bytes/);
});

test("a watcher whose terminal closes mid-pass finishes the pass, logs it and exits", { skip: process.platform !== "darwin", timeout: 30000 }, async () => {
  const env = makeInstall();
  const bin = slowAz(env.ws, 2, { fail: true });
  // script(1) gives the watcher a terminal; killing script closes it, as closing the pane does.
  const term = spawn("script", ["-q", "/dev/null", process.execPath, script, "check", "--install", env.install], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: ["ignore", "ignore", "ignore"],
  });
  await azStarted(bin);
  term.kill("SIGKILL");
  const pgrep = () => {
    try {
      return execFileSync("pgrep", ["-f", env.install], { encoding: "utf8", timeout: 5000 }).trim();
    } catch {
      return "";
    }
  };
  for (let i = 0; i < 40 && (pgrep() || !logLines(env.install).length); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  const left = pgrep();
  if (left) execFileSync("pkill", ["-9", "-f", env.install], { timeout: 5000 });
  assert.equal(left, "", "the watcher is still running after its terminal closed");
  assert.match(logLines(env.install).join("\n"), /condition-error az exited 1/);
});

test("a loop whose campaigns directory is replaced stops, rather than run beside another watcher", { skip: process.platform !== "darwin", timeout: 20000 }, async () => {
  const env = makeInstall({ wait: null });
  const lock = acquireLock(env.install);
  assert.equal(lock.lost(), null);
  lock.release();
  const child = spawn(process.execPath, [script, "loop", "--interval", "30", "--install", env.install], { stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise((resolve) => child.once("close", (c) => resolve(c)));
  try {
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    await new Promise((resolve) => child.stdout.once("data", resolve));
    const campaigns = join(env.install, "campaigns");
    renameSync(campaigns, `${campaigns}.old`); // what a checkout of a commit without it, then back, does
    mkdirSync(campaigns);
    const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("still running"), 8000))]);
    assert.equal(code, 1);
    // The watcher checks once a second; a check between the rename and the mkdir sees "gone".
    assert.match(err, /campaigns directory .* (was replaced|is gone)/);
    acquireLock(env.install).release();
  } finally {
    child.kill("SIGKILL");
  }
});

test("a child that exits just before its deadline keeps its result, even with a grandchild on the pipe", { timeout: 15000 }, async () => {
  // The child exits at about 450 ms, inside the 200 ms it is given to close its pipes, when the
  // 600 ms deadline passes.
  const r = await defaultDeps().run("sh", ["-c", "(sleep 3) & sleep 0.45; echo ok"], { timeoutMs: 600 });
  assert.deepEqual(r, { code: 0, stdout: "ok\n", stderr: "" });
});
