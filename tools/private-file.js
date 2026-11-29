// private-file.js - write generated T3 Tots data so another local user cannot read it.
// POSIX: mode 0600. Windows: remove inherited ACLs and grant only the current user. Writes are atomic.
"use strict";
const fs = require("fs"), cp = require("child_process");

const BUFFER = new Int32Array(new SharedArrayBuffer(4)), BUSY = new Set(["EBUSY", "EPERM", "EACCES"]);
let warned = false;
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
  if (process.platform !== "win32") { try { fs.chmodSync(file, 0o600); } catch {} return; }
  try { cp.execFileSync("icacls", [file, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:F`], { stdio: "ignore" }); }
  catch { if (!warned) { warned = true; console.error("note: couldn't restrict generated file permissions (icacls)"); } }
}

function secure(file) {
  if (secured.has(file)) return;
  lockDown(file);
  secured.add(file);
}

function writePrivate(file, data, mode = 0o600) {
  const tmp = `${file}.${process.pid}.part`;
  try { fs.rmSync(tmp, { force: true }); } catch {}
  fs.writeFileSync(tmp, data, { mode });
  if (process.platform !== "win32") { try { fs.chmodSync(tmp, mode); } catch {} }
  rename(tmp, file);
  secured.delete(file); // every rename installs a new file, so its ACL must be checked again
  secure(file);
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
  fs.closeSync(fs.openSync(tmp, "wx", mode));
  if (process.platform !== "win32") { try { fs.chmodSync(tmp, mode); } catch {} } else lockDown(tmp);
  fs.copyFileSync(src, tmp); // the temporary path is already private before any project bytes arrive
  rename(tmp, dst);
  secured.delete(dst);
  secure(dst);
  return dst;
}

module.exports = { writePrivate, appendPrivate, copyPrivate, lockDown };
