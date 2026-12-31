import assert from "node:assert/strict";
import test from "node:test";
import {
  applyQuickAutocomplete,
  extractPendingNewTagFromText,
  getActiveQuickDirectives,
  getQuickAutocompleteOptionAt,
  getQuickAutocompleteOptionCount,
  getQuickCaptureAutocomplete,
  inspectNewTagInput,
  parseQuickCapture,
  parseQuickNoteCapture,
  parseTimelineQuickSyntax,
  replacePendingQuickTagToken,
  stripQuickDateTokens,
  stripQuickDurationTokens,
  stripQuickFlexTokens,
  stripQuickPriorityTokens,
  stripQuickTagTokens,
  stripQuickTimeTokens,
  toggleQuickDirective,
} from "./quickCapture.ts";

const TAGS = [
  { id: "work", name: "工作", color: "blue" },
  { id: "study", name: "学习", color: "emerald" },
  { id: "urgent", name: "重要跟进", color: "rose" },
];

const NOTE_GROUPS = [
  { id: "ng-1", name: "工作笔记", sortOrder: 0, createdAt: "", updatedAt: "" },
  { id: "ng-2", name: "灵感收集", sortOrder: 1, createdAt: "", updatedAt: "" },
];

const OPTS = { todayDate: "2026-12-23", defaultDate: "2026-12-23" };

test("parseQuickCapture supports Chinese priority words without exclamation marks", () => {
  const p1 = parseQuickCapture("明天 写周报 高优 #工作", TAGS, 0, 15, OPTS);
  assert.equal(p1.title, "写周报");
  assert.equal(p1.priority, "P1");
  assert.equal(p1.tagId, "work");
  assert.equal(p1.targetDate, "2026-12-24");

  const p1Urgent = parseQuickCapture("紧急 修复线上崩溃", TAGS, 0, 15, OPTS);
  assert.equal(p1Urgent.title, "修复线上崩溃");
  assert.equal(p1Urgent.priority, "P1");

  const p2 = parseQuickCapture("整理文档 中优 ＃学习", TAGS, 0, 15, OPTS);
  assert.equal(p2.title, "整理文档");
  assert.equal(p2.priority, "P2");
  assert.equal(p2.tagId, "study");

  // Exclamation marks must NOT trigger priority
  const bang = parseQuickCapture("写周报 ！ !!", TAGS, 0, 15, OPTS);
  assert.equal(bang.priority, "");
  assert.equal(bang.title, "写周报 ！ !!");

  // Embedded Chinese characters must NOT be falsely matched
  const embedded = parseQuickCapture("重要客户回访", TAGS, 0, 15, OPTS);
  assert.equal(embedded.priority, "");
  assert.equal(embedded.title, "重要客户回访");
});

test("parseQuickCapture supports Chinese time and duration expressions", () => {
  const t1 = parseQuickCapture("明天 下午3点半 需求评审 半小时 高优", TAGS, 0, 15, OPTS);
  assert.equal(t1.title, "需求评审");
  assert.equal(t1.mode, "timeline");
  assert.equal(t1.targetDate, "2026-12-24");
  assert.equal(t1.startMin, 15 * 60 + 30);
  assert.equal(t1.duration, 30);
  assert.equal(t1.priority, "P1");

  const t2 = parseQuickCapture("晚上八点 健身 1个半小时", TAGS, 0, 15, OPTS);
  assert.equal(t2.title, "健身");
  assert.equal(t2.mode, "timeline");
  assert.equal(t2.startMin, 20 * 60);
  assert.equal(t2.duration, 90);

  const t3 = parseQuickCapture("明早9点一刻 站会 45分钟", TAGS, 0, 15, OPTS);
  assert.equal(t3.title, "站会");
  assert.equal(t3.targetDate, "2026-12-24");
  assert.equal(t3.startMin, 9 * 60 + 15);
  assert.equal(t3.duration, 45);

  const t4 = parseQuickCapture("上午十点 读书 两小时", TAGS, 0, 15, OPTS);
  assert.equal(t4.title, "读书");
  assert.equal(t4.startMin, 10 * 60);
  assert.equal(t4.duration, 120);

  const t5 = parseQuickCapture("今晚8:30 复盘 1小时30分", TAGS, 0, 15, OPTS);
  assert.equal(t5.title, "复盘");
  assert.equal(t5.targetDate, "2026-12-23");
  assert.equal(t5.startMin, 20 * 60 + 30);
  assert.equal(t5.duration, 90);

  const t6 = parseQuickCapture("全天 准备发版", TAGS, 60, 15, OPTS);
  assert.equal(t6.title, "准备发版");
  assert.equal(t6.mode, "flex");
  assert.equal(t6.isFlex, true);
});

