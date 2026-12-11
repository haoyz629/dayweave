import type { Priority, ScheduleMode, Tag } from "../types/dayweave";

export type RelativeDateToken = "今天" | "明天" | "后天";

export interface QuickCaptureOptions {
  /** Beijing today (YYYY-MM-DD), used to resolve relative prefixes like 明天/后天. */
  todayDate?: string;
  /** Fallback date (YYYY-MM-DD) when no explicit relative date prefix is entered. */
  defaultDate?: string;
}

export interface ParsedQuickCapture {
  title: string;
  hasTitle: boolean;
  mode: ScheduleMode;
  startMin: number;
  duration: number;
  priority: Priority;
  tagId: string;
  datePrefix: RelativeDateToken | null;
  targetDate: string | null;
  hasExplicitTime: boolean;
}

const RELATIVE_DATE_OFFSETS: Record<RelativeDateToken, number> = {
  今天: 0,
  明天: 1,
  后天: 2,
};

export type QuickDirectiveKind = "time" | "duration" | "priority" | "flex" | "tag";

const LEADING_DATE_RE = /^(今天|明天|后天)(?=\s|$)/;
const TIME_TOKEN_RE = /(?:^|\s)([01]?\d|2[0-3])[:：]([0-5]\d)(?=\s|$)/;
const TIME_TOKEN_GLOBAL_RE = /(?:^|\s)(?:[01]?\d|2[0-3])[:：][0-5]\d(?=\s|$)/g;
const DURATION_H_RE = /(?:^|\s)(\d+(?:\.\d+)?)\s*h(?=\s|$)/i;
const DURATION_M_RE = /(?:^|\s)(\d+)\s*m(?=\s|$)/i;
const DURATION_GLOBAL_RE = /(?:^|\s)(?:\d+(?:\.\d+)?\s*h|\d+\s*m)(?=\s|$)/gi;
const PRIORITY_GLOBAL_RE = /(?:^|\s)#P[123](?=\s|$)/gi;
const FLEX_TOKEN_RE = /(?:^|\s)#(?:全天|不限时)(?=\s|$)/;
const FLEX_GLOBAL_RE = /(?:^|\s)#(?:全天|不限时)(?=\s|$)/g;

function normalizeWhitespace(text: string): string {
  return text.replace(/\s{2,}/g, " ").trim();
}

