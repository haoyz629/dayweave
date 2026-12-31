import test from "node:test";
import assert from "node:assert/strict";
import {
  computeNextOccurrenceLabel,
  describeFrequency,
  normalizeRecurringInterval,
  ruleOccursOn,
} from "./recurring.ts";

function baseRule(overrides = {}) {
  return {
    active: true,
    startsOn: "2026-12-01",
    endsOn: null,
    frequency: "daily",
    interval: 1,
    weekdays: [],
    monthDay: null,
    mode: "timeline",
    startMin: 9 * 60 + 30,
    ...overrides,
  };
}

test("normalizeRecurringInterval clamps to 1..99 and forces 1 for weekdays", () => {
  assert.equal(normalizeRecurringInterval("daily", 0), 1);
  assert.equal(normalizeRecurringInterval("daily", -5), 1);
  assert.equal(normalizeRecurringInterval("daily", 3), 3);
  assert.equal(normalizeRecurringInterval("monthly", 120), 99);
  assert.equal(normalizeRecurringInterval("weekdays", 4), 1);
  assert.equal(normalizeRecurringInterval("yearly", undefined), 1);
});

test("ruleOccursOn supports custom intervals for daily, biweekly, quarterly, and yearly", () => {
  const daily3 = baseRule({ frequency: "daily", interval: 3, startsOn: "2026-12-01" });
  assert.equal(ruleOccursOn(daily3, "2026-12-01"), true);
  assert.equal(ruleOccursOn(daily3, "2026-12-02"), false);
  assert.equal(ruleOccursOn(daily3, "2026-12-04"), true);

  // Starts Wed 2026-12-02, biweekly Mon & Fri -> week 0 Fri 12-04, week 1 skipped, week 2 Mon 12-14 & Fri 12-18
  const biweekly = baseRule({ frequency: "weekly", interval: 2, weekdays: [1, 5], startsOn: "2026-12-02" });
  assert.equal(ruleOccursOn(biweekly, "2026-12-04"), true);
  assert.equal(ruleOccursOn(biweekly, "2026-12-07"), false);
  assert.equal(ruleOccursOn(biweekly, "2026-12-11"), false);
  assert.equal(ruleOccursOn(biweekly, "2026-12-14"), true);
  assert.equal(ruleOccursOn(biweekly, "2026-12-18"), true);

  // Quarterly on 31st -> Mar 31, Jun 30, Sep 30, Dec 31
  const quarterly = baseRule({ frequency: "monthly", interval: 3, monthDay: 31, startsOn: "2026-03-01" });
  assert.equal(ruleOccursOn(quarterly, "2026-03-31"), true);
  assert.equal(ruleOccursOn(quarterly, "2026-04-30"), false);
  assert.equal(ruleOccursOn(quarterly, "2026-06-30"), true);
  assert.equal(ruleOccursOn(quarterly, "2026-09-30"), true);
  assert.equal(ruleOccursOn(quarterly, "2026-12-31"), true);

  // Yearly on Feb 29 -> clamps to Feb 28 in non-leap year, Feb 29 in leap year
  const leapYear = baseRule({ frequency: "yearly", interval: 1, startsOn: "2024-02-29" });
  assert.equal(ruleOccursOn(leapYear, "2025-02-28"), true);
  assert.equal(ruleOccursOn(leapYear, "2028-02-28"), false);
  assert.equal(ruleOccursOn(leapYear, "2028-02-29"), true);

  // Every 2 years
  const biennial = baseRule({ frequency: "yearly", interval: 2, startsOn: "2026-06-15" });
  assert.equal(ruleOccursOn(biennial, "2026-06-15"), true);
  assert.equal(ruleOccursOn(biennial, "2027-06-15"), false);
  assert.equal(ruleOccursOn(biennial, "2028-06-15"), true);
});

