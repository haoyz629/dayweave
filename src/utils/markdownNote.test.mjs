import assert from "node:assert/strict";
import test from "node:test";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import {
  extractDetailsBlock,
  MarkdownDetailsExtensions,
  parseDetailsOpenAttr,
} from "./markdownDetails.ts";
import {
  CleanListItem,
  CleanParagraph,
  CleanTaskItem,
  CleanTaskList,
  createDayweaveMarkdownManager,
} from "./markdownSerialization.ts";
import {
  applyMarkdownSnippet,
  continueMarkdownListOnEnter,
  extractMarkdownHeadings,
  filterCodeLanguages,
  formatTaskNoteMultilinePreview,
  formatTaskNotePreview,
  getNoteContentStats,
  getNoteDisplayTitle,
  getNoteExcerpt,
  hasRichHtmlFormatting,
  indentMarkdownLines,
  isMermaidLanguage,
  looksLikeMarkdownPaste,
  matchCodeFenceTrigger,
  normalizeCodeLanguage,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  shouldTreatPasteAsMarkdown,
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

test("formatTaskNotePreview strips markdown source syntax while preserving readable text", () => {
  const docNote = [
    "[前端整理接口文档](https://doc.weixin.qq.com/doc/w3_AakAyg?scode=ANoAmwdSAA0EPJpvjIAakAygYCAEQ)",
    "",
    "[产品需求文档](https://doc.weixin.qq.com/doc/w3_def)",
    "",
    "修改事项：",
    "- [ ] 核对 **字典映射** 与 `API` 字段",
    "  - [x] 更新 ~~旧枚举~~ 为 ==新枚举==",
  ].join("\n");
  assert.equal(
    formatTaskNotePreview(docNote),
    "前端整理接口文档 产品需求文档 修改事项： 核对 字典映射 与 API 字段 更新 旧枚举 为 新枚举",
  );
  assert.equal(
    formatTaskNoteMultilinePreview(docNote),
    [
      "前端整理接口文档",
      "产品需求文档",
      "修改事项：",
      "核对 字典映射 与 API 字段",
      "更新 旧枚举 为 新枚举",
    ].join("\n"),
  );

  // Bare URLs, underscores in identifiers, generics, math, and non-link annotations stay intact
  assert.equal(
    formatTaskNotePreview("https://doc.weixin.qq.com/sheet/e3_AdIAyg_test?scode=a==b=="),
    "https://doc.weixin.qq.com/sheet/e3_AdIAyg_test?scode=a==b==",
  );
  assert.equal(
    formatTaskNotePreview("user_id 和 company_id 映射到 List<User>，2 * 3 = 6，a || b"),
    "user_id 和 company_id 映射到 List<User>，2 * 3 = 6，a || b",
  );
  assert.equal(
    formatTaskNotePreview("[前端](待联调) [日期](12/24) [进度](1/3)"),
    "[前端](待联调) [日期](12/24) [进度](1/3)",
  );

  // Ordered lists remain numbered in task note previews
  assert.equal(
    formatTaskNotePreview("1. 江苏原定16号提供接口，现已延期\n2. 与董老师确认"),
    "1. 江苏原定16号提供接口，现已延期 2. 与董老师确认",
  );

  // Complex links, images, autolinks, reference links, inline code, escapes
  assert.equal(
    formatTaskNotePreview(
      "[维基](https://en.wikipedia.org/wiki/Foo_(bar))、[文档](https://example.com \"说明\")、[联系](mailto:hi@example.com)、[**加粗链接**](https://example.com)、<https://a.com/x_y>、<mailto:dev@example.com>",
    ),
    "维基、文档、联系、加粗链接、https://a.com/x_y、dev@example.com",
  );
  assert.equal(
    formatTaskNotePreview("![架构图](https://example.com/a.png) ![](https://example.com/b.png) [![徽章](https://img.example.com/c.png)](https://example.com)"),
    "架构图 [图片] 徽章",
  );
  assert.equal(
    formatTaskNotePreview("[参考文档][ref]\n\n[ref]: https://example.com/spec"),
    "参考文档",
  );
  assert.equal(
    formatTaskNotePreview("命令 `[doc](https://example.com)` 与 ``a `b` c`` 及 1\\. 项 \\*星号\\*"),
    "命令 [doc](https://example.com) 与 a `b` c 及 1. 项 *星号*",
  );

  // Tables, quotes, code fences, Mermaid diagrams, and empty/divider-only inputs
  assert.equal(
    formatTaskNotePreview("| 字段 | 说明 |\n| --- | --- |\n| user_id | 用户ID |"),
    "字段 说明 user_id 用户ID",
  );
  assert.equal(
    formatTaskNotePreview("> ## 结论\n> ```mermaid\n> flowchart LR\n> A-->B\n> ```\n```ts\nconst n = 1;\n```"),
    "结论 [Mermaid 图表] [代码片段]",
  );
  assert.equal(formatTaskNotePreview("---\n   "), "");
  assert.equal(formatTaskNoteMultilinePreview(""), "");

  // Plain text with mixed CRLF/LF preserves line endings byte-for-byte in multiline preview
  const mixedPlain = "会议记录：\r\n待确认事项\n完成：这行仍属于备注\n附件索引";
  assert.equal(formatTaskNoteMultilinePreview(mixedPlain), mixedPlain);
  assert.equal(
    formatTaskNotePreview(mixedPlain),
    "会议记录： 待确认事项 完成：这行仍属于备注 附件索引",
  );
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
  assert.equal(
    looksLikeMarkdownPaste(
      "[产品需求文档](https://doc.weixin.qq.com/doc/w3_AakAygYCAEQCNZNdZkTU6RImLbEiy?scode=ANoAmwdSAA0EPJpvjIAakAygYCAEQ)",
    ),
    true,
  );
  assert.equal(looksLikeMarkdownPaste("[维基](https://en.wikipedia.org/wiki/Foo_(bar))"), true);
  assert.equal(looksLikeMarkdownPaste("[联系](mailto:hi@example.com)"), true);
  assert.equal(looksLikeMarkdownPaste("普通的一段文字，没有标记"), false);
});

test("shouldTreatPasteAsMarkdown distinguishes plain/auto-linked HTML wrappers from genuine rich HTML", () => {
  const url =
    "https://doc.weixin.qq.com/doc/w3_AakAygYCAEQCNZNdZkTU6RImLbEiy?scode=ANoAmwdSAA0EPJpvjIAakAygYCAEQ";
  const mdLink = `[产品需求文档](${url})`;

  // Pure plain text markdown
  assert.equal(shouldTreatPasteAsMarkdown(mdLink, ""), true);

  // Editor/IDE HTML wrapper without semantic formatting (e.g. VS Code)
  const vscodeHtml = `<meta charset='utf-8'><div style="color:#d4d4d4"><div><span>${mdLink}</span></div></div>`;
  assert.equal(hasRichHtmlFormatting(vscodeHtml), false);
  assert.equal(shouldTreatPasteAsMarkdown(mdLink, vscodeHtml), true);

  // Chat/browser HTML where the URL inside (...) was auto-linked (href === label)
  const autoLinkedHtml = `<html><body><!--StartFragment--><p>[产品需求文档](<a href="${url}">${url}</a>)</p><!--EndFragment--></body></html>`;
  assert.equal(hasRichHtmlFormatting(autoLinkedHtml), false);
  assert.equal(shouldTreatPasteAsMarkdown(mdLink, autoLinkedHtml), true);

  // Auto-linked anchor with HTML-escaped query ampersands
  const queryUrl = "https://example.com/doc?a=1&b=2";
  const queryHtml = `<span>[接口](<a href="https://example.com/doc?a=1&amp;b=2">https://example.com/doc?a=1&amp;b=2</a>)</span>`;
  assert.equal(shouldTreatPasteAsMarkdown(`[接口](${queryUrl})`, queryHtml), true);

  // Genuine rich HTML with a titled hyperlink must be preserved as HTML
  const titledLinkHtml = `<p><a href="https://a.example.com">前端整理接口文档</a><br>[产品需求文档](<a href="${url}">${url}</a>)</p>`;
  assert.equal(hasRichHtmlFormatting(titledLinkHtml), true);
  assert.equal(shouldTreatPasteAsMarkdown(`前端整理接口文档\n${mdLink}`, titledLinkHtml), false);

  // Genuine semantic formatting tags and ProseMirror slices must be preserved as HTML
  assert.equal(shouldTreatPasteAsMarkdown(`**重要** ${mdLink}`, `<p><strong>重要</strong> ${mdLink}</p>`), false);
  assert.equal(shouldTreatPasteAsMarkdown("- 列表项", "<ul><li>列表项</li></ul>"), false);
  assert.equal(shouldTreatPasteAsMarkdown("# bash comment", "<pre><code># bash comment</code></pre>"), false);
  assert.equal(
    shouldTreatPasteAsMarkdown(mdLink, `<p data-pm-slice="1 1 []">${mdLink}</p>`),
    false,
  );
});

test("matchCodeFenceTrigger only triggers after typing a language query following triple backticks", () => {
  assert.equal(matchCodeFenceTrigger("```"), null);
  assert.deepEqual(matchCodeFenceTrigger("```j"), { token: "```j", query: "j" });
  assert.deepEqual(matchCodeFenceTrigger("```mermaid"), { token: "```mermaid", query: "mermaid" });
  assert.deepEqual(matchCodeFenceTrigger("```c++"), { token: "```c++", query: "c++" });
  assert.deepEqual(matchCodeFenceTrigger("```流程图"), { token: "```流程图", query: "流程图" });
  assert.equal(matchCodeFenceTrigger("``"), null);
  assert.equal(matchCodeFenceTrigger("prefix ```js"), null);
  assert.equal(matchCodeFenceTrigger("```js code"), null);
  assert.equal(matchCodeFenceTrigger("````"), null);
});

test("filterCodeLanguages ranks prefix matches for ```j, ```js, and ```mer cleanly", () => {
  const jMatches = filterCodeLanguages("j").map((item) => item.value);
  assert.deepEqual(jMatches.slice(0, 3), ["js", "json", "java"]);

  const jsMatches = filterCodeLanguages("js").map((item) => item.value);
  assert.equal(jsMatches[0], "js");

  const merMatches = filterCodeLanguages("mer").map((item) => item.value);
  assert.equal(merMatches[0], "mermaid");

  const zhMatches = filterCodeLanguages("流程图").map((item) => item.value);
  assert.equal(zhMatches[0], "mermaid");

  assert.equal(normalizeCodeLanguage("JavaScript"), "js");
  assert.equal(normalizeCodeLanguage("mmd"), "mermaid");
  assert.equal(normalizeCodeLanguage("py"), "python");
  assert.equal(normalizeCodeLanguage("kotlin"), "kotlin");
  assert.equal(isMermaidLanguage("mermaid"), true);
  assert.equal(isMermaidLanguage("MMD"), true);
  assert.equal(isMermaidLanguage("js"), false);
});

test("details markdown parser and serializer handle standard, open, inline, nested, and fenced code blocks", () => {
  assert.equal(parseDetailsOpenAttr(undefined), false);
  assert.equal(parseDetailsOpenAttr(" open"), true);
  assert.equal(parseDetailsOpenAttr(' open=""'), true);
  assert.equal(parseDetailsOpenAttr(' open="open"'), true);
  assert.equal(parseDetailsOpenAttr(' open="false"'), false);

  const mm = new MarkdownManager({
    extensions: [StarterKit, ...MarkdownDetailsExtensions, TaskList, TaskItem, TableKit, Highlight],
    markedOptions: { gfm: true, breaks: true },
  });

  const roundtripCases = [
    [
      "standard",
      "<details>\n<summary>点击展开</summary>\n\n正文含 **加粗** 与 `code`。\n\n</details>",
      "<details>\n<summary>点击展开</summary>\n\n正文含 **加粗** 与 `code`。\n\n</details>",
    ],
    [
      "open-checklist",
      "<details open>\n<summary>检查清单</summary>\n\n- [ ] 第一项\n- [x] 第二项\n\n</details>",
      "<details open>\n<summary>检查清单</summary>\n\n- [ ] 第一项\n- [x] 第二项\n\n</details>",
    ],
    [
      "compact-inline",
      "<details><summary>单行标题</summary>紧凑正文</details>",
      "<details>\n<summary>单行标题</summary>\n\n紧凑正文\n\n</details>",
    ],
    [
      "fenced-closing-inside",
      "<details>\n<summary>HTML 代码示例</summary>\n\n```html\n<details>\n<summary>示例</summary>\n</details>\n```\n\n后文说明\n\n</details>",
      "<details>\n<summary>HTML 代码示例</summary>\n\n```html\n<details>\n<summary>示例</summary>\n</details>\n```\n\n后文说明\n\n</details>",
    ],
    [
      "nested-details",
      "<details>\n<summary>外层</summary>\n\n外层内容\n\n<details open>\n<summary>内层</summary>\n\n内层内容\n\n</details>\n\n</details>",
      "<details>\n<summary>外层</summary>\n\n外层内容\n\n<details open>\n<summary>内层</summary>\n\n内层内容\n\n</details>\n\n</details>",
    ],
    [
      "empty-body",
      "<details>\n<summary>仅标题</summary>\n\n</details>",
      "<details>\n<summary>仅标题</summary>\n\n</details>",
    ],
  ];

  for (const [label, input, expected] of roundtripCases) {
    const parsed = mm.parse(input);
    assert.equal(parsed.content?.[0]?.type, "details", `${label} should parse as details node`);
    const out1 = mm.serialize(parsed);
    assert.equal(out1, expected, `${label} serialized output mismatch`);
    const out2 = mm.serialize(mm.parse(out1));
    assert.equal(out2, out1, `${label} should be idempotent across roundtrips`);
  }

  // Fenced code blocks containing <details> at top level must remain code blocks
  const codeDoc = mm.parse("```html\n<details>\n<summary>代码</summary>\n</details>\n```");
  assert.equal(codeDoc.content?.[0]?.type, "codeBlock");

  // Unclosed <details> must fail closed instead of swallowing the rest of the document
  assert.equal(extractDetailsBlock("<details>\n<summary>未闭合</summary>\n正文"), null);
});

test("markdown note helpers support <details>/<summary> blocks, previews, stats, snippets, and paste detection", () => {
  const md = [
    "<details open>",
    "<summary>发布前核对</summary>",
    "",
    "- [x] 运行单测",
    "- [ ] 检查构建",
    "",
    "</details>",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "details");
  if (blocks[0].type === "details") {
    assert.equal(blocks[0].open, true);
    assert.equal(blocks[0].blocks[0]?.type, "checklist");
  }

  assert.equal(getNoteDisplayTitle({ title: "", content: md }), "发布前核对");
  assert.equal(getNoteExcerpt(md), "发布前核对 运行单测 检查构建");
  assert.equal(formatTaskNotePreview("<details><summary>背景</summary>详情说明</details>"), "背景 详情说明");
  assert.equal(formatTaskNotePreview("保留行内代码 `<details>` 标签"), "保留行内代码 <details> 标签");

  const stats = getNoteContentStats(md);
  assert.equal(stats.tasksTotal, 2);
  assert.equal(stats.tasksDone, 1);
  // HTML wrapper tag names must not inflate character counts
  assert.equal(stats.chars, "发布前核对运行单测检查构建".length);

  const snippet = applyMarkdownSnippet("开头", 2, 2, "details");
  assert.equal(snippet.value, "开头\n<details>\n<summary>折叠标题</summary>\n\n详细内容\n\n</details>");
  assert.equal(snippet.value.slice(snippet.selectionStart, snippet.selectionEnd), "折叠标题");

  assert.equal(looksLikeMarkdownPaste("<details>\n<summary>标题</summary>\n内容\n</details>"), true);
  assert.equal(hasRichHtmlFormatting("<details><summary>标题</summary><p>内容</p></details>"), true);
  assert.equal(
    shouldTreatPasteAsMarkdown("<details>\n<summary>标题</summary>\n内容\n</details>", ""),
    true,
  );
});

test("dayweave markdown serialization preserves clean &, <, >, and empty nested list items without &amp; or &nbsp; drift", () => {
  const mm = createDayweaveMarkdownManager({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
        paragraph: false,
        listItem: false,
        link: { openOnClick: false, autolink: true, linkOnPaste: true, markdownLinks: true },
      }),
      CleanParagraph,
      CleanListItem,
      ...MarkdownDetailsExtensions,
      CleanTaskList,
      CleanTaskItem.configure({ nested: true }),
      TableKit,
      Highlight,
    ],
    markedOptions: { gfm: true, breaks: true },
  });

  // Direct WYSIWYG document: task item with `&` and an empty nested bullet item
  const wysiwygDoc = {
    type: "doc",
    content: [
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [
              { type: "paragraph", content: [{ type: "text", text: "redis & mq 今日均不上线，" }] },
              {
                type: "bulletList",
                content: [{ type: "listItem", content: [{ type: "paragraph" }] }],
              },
            ],
          },
        ],
      },
    ],
  };

  const ser1 = mm.serialize(wysiwygDoc);
  assert.equal(ser1, "- [ ] redis & mq 今日均不上线，\n  - ");
  const parsed1 = mm.parse(ser1);
  assert.equal(parsed1.content?.[0]?.type, "taskList");
  const taskItem = parsed1.content?.[0]?.content?.[0];
  assert.equal(taskItem?.content?.[0]?.content?.[0]?.text, "redis & mq 今日均不上线，");
  assert.equal(taskItem?.content?.[1]?.type, "bulletList");
  assert.deepEqual(taskItem?.content?.[1]?.content?.[0]?.content?.[0]?.content ?? [], []);
  assert.equal(mm.serialize(parsed1), ser1);

  const cases = [
    ["empty nested bullet without trailing space", "- [ ] redis & mq 今日均不上线，\n  -", "- [ ] redis & mq 今日均不上线，\n  - "],
    ["legacy &amp; and &nbsp; clean up on roundtrip", "- [ ] redis &amp; mq 今日均不上线，\n  - &nbsp;", "- [ ] redis & mq 今日均不上线，\n  - "],
    ["legacy &nbsp; task item cleans up", "- [ ] &nbsp;", "- [ ] "],
    ["intentional literal &amp;nbsp; stays literal", "- [ ] redis & mq\n  - &amp;nbsp;", "- [ ] redis & mq\n  - &amp;nbsp;"],
    ["top-level empty bullet", "- ", "- "],
    ["bullet with nested empty bullet", "- parent\n  - ", "- parent\n  - "],
    ["bullet with empty middle level and grandchild", "- parent\n  - \n    - grandchild", "- parent\n  - \n    - grandchild"],
    ["bullet with nested empty task", "- parent\n  - [ ] ", "- parent\n  - [ ] "],
    ["task with nested empty task", "- [ ] parent\n  - [ ] ", "- [ ] parent\n  - [ ] "],
    ["task with nested empty ordered", "- [ ] parent\n  1. ", "- [ ] parent\n  1. "],
    ["ordered with nested empty bullet", "1. parent\n   - ", "1. parent\n   - "],
    ["blockquote with nested empty bullet", "> - parent\n>   - ", "> - parent\n>   - "],
    ["details with & and nested empty bullet", "<details>\n<summary>redis & mq</summary>\n\n- [ ] item & test\n  - \n\n</details>", "<details>\n<summary>redis & mq</summary>\n\n- [ ] item & test\n  - \n\n</details>"],
    ["ordinary &, <, >, ->, List<User>", "redis & mq, R&D, a && b, a -> b, A => B, 1 < 2 && 3 > 2, a<b && c>d, List<User>", "redis & mq, R&D, a && b, a -> b, A => B, 1 < 2 && 3 > 2, a<b && c>d, List<User>"],
    ["recognized HTML tags stay escaped", "List&lt;Map&gt; &lt;b&gt;bold&lt;/b&gt; &lt;br&gt; &lt;details&gt; &lt;/summary&gt;", "List&lt;Map&gt; &lt;b&gt;bold&lt;/b&gt; &lt;br&gt; &lt;details&gt; &lt;/summary&gt;"],
    ["literal entities roundtrip safely", "&amp;amp; &amp;lt; &amp;nbsp; &amp;#60;", "&amp;amp; &amp;lt; &amp;nbsp; &amp;#60;"],
    ["query URL link label stays unescaped", "[https://example.com/api?a=1&b=2](https://example.com/api?a=1&b=2)", "[https://example.com/api?a=1&b=2](https://example.com/api?a=1&b=2)"],
    ["line-leading > stays escaped", "\\> not a quote", "\\> not a quote"],
    ["real blockquote preserved", "> real quote", "> real quote"],
    ["fenced code untouched", "```markdown\n- parent\n  - \nredis & mq\n```", "```markdown\n- parent\n  - \nredis & mq\n```"],
    ["consecutive empty paragraphs without &nbsp;", "line 1\n\n\n\n\n\nline 2", "line 1\n\n\n\n\n\nline 2"],
    ["legacy &nbsp; empty paragraph cleans up", "line 1\n\n&nbsp;\n\nline 2", "line 1\n\n\n\nline 2"],
    ["setext heading with --- preserved", "Heading\n---", "## Heading"],
  ];

  for (const [label, input, expected] of cases) {
    const out1 = mm.serialize(mm.parse(input));
    assert.equal(out1, expected, `${label}: first pass mismatch`);
    const out2 = mm.serialize(mm.parse(out1));
    assert.equal(out2, out1, `${label}: roundtrip must be idempotent`);
  }

  // Trailing consecutive empty paragraphs do not emit `&nbsp;`
  const trailingEmpty = mm.serialize({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "hello" }] },
      { type: "paragraph" },
      { type: "paragraph" },
    ],
  });
  assert.equal(trailingEmpty.replace(/\n+$/, ""), "hello");

  // Note previews / excerpts decode legacy `&amp;` and drop bare empty bullets / `&nbsp;`
  const legacyMd = "- [ ] redis &amp; mq 今日均不上线，\n  - &nbsp;\n  - ";
  assert.equal(getNoteDisplayTitle({ title: "", content: legacyMd }), "redis & mq 今日均不上线，");
  assert.equal(getNoteExcerpt(legacyMd), "redis & mq 今日均不上线，");
  assert.equal(formatTaskNotePreview("保留 `&amp;` 代码，解码 redis &amp; mq"), "保留 &amp; 代码，解码 redis & mq");
});

