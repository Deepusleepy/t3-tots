const { describe, test: rawTest } = require("node:test");
const suite = [];
const test = (...a) => suite.push(a);
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { startFake, sleep } = require("./fake-t3");

const isoNow = () => new Date().toISOString();
const isoAgo = (min) => new Date(Date.now() - min * 60000).toISOString();
const thread = (id, status, extra = {}) => ({ id, title: `Thread ${id}`, status, activeRunId: status === "running" ? `${id}1` : null, latestRunId: `${id}1`, projectId: "p1", ...extra });
const run = (id, status, extra = {}) => ({ id, status, startedAt: "2026-11-07T04:00:00Z", ...(status === "running" ? {} : { completedAt: isoNow() }), ...extra });
const runs = (...list) => ({ runs: list, turnItems: [] });
const question = (id) => ({ id, kind: "user_input", status: "pending", createdAt: isoNow(), responseCapability: { type: "resumable" } });
const asking = (id, requestId) => thread(id, "running", { pendingRuntimeRequest: { id: requestId } });
const askingData = (id, requestId) => ({ runs: [run(`${id}1`, "running")], runtimeRequests: [question(requestId)], turnItems: [{ type: "user_input_request", requestId, questions: [{ id: "q", question: "Go?", options: [{ label: "Yes" }] }] }] });
const answered = (id, requestId) => ({ runs: [run(`${id}1`, "running")], runtimeRequests: [{ ...question(requestId), status: "resolved", resolvedAt: isoNow() }], turnItems: [] });
const events = (posts) => posts.map((e) => `${e.event}:${e.requestId || e.runId || ""}`);
const FAST = { T3LISTEN_RETRY_MS: "250", T3LISTEN_DOWN_FIRST_MS: "100", T3LISTEN_DOWN_RETRY_MS: "250", T3LISTEN_LAG_MS: "250", T3LISTEN_LAG_STEP_MS: "50", T3LISTEN_FLUSH_MS: "100" };

async function finish(f, id, status = "failed", extra = {}) {
  f.update(thread(id, "running", extra), runs(run(`${id}1`, "running"))); await sleep(120);
  f.update(thread(id, status === "completed" ? "idle" : status, extra), runs(run(`${id}1`, status)));
}
async function withListener(config, body, env = FAST) {
  const f = await startFake(config);
  const boot = async (count = f.count(/watching \d+ threads/)) => { f.start([], env); await f.waitFor(() => f.count(/watching \d+ threads/) > count, 12000, "the first snapshot"); };
  try { await body(f, boot); } finally { await f.close(); }
}

test("a webhook that no longer exists gets one try, then silence, also after a restart", () => withListener({}, async (f, boot) => {
  f.setHookStatus(() => 404);
  await boot();
  for (const id of ["A", "B", "C", "D", "E"]) await finish(f, id);
  await sleep(2500);
  assert.equal(f.hits, 1, "five failures and ten retry rounds cost one post");
  await f.stop(); await boot(); await sleep(1500);
  assert.equal(f.hits, 1, "a restart does not start over");
  const status = await f.cli(["status"]);
  assert.match(status.stdout, /webhook refused: main answers HTTP 404/);
}));

test("what a refused webhook missed arrives once its URL is fixed", () => withListener({}, async (f, boot) => {
  const fixed = await f.addHook();
  f.setHookStatus(() => 410);
  await boot();
  await finish(f, "A"); await finish(f, "B");
  await f.waitFor(() => f.hits === 1, 5000, "the refused post"); await sleep(300);
  f.writeConfig({ url: fixed.url });
  await f.waitFor(() => fixed.posts.length === 2, 8000, "both failures at the new URL");
  assert.deepEqual(events(fixed.posts).sort(), ["thread.failed:A1", "thread.failed:B1"]);
}));

test("one event a firewall forbids does not silence the others", () => withListener({}, async (f, boot) => {
  f.setHookStatus((e) => (e.runId === "A1" ? 403 : 200));
  await boot();
  await finish(f, "A"); await f.waitFor(() => f.hits >= 1, 5000, "the forbidden post");
  await finish(f, "B"); await finish(f, "C");
  await f.waitFor(() => f.posts.length === 2, 5000, "the other failures");
}));

test("the main bot is told once when another bot's webhook is gone", () => withListener({}, async (f, boot) => {
  const team = await f.addHook(); team.status = () => 404;
  f.writeConfig({ bots: { team: { url: team.url, only: [{ events: ["failed"] }] } } });
  await boot();
  await finish(f, "A");
  await f.waitFor(() => f.posts.some((e) => e.event === "listener.unhealthy"), 8000, "the alert");
  await sleep(600);
  const alerts = f.posts.filter((e) => e.event === "listener.unhealthy");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].reason, "webhook-refused");
  assert.match(alerts[0].text, /bot "team" answers HTTP 404/);
}, { ...FAST, T3LISTEN_REFUSED_PAUSE_MS: "100" }));