test("describeFrequency formats Chinese labels for standard and custom intervals", () => {
  assert.equal(describeFrequency(baseRule({ frequency: "daily", interval: 1 })), "每天");
  assert.equal(describeFrequency(baseRule({ frequency: "daily", interval: 3 })), "每 3 天");
  assert.equal(describeFrequency(baseRule({ frequency: "weekdays", interval: 2 })), "每个法定工作日");
  assert.equal(describeFrequency(baseRule({ frequency: "weekly", interval: 1, weekdays: [1, 3, 5] })), "每周一、三、五");
  assert.equal(describeFrequency(baseRule({ frequency: "weekly", interval: 2, weekdays: [5] })), "每两周五");
  assert.equal(describeFrequency(baseRule({ frequency: "weekly", interval: 4, weekdays: [1] })), "每 4 周一");
  assert.equal(describeFrequency(baseRule({ frequency: "monthly", interval: 1, monthDay: 15 })), "每月 15 日");
  assert.equal(describeFrequency(baseRule({ frequency: "monthly", interval: 3, monthDay: 1 })), "每季度 1 日");
  assert.equal(describeFrequency(baseRule({ frequency: "monthly", interval: 6, monthDay: 10 })), "每 6 个月 10 日");
  assert.equal(describeFrequency(baseRule({ frequency: "yearly", interval: 1, startsOn: "2026-03-15" })), "每年 3月15日");
  assert.equal(describeFrequency(baseRule({ frequency: "yearly", interval: 2, startsOn: "2026-03-15" })), "每 2 年 3月15日");
});

test("computeNextOccurrenceLabel resolves distant quarterly and yearly next dates", () => {
  const quarterly = baseRule({
    frequency: "monthly",
    interval: 3,
    monthDay: 15,
    mode: "flex",
    startMin: null,
    startsOn: "2026-01-15",
  });
  assert.equal(computeNextOccurrenceLabel(quarterly, "2026-02-01"), "4月15日");

  const yearly = baseRule({
    frequency: "yearly",
    interval: 1,
    mode: "timeline",
    startMin: 10 * 60,
    startsOn: "2026-03-15",
  });
  assert.equal(computeNextOccurrenceLabel(yearly, "2026-04-01"), "2027年3月15日 10:00");

  const biennial = baseRule({
    frequency: "yearly",
    interval: 2,
    mode: "flex",
    startMin: null,
    startsOn: "2026-06-01",
  });
  assert.equal(computeNextOccurrenceLabel(biennial, "2026-07-01"), "2028年6月1日");
});

