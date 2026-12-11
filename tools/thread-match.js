// Shared thread lookup for t3ctl and t3listen. Both install flat into the tools folder and require("./thread-match").
// Contract: exact id, else an id prefix of 8+ characters, else one exact title, else one title containing the words
// (newest updatedAt first). Several matches: AMBIGUOUS, never a guess. A short hex-like prefix says it needs 8+ characters.
// NOT_FOUND names t3q.py. strongMatch is an id, an 8+ prefix, or an exact title, so a partial title still checks the archive.
// lookupThread asks loadArchived() (an array of threads) only when the first list has no strong match.
// A failed read is appended to NOT_FOUND; a weak match already in hand is kept; AMBIGUOUS is left as it is.
"use strict";
const net = require("net"), os = require("os");
const norm = (s) => String(s == null ? "" : s).toLowerCase().replace(/\s+/g, " ").trim();
const idLike = (q) => /^[A-Za-z0-9_:-]{8,}$/.test(String(q)); // no whitespace, 8+ chars; colons allowed (thread:project:…)
const strongMatch = (t, q) => { q = String(q); return t.id === q || (q.length >= 8 && String(t.id).startsWith(q)) || norm(t.title) === norm(q); };
function pickThread(all, q) {
  q = String(q);
  const list = (m) => m.slice(0, 8).map((t) => `${t.id}  ${t.title}`).join("\n  ");
  const amb = (m) => { throw new Error(`AMBIGUOUS: ${m.length} threads match "${q}". Pass the full id:\n  ${list(m)}`); };
  // Exact id first (a cheap compare-only scan: the common path must not pay for title normalization). The other
  // tiers are then collected in one pass with each title normalized once and the query normalized once - the old
  // shape re-scanned the list up to three times, re-normalizing the query per element. Precedence is unchanged.
  const exact = all.find((t) => t.id === q); if (exact) return exact;
  const nq = norm(q); const pre = [], same = [], pre_sub = [];
  for (const t of all) {
    if (q.length >= 8 && String(t.id).startsWith(q)) pre.push(t);
    const nt = norm(t.title); if (nt === nq) same.push(t); else if (nt.includes(nq)) pre_sub.push(t);
  }
  if (pre.length === 1) return pre[0]; if (pre.length > 1) amb(pre);
  if (same.length === 1) return same[0]; if (same.length > 1) amb(same);
  const m = pre_sub.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  if (!m.length) throw new Error(`NOT_FOUND: no thread matches "${q}"${/^[0-9a-f-]{1,7}$/i.test(q) ? " (an id prefix needs 8 or more characters)" : ""}. Find it with: T3_Q='<words>' python3 t3q.py thread`);
  if (m.length > 1) amb(m);
  return m[0];
}
// NOT_FOUND from the lists we could read, plus why the archived list was skipped. Any other error is returned unchanged.
function archiveUnchecked(err, readErr) {
  if (!err || !/^NOT_FOUND/.test(String(err.message))) return err;
  const why = String(readErr && readErr.message != null ? readErr.message : readErr).slice(0, 160);
  return new Error(`${err.message} (T3's archived threads couldn't be checked: ${why})`);
}
async function lookupThread(q, listed, loadArchived) {
  q = String(q);
  let hit = null, miss = null;
  try { hit = pickThread(listed, q); if (strongMatch(hit, q)) return hit; } catch (e) { miss = e; }
  let archived;
  try { archived = await loadArchived(); } catch (err) {
    if (hit) return hit;
    throw archiveUnchecked(miss, err);
  }
  const seen = new Set(listed.map((t) => t.id)); // dedupe against the listed threads and within the archived list itself (a duplicated archived entry used to read as two matches)
  const fresh = (archived || []).filter((t) => { if (seen.has(t.id)) return false; seen.add(t.id); return true; });
  return pickThread([...listed, ...fresh], q);
}
const runtimeInt = (v) => (Number.isInteger(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? +v : NaN);
function canonicalHost(raw) {
  let h = String(raw).trim();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  h = h.toLowerCase();
  if (h === "localhost") return h;
  if (net.isIP(h) === 6) { try { return new URL(`http://[${h}]`).hostname.replace(/^\[|\]$/g, ""); } catch {} }
  return h;
}
function localInterfaceHosts(ifaces = os.networkInterfaces()) {
  const out = new Set();
  for (const list of Object.values(ifaces || {})) {
    for (const entry of list || []) {
      if (!entry || typeof entry.address !== "string") continue;
      const addr = entry.address.split("%")[0];
      if (addr) out.add(canonicalHost(addr));
    }
  }
  return out;
}
function validateRuntime(rt, { allowRemote = false, tool = "t3ctl", interfaces } = {}) {
  const bad = (msg) => ({ ok: false, code: "BAD_RUNTIME", message: msg });
  if (!rt || typeof rt !== "object" || Array.isArray(rt)) return bad("server-runtime.json is malformed; start T3 Code again.");
  const port = runtimeInt(rt.port);
  if (!(port >= 1 && port <= 65535)) return bad("server-runtime.json has no usable port; start T3 Code again.");
  if (rt.pid !== undefined && rt.pid !== null) {
    const pid = runtimeInt(rt.pid);
    if (!(pid >= 1 && pid <= 2 ** 31 - 1)) return bad("server-runtime.json has an unusable pid; start T3 Code again.");
  }
  let raw = rt.host === undefined || rt.host === null || rt.host === "" ? "127.0.0.1" : rt.host;
  if (typeof raw !== "string" || raw.length > 64) return bad("server-runtime.json has an unusable host; start T3 Code again.");
  const bracketed = raw.startsWith("[") || raw.endsWith("]");
  if (bracketed && !(raw.startsWith("[") && raw.endsWith("]"))) return bad("server-runtime.json has an unusable host; start T3 Code again.");
  const inner = bracketed ? raw.slice(1, -1) : raw;
  if (!inner || !/^[A-Za-z0-9.:-]+$/.test(inner)) return bad("server-runtime.json has an unusable host; start T3 Code again.");
  if ((bracketed || inner.includes(":")) && net.isIP(inner) !== 6) return bad("server-runtime.json has an unusable host; start T3 Code again.");
  let h = canonicalHost(inner);
  if (h === "0.0.0.0" || h === "::") h = "127.0.0.1";
  const loopback = h === "localhost" || h === "::1" || (net.isIP(h) === 4 && h.startsWith("127."));
  const isLocal = loopback || localInterfaceHosts(interfaces).has(h);
  if (!isLocal && !allowRemote) {
    return { ok: false, code: "T3_REMOTE_HOST", message: `server-runtime.json names a remote host, and ${tool} sends a bearer token over plain HTTP. Use a local T3 Code, or set T3_ALLOW_REMOTE=1 only on a trusted network.` };
  }
  const base = `http://${h.includes(":") ? `[${h}]` : h}:${port}`;
  try { new URL(base); } catch { return bad("server-runtime.json has an unusable host; start T3 Code again."); }
  return { ok: true, base, host: h, port };
}
const LIVE_RUN = new Set(["preparing", "starting", "running", "waiting"]); // T3 CommandPolicy isActiveRun
function homeRedactor(home = os.homedir()) {
  if (!home || home.length <= 1) return (s) => s;
  const trimmed = home.replace(/[\\/]+$/, "");
  if (trimmed.length <= 1) return (s) => s;
  const esc = trimmed.split(/[\\/]+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]");
  const re = new RegExp(`${esc}(?![A-Za-z0-9_-])`, process.platform === "win32" ? "gi" : "g");
  return (s) => String(s ?? "").replace(re, "~");
}
// SECRET_KEYS: word for word the same as scripts/scan-private.py (tests/install_test.py checks).
const SECRET_KEYS = String.raw`sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|(?:sk|rk)_[a-z]+_[A-Za-z0-9_]{16,}|whsec_[A-Za-z0-9+/=_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|https://hooks\.slack\.com/services/[A-Za-z0-9/]+|https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/\d+/[\w-]+`;
// The regexes below compile lazily on first use: every one-shot CLI (t3ctl/export/survey) paid their compile cost plus
// homeRedactor()'s at startup even for invocations that exit on usage/locate errors before redacting anything. The
// string constants above stay eager (plain strings, no compile cost - and SECRET_KEYS' literal is test-checked).
let _pem = null, _red = null, _credKey = null, _countTokenKey = null, _home = null;
const pemRe = () => (_pem ??= /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g);
const KEY_NAME = String.raw`(?:[A-Za-z0-9]{1,24}[_-]){0,4}(?:(?:api|secret|access|private|client)[_-]?(?:key|secret)s?|secrets?|passwds?|passwords?)|[a-z][A-Za-z0-9]{0,24}(?:ApiKey|SecretKey|AccessKey|PrivateKey|ClientSecret|AccessToken|RefreshToken|AuthToken|Password|Passwd|Secret|Token)`;
const TOK_NAME = String.raw`(?:[A-Za-z0-9]{1,24}[_-]){0,4}tokens?`;
const QUOTED_VAL = String.raw`"(?:[^"\\\n]|\\.){1,512}"|'(?:[^'\\\n]|\\.){1,512}'`;
const VAL = String.raw`(?:${QUOTED_VAL}|[^\s"',}\\\n]{4,256})`;
const TOK_VAL = String.raw`(?:${QUOTED_VAL}|(?!\d+(?:[.,_]\d+)*(?=$|[\s,.;}\])]))[^\s"',}\\\n]{4,256})`;
const redRe = () => (_red ??= new RegExp(`(?<![A-Za-z0-9])(?:${SECRET_KEYS})|(?:(?<![A-Za-z0-9_-])(?:[A-Za-z0-9]{1,16}[_-])?|(?<=%[0-9A-Fa-f]{2}))eyJ[A-Za-z0-9_-]{15,512}\\.[A-Za-z0-9_.-]{1,4096}|(?<![A-Za-z0-9_])(?:${KEY_NAME})["']?\\s*[:=]\\s*${VAL}|(?<![A-Za-z0-9_])(?:${TOK_NAME})["']?\\s*[:=]\\s*${TOK_VAL}|["']?\\bauthorization["']?\\s*[:=]\\s*["']?(?:(?:bearer|basic|token)\\s+)?[A-Za-z0-9._~+/=-]{4,512}["']?|(?<=://)[^/\\s@?#]+(?=@)|\\bbearer\\s+[A-Za-z0-9._~+/=-]{16,512}`, "gi"));
const countTokenKeyRe = () => (_countTokenKey ??= /^(?:(?:max|min|input|output|prompt|completion|cached|cache[_-](?:read|write|creation)|total|context|reasoning|thought)[_-]){1,4}tokens?$/i);
const credKeyRe = () => (_credKey ??= /^(?:(?:[A-Za-z0-9]{1,24}[_-]){0,4}(?:authorization|tokens?|secrets?|passwds?|passwords?|(?:api|secret|access|private|client)[_-]?(?:key|secret)s?)|[a-z][A-Za-z0-9]{0,24}(?:ApiKey|SecretKey|AccessKey|PrivateKey|ClientSecret|AccessToken|RefreshToken|AuthToken|Password|Passwd|Secret|Token))$/i);
const redactHome = () => (_home ??= homeRedactor());
const redact = (text) => String(text ?? "").replace(pemRe(), "[redacted]").replace(redRe(), "[redacted]");
const clean = (text) => redactHome()(redact(text));
const isCredKey = (key) => credKeyRe().test(key) && !countTokenKeyRe().test(key);
function redactValue(value, key = "") {
  if (typeof value === "string") return /(^id$|Id$)/.test(key) ? value : isCredKey(key) ? "[redacted]" : redact(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, key));
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value)) out[k] = redactValue(value[k], k);
    return out;
  }
  return value;
}
function cleanEvent(value, key = "") {
  if (typeof value === "string") return /(^id$|Id$)/.test(key) ? value : isCredKey(key) ? "[redacted]" : clean(value);
  if (Array.isArray(value)) return value.map((item) => cleanEvent(item, key));
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value)) out[k] = cleanEvent(value[k], k);
    return out;
  }
  return value;
}
module.exports = { LIVE_RUN, homeRedactor, SECRET_KEYS, get RED() { return redRe(); }, get PEM() { return pemRe(); }, get CRED_KEY() { return credKeyRe(); }, redact, clean, redactValue, cleanEvent, norm, idLike, strongMatch, pickThread, archiveUnchecked, lookupThread, canonicalHost, localInterfaceHosts, validateRuntime };
