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

test("Windows fallback asks icacls again after every atomic replacement", { skip: process.platform !== "win32" }, () => {
  const cp = require("child_process"), real = cp.execFileSync, calls = [];
  cp.execFileSync = (file, args) => { calls.push([file, args]); return Buffer.from(""); };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3private-")), state = path.join(tmp, "state.json");
  try {
    writePrivate(state, "x"); writePrivate(state, "y");
    assert.equal(calls[0][0], "icacls");
    assert.ok(calls[0][1].includes("/inheritance:r"));
    assert.ok(calls[0][1].some((a) => /^\/grant:r$/.test(a)));
    assert.equal(calls.filter((c) => c[0] === "icacls").length, 2, "the second rename needs its own ACL check");
  } finally { cp.execFileSync = real; fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("copyPrivate makes the temporary file private before copying project bytes", { skip: process.platform === "win32" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3private-copy-")), src = path.join(tmp, "src"), dst = path.join(tmp, "dst");
  let tempMode = -1;
  const real = fs.copyFileSync;
  try {
    writePrivate(src, "project bytes");
    fs.copyFileSync = (s, d) => { tempMode = fs.statSync(d).mode & 0o077; return real(s, d); };
    copyPrivate(src, dst);
    assert.equal(tempMode, 0, "the .part path is 0600 before copyFileSync fills it");
    assert.equal(fs.readFileSync(dst, "utf8"), "project bytes");
  } finally { fs.copyFileSync = real; fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("state, logs, watch state, prompts and copied files all use the private helper", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", "tools", f), "utf8");
  const t3ctl = read("t3ctl"), t3listen = read("t3listen");
  for (const needle of ["writePrivate(HERE", "writePrivate(STARTED", "writePrivate(f, text)", "copyPrivate(f.path, dst)", "writePrivate(sf"]) assert.ok(t3ctl.includes(needle), needle);
  for (const needle of ["writePrivate(CONF", "writePrivate(STATE", "appendPrivate(LOG"]) assert.ok(t3listen.includes(needle), needle);
});