test("parseQuickNoteCapture extracts and strips #group and standalone date tokens while preserving natural prose", () => {
  const n1 = parseQuickNoteCapture("明天 下午3点 客户反馈的高优需求 #工作笔记", NOTE_GROUPS, OPTS);
  assert.equal(n1.groupId, "ng-1");
  assert.equal(n1.groupName, "工作笔记");
  assert.equal(n1.content, "下午3点 客户反馈的高优需求");
  assert.equal(n1.displayTitle, "下午3点 客户反馈的高优需求");
  assert.equal(n1.hasContent, true);
  assert.equal(n1.datePrefix, "明天");
  assert.equal(n1.linkedDate, "2026-12-24");

  // Date-only or date + group input must not be counted as content
  const onlyToday = parseQuickNoteCapture("今天", NOTE_GROUPS, OPTS);
  assert.equal(onlyToday.datePrefix, "今天");
  assert.equal(onlyToday.linkedDate, "2026-12-23");
  assert.equal(onlyToday.content, "");
  assert.equal(onlyToday.hasContent, false);
  assert.equal(onlyToday.displayTitle, "未命名便签");

  const onlyTomorrowGroup = parseQuickNoteCapture("明天 #工作笔记", NOTE_GROUPS, OPTS);
  assert.equal(onlyTomorrowGroup.datePrefix, "明天");
  assert.equal(onlyTomorrowGroup.linkedDate, "2026-12-24");
  assert.equal(onlyTomorrowGroup.groupId, "ng-1");
  assert.equal(onlyTomorrowGroup.content, "");
  assert.equal(onlyTomorrowGroup.hasContent, false);

  const tightDateGroup = parseQuickNoteCapture("今天#工作笔记", NOTE_GROUPS, OPTS);
  assert.equal(tightDateGroup.datePrefix, "今天");
  assert.equal(tightDateGroup.linkedDate, "2026-12-23");
  assert.equal(tightDateGroup.groupId, "ng-1");
  assert.equal(tightDateGroup.content, "");
  assert.equal(tightDateGroup.hasContent, false);

  // Leading, middle, trailing, and markdown-prefixed standalone date tokens are stripped
  const leadingToday = parseQuickNoteCapture("今天 整理周报", NOTE_GROUPS, OPTS);
  assert.equal(leadingToday.datePrefix, "今天");
  assert.equal(leadingToday.linkedDate, "2026-12-23");
  assert.equal(leadingToday.content, "整理周报");
  assert.equal(leadingToday.displayTitle, "整理周报");

  const trailingDate = parseQuickNoteCapture("买牛奶 明天 #工作笔记", NOTE_GROUPS, OPTS);
  assert.equal(trailingDate.datePrefix, "明天");
  assert.equal(trailingDate.linkedDate, "2026-12-24");
  assert.equal(trailingDate.groupId, "ng-1");
  assert.equal(trailingDate.content, "买牛奶");

  const headingDate = parseQuickNoteCapture("# 明天 会议纪要", NOTE_GROUPS, OPTS);
  assert.equal(headingDate.datePrefix, "明天");
  assert.equal(headingDate.linkedDate, "2026-12-24");
  assert.equal(headingDate.content, "# 会议纪要");
  assert.equal(headingDate.displayTitle, "会议纪要");

  // Non-delimited natural Chinese prose stays intact and is not falsely parsed as a date directive
  const n1Compact = parseQuickNoteCapture("明天去医院复查 #生活", NOTE_GROUPS, OPTS);
  assert.equal(n1Compact.datePrefix, null);
  assert.equal(n1Compact.linkedDate, null);
  assert.equal(n1Compact.content, "明天去医院复查 #生活");

  const n1Today = parseQuickNoteCapture("今天下午整理周报", NOTE_GROUPS, OPTS);
  assert.equal(n1Today.datePrefix, null);
  assert.equal(n1Today.linkedDate, null);
  assert.equal(n1Today.content, "今天下午整理周报");

  const n2 = parseQuickNoteCapture("＃灵感收集 做一个极简分组笔记", NOTE_GROUPS, OPTS);
  assert.equal(n2.groupId, "ng-2");
  assert.equal(n2.content, "做一个极简分组笔记");
  assert.equal(n2.linkedDate, null);

  const n3 = parseQuickNoteCapture("没有分组的随手记", NOTE_GROUPS, OPTS);
  assert.equal(n3.groupId, "");
  assert.equal(n3.groupName, "");
  assert.equal(n3.content, "没有分组的随手记");
  assert.equal(n3.linkedDate, null);
});

