import assert from "node:assert/strict";
import test from "node:test";
import {
  annotateDayEntryOverlaps,
  formatFloatingWeekBoardTitle,
  formatFloatingWeekCompactTitle,
} from "./floatingWeek.ts";
import { buildWeekDatesPure as buildWeekDates } from "./weekAllDayLayout.ts";

test("annotateDayEntryOverlaps ignores back-to-back, flex, and completed entries", () => {
  const map = annotateDayEntryOverlaps([
    { id: "a", mode: "timeline", startMin: 540, duration: 60, done: false },
    { id: "b", mode: "timeline", startMin: 600, duration: 60, done: false },
    { id: "c", mode: "timeline", startMin: 600, duration: 30, done: true },
    { id: "d", mode: "flex", startMin: null, duration: 0, done: false },
  ]);
  assert.equal(map.size, 0);
});

test("annotateDayEntryOverlaps groups 2-way and 3-way chained overlaps with start/middle/end rail positions", () => {
  const map = annotateDayEntryOverlaps([
    { id: "solo", mode: "timeline", startMin: 510, duration: 30, done: false },
    { id: "g1-a", mode: "timeline", startMin: 630, duration: 90, done: false }, // 10:30-12:00
    { id: "g1-b", mode: "timeline", startMin: 630, duration: 60, done: false }, // 10:30-11:30
    { id: "g1-c", mode: "timeline", startMin: 660, duration: 45, done: false }, // 11:00-11:45
    { id: "g2-a", mode: "timeline", startMin: 840, duration: 60, done: false }, // 14:00-15:00
    { id: "g2-b", mode: "timeline", startMin: 870, duration: 60, done: false }, // 14:30-15:30
    { id: "done-overlap", mode: "timeline", startMin: 870, duration: 30, done: true },
  ]);

  assert.equal(map.has("solo"), false);
  assert.equal(map.has("done-overlap"), false);

  assert.deepEqual(map.get("g1-a"), {
    groupIndex: 0,
    groupSize: 3,
    position: "start",
    rangeStart: 630,
    rangeEnd: 720,
    tooltip: "时段并发 · 共 3 项重叠（10:30–12:00）",
  });
  assert.equal(map.get("g1-b")?.position, "middle");
  assert.equal(map.get("g1-c")?.position, "end");
  assert.equal(map.get("g1-c")?.groupIndex, 0);

  assert.equal(map.get("g2-a")?.groupIndex, 1);
  assert.equal(map.get("g2-a")?.groupSize, 2);
  assert.equal(map.get("g2-a")?.position, "start");
  assert.equal(map.get("g2-b")?.position, "end");
  assert.equal(map.get("g2-b")?.tooltip, "时段并发 · 共 2 项重叠（14:00–15:30）");
});

test("week header titles stay concise across same-month, cross-month, and cross-year weeks", () => {
  const sameMonth = buildWeekDates("2026-12-24"); // 12/21 - 12/27
  assert.equal(formatFloatingWeekCompactTitle(sameMonth), "12月 · 第52周");
  assert.equal(formatFloatingWeekBoardTitle(sameMonth), "2026年12月 · 第52周（12/21–12/27）");

  const crossMonth = buildWeekDates("2026-11-30"); // 11/30 - 12/6
  assert.equal(formatFloatingWeekCompactTitle(crossMonth), "11/30–12/6");
  assert.equal(formatFloatingWeekBoardTitle(crossMonth), "2026年11–12月 · 第49周（11/30–12/6）");

  const crossYear = buildWeekDates("2026-12-30"); // 12/28 - 2027/1/3
  assert.equal(formatFloatingWeekCompactTitle(crossYear), "12/28–1/3");
  assert.equal(formatFloatingWeekBoardTitle(crossYear), "2026/12/28–2027/1/3 · 第53周");
});