function stripTrailingTrigger(rawText: string, stripHash: boolean): string {
  const trimmedEnd = rawText.trimEnd();
  if (trimmedEnd.endsWith("/")) return trimmedEnd.slice(0, -1).trimEnd();
  if (stripHash && /(?:^|\s)#$/.test(trimmedEnd)) return trimmedEnd.slice(0, -1).trimEnd();
  return trimmedEnd;
}

function shiftYmd(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function replaceQuickDatePrefix(rawText: string, token: RelativeDateToken): string {
  const cleaned = rawText.endsWith("/") ? rawText.slice(0, -1).trimEnd() : rawText.trimStart();
  const rest = cleaned.replace(/^(今天|明天|后天)(?=\s|$)\s*/, "");
  return rest ? `${token} ${rest}` : `${token} `;
}

export function toggleQuickDatePrefix(rawText: string, token: RelativeDateToken): string {
  const cleaned = stripTrailingTrigger(rawText, false).trimStart();
  const current = LEADING_DATE_RE.exec(cleaned)?.[1] as RelativeDateToken | undefined;
  if (current === token) {
    return cleaned.slice(token.length).trimStart();
  }
  return replaceQuickDatePrefix(cleaned, token);
}

export function getActiveQuickDirectives(
  rawText: string,
  tags: Tag[],
): {
  datePrefix: RelativeDateToken | null;
  timeToken: string | null;
  durationToken: string | null;
  isP1: boolean;
  isFlex: boolean;
  tagId: string;
} {
  const raw = rawText.trim();
  const datePrefix = (LEADING_DATE_RE.exec(raw)?.[1] as RelativeDateToken | undefined) ?? null;
  const withoutDate = datePrefix ? raw.slice(datePrefix.length).trimStart() : raw;
  const timeMatch = TIME_TOKEN_RE.exec(withoutDate);
  const timeToken = timeMatch ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}` : null;
  const durH = withoutDate.match(DURATION_H_RE);
  const durM = withoutDate.match(DURATION_M_RE);
  const durationToken = durH ? `${durH[1]}h`.toLowerCase() : durM ? `${durM[1]}m`.toLowerCase() : null;
  const isP1 = /(?:^|\s)#P1(?=\s|$)/i.test(withoutDate);
  const isFlex = FLEX_TOKEN_RE.test(withoutDate);
  const { tagId } = extractTagFromText(withoutDate, tags);
  return { datePrefix, timeToken, durationToken, isP1, isFlex, tagId };
}

export function toggleQuickDirective(
  rawText: string,
  kind: QuickDirectiveKind,
  token: string,
  tags: Tag[],
): string {
  const cleanToken = token.trim();
  const base = stripTrailingTrigger(rawText, kind === "priority" || kind === "flex" || kind === "tag").trim();

  if (kind === "time") {
    const timeMatch = TIME_TOKEN_RE.exec(base);
    const current = timeMatch ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}` : null;
    const stripped = normalizeWhitespace(base.replace(TIME_TOKEN_GLOBAL_RE, " "));
    if (current === cleanToken) return stripped;
    const withoutFlex = normalizeWhitespace(stripped.replace(FLEX_GLOBAL_RE, " "));
    return withoutFlex ? `${withoutFlex} ${cleanToken} ` : `${cleanToken} `;
  }

  if (kind === "duration") {
    const durH = base.match(DURATION_H_RE);
    const durM = base.match(DURATION_M_RE);
    const current = durH ? `${durH[1]}h`.toLowerCase() : durM ? `${durM[1]}m`.toLowerCase() : null;
    const stripped = normalizeWhitespace(base.replace(DURATION_GLOBAL_RE, " "));
    if (current === cleanToken.toLowerCase()) return stripped;
    const withoutFlex = normalizeWhitespace(stripped.replace(FLEX_GLOBAL_RE, " "));
    return withoutFlex ? `${withoutFlex} ${cleanToken} ` : `${cleanToken} `;
  }

  if (kind === "priority") {
    const isSame = new RegExp(`(?:^|\\s)${cleanToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`, "i").test(base);
    const stripped = normalizeWhitespace(base.replace(PRIORITY_GLOBAL_RE, " "));
    if (isSame) return stripped;
    return stripped ? `${stripped} ${cleanToken} ` : `${cleanToken} `;
  }

  if (kind === "flex") {
    const isSame = FLEX_TOKEN_RE.test(base);
    const stripped = normalizeWhitespace(base.replace(FLEX_GLOBAL_RE, " "));
    if (isSame) return stripped;
    const withoutTimeAndDur = normalizeWhitespace(
      stripped.replace(TIME_TOKEN_GLOBAL_RE, " ").replace(DURATION_GLOBAL_RE, " "),
    );
    return withoutTimeAndDur ? `${withoutTimeAndDur} ${cleanToken} ` : `${cleanToken} `;
  }

  // tag: mutually exclusive single tag
  const existing = extractTagFromText(base, tags);
  const existingTag = existing.tagId ? tags.find((tg) => tg.id === existing.tagId) : null;
  const stripped = existing.cleaned;
  if (existingTag && `#${existingTag.name}` === cleanToken) {
    return stripped;
  }
  return stripped ? `${stripped} ${cleanToken} ` : `${cleanToken} `;
}