test("parseQuickCapture and autocomplete support CJK text directly followed by #tag", () => {
  const tight = parseQuickCapture("明天 写周报#工作", TAGS, 0, 15, OPTS);
  assert.equal(tight.title, "写周报");
  assert.equal(tight.tagId, "work");
  assert.equal(tight.targetDate, "2026-12-24");

  const tightAc = getQuickCaptureAutocomplete("写周报#工", 5, "task", TAGS, NOTE_GROUPS);
  assert.ok(tightAc);
  assert.equal(tightAc.triggerStart, 3);
  assert.deepEqual(
    tightAc.items.map((i) => i.token),
    ["#工作"],
  );
  const applied = applyQuickAutocomplete("写周报#工", tightAc.triggerStart, tightAc.triggerEnd, tightAc.items[0]);
  assert.equal(applied.value, "写周报 #工作 ");
  assert.equal(applied.nextCaret, 8);
});

test("note group and date parsing preserves Markdown paragraphs, hard breaks and indentation", () => {
  const body = "评审  \n安排\n\n- 要点\n  - 具体内容";
  assert.equal(parseQuickNoteCapture(body + " #工作笔记", NOTE_GROUPS).content, body);
  assert.equal(parseQuickNoteCapture("明天 " + body + " #工作笔记", NOTE_GROUPS, OPTS).content, body);
  assert.equal(parseQuickNoteCapture("明天\n" + body, NOTE_GROUPS, OPTS).content, body);
  assert.equal(parseQuickNoteCapture("明天\n\n  - 缩进要点", NOTE_GROUPS, OPTS).content, "  - 缩进要点");
  assert.equal(parseQuickNoteCapture("评审 明天  \n安排", NOTE_GROUPS, OPTS).content, "评审  \n安排");
  assert.equal(parseQuickNoteCapture("开会 #工作笔记 记录", NOTE_GROUPS).content, "开会 记录");
  assert.equal(parseQuickNoteCapture(body + " #未匹配", NOTE_GROUPS).content, body + " #未匹配");
});

test("getQuickCaptureAutocomplete suggests #P1/#P2, tags, and note groups", () => {
  const pMatch = getQuickCaptureAutocomplete("写周报 #p", 6, "task", TAGS, NOTE_GROUPS);
  assert.ok(pMatch);
  assert.deepEqual(
    pMatch.items.map((i) => i.token),
    ["#P1", "#P2"],
  );

  const applied = applyQuickAutocomplete("写周报 #p", pMatch.triggerStart, pMatch.triggerEnd, pMatch.items[0]);
  assert.equal(applied.value, "写周报 #P1 ");
  assert.equal(applied.nextCaret, 8);

  const fullWidthTag = getQuickCaptureAutocomplete("写周报 ＃工", 6, "task", TAGS, NOTE_GROUPS);
  assert.ok(fullWidthTag);
  assert.deepEqual(
    fullWidthTag.items.map((i) => i.token),
    ["#工作"],
  );

  const noteGroupMatch = getQuickCaptureAutocomplete("随手记 #灵", 6, "note", TAGS, NOTE_GROUPS);
  assert.ok(noteGroupMatch);
  assert.deepEqual(
    noteGroupMatch.items.map((i) => i.token),
    ["#灵感收集"],
  );
});

test("getQuickCaptureAutocomplete closes on unique exact match while keeping ambiguous or case-mismatched suggestions", () => {
  const overlapTags = [
    { id: "work", name: "work", color: "blue" },
    { id: "shop", name: "workshop", color: "rose" },
    { id: "cap", name: "Capital", color: "emerald" },
  ];

  // Exact match with a longer sibling still shows suggestions
  const ambiguous = getQuickCaptureAutocomplete("send #work", 10, "task", overlapTags, NOTE_GROUPS);
  assert.ok(ambiguous);
  assert.deepEqual(
    ambiguous.items.map((i) => i.token),
    ["#work", "#workshop"],
  );

  // Unique exact tag match closes autocomplete so Enter submits directly
  assert.equal(getQuickCaptureAutocomplete("send #workshop", 14, "task", overlapTags, NOTE_GROUPS), null);
  assert.equal(getQuickCaptureAutocomplete("写周报 ＃工作", 7, "task", TAGS, NOTE_GROUPS), null);

  // Case-mismatched tag stays open because tag parsing is case-sensitive
  const caseMismatch = getQuickCaptureAutocomplete("send #capital", 13, "task", overlapTags, NOTE_GROUPS);
  assert.ok(caseMismatch);
  assert.deepEqual(
    caseMismatch.items.map((i) => i.token),
    ["#Capital"],
  );

  // Priority is case-insensitive, so exact #p1/#P1 closes autocomplete
  assert.equal(getQuickCaptureAutocomplete("写周报 #p1", 7, "task", TAGS, NOTE_GROUPS), null);
  assert.equal(getQuickCaptureAutocomplete("写周报 #P1", 7, "task", TAGS, NOTE_GROUPS), null);

  // Unique exact note group match closes autocomplete
  assert.equal(getQuickCaptureAutocomplete("随手记 #灵感收集", 9, "note", TAGS, NOTE_GROUPS), null);
});

