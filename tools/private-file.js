// private-file.js - write generated T3 Tots data so another local user cannot read it.
// POSIX: mode 0600. Windows: remove inherited ACLs and grant only the current user. Writes are atomic.
"use strict";
const fs = require("fs"), cp = require("child_process");

const BUFFER = new Int32Array(new SharedArrayBuffer(4)), BUSY = new Set(["EBUSY", "EPERM", "EACCES"]);
const secured = new Set();

function rename(tmp, file) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) {
      if (i >= 40 || !BUSY.has(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
      Atomics.wait(BUFFER, 0, 0, 25); // Windows won't replace a file another process has open
    }
  }
}

function lockDown(file) {
  if (process.platform !== "win32") { fs.chmodSync(file, 0o600); return; }
  try {
    cp.execFileSync("icacls", [file, "/reset"], { stdio: "ignore" }); // drop explicit ACEs for other principals too
    cp.execFileSync("icacls", [file, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:F`], { stdio: "ignore" });
  } catch (e) { throw new Error(`couldn't restrict generated file permissions (icacls): ${e.message}`); }
}

function secure(file) {
  if (secured.has(file)) return;
  lockDown(file);
  secured.add(file);
}

function writePrivate(file, data, mode = 0o600) {
  const tmp = `${file}.${process.pid}.part`;
  let fd;
  try {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    fd = fs.openSync(tmp, "wx", mode); // create empty, restrict, then write through the private descriptor
    if (process.platform !== "win32") fs.chmodSync(tmp, mode); else lockDown(tmp);
    fs.writeFileSync(fd, data);
    fs.closeSync(fd); fd = undefined;
    rename(tmp, file);
  } catch (e) {
    try { if (fd !== undefined) fs.closeSync(fd); } catch {}
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
  secured.delete(file); // every rename installs a new file, so its ACL must be checked again
  secured.add(file); // the temporary file was already restricted, and rename keeps its mode/ACL
  return file;
}

function appendPrivate(file, data, mode = 0o600) {
  const existed = fs.existsSync(file);
  fs.closeSync(fs.openSync(file, "a", mode));
  if (!existed) secured.delete(file);
  secure(file);
  fs.appendFileSync(file, data);
  return file;
}

function copyPrivate(src, dst, mode = 0o600) {
  const tmp = `${dst}.${process.pid}.part`;
  try { fs.rmSync(tmp, { force: true }); } catch {}
  let input, output;
  try {
    input = fs.openSync(src, "r");
    output = fs.openSync(tmp, "wx", mode); // the temporary file is 0600 (or ACL-locked) before any bytes arrive
    if (process.platform !== "win32") fs.chmodSync(tmp, mode); else lockDown(tmp);
    const buf = Buffer.allocUnsafe(1024 * 1024); // copy through this private descriptor, never through the source file mode
    for (;;) {
      const n = fs.readSync(input, buf, 0, buf.length, null); if (!n) break;
      for (let off = 0; off < n;) off += fs.writeSync(output, buf, off, n - off);
    }
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  } finally {
    try { if (input !== undefined) fs.closeSync(input); } catch {}
    try { if (output !== undefined) fs.closeSync(output); } catch {}
  }
  rename(tmp, dst);
  secured.delete(dst);
  secured.add(dst); // the temporary file was already restricted, and rename keeps its mode/ACL
  return dst;
}

module.exports = { writePrivate, appendPrivate, copyPrivate, lockDown };