test("one event the webhook fails on does not hold back a question behind it", () => withListener({}, async (f, boot) => {
  f.setHookStatus((e) => (e.runId === "A1" ? 500 : 200));
  await boot();
  await finish(f, "A"); await f.waitFor(() => f.hits >= 1, 5000, "the failing post");
  f.update(asking("Q", "q1"), askingData("Q", "q1"));
  await f.waitFor(() => events(f.posts).includes("request.opened:q1"), 6000, "the question");
}));

test("a bot never hears about the close of a question it was not shown", () => withListener({}, async (f, boot) => {
  const team = await f.addHook(); let down = true; team.status = () => (down ? 500 : 200);
  f.writeConfig({ bots: { team: { url: team.url, only: [{ events: ["questions"] }] } } });
  await boot();
  f.update(asking("Q", "q1"), askingData("Q", "q1"));
  await f.waitFor(() => f.posts.length === 1 && team.hits >= 1, 5000, "the question at the main bot");
  f.update(thread("Q", "running"), answered("Q", "q1"));
  await f.waitFor(() => f.posts.length === 2, 5000, "the close at the main bot");
  down = false; await sleep(1500);
  assert.deepEqual(events(team.posts), []);
}));

test("a failure T3 has not written down yet is reported as itself, not as the thread's previous result", () => withListener({}, async (f, boot) => {
  await boot();
  const old = run("A0", "completed", { ordinal: 1 });
  f.update(thread("A", "running"), runs(old, run("A1", "running", { ordinal: 2 }))); await sleep(150);
  f.update(thread("A", "failed"), runs(old)); await sleep(600);
  assert.deepEqual(events(f.posts), [], "nothing is guessed while the run is missing");
  f.setThread(thread("A", "failed"), runs(old, run("A1", "failed", { ordinal: 2 })));
  await f.waitFor(() => f.posts.length === 1, 9000, "the failure");
  assert.deepEqual(events(f.posts), ["thread.failed:A1"]);
}));

test("a question still arrives when T3 briefly has no data for its thread", () => withListener({}, async (f, boot) => {
  await boot();
  f.setReadStatus((id) => (id === "Q" ? 404 : 200));
  f.update(asking("Q", "q1"), askingData("Q", "q1")); await sleep(500);
  f.setReadStatus(() => 200);
  await f.waitFor(() => events(f.posts).includes("request.opened:q1"), 6000, "the question");
}));

