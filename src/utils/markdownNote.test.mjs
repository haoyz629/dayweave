import assert from "node:assert/strict";
import test from "node:test";
import {
  applyMarkdownSnippet,
  continueMarkdownListOnEnter,
  extractMarkdownHeadings,
  getNoteContentStats,
  getNoteDisplayTitle,
  getNoteExcerpt,
  indentMarkdownLines,
  looksLikeMarkdownPaste,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  toggleMarkdownChecklistLine,
} from "./markdownNote.ts";

test("parseInlineMarkdown handles links, trailing punctuation, code, bold, and italic", () => {
  const tokens = parseInlineMarkdown(
    "查看 [文档](https://example.com/a) 和 https://dayweave.dev/path，以及 **重点** 与 `npm test`",
  );
  const links = tokens.filter((t) => t.type === "link");
  assert.equal(links.length, 2);
  assert.deepEqual(links[0], { type: "link", label: "文档", url: "https://example.com/a" });
  assert.deepEqual(links[1], { type: "link", label: "https://dayweave.dev/path", url: "https://dayweave.dev/path" });
  assert.ok(tokens.some((t) => t.type === "strong" && t.text === "重点"));
  assert.ok(tokens.some((t) => t.type === "code" && t.text === "npm test"));
});

test("parseMarkdownBlocks parses headings, checklists, lists, quotes, and fenced code", () => {
  const md = [
    "## 会议结论",
    "- [ ] 第一项",
    "- [x] 第二项",
    "> 重要提醒",
    "```ts",
    "const x = 1;",
    "```",
  ].join("\n");
  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks[0].type, "heading");
  assert.equal(blocks[1].type, "checklist");
  if (blocks[1].type === "checklist") {
    assert.equal(blocks[1].items.length, 2);
    assert.equal(blocks[1].items[0].done, false);
    assert.equal(blocks[1].items[0].lineIndex, 1);
    assert.equal(blocks[1].items[1].done, true);
    assert.equal(blocks[1].items[1].lineIndex, 2);
  }
  assert.equal(blocks[2].type, "blockquote");
  assert.equal(blocks[3].type, "code");
  if (blocks[3].type === "code") {
    assert.equal(blocks[3].lang, "ts");
    assert.equal(blocks[3].code, "const x = 1;");
  }
});

test("toggleMarkdownChecklistLine flips only the target checklist line", () => {
  const source = "- [ ] A\n- [x] B\n普通行";
  const flipped1 = toggleMarkdownChecklistLine(source, 0);
  assert.equal(flipped1, "- [x] A\n- [x] B\n普通行");
  const flipped2 = toggleMarkdownChecklistLine(flipped1, 1);
  assert.equal(flipped2, "- [x] A\n- [ ] B\n普通行");
});

test("applyMarkdownSnippet inserts snippets cleanly", () => {
  const res = applyMarkdownSnippet("第一行", 3, 3, "check");
  assert.equal(res.value, "第一行\n- [ ] 待办事项");
  const bold = applyMarkdownSnippet("hello world", 6, 11, "bold");
  assert.equal(bold.value, "hello **world**");
});

test("getNoteDisplayTitle and getNoteExcerpt handle untitled notes and markdown syntax", () => {
  assert.equal(getNoteDisplayTitle({ title: "", content: "## 今日复盘\n- [ ] 完成测试" }), "今日复盘");
  assert.equal(getNoteDisplayTitle({ title: "  自定义  ", content: "正文" }), "自定义");
  assert.equal(getNoteDisplayTitle({ title: "", content: "   " }), "未命名便签");
  assert.equal(getNoteExcerpt("## 标题\n- [ ] 核对 **发布**、~~旧项~~、==重点== 与 `git status`"), "标题 核对 发布、旧项、重点 与 git status");
  assert.equal(getNoteExcerpt(""), "暂无内容");
});

test("extractMarkdownHeadings extracts H1-H4 while ignoring fenced code blocks", () => {
  const md = [
    "# 一级章节",
    "```bash",
    "# 这只是注释",
    "```",
    "## **加粗** 小节",
    "### 子项 [链接](https://example.com)",
  ].join("\n");
  const headings = extractMarkdownHeadings(md);
  assert.deepEqual(headings, [
    { index: 0, level: 1, text: "一级章节", lineIndex: 0 },
    { index: 1, level: 2, text: "加粗 小节", lineIndex: 4 },
    { index: 2, level: 3, text: "子项 链接", lineIndex: 5 },
  ]);
});

test("getNoteContentStats counts chars, words, and checklist completion outside code blocks", () => {
  const md = [
    "# 周报",
    "- [x] 完成编辑器",
    "- [ ] 补充测试",
    "```md",
    "- [ ] 代码里的清单不计入",
    "```",
  ].join("\n");
  const stats = getNoteContentStats(md);
  assert.equal(stats.tasksTotal, 2);
  assert.equal(stats.tasksDone, 1);
  assert.ok(stats.chars > 0);
  assert.equal(getNoteContentStats("   ").chars, 0);
});

test("continueMarkdownListOnEnter continues and exits checklists, lists, ordered lists, and quotes", () => {
  const ul = continueMarkdownListOnEnter("- 第一条", 5, 5);
  assert.equal(ul?.value, "- 第一条\n- ");

  const ulEmpty = continueMarkdownListOnEnter("- ", 2, 2);
  assert.equal(ulEmpty?.value, "");

  const check = continueMarkdownListOnEnter("- [x] 已做完", 10, 10);
  assert.equal(check?.value, "- [x] 已做完\n- [ ] ");

  const ol = continueMarkdownListOnEnter("2. 第二步", 6, 6);
  assert.equal(ol?.value, "2. 第二步\n3. ");

  const quote = continueMarkdownListOnEnter("> 摘录", 4, 4);
  assert.equal(quote?.value, "> 摘录\n> ");
});

test("indentMarkdownLines indents and outdents selected lines cleanly", () => {
  const indented = indentMarkdownLines("- A\n- B", 0, 7, false);
  assert.equal(indented.value, "  - A\n  - B");

  const outdented = indentMarkdownLines("  - A\n  - B", 0, 11, true);
  assert.equal(outdented.value, "- A\n- B");
});

test("looksLikeMarkdownPaste detects markdown structures and ignores plain prose", () => {
  assert.equal(looksLikeMarkdownPaste("## 标题\n- [ ] 项"), true);
  assert.equal(looksLikeMarkdownPaste("含 **重点** 的句子"), true);
  assert.equal(looksLikeMarkdownPaste("普通的一段文字，没有标记"), false);
});