test("getQuickCaptureAutocomplete suppresses already-entered tag, priority, schedule mode, and note group categories", () => {
  // Task already has a tag -> omit tags, keep priority & mode
  const afterTag = getQuickCaptureAutocomplete("评审 #工作 #", 10, "task", TAGS, NOTE_GROUPS);
  assert.ok(afterTag);
  assert.deepEqual(
    afterTag.items.map((i) => i.token),
    ["#P1", "#P2", "#全天"],
  );
  // Querying another tag name when a tag is already present returns null
  assert.equal(getQuickCaptureAutocomplete("评审 #工作 #学", 11, "task", TAGS, NOTE_GROUPS), null);
  // CJK-tight # after existing tag also suppresses tags
  const tightAfterTag = getQuickCaptureAutocomplete("评审 #工作#", 7, "task", TAGS, NOTE_GROUPS);
  assert.ok(tightAfterTag);
  assert.deepEqual(
    tightAfterTag.items.map((i) => i.token),
    ["#P1", "#P2", "#全天"],
  );
  // Typing # BEFORE an existing tag also suppresses tags
  const beforeTag = getQuickCaptureAutocomplete("评审 # #工作", 4, "task", TAGS, NOTE_GROUPS);
  assert.ok(beforeTag);
  assert.deepEqual(
    beforeTag.items.map((i) => i.token),
    ["#P1", "#P2", "#全天"],
  );
  // Editing the tag in-place (after backspacing #工作 -> #工) still suggests tags
  const editingTag = getQuickCaptureAutocomplete("评审 #工 #P1", 5, "task", TAGS, NOTE_GROUPS);
  assert.ok(editingTag);
  assert.deepEqual(
    editingTag.items.map((i) => i.token),
    ["#工作"],
  );

  // Task already has priority (either #P1 or Chinese 高优/中优/低优) -> omit #P1/#P2
  for (const text of ["评审 #P1 #", "评审 高优 #", "评审 中优 #", "评审 低优 #"]) {
    const m = getQuickCaptureAutocomplete(text, text.length, "task", TAGS, NOTE_GROUPS);
    assert.ok(m, `Expected match for ${text}`);
    assert.equal(m.items.some((i) => i.category === "priority"), false, `Priority should be hidden for ${text}`);
    assert.equal(m.items.some((i) => i.category === "tag"), true);
  }

  // Task already has flex / time / duration / date -> omit #全天
  for (const text of ["评审 #全天 #", "评审 全天 #", "评审 15:00 #", "评审 1h #", "明天 评审 #"]) {
    const m = getQuickCaptureAutocomplete(text, text.length, "task", TAGS, NOTE_GROUPS);
    assert.ok(m, `Expected match for ${text}`);
    assert.equal(m.items.some((i) => i.category === "mode"), false, `#全天 should be hidden for ${text}`);
  }

  // Task already has tag + priority + schedule mode -> returns null (no popup)
  assert.equal(getQuickCaptureAutocomplete("明天 评审 高优 #工作 #", 15, "task", TAGS, NOTE_GROUPS), null);
  assert.equal(getQuickCaptureAutocomplete("评审 15:00 #P1 #工作 #", 20, "task", TAGS, NOTE_GROUPS), null);

  // Note already has #group in text -> suppresses group suggestions
  assert.equal(getQuickCaptureAutocomplete("随手记 #工作笔记 #", 11, "note", TAGS, NOTE_GROUPS), null);
  assert.equal(getQuickCaptureAutocomplete("随手记 # #工作笔记", 5, "note", TAGS, NOTE_GROUPS), null);
  // Note already has group selected via picker (options.hasGroup) -> suppresses group suggestions
  assert.equal(
    getQuickCaptureAutocomplete("随手记 #", 5, "note", TAGS, NOTE_GROUPS, { hasGroup: true }),
    null,
  );
  // Clearing the picker group restores suggestions
  const clearedNoteAc = getQuickCaptureAutocomplete("随手记 #", 5, "note", TAGS, NOTE_GROUPS, { hasGroup: false });
  assert.ok(clearedNoteAc);
  assert.deepEqual(
    clearedNoteAc.items.map((i) => i.token),
    ["#工作笔记", "#灵感收集"],
  );
});

test("getActiveQuickDirectives and toggleQuickDirective stay consistent with Chinese tokens", () => {
  const active = getActiveQuickDirectives("明天 下午3点 半小时 高优 #工作", TAGS);
  assert.equal(active.datePrefix, "明天");
  assert.equal(active.timeToken, "15:00");
  assert.equal(active.durationToken, "30m");
  assert.equal(active.isP1, true);
  assert.equal(active.tagId, "work");

  const toggledOff = toggleQuickDirective("写周报 高优", "priority", "#P1", TAGS);
  assert.equal(toggledOff, "写周报");
});

