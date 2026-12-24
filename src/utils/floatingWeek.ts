import { isoWeekNumberPure } from "./weekAllDayLayout.ts";

export interface FloatingTimedLike {
  id: string;
  mode: "timeline" | "flex";
  startMin: number | null;
  duration: number;
  done: boolean;
}

export interface FloatingOverlapInfo {
  groupIndex: number;
  groupSize: number;
  position: "start" | "middle" | "end";
  rangeStart: number;
  rangeEnd: number;
  tooltip: string;
}

function parseIsoParts(dateStr: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateStr.split("-").map(Number);
  return { year: y || 2026, month: m || 1, day: d || 1 };
}

function fmtTimeMin(totalMins: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Annotate active (unfinished) timed entries on the same day that overlap in time
 * under half-open intervals `[startMin, startMin + duration)`.
 *
 * Back-to-back entries (e.g. 10:00-11:00 and 11:00-12:00) do not overlap.
 * Because open timed entries are displayed sorted by `startMin`, every connected
 * overlap cluster forms a contiguous slice with `start` / `middle` / `end` rail
 * positions for a subtle left-side visual connector.
 */
export function annotateDayEntryOverlaps<T extends FloatingTimedLike>(
  entries: readonly T[],
): Map<string, FloatingOverlapInfo> {
  const result = new Map<string, FloatingOverlapInfo>();
  const openTimed = entries.filter(
    (entry): entry is T & { startMin: number } =>
      !entry.done &&
      entry.mode === "timeline" &&
      typeof entry.startMin === "number" &&
      entry.duration > 0,
  );
  if (openTimed.length < 2) return result;

  const orderIndex = new Map<string, number>();
  openTimed.forEach((item, idx) => orderIndex.set(item.id, idx));

  const sorted = [...openTimed].sort(
    (a, b) => a.startMin - b.startMin || (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0),
  );

  const clusters: Array<{ items: Array<T & { startMin: number }>; start: number; end: number }> = [];
  let current: { items: Array<T & { startMin: number }>; start: number; end: number } | null = null;

  for (const item of sorted) {
    const end = item.startMin + Math.max(1, item.duration);
    if (!current || item.startMin >= current.end) {
      current = { items: [item], start: item.startMin, end };
      clusters.push(current);
    } else {
      current.items.push(item);
      current.end = Math.max(current.end, end);
    }
  }

  let groupIndex = 0;
  for (const cluster of clusters) {
    if (cluster.items.length < 2) continue;
    const ordered = [...cluster.items].sort(
      (a, b) => (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0),
    );
    const groupSize = ordered.length;
    const rangeLabel = `${fmtTimeMin(cluster.start)}–${fmtTimeMin(cluster.end)}`;
    const tooltip = `时段并发 · 共 ${groupSize} 项重叠（${rangeLabel}）`;
    ordered.forEach((item, idx) => {
      const position: FloatingOverlapInfo["position"] =
        idx === 0 ? "start" : idx === groupSize - 1 ? "end" : "middle";
      result.set(item.id, {
        groupIndex,
        groupSize,
        position,
        rangeStart: cluster.start,
        rangeEnd: cluster.end,
        tooltip,
      });
    });
    groupIndex += 1;
  }

  return result;
}

/** Compact header title for 364px floating compact week view (e.g. "12月 · 第52周" or "12/28–1/3"). */
export function formatFloatingWeekCompactTitle(weekDates: readonly string[]): string {
  if (weekDates.length === 0) return "";
  const first = weekDates[0];
  const last = weekDates[weekDates.length - 1];
  const s = parseIsoParts(first);
  const e = parseIsoParts(last);
  const weekNum = isoWeekNumberPure(weekDates[3] ?? first);
  if (s.year === e.year && s.month === e.month) {
    return `${s.month}月 · 第${weekNum}周`;
  }
  return `${s.month}/${s.day}–${e.month}/${e.day}`;
}

/** Wide header title for floating Desktop Week Board (e.g. "2026年12月 · 第52周（12/21–12/27）"). */
export function formatFloatingWeekBoardTitle(weekDates: readonly string[]): string {
  if (weekDates.length === 0) return "";
  const first = weekDates[0];
  const last = weekDates[weekDates.length - 1];
  const s = parseIsoParts(first);
  const e = parseIsoParts(last);
  const weekNum = isoWeekNumberPure(weekDates[3] ?? first);
  if (s.year !== e.year) {
    return `${s.year}/${s.month}/${s.day}–${e.year}/${e.month}/${e.day} · 第${weekNum}周`;
  }
  if (s.month !== e.month) {
    return `${s.year}年${s.month}–${e.month}月 · 第${weekNum}周（${s.month}/${s.day}–${e.month}/${e.day}）`;
  }
  return `${s.year}年${s.month}月 · 第${weekNum}周（${s.month}/${s.day}–${e.month}/${e.day}）`;
}