test("weekly_last_workday handles holidays, makeup workdays, full-holiday weeks, and multi-week intervals", () => {
  // Real 2026 China statutory holiday/makeup schedule subset matching data/holidays/2026.json
  const restDays = new Set([
    "2026-01-01", "2026-01-02", "2026-01-03",
    "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23",
    "2026-06-19", "2026-06-20", "2026-06-21",
    "2026-09-25", "2026-09-26", "2026-09-27",
    "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07",
  ]);
  const makeupDays = new Set([
    "2026-01-04",
    "2026-02-14",
    "2026-02-28",
    "2026-09-20",
    "2026-10-10",
  ]);
  const isWorkday2026 = (d) => {
    if (restDays.has(d)) return false;
    if (makeupDays.has(d)) return true;
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    return dow >= 1 && dow <= 5;
  };

  const weekly = baseRule({
    frequency: "weekly_last_workday",
    interval: 1,
    startsOn: "2026-01-01",
    mode: "flex",
    startMin: null,
  });

  // 1. Normal week (2026-03-09 Mon .. 2026-03-15 Sun) -> Friday 03-13
  assert.equal(ruleOccursOn(weekly, "2026-03-12", isWorkday2026), false);
  assert.equal(ruleOccursOn(weekly, "2026-03-13", isWorkday2026), true);
  assert.equal(ruleOccursOn(weekly, "2026-03-14", isWorkday2026), false);

  // 2. Friday holiday (Dragon Boat: 06-19..06-21 rest) -> Thursday 06-18
  assert.equal(ruleOccursOn(weekly, "2026-06-18", isWorkday2026), true);
  assert.equal(ruleOccursOn(weekly, "2026-06-19", isWorkday2026), false);

  // 3. Thu-Fri holiday (National Day: 10-01..10-04 rest) -> Wednesday 09-30
  assert.equal(ruleOccursOn(weekly, "2026-09-29", isWorkday2026), false);
  assert.equal(ruleOccursOn(weekly, "2026-09-30", isWorkday2026), true);
  assert.equal(ruleOccursOn(weekly, "2026-10-01", isWorkday2026), false);

  // 4. Saturday makeup workday (02-14 Sat, 02-15 Sun holiday) -> Saturday 02-14, NOT Friday 02-13
  assert.equal(ruleOccursOn(weekly, "2026-02-13", isWorkday2026), false);
  assert.equal(ruleOccursOn(weekly, "2026-02-14", isWorkday2026), true);

  // 5. Entire week is holiday (Spring Festival 02-16 Mon .. 02-22 Sun) -> skipped completely
  for (let day = 16; day <= 22; day++) {
    assert.equal(ruleOccursOn(weekly, `2026-02-${day}`, isWorkday2026), false);
  }
  // Post-holiday week (02-23 Mon rest, 02-28 Sat makeup) -> Saturday 02-28
  assert.equal(ruleOccursOn(weekly, "2026-02-27", isWorkday2026), false);
  assert.equal(ruleOccursOn(weekly, "2026-02-28", isWorkday2026), true);

  // 6. Sunday makeup workday (09-20 Sun makeup; 09-19 Sat rest) -> Sunday 09-20, NOT Friday 09-18
  assert.equal(ruleOccursOn(weekly, "2026-09-18", isWorkday2026), false);
  assert.equal(ruleOccursOn(weekly, "2026-09-20", isWorkday2026), true);

  // 7. Cross-year week with Sunday makeup (2025-12-29..2026-01-04) -> Sunday 2026-01-04
  assert.equal(ruleOccursOn(weekly, "2026-01-04", isWorkday2026), true);

  // 8. Mid-week endsOn does not turn Wednesday into last workday of the week
  const endedMidWeek = baseRule({
    frequency: "weekly_last_workday",
    interval: 1,
    startsOn: "2026-03-09",
    endsOn: "2026-03-11",
  });
  assert.equal(ruleOccursOn(endedMidWeek, "2026-03-11", isWorkday2026), false);
  assert.equal(ruleOccursOn(endedMidWeek, "2026-03-13", isWorkday2026), false);

  // 9. Biweekly interval (starts week of 2026-06-08 Mon -> occurs 06-12, skips Dragon Boat week 06-18, occurs 06-26)
  const biweekly = baseRule({
    frequency: "weekly_last_workday",
    interval: 2,
    startsOn: "2026-06-08",
  });
  assert.equal(ruleOccursOn(biweekly, "2026-06-12", isWorkday2026), true);
  assert.equal(ruleOccursOn(biweekly, "2026-06-18", isWorkday2026), false);
  assert.equal(ruleOccursOn(biweekly, "2026-06-26", isWorkday2026), true);

  // 10. Labels and next occurrence lookahead across a full-week holiday
  assert.equal(describeFrequency(weekly), "每周最后一个法定工作日");
  assert.equal(describeFrequency(biweekly), "每两周最后一个法定工作日");
  assert.equal(describeFrequency(baseRule({ frequency: "weekly_last_workday", interval: 4 })), "每 4 周最后一个法定工作日");
  assert.equal(normalizeRecurringInterval("weekly_last_workday", 2), 2);
  assert.equal(computeNextOccurrenceLabel(weekly, "2026-02-16", isWorkday2026), "2月28日");
  assert.equal(computeNextOccurrenceLabel(weekly, "2026-06-15", isWorkday2026), "6月18日");
});