test("parseInlineMarkdown decodes HTML entities, escapes, strike, highlight, and balanced links without breaking code or snake_case", () => {
  const tokens = parseInlineMarkdown(
    "redis &amp; mq、user_id、~~旧方案~~、==重点==、<mark>标记</mark>、`&amp;`、1\\. 项、[维基](https://en.wikipedia.org/wiki/Foo_(bar))",
  );
  const textCombined = tokens
    .filter((t) => t.type === "text")
    .map((t) => t.text)
    .join("");
  assert.ok(textCombined.includes("redis & mq"));
  assert.ok(textCombined.includes("user_id"));
  assert.ok(textCombined.includes("1. 项"));
  assert.ok(!textCombined.includes("&amp;"));
  assert.ok(tokens.some((t) => t.type === "strike" && t.text === "旧方案"));
  assert.ok(tokens.some((t) => t.type === "highlight" && t.text === "重点"));
  assert.ok(tokens.some((t) => t.type === "highlight" && t.text === "标记"));
  assert.ok(tokens.some((t) => t.type === "code" && t.text === "&amp;"));
  assert.ok(
    tokens.some(
      (t) => t.type === "link" && t.label === "维基" && t.url === "https://en.wikipedia.org/wiki/Foo_(bar)",
    ),
  );
});

