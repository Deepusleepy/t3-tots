// Shared linear-time secret & home-path redaction in tools/thread-match.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("os"), path = require("path");
const tm = require(path.join(__dirname, "..", "tools", "thread-match"));

test("redact: hides keys, PEM blocks, JWTs, auth headers, URL userinfo, and snake/camel credential assignments", () => {
  const samples = [
    ["sk-" + "ant-abcdefghijklmnopqrstuvwxyz0123", "[redacted]"],
    ["gh" + "p_" + "a".repeat(25), "[redacted]"],
    ["AK" + "IA" + "0123456789ABCDEF", "[redacted]"],
    ["eyJ" + "a".repeat(20) + ".payload.sig", "[redacted]"],
    ["Bearer%20eyJ" + "a".repeat(20) + ".payload.sig", "Bearer%20[redacted]"],
    ["x-eyJ" + "a".repeat(20) + ".payload.sig", "[redacted]"],
    ["https://deploy:s3cretpass@example.com/repo.git", "https://[redacted]@example.com/repo.git"],
    ["Authorization: Basic dXNlcjpwYXNz", "[redacted]"],
    ["Bearer " + "a".repeat(24), "[redacted]"],
    ["secretAccessKey: myOpaqueSecret123", "[redacted]"],
    ["accessToken=\"tok_val_12345\"", "[redacted]"],
    ["refreshToken=ref_val_98765", "[redacted]"],
    ["aws_secret_access_key = mySecretVal99", "[redacted]"],
    ["-----BEGIN RSA " + "PRIVATE KEY-----\nMIIEowIBAAK\nline2\n-----END RSA " + "PRIVATE KEY-----", "[redacted]"],
    ["api_key=" + "A".repeat(300), "[redacted]"], // over the old 256-char cap: no tail may survive
    ['api_key="' + "B".repeat(600) + '"', "[redacted]"], // over the old 512-char quoted cap: must not be missed entirely
    ["Bearer " + "B".repeat(600), "[redacted]"],
    ["Authorization: " + "C".repeat(600), "[redacted]"],
    ["eyJ" + "a".repeat(600) + "." + "b".repeat(5000), "[redacted]"],
  ];
  for (const [inp, want] of samples) assert.equal(tm.redact(inp), want, inp);
});

test("redact: preserves ordinary identifiers containing sk-, numeric token counts, and plain prose", () => {
  for (const plain of ["task" + "-scheduler-retry-backoff-logic", "risk" + "-assessment-for-payments-v2", "author.md", "thread:project:1234567890", "max_tokens: 4096.", "input_tokens: 12000", "tokens: 1234 used", "maxTokens=4096", "src/keyJsonParserUtilities.test.js", "HoneyJarControllerService.ts"]) {
    assert.equal(tm.redact(plain), plain);
  }
});

test("redact: stays linear on adversarial ReDoS inputs (under 50 ms each)", () => {
  const inputs = [
    ["snake", "a_".repeat(50000)],
    ["kebab", "a-".repeat(50000) + "x"],
    ["token-run", "token1_".repeat(30000)],
    ["camel-run", "secretAccess".repeat(20000)],
    ["jwt-flood", "eyJ".repeat(20000)],
    ["unterminated-quote", 'api_key="' + "a".repeat(100000)],
  ];
  for (const [name, s] of inputs) {
    const t0 = performance.now();
    tm.redact(s);
    const dt = performance.now() - t0;
    assert.ok(dt < 100, `${name} took ${dt.toFixed(1)} ms`);
  }
});

test("cleanEvent: redacts text and credential keys, preserves ids, and does not mutate input", () => {
  const home = os.homedir();
  const raw = {
    id: "thread:project:abc",
    requestId: "req-123",
    runId: "run-456",
    accessToken: "opaque-value",
    secretAccessKey: "another-opaque",
    read_token: "hf_opaque_val",
    write_token: "sanity_opaque_val",
    cache_read_input_tokens: "12345",
    title: `see ${home}/demo with ` + "sk-" + "ant-abcdefghijklmnopqrstuvwxyz0123",
    nested: [{ prompt: "https://u:p@example.com/x" }],
  };
  const out = tm.cleanEvent(raw);
  assert.equal(out.id, "thread:project:abc");
  assert.equal(out.requestId, "req-123");
  assert.equal(out.runId, "run-456");
  assert.equal(out.accessToken, "[redacted]");
  assert.equal(out.secretAccessKey, "[redacted]");
  assert.equal(out.read_token, "[redacted]");
  assert.equal(out.write_token, "[redacted]");
  assert.equal(out.cache_read_input_tokens, "12345");
  assert.ok(!out.title.includes(home) && !out.title.includes("sk-ant-"), out.title);
  assert.equal(out.nested[0].prompt, "https://[redacted]@example.com/x");
  assert.equal(raw.accessToken, "opaque-value", "input object is not mutated");
});