export function extractTagFromText(text: string, tags: Tag[]): { tagId: string; cleaned: string } {
  // Quick-entry tokens are whitespace-delimited, just like times and durations.
  let match: { index: number; token: string; id: string } | undefined;
  for (const tag of tags) {
    const token = `#${tag.name}`;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const found = new RegExp(`(^|\\s)${escaped}(?=\\s|$)`).exec(text);
    if (!found) continue;
    const index = found.index + found[1].length;
    if (!match || index < match.index || (index === match.index && token.length > match.token.length)) {
      match = { index, token, id: tag.id };
    }
  }
  if (!match) return { tagId: "", cleaned: text };
  const { index, token, id } = match;
  return { tagId: id, cleaned: `${text.slice(0, index)}${text.slice(index + token.length)}`.replace(/\s{2,}/g, " ").trim() };
}

export function parseQuickCapture(
  rawInput: string,
  tags: Tag[],
  defaultDuration = 0,
  snapStep = 15,
  options?: QuickCaptureOptions,
): ParsedQuickCapture {
  const raw = rawInput.trim();
  const dateMatch = LEADING_DATE_RE.exec(raw);
  const datePrefix = (dateMatch?.[1] as RelativeDateToken | undefined) ?? null;
  const withoutDate = datePrefix ? raw.slice(datePrefix.length).trimStart() : raw;

  const timeMatch = TIME_TOKEN_RE.exec(withoutDate);
  const durH = withoutDate.match(/(?:^|\s)(\d+(?:\.\d+)?)\s*h(?=\s|$)/i);
  const durM = withoutDate.match(/(?:^|\s)(\d+)\s*m(?=\s|$)/i);
  const isP1 = /#P1(?=\s|$)/i.test(withoutDate);
  const isP2 = !isP1 && /#P2(?=\s|$)/i.test(withoutDate);
  const isFlex = /#(?:全天|不限时)(?=\s|$)/.test(withoutDate);
  const { tagId, cleaned } = extractTagFromText(withoutDate, tags);

  const isAllDayDefault = defaultDuration === 0;
  let duration = defaultDuration > 0 ? defaultDuration : 60;
  if (durH) {
    duration = Math.max(15, Math.min(24 * 60, Math.round((parseFloat(durH[1]) * 60) / snapStep) * snapStep));
  } else if (durM) {
    duration = Math.max(15, Math.min(24 * 60, Math.round(parseInt(durM[1], 10) / snapStep) * snapStep));
  }

  const strippedTitle = cleaned
    .replace(TIME_TOKEN_GLOBAL_RE, " ")
    .replace(/(?:^|\s)\d+(?:\.\d+)?\s*h(?=\s|$)/gi, " ")
    .replace(/(?:^|\s)\d+\s*m(?=\s|$)/gi, " ")
    .replace(/#P[123](?=\s|$)/gi, " ")
    .replace(/#(?:全天|不限时)(?=\s|$)/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  const hasTitle = strippedTitle.length > 0;
  const title = hasTitle ? strippedTitle : "新建事项";

  let mode: ScheduleMode = "pool";
  let startMin = 17 * 60;
  if (timeMatch) {
    mode = "timeline";
    const h = parseInt(timeMatch[1], 10);
    const m = parseInt(timeMatch[2], 10);
    startMin = Math.min(24 * 60 - 15, h * 60 + Math.round(m / snapStep) * snapStep);
  } else if (datePrefix || isFlex || (isAllDayDefault && !durH && !durM)) {
    mode = "flex";
  }

  const targetDate = datePrefix
    ? (options?.todayDate ? shiftYmd(options.todayDate, RELATIVE_DATE_OFFSETS[datePrefix]) : null)
    : (options?.defaultDate ?? options?.todayDate ?? null);

  return {
    title,
    hasTitle,
    mode,
    startMin,
    duration,
    priority: isP1 ? "P1" : isP2 ? "P2" : "",
    tagId,
    datePrefix,
    targetDate,
    hasExplicitTime: Boolean(timeMatch),
  };
}
