import assert from "node:assert/strict";
import test from "node:test";
import {
  applyQuickAutocomplete,
  getActiveQuickDirectives,
  getQuickCaptureAutocomplete,
  parseQuickCapture,
  parseQuickNoteCapture,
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

test("parseQuickNoteCapture preserves dates/times/priorities and extracts only #group", () => {
  const n1 = parseQuickNoteCapture("明天 下午3点 客户反馈的高优需求 #工作笔记", NOTE_GROUPS);
  assert.equal(n1.groupId, "ng-1");
  assert.equal(n1.groupName, "工作笔记");
  assert.equal(n1.content, "明天 下午3点 客户反馈的高优需求");
  assert.equal(n1.displayTitle, "明天 下午3点 客户反馈的高优需求");

  const n2 = parseQuickNoteCapture("＃灵感收集 做一个极简分组笔记", NOTE_GROUPS);
  assert.equal(n2.groupId, "ng-2");
  assert.equal(n2.content, "做一个极简分组笔记");

  const n3 = parseQuickNoteCapture("没有分组的随手记", NOTE_GROUPS);
  assert.equal(n3.groupId, "");
  assert.equal(n3.groupName, "");
  assert.equal(n3.content, "没有分组的随手记");
});

test("note group parsing preserves Markdown paragraphs, hard breaks and indentation", () => {
  const body = "评审  \n安排\n\n- 要点\n  - 具体内容";
  assert.equal(parseQuickNoteCapture(body + " #工作笔记", NOTE_GROUPS).content, body);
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
