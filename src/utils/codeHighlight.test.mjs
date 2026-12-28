import assert from "node:assert/strict";
import test from "node:test";
import { matchCodeFenceLine, tokenizeCodeBlock } from "./codeHighlight.ts";

test("matchCodeFenceLine detects bare triple backticks and language queries without matching 4+ ticks or trailing text", () => {
  assert.deepEqual(matchCodeFenceLine("```"), {
    ticksFrom: 0,
    ticksTo: 3,
    langFrom: 3,
    langTo: 3,
    query: "",
  });
  assert.deepEqual(matchCodeFenceLine("```m"), {
    ticksFrom: 0,
    ticksTo: 3,
    langFrom: 3,
    langTo: 4,
    query: "m",
  });
  assert.deepEqual(matchCodeFenceLine("```mermaid"), {
    ticksFrom: 0,
    ticksTo: 3,
    langFrom: 3,
    langTo: 10,
    query: "mermaid",
  });
  assert.deepEqual(matchCodeFenceLine("```c++"), {
    ticksFrom: 0,
    ticksTo: 3,
    langFrom: 3,
    langTo: 6,
    query: "c++",
  });
  assert.equal(matchCodeFenceLine("``"), null);
  assert.equal(matchCodeFenceLine("````"), null);
  assert.equal(matchCodeFenceLine("```js extra"), null);
  assert.equal(matchCodeFenceLine("text ```"), null);
});

test("tokenizeCodeBlock highlights Mermaid keywords, directions, node labels, arrows, and comments cleanly", () => {
  const src = [
    "flowchart TD",
    "  A([开始]) --> B[提交申请 / 输入数据]",
    "  B -- 是 --> C{校验是否通过?}",
    "  %% 注释说明",
  ].join("\n");

  const tokens = tokenizeCodeBlock(src, "mermaid");
  const extract = (kind) =>
    tokens.filter((t) => t.kind === kind).map((t) => src.slice(t.from, t.to));

  assert.deepEqual(extract("keyword"), ["flowchart"]);
  assert.deepEqual(extract("direction"), ["TD"]);
  assert.deepEqual(extract("string"), ["([开始])", "[提交申请 / 输入数据]", "{校验是否通过?}"]);
  assert.ok(extract("operator").includes("-->"));
  assert.ok(extract("operator").includes("是"));
  assert.deepEqual(extract("comment"), ["%% 注释说明"]);

  // Tokens must stay strictly sorted and non-overlapping
  for (let i = 1; i < tokens.length; i += 1) {
    assert.ok(tokens[i].from >= tokens[i - 1].to, "mermaid tokens must not overlap");
  }
});

test("tokenizeCodeBlock highlights TypeScript, JSON, and skips plain text", () => {
  const tsSrc = 'const count = 42; // total\nreturn "ok";';
  const tsTokens = tokenizeCodeBlock(tsSrc, "ts");
  assert.ok(tsTokens.some((t) => t.kind === "keyword" && tsSrc.slice(t.from, t.to) === "const"));
  assert.ok(tsTokens.some((t) => t.kind === "number" && tsSrc.slice(t.from, t.to) === "42"));
  assert.ok(tsTokens.some((t) => t.kind === "comment" && tsSrc.slice(t.from, t.to) === "// total"));
  assert.ok(tsTokens.some((t) => t.kind === "string" && tsSrc.slice(t.from, t.to) === '"ok"'));

  const jsonSrc = '{"enabled": true, "limit": 10}';
  const jsonTokens = tokenizeCodeBlock(jsonSrc, "json");
  assert.ok(jsonTokens.some((t) => t.kind === "property" && jsonSrc.slice(t.from, t.to) === '"enabled"'));
  assert.ok(jsonTokens.some((t) => t.kind === "keyword" && jsonSrc.slice(t.from, t.to) === "true"));
  assert.ok(jsonTokens.some((t) => t.kind === "number" && jsonSrc.slice(t.from, t.to) === "10"));

  assert.deepEqual(tokenizeCodeBlock("plain text", ""), []);
});