test("parseMarkdownBlocks merges blockquotes, parses checklists inside quotes and nested lists, tables, and hr", () => {
  const md = [
    "## 2026年12月24日",
    "- [x] 主任务",
    "  - [ ] 缩进子清单",
    "> 已经和产品确认，字段加密",
    "> - [ ] 写入查询方法转交给王华",
    "",
    "---",
    "",
    "| 字段 | 状态 |",
    "| --- | ---: |",
    "| redis &amp; mq | 待测 |",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks[0].type, "heading");
  assert.equal(blocks[1].type, "checklist");
  if (blocks[1].type === "checklist") {
    assert.equal(blocks[1].items.length, 2);
    assert.equal(blocks[1].items[0].depth, 0);
    assert.equal(blocks[1].items[1].depth, 1);
    assert.equal(blocks[1].items[1].lineIndex, 2);
  }

  // Consecutive > lines merge into ONE blockquote containing paragraph + interactive checklist
  assert.equal(blocks[2].type, "blockquote");
  if (blocks[2].type === "blockquote") {
    assert.equal(blocks[2].blocks.length, 2);
    assert.equal(blocks[2].blocks[0].type, "paragraph");
    assert.equal(blocks[2].blocks[1].type, "checklist");
    if (blocks[2].blocks[1].type === "checklist") {
      assert.equal(blocks[2].blocks[1].items[0].lineIndex, 4);
      assert.equal(blocks[2].blocks[1].items[0].done, false);
    }
  }

  assert.equal(blocks[3].type, "hr");
  assert.equal(blocks[4].type, "table");
  if (blocks[4].type === "table") {
    assert.equal(blocks[4].headers.length, 2);
    assert.deepEqual(blocks[4].alignments, ["left", "right"]);
    assert.equal(blocks[4].rows.length, 1);
    assert.equal(blocks[4].rows[0][0][0].type, "text");
    if (blocks[4].rows[0][0][0].type === "text") {
      assert.equal(blocks[4].rows[0][0][0].text, "redis & mq");
    }
  }

  // Checklist stats include top-level, indented, and quoted checklists
  const stats = getNoteContentStats(md);
  assert.equal(stats.tasksTotal, 3);
  assert.equal(stats.tasksDone, 1);

  // Toggling indented and quoted checklist lines updates exact line without corrupting prefixes
  const afterIndentToggle = toggleMarkdownChecklistLine(md, 2);
  assert.ok(afterIndentToggle.includes("  - [x] 缩进子清单"));
  const afterQuoteToggle = toggleMarkdownChecklistLine(afterIndentToggle, 4);
  assert.ok(afterQuoteToggle.includes("> - [x] 写入查询方法转交给王华"));
});