test("a failure during downtime survives a failed read, also when the listener restarts before the read works", () => withListener({}, async (f, boot) => {
  await boot(); await f.stop();
  const stateFile = path.join(f.dir, "listen-state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ ...f.state(), lastAlive: Date.now() - 20 * 60000 })); fs.rmSync(path.join(f.dir, "listen-alive"), { force: true });
  f.setThread(thread("A", "failed"), runs(run("A1", "failed", { completedAt: isoAgo(10) })));
  f.setReadStatus(() => 500);
  await boot(); await sleep(200); await f.stop();
  await sleep(100); f.setReadStatus(() => 200);
  await boot();
  await f.waitFor(() => f.posts.length === 1, 8000, "the failure");
  await sleep(500);
  assert.deepEqual(events(f.posts), ["thread.failed:A1"]);
}));

test("after downtime, a thread that is busy again still reports its failure, and its sub-task's finish stays quiet", () => withListener({}, async (f, boot) => {
  await boot(); await f.stop();
  f.setThread(thread("A", "running", { activeRunId: "A2", latestRunId: "A2" }), runs(run("A1", "failed", { ordinal: 1 }), run("A2", "running", { ordinal: 2 })));
  f.setThread(thread("thread:delegated-task:S", "idle", { latestRunId: "S1" }), runs(run("S1", "completed")));
  await boot();
  await f.waitFor(() => f.posts.length > 0, 8000, "the failure"); await sleep(400);
  assert.deepEqual(events(f.posts), ["thread.failed:A1"]);
}));

for (const [name, config, ids] of [["one finish", {}, ["A"]], ["a wave of failures", { failureWaveSeconds: 0.5 }, ["A", "B"]]]) {
  test(`a crash at any save keeps ${name} for its own bot and away from the unsubscribed main bot`, () => withListener(config, async (f, boot) => {
    const team = await f.addHook(), stateFile = path.join(f.dir, "listen-state.json"), keepSaves = path.join(f.dir, "keep-saves.js");
    fs.writeFileSync(keepSaves, `const fs = require("fs"), rename = fs.renameSync; let n = 0;
      fs.renameSync = (from, to) => { rename(from, to); if (to.endsWith("listen-state.json")) fs.copyFileSync(to, to + ".save-" + String(n++).padStart(3, "0")); };`);
    team.status = () => 500;
    f.writeConfig({ main: { skip: [{ projects: ["p1"] }] }, bots: { team: { url: team.url, only: [{ projects: ["p1"] }] } } });
    f.start([], { ...FAST, NODE_OPTIONS: `--require "${keepSaves.replace(/\\/g, "/")}"` });
    await f.waitFor(() => /watching 0 threads/.test(f.out), 12000, "the first snapshot");
    await Promise.all(ids.map((id) => finish(f, id, ids.length > 1 ? "failed" : "completed")));
    await f.waitFor(() => team.hits >= 1, 8000, "the refused post"); await f.stop();
    const saves = fs.readdirSync(f.dir).filter((n) => n.includes(".save-")).sort().map((n) => fs.readFileSync(path.join(f.dir, n), "utf8"))
      .filter((s) => ids.every((id) => JSON.parse(s).finished[`${id}1`]));
    assert.ok(saves.length >= 2, "saves around the handout were kept");
    team.status = () => 200;
    for (const [i, save] of [...new Set(saves)].entries()) {
      team.posts.length = 0; fs.writeFileSync(stateFile, save); fs.rmSync(path.join(f.dir, "listen-alive"), { force: true });
      await boot();
      const got = () => team.posts.flatMap((e) => (e.failures || [e]).map((x) => x.runId)).sort();
      await f.waitFor(() => got().length >= ids.length, 6000, `the team bot's events after a crash at save ${i}: ${save}`);
      await sleep(300); await f.stop();
      assert.deepEqual(got(), ids.map((id) => `${id}1`), `save ${i}`);
      assert.deepEqual(events(f.posts), [], `the main bot stays out of it at save ${i}`);
    }
  }));
}

test("events name the thread that owns a sub-task", () => withListener({ failureWaveSeconds: 0.5 }, async (f, boot) => {
  const lineage = (parentThreadId) => ({ lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: "R" } });
  f.setThread({ ...thread("R", "idle"), title: "team-a: checkout" }, runs());
  await boot();
  f.update({ ...asking("S", "q1"), ...lineage("R") }, askingData("S", "q1"));
  f.update({ ...asking("O", "q2") }, askingData("O", "q2"));
  await f.waitFor(() => f.posts.length === 2, 5000, "both questions");
  const owner = ({ parentThreadId, rootThreadId, rootTitle }) => ({ parentThreadId, rootThreadId, rootTitle });
  const opened = Object.fromEntries(f.posts.map((e) => [e.requestId, owner(e)]));
  assert.deepEqual(opened.q1, { parentThreadId: "R", rootThreadId: "R", rootTitle: "team-a: checkout" });
  assert.deepEqual(opened.q2, { parentThreadId: null, rootThreadId: "O", rootTitle: "Thread O" });
  await Promise.all([finish(f, "T", "failed", lineage("S")), finish(f, "U", "failed", lineage("R"))]);
  await f.waitFor(() => f.posts.some((e) => e.failures), 6000, "the failure wave");
  const failures = Object.fromEntries(f.posts.find((e) => e.failures).failures.map((e) => [e.threadId, owner(e)]));
  assert.deepEqual(failures.T, { parentThreadId: "S", rootThreadId: "R", rootTitle: "team-a: checkout" });
  assert.deepEqual(failures.U, { parentThreadId: "R", rootThreadId: "R", rootTitle: "team-a: checkout" });
}));

test("Windows stops only processes that run this listener", { skip: process.platform !== "win32" ? "Windows only" : false }, () => {
  const { winListenerFilter } = require("../tools/t3listen");
  const self = "C:\\Tools [x]\\t3listen";
  const lines = [`"node.exe" "${self}" "run" "--log"`, `node.exe ${self} run`, `node.exe ${self}-preview.js run fixtures`, `node.exe ${self} status --note run`];
  const quoted = lines.map((l) => `'${l}'`).join(",");
  const out = require("node:child_process").execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `@(${quoted}) | ForEach-Object { [pscustomobject]@{ CommandLine = $_ } } | Where-Object { ${winListenerFilter(self)} } | ForEach-Object { $_.CommandLine }`], { encoding: "utf8" });
  assert.deepEqual(out.trim().split(/\r?\n/), lines.slice(0, 2));
});

describe("t3listen-reliability", { concurrency: 4 }, () => { for (const a of suite) rawTest(...a); });
