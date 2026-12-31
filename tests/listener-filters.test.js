const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const l = require(path.join(__dirname, "..", "tools", "t3listen"));

test("filters: the README example stays fast on a 64 KB reply full of dashes, markdown or one long line", () => {
  const md = require("fs").readFileSync(path.join(__dirname, "..", "docs", "listener.md"), "utf8");
  const section = md.slice(md.indexOf("## Filters"));
  const example = JSON.parse(`{${section.match(/```json\n([\s\S]*?)```/)[1]}}`);
  const F = l.compileFilters(example.filters), K = 64 * 1024;
  const replies = { dashes: "-----\n".repeat(K / 6), table: "| --- | --- |\n".repeat(K / 14), markdown: " \t> * _ # -\n".repeat(K / 12),
    longLine: "-".repeat(K), waiting: `WAITING ${"-".repeat(200)}\n`.repeat(K / 209), words: "no usage limit, nothing needs a decision. ".repeat(K / 42) };
  for (const [name, text] of Object.entries(replies)) for (const event of ["thread.finished", "thread.cancelled"]) {
    const t0 = process.hrtime.bigint(), d = l.filterDecision(F, event, text, 60000), ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 200, `${event} on the ${name} reply took ${ms.toFixed(0)} ms`); assert.equal(d.note, null);
  }
});
