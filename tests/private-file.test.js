// Generated state, logs, prompts and copied files must not be readable by another local user.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { writePrivate, appendPrivate, copyPrivate } = require(path.join(__dirname, "..", "tools", "private-file"));

test("writePrivate, appendPrivate and copyPrivate keep generated files at 0600", { skip: process.platform === "win32" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3private-"));
  const state = path.join(tmp, "state.json"), log = path.join(tmp, "listen.log"), copied = path.join(tmp, "copied.md");
  try {
    writePrivate(state, "one");
    assert.equal(fs.readFileSync(state, "utf8"), "one");
    assert.equal(fs.statSync(state).mode & 0o077, 0, "state is not group/world readable");
    assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.includes(".part")), [], "no temp file is left");
    writePrivate(state, "two");
    assert.equal(fs.readFileSync(state, "utf8"), "two");
    appendPrivate(log, "a line\n"); appendPrivate(log, "another\n");
    assert.equal(fs.readFileSync(log, "utf8"), "a line\nanother\n");
    assert.equal(fs.statSync(log).mode & 0o077, 0);
    writePrivate(copied, "source"); copyPrivate(state, copied);
    assert.equal(fs.readFileSync(copied, "utf8"), "two");
    assert.equal(fs.statSync(copied).mode & 0o077, 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("Windows fallback asks icacls to replace inherited permissions", { skip: process.platform !== "win32" }, () => {
  const cp = require("child_process"), real = cp.execFileSync, calls = [];
  cp.execFileSync = (file, args) => { calls.push([file, args]); return Buffer.from(""); };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3private-"));
  try {
    writePrivate(path.join(tmp, "state.json"), "x");
    assert.equal(calls[0][0], "icacls");
    assert.ok(calls[0][1].includes("/inheritance:r"));
    assert.ok(calls[0][1].some((a) => /^\/grant:r$/.test(a)));
  } finally { cp.execFileSync = real; fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("state, logs, watch state, prompts and copied files all use the private helper", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", "tools", f), "utf8");
  const t3ctl = read("t3ctl"), t3listen = read("t3listen");
  for (const needle of ["writePrivate(HERE", "writePrivate(STARTED", "writePrivate(f, text)", "copyPrivate(f.path, dst)", "writePrivate(sf"]) assert.ok(t3ctl.includes(needle), needle);
  for (const needle of ["writePrivate(CONF", "writePrivate(STATE", "appendPrivate(LOG"]) assert.ok(t3listen.includes(needle), needle);
});
