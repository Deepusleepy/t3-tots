// The runtime file is untrusted; the bearer token must not be sent to a non-loopback host without an explicit opt-in.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), { execFile } = require("child_process");

const lanAddress = () => Object.values(os.networkInterfaces()).flat()
  .find((x) => x && (x.family === "IPv4" || x.family === 4) && !x.internal)?.address;

async function tempTools() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3runtime-"));
  for (const f of ["t3ctl", "t3listen", "thread-match.js"]) fs.copyFileSync(path.join(__dirname, "..", "tools", f), path.join(tmp, f));
  fs.writeFileSync(path.join(tmp, "token"), "test-fixture");
  fs.mkdirSync(path.join(tmp, "t3"));
  return tmp;
}
const run = (tmp, tool, args, env = {}) => new Promise((done) => execFile(process.execPath, [path.join(tmp, tool), ...args],
  { env: { ...process.env, T3_HOME: path.join(tmp, "t3"), ...env } }, (err, out, errOut) => done({ code: err ? err.code : 0, out: out + errOut })));

test("t3ctl refuses a non-loopback runtime host before opening a socket", async (t) => {
  const lan = lanAddress(); if (!lan) return t.skip("no non-loopback IPv4 address");
  const tmp = await tempTools();
  let hits = 0;
  const srv = http.createServer((req, res) => { hits++; res.end(JSON.stringify({ projects: [], threads: [] })); });
  srv.on("connection", () => { hits++; });
  await new Promise((done) => srv.listen(0, "0.0.0.0", done));
  fs.writeFileSync(path.join(tmp, "t3", "server-runtime.json"), JSON.stringify({ host: lan, port: srv.address().port, pid: process.pid }));
  try {
    const denied = await run(tmp, "t3ctl", ["projects"]);
    assert.equal(denied.code, 1, denied.out); assert.match(denied.out, /T3_REMOTE_HOST/); assert.equal(hits, 0, "no socket was opened");
    const allowed = await run(tmp, "t3ctl", ["projects"], { T3_ALLOW_REMOTE: "1" });
    assert.doesNotMatch(allowed.out, /T3_REMOTE_HOST/, "the explicit opt-in passes validation");
  } finally { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("t3ctl rejects a malformed runtime host or port with BAD_RUNTIME", async () => {
  const tmp = await tempTools();
  try {
    for (const rt of [{ host: "127.0.0.1", port: 0 }, { host: "127.0.0.1; touch nope", port: 43521 }, { host: "127.0.0.1", port: 43521, pid: -1 }]) {
      fs.writeFileSync(path.join(tmp, "t3", "server-runtime.json"), JSON.stringify(rt));
      const r = await run(tmp, "t3ctl", ["projects"]);
      assert.equal(r.code, 1, r.out); assert.match(r.out, /BAD_RUNTIME/);
    }
    assert.equal(fs.existsSync(path.join(tmp, "nope")), false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("t3listen refuses a non-loopback runtime host before opening a socket", async (t) => {
  const lan = lanAddress(); if (!lan) return t.skip("no non-loopback IPv4 address");
  const tmp = await tempTools();
  let hits = 0;
  const srv = http.createServer((req, res) => { hits++; res.end("{}"); });
  srv.on("connection", () => { hits++; });
  await new Promise((done) => srv.listen(0, "0.0.0.0", done));
  fs.writeFileSync(path.join(tmp, "t3", "server-runtime.json"), JSON.stringify({ host: lan, port: srv.address().port, pid: process.pid }));
  try {
    const r = await run(tmp, "t3listen", ["preview-finish", "--dry-run", "--thread", "thread-1"]);
    assert.equal(r.code, 1, r.out); assert.match(r.out, /T3_REMOTE_HOST/); assert.equal(hits, 0, "no socket was opened");
  } finally { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