test("parseQuickCapture and autocomplete detect missing tags for confirmation without breaking existing semantics", () => {
  const hierarchicalTags = [
    ...TAGS,
    { id: "sub-fe", name: "前端", color: "blue", parentId: "work" },
  ];

  // Missing top-level tag is exposed as pendingNewTag while keeping backward-compatible title/tagId
  const missing = parseQuickCapture("明天 写方案 #新项目", hierarchicalTags, 0, 15, OPTS);
  assert.equal(missing.tagId, "");
  assert.equal(missing.title, "写方案 #新项目");
  assert.ok(missing.pendingNewTag);
  assert.equal(missing.pendingNewTag.name, "新项目");
  assert.equal(missing.pendingNewTag.parentId, "");
  assert.equal(missing.pendingNewTag.rawToken, "#新项目");
  assert.equal(missing.titleWithoutPendingTag, "写方案");
  assert.equal(missing.hasTitleWithoutPendingTag, true);

  // CJK-tight missing tag and full-width hash
  const tightMissing = parseQuickCapture("整理资料＃副业", hierarchicalTags, 0, 15, OPTS);
  assert.ok(tightMissing.pendingNewTag);
  assert.equal(tightMissing.pendingNewTag.name, "副业");
  assert.equal(tightMissing.pendingNewTag.rawToken, "＃副业");
  assert.equal(tightMissing.titleWithoutPendingTag, "整理资料");
  assert.equal(tightMissing.hasTitleWithoutPendingTag, true);

  // Built-in hash directives are skipped when scanning for missing tags
  const withPrio = parseQuickCapture("明天 #P1 #新项目 写周报", hierarchicalTags, 0, 15, OPTS);
  assert.equal(withPrio.priority, "P1");
  assert.ok(withPrio.pendingNewTag);
  assert.equal(withPrio.pendingNewTag.name, "新项目");
  assert.equal(withPrio.titleWithoutPendingTag, "写周报");
  assert.equal(withPrio.hasTitleWithoutPendingTag, true);

  // Tag-only or date+tag-only input reports hasTitleWithoutPendingTag === false
  const tagOnly = parseQuickCapture("#新项目", hierarchicalTags, 0, 15, OPTS);
  assert.ok(tagOnly.pendingNewTag);
  assert.equal(tagOnly.hasTitleWithoutPendingTag, false);
  const dateTagOnly = parseQuickCapture("明天 #新项目", hierarchicalTags, 0, 15, OPTS);
  assert.ok(dateTagOnly.pendingNewTag);
  assert.equal(dateTagOnly.hasTitleWithoutPendingTag, false);

  // Already has a valid tag -> suppresses pendingNewTag (single tag per task)
  const alreadyTagged = parseQuickCapture("评审 #工作 #另一个", hierarchicalTags, 0, 15, OPTS);
  assert.equal(alreadyTagged.tagId, "work");
  assert.equal(alreadyTagged.pendingNewTag, null);

  // Case-insensitive existing tag must NOT be proposed as new
  const caseTags = [{ id: "cap", name: "Capital", color: "emerald" }];
  assert.equal(extractPendingNewTagFromText("send #capital", caseTags), null);

  // Hierarchical 2nd-level tag under existing top-level tag inherits parentId and color
  const subMissing = parseQuickCapture("重构接口 #工作/后端", hierarchicalTags, 0, 15, OPTS);
  assert.ok(subMissing.pendingNewTag);
  assert.equal(subMissing.pendingNewTag.name, "后端");
  assert.equal(subMissing.pendingNewTag.parentId, "work");
  assert.equal(subMissing.pendingNewTag.parentName, "工作");
  assert.equal(subMissing.pendingNewTag.inheritedColor, "blue");
  assert.equal(subMissing.titleWithoutPendingTag, "重构接口");

  // Full-width slash and case-insensitive parent match
  const subCase = extractPendingNewTagFromText("deploy #capital／api", caseTags);
  assert.ok(subCase);
  assert.equal(subCase.name, "api");
  assert.equal(subCase.parentId, "cap");
  assert.equal(subCase.parentName, "Capital");
  assert.equal(subCase.inheritedColor, "emerald");

  const pair = parseQuickCapture("任务 #新项目/子项", hierarchicalTags, 0, 15, OPTS);
  assert.equal(pair.pendingNewTag.parentName, "新项目");
  assert.equal(pair.pendingNewTag.parentId, "");
  assert.equal(pair.pendingNewTag.name, "子项");
  assert.equal(pair.pendingNewTag.inheritedColor, null);
  assert.equal(pair.titleWithoutPendingTag, "任务");
  const pairAc = getQuickCaptureAutocomplete("#新项目／子项", 7, "task", hierarchicalTags, NOTE_GROUPS);
  assert.equal(pairAc.items[0].label, "同时新建两级标签「新项目 / 子项」");
  assert.equal(extractPendingNewTagFromText("任务 #开发/开发", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #开发/学习", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #/子项", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #P1/子项", hierarchicalTags), null);

  // Reject 3rd-level tag, globally duplicate child, empty child, markdown headings, URLs, punctuation, >24 chars
  assert.equal(extractPendingNewTagFromText("任务 #前端/子子项", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #工作/学习", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #工作/", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("查看 https://example.com#section", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("## 标题", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("＃＃标题", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("学 C# 基础", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("分隔 #--- 内容", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText(`超长 #${"a".repeat(25)}`, hierarchicalTags), null);

  // Autocomplete proposes create-tag when no existing tag/directive matches
  const acMissing = getQuickCaptureAutocomplete("写方案 #新项目", 8, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acMissing);
  assert.equal(acMissing.items.length, 1);
  assert.equal(acMissing.items[0].category, "create-tag");
  assert.equal(acMissing.items[0].createTag?.name, "新项目");
  assert.equal(acMissing.createTagCandidate?.name, "新项目");

  // Moving the caret into a tag must not turn a prefix into a one-Enter create action.
  assert.equal(getQuickCaptureAutocomplete("写方案 #新项目", 6, "task", hierarchicalTags, NOTE_GROUPS), null);
  assert.equal(getQuickCaptureAutocomplete("写方案 #工作/联调", 7, "task", hierarchicalTags, NOTE_GROUPS), null);
  const withSuffix = getQuickCaptureAutocomplete("写方案 #新项目 明天", 8, "task", hierarchicalTags, NOTE_GROUPS);
  assert.equal(withSuffix?.createTagCandidate?.name, "新项目");

  // Autocomplete proposes 2nd-level tag creation under existing parent
  const acSubMissing = getQuickCaptureAutocomplete("写接口 #工作/后端", 10, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acSubMissing);
  assert.equal(acSubMissing.items[0].category, "create-tag");
  assert.equal(acSubMissing.items[0].createTag?.parentId, "work");
  assert.equal(acSubMissing.items[0].createTag?.name, "后端");

  // Partial tag match keeps existing items primary while exposing footer createTagCandidate as keyboard-selectable option
  const acPartial = getQuickCaptureAutocomplete("写周报 #工", 6, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acPartial);
  assert.deepEqual(
    acPartial.items.map((i) => i.token),
    ["#工作", "#前端"],
  );
  assert.equal(acPartial.createTagCandidate?.name, "工");
  assert.equal(getQuickAutocompleteOptionCount(acPartial), 3);
  assert.equal(getQuickAutocompleteOptionAt(acPartial, 0)?.token, "#工作");
  assert.equal(getQuickAutocompleteOptionAt(acPartial, 1)?.token, "#前端");
  assert.equal(getQuickAutocompleteOptionAt(acPartial, 2)?.category, "create-tag");
  assert.equal(getQuickAutocompleteOptionAt(acPartial, 2)?.createTag?.name, "工");
  assert.equal(getQuickAutocompleteOptionCount(acMissing), 1);
  assert.equal(getQuickAutocompleteOptionAt(acMissing, 0)?.category, "create-tag");

  // Priority prefix keeps createTagCandidate null so #p is not noisy
  const acPrio = getQuickCaptureAutocomplete("写周报 #p", 6, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acPrio);
  assert.equal(acPrio.createTagCandidate, null);

  // Note mode never proposes create-tag
  assert.equal(getQuickCaptureAutocomplete("随手记 #新分组", 8, "note", hierarchicalTags, NOTE_GROUPS), null);

  // Token replacement normalizes CJK-tight, full-width, and parent/child tokens cleanly
  const rep1 = replacePendingQuickTagToken("整理资料＃副业", tightMissing.pendingNewTag, { name: "副业" });
  assert.equal(rep1.value, "整理资料 #副业 ");
  assert.equal(rep1.nextCaret, rep1.value.length);

  const rep2 = replacePendingQuickTagToken("重构接口 #工作/后端 明天", subMissing.pendingNewTag, { name: "后端" });
  assert.equal(rep2.value, "重构接口 #后端 明天");
  assert.equal(rep2.nextCaret, "重构接口 #后端 ".length);

  const draft = "重构接口 #工作/后端 补充说明";
  const rep3 = replacePendingQuickTagToken(draft, subMissing.pendingNewTag, { name: "后端" }, draft.length);
  assert.equal(rep3.value, "重构接口 #后端 补充说明");
  assert.equal(rep3.nextCaret, rep3.value.length);
});

test("quickCapture supports #parent#child hierarchical tag matching, creation, and autocomplete", () => {
  const hierarchicalTags = [
    ...TAGS,
    { id: "sub-fe", name: "前端", color: "blue", parentId: "work" },
  ];

  // Existing parent + existing child via #parent#child (half-width and full-width)
  const matched = parseQuickCapture("写组件 #工作#前端", hierarchicalTags, 0, 15, OPTS);
  assert.equal(matched.tagId, "sub-fe");
  assert.equal(matched.title, "写组件");
  assert.equal(matched.pendingNewTag, null);

  const matchedFullWidth = parseQuickCapture("写组件＃工作＃前端", hierarchicalTags, 0, 15, OPTS);
  assert.equal(matchedFullWidth.tagId, "sub-fe");
  assert.equal(matchedFullWidth.title, "写组件");

  // Existing parent + new child via #parent#child inherits parentId and color
  const subNew = parseQuickCapture("重构接口 #工作#后端", hierarchicalTags, 0, 15, OPTS);
  assert.equal(subNew.tagId, "");
  assert.ok(subNew.pendingNewTag);
  assert.equal(subNew.pendingNewTag.rawToken, "#工作#后端");
  assert.equal(subNew.pendingNewTag.name, "后端");
  assert.equal(subNew.pendingNewTag.parentId, "work");
  assert.equal(subNew.pendingNewTag.parentName, "工作");
  assert.equal(subNew.pendingNewTag.inheritedColor, "blue");
  assert.equal(subNew.titleWithoutPendingTag, "重构接口");

  // Both parent and child new via #parent#child
  const pairNew = parseQuickCapture("整理方案 #一级标签#二级标签", hierarchicalTags, 0, 15, OPTS);
  assert.equal(pairNew.tagId, "");
  assert.ok(pairNew.pendingNewTag);
  assert.equal(pairNew.pendingNewTag.rawToken, "#一级标签#二级标签");
  assert.equal(pairNew.pendingNewTag.parentId, "");
  assert.equal(pairNew.pendingNewTag.parentName, "一级标签");
  assert.equal(pairNew.pendingNewTag.name, "二级标签");
  assert.equal(pairNew.pendingNewTag.inheritedColor, null);
  assert.equal(pairNew.titleWithoutPendingTag, "整理方案");

  // Compound token must not falsely steal an existing unrelated tag as standalone
  const dupChild = parseQuickCapture("任务 #工作#学习", hierarchicalTags, 0, 15, OPTS);
  assert.equal(dupChild.tagId, "");
  assert.equal(dupChild.pendingNewTag, null);
  const wrongParent = parseQuickCapture("任务 #其他父#前端", hierarchicalTags, 0, 15, OPTS);
  assert.equal(wrongParent.tagId, "");
  assert.equal(wrongParent.pendingNewTag, null);

  // Reject 3rd-level, 3-hash, duplicate, empty, or builtin directive combinations
  assert.equal(extractPendingNewTagFromText("任务 #前端#子子项", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #甲#乙#丙", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #A#B#C", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #工作/前端#三级", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #开发#开发", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #工作#", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #P1#子项", hierarchicalTags), null);
  assert.equal(extractPendingNewTagFromText("任务 #工作#P1", hierarchicalTags), null);

  // Autocomplete for #parent#child
  const acPair = getQuickCaptureAutocomplete("整理 #新项目#子项", 10, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acPair);
  assert.equal(acPair.triggerStart, 3);
  assert.equal(acPair.items.length, 1);
  assert.equal(acPair.items[0].category, "create-tag");
  assert.equal(acPair.items[0].label, "同时新建两级标签「新项目 / 子项」");

  const acSubNew = getQuickCaptureAutocomplete("联调 #工作#后端", 9, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acSubNew);
  assert.equal(acSubNew.triggerStart, 3);
  assert.equal(acSubNew.items[0].category, "create-tag");
  assert.equal(acSubNew.items[0].createTag?.parentId, "work");
  assert.equal(acSubNew.items[0].createTag?.name, "后端");

  const acPartialChild = getQuickCaptureAutocomplete("联调 #工作#前", 8, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acPartialChild);
  assert.equal(acPartialChild.triggerStart, 3);
  assert.deepEqual(acPartialChild.items.map((i) => i.token), ["#前端"]);
  assert.equal(acPartialChild.createTagCandidate?.parentId, "work");
  assert.equal(acPartialChild.createTagCandidate?.name, "前");

  // Exact match on #parent#child closes autocomplete cleanly
  assert.equal(getQuickCaptureAutocomplete("联调 #工作#前端", 9, "task", hierarchicalTags, NOTE_GROUPS), null);

  // Typing #existingParent# with subtags suggests its children; #newParent# waits quietly
  const acParentChildren = getQuickCaptureAutocomplete("联调 #工作#", 7, "task", hierarchicalTags, NOTE_GROUPS);
  assert.ok(acParentChildren);
  assert.deepEqual(acParentChildren.items.map((i) => i.token), ["#前端"]);
  assert.equal(getQuickCaptureAutocomplete("联调 #新项目#", 8, "task", hierarchicalTags, NOTE_GROUPS), null);

  // 3-level CJK / mixed tokens do not trigger autocomplete
  assert.equal(getQuickCaptureAutocomplete("任务 #甲#乙#丙", 10, "task", hierarchicalTags, NOTE_GROUPS), null);
  assert.equal(getQuickCaptureAutocomplete("任务 #工作/前端#三级", 12, "task", hierarchicalTags, NOTE_GROUPS), null);

  // Token replacement replaces the entire #parent#child span
  const rep = replacePendingQuickTagToken("整理方案 #一级标签#二级标签 备注", pairNew.pendingNewTag, { name: "二级标签" });
  assert.equal(rep.value, "整理方案 #二级标签 备注");
});

test("parseTimelineQuickSyntax only parses tags and priority, ignoring date/time/duration/flex", () => {
  const hierarchicalTags = [
    ...TAGS,
    { id: "sub-fe", name: "前端", color: "blue", parentId: "work" },
  ];

  // Date, time, duration, and flex words remain in title while tag and priority are parsed
  const res = parseTimelineQuickSyntax("明天 下午3点 需求评审 半小时 高优 #工作#前端", hierarchicalTags);
  assert.equal(res.title, "明天 下午3点 需求评审 半小时");
  assert.equal(res.hasTitle, true);
  assert.equal(res.tagId, "sub-fe");
  assert.equal(res.hasExplicitPriority, true);
  assert.equal(res.priority, "P1");
  assert.equal(res.pendingNewTag, null);

  // P2 and P3/低优 clear priority explicitly
  const p2 = parseTimelineQuickSyntax("全天 对接 中优 #学习", hierarchicalTags);
  assert.equal(p2.title, "全天 对接");
  assert.equal(p2.hasExplicitPriority, true);
  assert.equal(p2.priority, "P2");
  assert.equal(p2.tagId, "study");

  const p3 = parseTimelineQuickSyntax("整理文档 低优", hierarchicalTags);
  assert.equal(p3.title, "整理文档");
  assert.equal(p3.hasExplicitPriority, true);
  assert.equal(p3.priority, "");

  // Pending new 2-level tag via #parent#child
  const pending = parseTimelineQuickSyntax("联调接口 #研发#网关 紧急", hierarchicalTags);
  assert.equal(pending.hasExplicitPriority, true);
  assert.equal(pending.priority, "P1");
  assert.ok(pending.pendingNewTag);
  assert.equal(pending.pendingNewTag.parentName, "研发");
  assert.equal(pending.pendingNewTag.name, "网关");
  assert.equal(pending.titleWithoutPendingTag, "联调接口");
  assert.equal(pending.hasTitleWithoutPendingTag, true);

  // Autocomplete with onlyTagAndPriority omits #全天 while keeping #P1/#P2 and tags
  const ac = getQuickCaptureAutocomplete("开会 #", 4, "task", hierarchicalTags, NOTE_GROUPS, {
    onlyTagAndPriority: true,
  });
  assert.ok(ac);
  assert.equal(ac.items.some((i) => i.category === "mode"), false);
  assert.equal(ac.items.some((i) => i.token === "#P1"), true);
  assert.equal(ac.items.some((i) => i.token === "#工作"), true);

  // Stripping helpers cleanly remove individual directive types for manual overrides
  assert.equal(stripQuickTagTokens("周会 高优 #工作#前端", hierarchicalTags), "周会 高优");
  assert.equal(stripQuickTagTokens("周会 #研发#网关 高优", hierarchicalTags), "周会 高优");
  assert.equal(stripQuickPriorityTokens("周会 高优 #工作"), "周会 #工作");
  assert.equal(stripQuickDateTokens("明天 下午3点 周会", OPTS), "下午3点 周会");
  assert.equal(stripQuickTimeTokens("明天 下午3点 周会 半小时"), "明天 周会 半小时");
  assert.equal(stripQuickDurationTokens("明天 下午3点 周会 半小时"), "明天 下午3点 周会");
  assert.equal(stripQuickFlexTokens("明天 全天 周会 #全天"), "明天 周会");

  // inspectNewTagInput handles leading #, # and / hierarchy, and helpful error reasons
  const ok1 = inspectNewTagInput("#新项目#子项", hierarchicalTags);
  assert.equal(ok1.ok, true);
  if (ok1.ok) {
    assert.equal(ok1.spec.parentName, "新项目");
    assert.equal(ok1.spec.name, "子项");
  }
  const err3rd = inspectNewTagInput("前端#三级", hierarchicalTags);
  assert.equal(err3rd.ok, false);
  const errEmptyChild = inspectNewTagInput("工作#", hierarchicalTags);
  assert.equal(errEmptyChild.ok, false);
});
