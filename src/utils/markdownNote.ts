import { extractDetailsBlock } from "./markdownDetails.ts";

export type MarkdownInlineToken =
  | { type: "text"; text: string }
  | { type: "strong"; text: string }
  | { type: "em"; text: string }
  | { type: "strong_em"; text: string }
  | { type: "strike"; text: string }
  | { type: "highlight"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; label: string; url: string }
  | { type: "br" };

export interface MarkdownChecklistItem {
  lineIndex: number;
  done: boolean;
  depth: number;
  tokens: MarkdownInlineToken[];
}

export interface MarkdownListItem {
  depth: number;
  num?: number;
  tokens: MarkdownInlineToken[];
}

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; tokens: MarkdownInlineToken[] }
  | { type: "paragraph"; tokens: MarkdownInlineToken[]; indent?: number }
  | { type: "blockquote"; blocks: MarkdownBlock[]; tokens: MarkdownInlineToken[]; indent?: number }
  | { type: "ul"; items: MarkdownListItem[] }
  | { type: "ol"; items: MarkdownListItem[] }
  | { type: "checklist"; items: MarkdownChecklistItem[] }
  | { type: "code"; lang: string; code: string }
  | { type: "hr" }
  | {
      type: "table";
      headers: MarkdownInlineToken[][];
      alignments: ("left" | "center" | "right")[];
      rows: MarkdownInlineToken[][][];
    }
  | { type: "details"; open: boolean; summary: MarkdownInlineToken[]; blocks: MarkdownBlock[] };

export type MarkdownSnippetKind =
  | "h1"
  | "h2"
  | "h3"
  | "bold"
  | "italic"
  | "strike"
  | "highlight"
  | "inlineCode"
  | "quote"
  | "ul"
  | "ol"
  | "check"
  | "code"
  | "details"
  | "table"
  | "hr"
  | "link";

export interface MarkdownHeadingItem {
  index: number;
  level: 1 | 2 | 3 | 4;
  text: string;
  lineIndex: number;
}

export interface NoteContentStats {
  chars: number;
  words: number;
  lines: number;
  tasksTotal: number;
  tasksDone: number;
}

const TRAILING_PUNCT_RE = /[.,;:!?，。；：！？）】》」』"']+$/;

function trimUrlTrailing(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = "";
  while (url.length > 0) {
    const match = url.match(TRAILING_PUNCT_RE);
    if (!match) break;
    const ch = match[0].slice(-1);
    if (ch === ")" && (url.match(/\(/g)?.length ?? 0) >= (url.match(/\)/g)?.length ?? 0)) {
      break;
    }
    trailing = ch + trailing;
    url = url.slice(0, -1);
  }
  return { url, trailing };
}

const HTML_NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeProseHtmlEntities(raw: string): string {
  if (!raw || !raw.includes("&")) return raw;
  return raw.replace(/&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/gi, (match, named, dec, hex) => {
    if (named) {
      return HTML_NAMED_ENTITIES[String(named).toLowerCase()] ?? match;
    }
    const codePoint = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
    if (codePoint === 0x00a0) return " ";
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return match;
    }
  });
}

function unescapeAndDecodeInlineText(raw: string): string {
  if (!raw) return "";
  const unescaped = raw.replace(/\\([\\`*_{}[\]()#+\-.!~|>=<])/g, "$1");
  return decodeProseHtmlEntities(unescaped);
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_]/.test(ch));
}

function findDelimitedSpan(
  raw: string,
  start: number,
  delim: string,
  wordBoundary = false,
): { inner: string; nextIndex: number } | null {
  const len = delim.length;
  if (!raw.startsWith(delim, start)) return null;
  if (wordBoundary && start > 0 && isWordChar(raw[start - 1])) return null;
  const contentStart = start + len;
  if (contentStart >= raw.length) return null;
  const firstCh = raw[contentStart];
  if (firstCh === " " || firstCh === "\t" || firstCh === "\n" || firstCh === delim[0]) return null;

  let i = contentStart;
  while (i <= raw.length - len) {
    if (raw[i] === "\\") {
      i += 2;
      continue;
    }
    if (raw[i] === "\n") return null;
    if (raw.startsWith(delim, i)) {
      const prevCh = raw[i - 1];
      const afterIdx = i + len;
      const nextCh = raw[afterIdx];
      const boundaryOk = !wordBoundary || !isWordChar(nextCh);
      const notExtraSame = delim.length === 1 ? nextCh !== delim[0] : true;
      if (prevCh !== " " && prevCh !== "\t" && boundaryOk && notExtraSame && i > contentStart) {
        return { inner: raw.slice(contentStart, i), nextIndex: afterIdx };
      }
    }
    i += 1;
  }
  return null;
}

export function parseInlineMarkdown(raw: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = [];
  if (!raw) return tokens;

  const pushText = (text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === "text") {
      prev.text += text;
    } else {
      tokens.push({ type: "text", text });
    }
  };

  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];

    // CommonMark backslash escape
    if (ch === "\\" && i + 1 < n && /[\\`*_{}[\]()#+\-.!~|>=<]/.test(raw[i + 1])) {
      pushText(raw[i + 1]);
      i += 2;
      continue;
    }

    // Inline code span (supports single or multi-backtick spans)
    if (ch === "`") {
      let tickLen = 1;
      while (i + tickLen < n && raw[i + tickLen] === "`") tickLen += 1;
      const fence = "`".repeat(tickLen);
      let searchFrom = i + tickLen;
      let closeIdx = -1;
      while (searchFrom < n) {
        const found = raw.indexOf(fence, searchFrom);
        if (found === -1) break;
        const beforeOk = found === 0 || raw[found - 1] !== "`";
        const afterOk = found + tickLen >= n || raw[found + tickLen] !== "`";
        if (beforeOk && afterOk) {
          closeIdx = found;
          break;
        }
        searchFrom = found + 1;
      }
      if (closeIdx !== -1 && !raw.slice(i + tickLen, closeIdx).includes("\n")) {
        let code = raw.slice(i + tickLen, closeIdx);
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        tokens.push({ type: "code", text: code });
        i = closeIdx + tickLen;
        continue;
      }
      pushText(fence);
      i += tickLen;
      continue;
    }

    // Safe inline HTML tags & autolinks
    if (ch === "<") {
      const brMatch = raw.slice(i).match(/^<br\s*\/?>/i);
      if (brMatch) {
        tokens.push({ type: "br" });
        i += brMatch[0].length;
        continue;
      }
      const autoLink = raw.slice(i).match(/^<(https?:\/\/[^<>\s]+|mailto:[^<>\s]+)>/i);
      if (autoLink) {
        const url = decodeProseHtmlEntities(autoLink[1]);
        const label = url.replace(/^mailto:/i, "");
        tokens.push({ type: "link", label, url });
        i += autoLink[0].length;
        continue;
      }
      const htmlTag = raw.slice(i).match(/^<(mark|del|s|strong|b|em|i)\b[^>]*>([\s\S]*?)<\/\1>/i);
      if (htmlTag && !htmlTag[2].includes("\n")) {
        const tagName = htmlTag[1].toLowerCase();
        const inner = unescapeAndDecodeInlineText(htmlTag[2]);
        if (tagName === "mark") {
          tokens.push({ type: "highlight", text: inner });
        } else if (tagName === "del" || tagName === "s") {
          tokens.push({ type: "strike", text: inner });
        } else if (tagName === "strong" || tagName === "b") {
          tokens.push({ type: "strong", text: inner });
        } else {
          tokens.push({ type: "em", text: inner });
        }
        i += htmlTag[0].length;
        continue;
      }
    }

    // Markdown link [label](url)
    if (ch === "[") {
      const parsedLabel = parseMarkdownLinkLabel(raw, i);
      if (parsedLabel && raw[parsedLabel.closeBracket + 1] === "(") {
        const parsedDest = parseMarkdownLinkDestination(raw, parsedLabel.closeBracket + 1);
        if (parsedDest) {
          const url = decodeProseHtmlEntities(parsedDest.dest.trim());
          if (/^(?:https?:\/\/|mailto:)/i.test(url)) {
            const label = unescapeAndDecodeInlineText(parsedLabel.label.trim()) || url;
            tokens.push({ type: "link", label, url });
            i = parsedDest.closeParen + 1;
            continue;
          }
        }
      }
    }

    // Delimited emphasis / strike / highlight
    if (ch === "*") {
      const triple = findDelimitedSpan(raw, i, "***");
      if (triple) {
        tokens.push({ type: "strong_em", text: unescapeAndDecodeInlineText(triple.inner) });
        i = triple.nextIndex;
        continue;
      }
      const dbl = findDelimitedSpan(raw, i, "**");
      if (dbl) {
        tokens.push({ type: "strong", text: unescapeAndDecodeInlineText(dbl.inner) });
        i = dbl.nextIndex;
        continue;
      }
      const single = findDelimitedSpan(raw, i, "*");
      if (single) {
        tokens.push({ type: "em", text: unescapeAndDecodeInlineText(single.inner) });
        i = single.nextIndex;
        continue;
      }
    }

    if (ch === "_") {
      const triple = findDelimitedSpan(raw, i, "___", true);
      if (triple) {
        tokens.push({ type: "strong_em", text: unescapeAndDecodeInlineText(triple.inner) });
        i = triple.nextIndex;
        continue;
      }
      const dbl = findDelimitedSpan(raw, i, "__", true);
      if (dbl) {
        tokens.push({ type: "strong", text: unescapeAndDecodeInlineText(dbl.inner) });
        i = dbl.nextIndex;
        continue;
      }
      const single = findDelimitedSpan(raw, i, "_", true);
      if (single) {
        tokens.push({ type: "em", text: unescapeAndDecodeInlineText(single.inner) });
        i = single.nextIndex;
        continue;
      }
    }

    if (ch === "~") {
      const strike = findDelimitedSpan(raw, i, "~~");
      if (strike) {
        tokens.push({ type: "strike", text: unescapeAndDecodeInlineText(strike.inner) });
        i = strike.nextIndex;
        continue;
      }
    }

    if (ch === "=") {
      const hl = findDelimitedSpan(raw, i, "==");
      if (hl) {
        tokens.push({ type: "highlight", text: unescapeAndDecodeInlineText(hl.inner) });
        i = hl.nextIndex;
        continue;
      }
    }

    // Bare HTTP(S) URL
    if ((ch === "h" || ch === "H") && /^https?:\/\//i.test(raw.slice(i))) {
      const urlMatch = raw.slice(i).match(/^https?:\/\/[^\s<>\u3000-\u303F\uFF00-\uFFEF\u4E00-\u9FFF]+/i);
      if (urlMatch) {
        const { url, trailing } = trimUrlTrailing(urlMatch[0]);
        const decodedUrl = decodeProseHtmlEntities(url);
        if (decodedUrl.length > 8) {
          tokens.push({ type: "link", label: decodedUrl, url: decodedUrl });
          if (trailing) pushText(decodeProseHtmlEntities(trailing));
        } else {
          pushText(decodeProseHtmlEntities(urlMatch[0]));
        }
        i += urlMatch[0].length;
        continue;
      }
    }

    // HTML entity in prose (e.g. &amp; &lt; &gt; &nbsp; &#39;)
    if (ch === "&") {
      const entMatch = raw.slice(i).match(/^&(?:(?:amp|lt|gt|quot|apos|nbsp)|#\d{1,7}|#x[0-9a-fA-F]{1,6});/i);
      if (entMatch) {
        pushText(decodeProseHtmlEntities(entMatch[0]));
        i += entMatch[0].length;
        continue;
      }
    }

    pushText(ch);
    i += 1;
  }

  return tokens;
}

function measureIndentWidth(ws: string): number {
  let width = 0;
  for (let i = 0; i < ws.length; i += 1) {
    width += ws[i] === "\t" ? 4 : 1;
  }
  return width;
}

function resolveNestingDepth(indentWidth: number, stack: number[]): number {
  while (stack.length > 0 && indentWidth < stack[stack.length - 1]) {
    stack.pop();
  }
  if (stack.length === 0) {
    stack.push(indentWidth);
    return 0;
  }
  if (indentWidth > stack[stack.length - 1]) {
    stack.push(indentWidth);
  }
  return Math.min(4, stack.length - 1);
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length) {
      cur += ch + trimmed[i + 1];
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(line: string): ("left" | "center" | "right")[] {
  return splitTableCells(line).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

function isEmptyPlaceholderOnly(text: string): boolean {
  const t = text.trim();
  return t === "" || t === "&nbsp;" || t === "\u00A0";
}

export function parseMarkdownBlocks(raw: string, lineOffset = 0): MarkdownBlock[] {
  const normalized = (raw ?? "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  let codeLang = "";
  let codeLines: string[] = [];
  let listIndentStack: number[] = [];
  let lastListDepth: number | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (fenceChar) {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        blocks.push({ type: "code", lang: codeLang || "text", code: codeLines.join("\n") });
        fenceChar = "";
        fenceLen = 0;
        codeLang = "";
        codeLines = [];
      } else {
        codeLines.push(line);
      }
      continue;
    }

    const openFence = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
    if (openFence && !(openFence[1][0] === "`" && openFence[2].includes("`"))) {
      fenceChar = openFence[1][0];
      fenceLen = openFence[1].length;
      codeLang = openFence[2].trim().split(/\s+/)[0] ?? "";
      codeLines = [];
      listIndentStack = [];
      lastListDepth = null;
      continue;
    }

    if (!trimmed) {
      continue;
    }

    if (isEmptyPlaceholderOnly(trimmed)) {
      continue;
    }

    if (/^[ \t]{0,3}<details(?:\s[^>]*)?>/i.test(line)) {
      const remaining = lines.slice(i).join("\n");
      const extracted = extractDetailsBlock(remaining);
      if (extracted) {
        const bodyRaw = extracted.bodyRaw;
        const bodyCharOffset = bodyRaw ? extracted.raw.indexOf(bodyRaw) : -1;
        const bodyLineDelta =
          bodyCharOffset > 0 ? extracted.raw.slice(0, bodyCharOffset).split("\n").length - 1 : 0;
        blocks.push({
          type: "details",
          open: extracted.open,
          summary: parseInlineMarkdown(extracted.summaryRaw || "折叠内容"),
          blocks: parseMarkdownBlocks(bodyRaw, lineOffset + i + bodyLineDelta),
        });
        const consumedLines = extracted.raw.replace(/\n$/, "").split("\n").length;
        i += Math.max(0, consumedLines - 1);
        listIndentStack = [];
        lastListDepth = null;
        continue;
      }
    }

    // Horizontal rule (---, ***, ___)
    if (isHorizontalRuleLine(line)) {
      blocks.push({ type: "hr" });
      listIndentStack = [];
      lastListDepth = null;
      continue;
    }

    // Headings (# through ######)
    const headingMatch = line.match(/^[ \t]{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        tokens: parseInlineMarkdown(headingMatch[2]),
      });
      listIndentStack = [];
      lastListDepth = null;
      continue;
    }

    // GFM Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableCells(line).map((cell) => parseInlineMarkdown(cell));
      const alignments = parseTableAlignments(lines[i + 1]);
      const rows: MarkdownInlineToken[][][] = [];
      let rowIdx = i + 2;
      while (rowIdx < lines.length) {
        const rowLine = lines[rowIdx];
        const rowTrim = rowLine.trim();
        if (!rowTrim || !rowTrim.includes("|")) break;
        if (/^[ \t]{0,3}(?:```|~~~|#{1,6}\s|>)/.test(rowLine)) break;
        const cells = splitTableCells(rowLine);
        while (cells.length < headers.length) cells.push("");
        rows.push(cells.slice(0, headers.length).map((cell) => parseInlineMarkdown(cell)));
        rowIdx += 1;
      }
      blocks.push({ type: "table", headers, alignments, rows });
      i = rowIdx - 1;
      listIndentStack = [];
      lastListDepth = null;
      continue;
    }

    // Blockquote (merges consecutive > lines and recursively parses inner blocks preserving exact lineIndex)
    const quoteStartMatch = line.match(/^([ \t]*)>[ \t]?(.*)$/);
    if (quoteStartMatch) {
      const quoteIndentWidth = measureIndentWidth(quoteStartMatch[1]);
      const quoteVisualIndent =
        lastListDepth !== null && quoteIndentWidth >= 2 ? Math.min(4, lastListDepth + 1) : undefined;
      const innerLines: string[] = [quoteStartMatch[2]];
      const startLine = i;
      let j = i + 1;
      while (j < lines.length) {
        const nextQuote = lines[j].match(/^([ \t]*)>[ \t]?(.*)$/);
        if (!nextQuote) break;
        innerLines.push(nextQuote[2]);
        j += 1;
      }
      const childBlocks = parseMarkdownBlocks(innerLines.join("\n"), lineOffset + startLine);
      const fallbackText = innerLines.map((l) => l.trim()).filter(Boolean).join(" ");
      blocks.push({
        type: "blockquote",
        blocks: childBlocks,
        tokens: parseInlineMarkdown(fallbackText),
        indent: quoteVisualIndent,
      });
      i = j - 1;
      if (quoteVisualIndent === undefined) {
        listIndentStack = [];
        lastListDepth = null;
      }
      continue;
    }

    // Checklist (- [ ] / * [x] / + [ ], supporting nested indentation & empty items)
    const checkMatch = line.match(/^([ \t]*)[-*+]\s+\[([ xX])\](?:[ \t]+(.*)|[ \t]*)$/);
    if (checkMatch) {
      const indentWidth = measureIndentWidth(checkMatch[1]);
      const depth = resolveNestingDepth(indentWidth, listIndentStack);
      lastListDepth = depth;
      const rawText = checkMatch[3] ?? "";
      const item: MarkdownChecklistItem = {
        lineIndex: lineOffset + i,
        done: checkMatch[2].toLowerCase() === "x",
        depth,
        tokens: isEmptyPlaceholderOnly(rawText) ? [] : parseInlineMarkdown(rawText),
      };
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "checklist") {
        prev.items.push(item);
      } else {
        blocks.push({ type: "checklist", items: [item] });
      }
      continue;
    }

    // Unordered list (- / * / +, supporting nested indentation)
    const ulMatch = line.match(/^([ \t]*)[-*+][ \t]+(.*)$/);
    if (ulMatch) {
      const indentWidth = measureIndentWidth(ulMatch[1]);
      const depth = resolveNestingDepth(indentWidth, listIndentStack);
      lastListDepth = depth;
      const rawText = ulMatch[2];
      const item: MarkdownListItem = {
        depth,
        tokens: isEmptyPlaceholderOnly(rawText) ? [] : parseInlineMarkdown(rawText),
      };
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "ul") {
        prev.items.push(item);
      } else {
        blocks.push({ type: "ul", items: [item] });
      }
      continue;
    }

    // Ordered list (1. / 1), supporting nested indentation)
    const olMatch = line.match(/^([ \t]*)(\d+)[.)][ \t]+(.*)$/);
    if (olMatch) {
      const indentWidth = measureIndentWidth(olMatch[1]);
      const depth = resolveNestingDepth(indentWidth, listIndentStack);
      lastListDepth = depth;
      const rawText = olMatch[3];
      const item: MarkdownListItem = {
        depth,
        num: Number.parseInt(olMatch[2], 10),
        tokens: isEmptyPlaceholderOnly(rawText) ? [] : parseInlineMarkdown(rawText),
      };
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "ol") {
        prev.items.push(item);
      } else {
        blocks.push({ type: "ol", items: [item] });
      }
      continue;
    }

    // Paragraph (preserve subtle visual indent if indented continuation under a list item)
    const leadWsMatch = line.match(/^([ \t]*)/);
    const indentWidth = leadWsMatch ? measureIndentWidth(leadWsMatch[1]) : 0;
    const isListContinuation = lastListDepth !== null && indentWidth >= 2;
    if (!isListContinuation) {
      listIndentStack = [];
      lastListDepth = null;
    }
    blocks.push({
      type: "paragraph",
      tokens: parseInlineMarkdown(isListContinuation ? trimmed : line),
      indent: isListContinuation ? Math.min(4, (lastListDepth ?? 0) + 1) : undefined,
    });
  }

  if (fenceChar) {
    blocks.push({ type: "code", lang: codeLang || "text", code: codeLines.join("\n") });
  }

  return blocks;
}

export function toggleMarkdownChecklistLine(content: string, lineIndex: number): string {
  const hasCrlf = content.includes("\r\n");
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lineIndex < 0 || lineIndex >= lines.length) return content;
  lines[lineIndex] = lines[lineIndex].replace(
    /^((?:[ \t]*>[ \t]?)*[ \t]*[-*+]\s+\[)([ xX])(\](?:[ \t]+|$))/,
    (_, p1, mark, p3) => `${p1}${mark.toLowerCase() === "x" ? " " : "x"}${p3}`,
  );
  return lines.join(hasCrlf ? "\r\n" : "\n");
}

export function applyMarkdownSnippet(
  value: string,
  start: number,
  end: number,
  kind: MarkdownSnippetKind,
): { value: string; selectionStart: number; selectionEnd: number } {
  const sel = value.slice(start, end);
  const needsLeadingNewline = start > 0 && value[start - 1] !== "\n";
  const lead = needsLeadingNewline ? "\n" : "";

  let insert = "";
  let caretStart = start;
  let caretEnd = start;

  if (kind === "h1") {
    const inner = sel || "一级标题";
    insert = `${lead}# ${inner}`;
    caretStart = start + lead.length + 2;
    caretEnd = caretStart + inner.length;
  } else if (kind === "h2") {
    const inner = sel || "小节标题";
    insert = `${lead}## ${inner}`;
    caretStart = start + lead.length + 3;
    caretEnd = caretStart + inner.length;
  } else if (kind === "h3") {
    const inner = sel || "子标题";
    insert = `${lead}### ${inner}`;
    caretStart = start + lead.length + 4;
    caretEnd = caretStart + inner.length;
  } else if (kind === "bold") {
    const inner = sel || "重点内容";
    insert = `**${inner}**`;
    caretStart = start + 2;
    caretEnd = caretStart + inner.length;
  } else if (kind === "italic") {
    const inner = sel || "斜体内容";
    insert = `*${inner}*`;
    caretStart = start + 1;
    caretEnd = caretStart + inner.length;
  } else if (kind === "strike") {
    const inner = sel || "删除内容";
    insert = `~~${inner}~~`;
    caretStart = start + 2;
    caretEnd = caretStart + inner.length;
  } else if (kind === "highlight") {
    const inner = sel || "高亮内容";
    insert = `==${inner}==`;
    caretStart = start + 2;
    caretEnd = caretStart + inner.length;
  } else if (kind === "inlineCode") {
    const inner = sel || "code";
    insert = `\`${inner}\``;
    caretStart = start + 1;
    caretEnd = caretStart + inner.length;
  } else if (kind === "quote") {
    const inner = sel || "引用内容";
    insert = `${lead}> ${inner}`;
    caretStart = start + lead.length + 2;
    caretEnd = caretStart + inner.length;
  } else if (kind === "ul") {
    const inner = sel || "列表项";
    insert = `${lead}- ${inner}`;
    caretStart = start + lead.length + 2;
    caretEnd = caretStart + inner.length;
  } else if (kind === "ol") {
    const inner = sel || "列表项";
    insert = `${lead}1. ${inner}`;
    caretStart = start + lead.length + 3;
    caretEnd = caretStart + inner.length;
  } else if (kind === "check") {
    const inner = sel || "待办事项";
    insert = `${lead}- [ ] ${inner}`;
    caretStart = start + lead.length + 6;
    caretEnd = caretStart + inner.length;
  } else if (kind === "code") {
    const inner = sel || "代码或命令";
    insert = `${lead}\`\`\`\n${inner}\n\`\`\``;
    caretStart = start + lead.length + 4;
    caretEnd = caretStart + inner.length;
  } else if (kind === "details") {
    const title = "折叠标题";
    const body = sel || "详细内容";
    insert = `${lead}<details>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;
    caretStart = start + lead.length + "<details>\n<summary>".length;
    caretEnd = caretStart + title.length;
  } else if (kind === "table") {
    const tableBlock = "| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |";
    insert = `${lead}${tableBlock}`;
    caretStart = start + lead.length + 2;
    caretEnd = caretStart + 3;
  } else if (kind === "hr") {
    insert = `${lead}\n---\n`;
    caretStart = start + insert.length;
    caretEnd = caretStart;
  } else if (kind === "link") {
    const label = sel || "参考链接";
    insert = `[${label}](https://)`;
    caretStart = start + label.length + 3;
    caretEnd = caretStart + 8;
  }

  return {
    value: value.slice(0, start) + insert + value.slice(end),
    selectionStart: caretStart,
    selectionEnd: caretEnd,
  };
}

interface PlainTextMarkdownOptions {
  multiline?: boolean;
  stripOrderedListMarkers?: boolean;
}

const REFERENCE_LINK_DEF_RE =
  /^\s*\[([^\]\n]+)\]:\s*(?:<[^>\n]+>|\S+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*$/;

function isTableSeparatorLine(line: string): boolean {
  const t = line.trim();
  if (!t.includes("-") || !t.includes("|")) return false;
  return (
    /^\|(?:\s*:?-{1,}:?\s*\|)+$/.test(t) ||
    /^\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?$/.test(t)
  );
}

function isHorizontalRuleLine(line: string): boolean {
  return /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);
}

function isLikelyMarkdownLinkDestination(dest: string, angleBracketed: boolean): boolean {
  const trimmed = dest.trim();
  if (!trimmed) return false;
  if (angleBracketed) return true;
  return (
    /^(?:https?:\/\/|mailto:|tel:|ftp:\/\/|file:\/\/|\/\/|\/|\.\.?\/|#|www\.)/i.test(trimmed) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ||
    /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:[/?#].*)?$/.test(trimmed) ||
    /^(?:[^\s/]+\/)+[^\s/]+\.[a-zA-Z0-9]{1,8}(?:[?#].*)?$/.test(trimmed)
  );
}

function parseMarkdownLinkLabel(
  input: string,
  openBracket: number,
): { label: string; closeBracket: number } | null {
  let depth = 0;
  for (let i = openBracket; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "\n") return null;
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return { label: input.slice(openBracket + 1, i), closeBracket: i };
      }
    }
  }
  return null;
}

function parseMarkdownLinkDestination(
  input: string,
  openParen: number,
): { dest: string; angleBracketed: boolean; closeParen: number } | null {
  let i = openParen + 1;
  while (i < input.length && (input[i] === " " || input[i] === "\t")) i += 1;
  if (i >= input.length) return null;

  if (input[i] === ")") {
    return { dest: "", angleBracketed: false, closeParen: i };
  }

  let dest = "";
  let angleBracketed = false;

  if (input[i] === "<") {
    angleBracketed = true;
    const start = i + 1;
    i = start;
    while (i < input.length) {
      const ch = input[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "\n" || ch === "<") return null;
      if (ch === ">") {
        dest = input.slice(start, i);
        i += 1;
        break;
      }
      i += 1;
    }
    if (i > input.length || input[i - 1] !== ">") return null;
  } else {
    const start = i;
    let parenDepth = 0;
    while (i < input.length) {
      const ch = input[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "\n" || ch === " " || ch === "\t") break;
      if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      }
      i += 1;
    }
    if (i === start || parenDepth !== 0) return null;
    dest = input.slice(start, i);
  }

  const beforeWs = i;
  while (i < input.length && (input[i] === " " || input[i] === "\t")) i += 1;
  if (i < input.length && input[i] === ")") {
    return { dest, angleBracketed, closeParen: i };
  }

  if (i > beforeWs && i < input.length && (input[i] === '"' || input[i] === "'" || input[i] === "(")) {
    const closeQuote = input[i] === "(" ? ")" : input[i];
    i += 1;
    let closedTitle = false;
    while (i < input.length) {
      const ch = input[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "\n") return null;
      if (ch === closeQuote) {
        i += 1;
        closedTitle = true;
        break;
      }
      i += 1;
    }
    if (!closedTitle) return null;
    while (i < input.length && (input[i] === " " || input[i] === "\t")) i += 1;
    if (i < input.length && input[i] === ")") {
      return { dest, angleBracketed, closeParen: i };
    }
  }

  return null;
}

function extractInlineCodeSpans(line: string, store: (text: string) => string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "\\" && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (line[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < line.length && line[i + tickLen] === "`") tickLen += 1;
      const openTicks = "`".repeat(tickLen);
      let searchFrom = i + tickLen;
      let closeIdx = -1;
      while (searchFrom < line.length) {
        const found = line.indexOf(openTicks, searchFrom);
        if (found === -1) break;
        const beforeOk = found === 0 || line[found - 1] !== "`";
        const afterOk = found + tickLen >= line.length || line[found + tickLen] !== "`";
        if (beforeOk && afterOk) {
          closeIdx = found;
          break;
        }
        searchFrom = found + 1;
      }
      if (closeIdx !== -1) {
        let inner = line.slice(i + tickLen, closeIdx);
        if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim().length > 0) {
          inner = inner.slice(1, -1);
        }
        out += store(inner);
        i = closeIdx + tickLen;
        continue;
      }
      out += openTicks;
      i += tickLen;
      continue;
    }
    out += line[i];
    i += 1;
  }
  return out;
}

function stripMarkdownLinksAndImages(line: string, refDefs: Set<string>): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "\\" && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    const isImage = line[i] === "!" && line[i + 1] === "[";
    const openBracket = isImage ? i + 1 : line[i] === "[" ? i : -1;
    if (openBracket !== -1) {
      const parsedLabel = parseMarkdownLinkLabel(line, openBracket);
      if (parsedLabel) {
        const nextIdx = parsedLabel.closeBracket + 1;
        if (line[nextIdx] === "(") {
          const parsedDest = parseMarkdownLinkDestination(line, nextIdx);
          if (
            parsedDest &&
            (isImage || isLikelyMarkdownLinkDestination(parsedDest.dest, parsedDest.angleBracketed))
          ) {
            const inner = stripMarkdownLinksAndImages(parsedLabel.label, refDefs);
            out += isImage ? inner.trim() || "[图片]" : inner;
            i = parsedDest.closeParen + 1;
            continue;
          }
        } else if (line[nextIdx] === "[" && refDefs.size > 0) {
          const parsedRef = parseMarkdownLinkLabel(line, nextIdx);
          if (parsedRef) {
            const refKey = (parsedRef.label.trim() || parsedLabel.label.trim()).toLowerCase();
            if (refDefs.has(refKey)) {
              const inner = stripMarkdownLinksAndImages(parsedLabel.label, refDefs);
              out += isImage ? inner.trim() || "[图片]" : inner;
              i = parsedRef.closeBracket + 1;
              continue;
            }
          }
        }
      }
    }
    out += line[i];
    i += 1;
  }
  return out;
}

function stripInlineMarkdown(
  rawLine: string,
  refDefs: Set<string>,
  multiline: boolean,
): string {
  if (!rawLine) return "";

  let sentinel = "\uE000";
  while (rawLine.includes(sentinel)) sentinel += "\uE000";
  const saved: string[] = [];
  const store = (text: string): string => {
    const idx = saved.length;
    saved.push(text);
    return `${sentinel}${idx}\uE001`;
  };

  let line = extractInlineCodeSpans(rawLine, store);
  line = stripMarkdownLinksAndImages(line, refDefs);
  line = line.replace(/<(https?:\/\/[^<>\s]+)>/gi, "$1");
  line = line.replace(/<mailto:([^<>\s]+)>/gi, "$1");

  // Protect bare URLs so underscores, tildes, asterisks, or query params (==) are never altered.
  line = line.replace(
    /https?:\/\/[^\s<>\u3000-\u303F\uFF00-\uFFEF\u4E00-\u9FFF]+/gi,
    (match) => store(match),
  );

  // Protect CommonMark punctuation escapes before emphasis/formatting rules run (e.g. `1\.`, `\*`, `\_`, `\[`).
  line = line.replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, (_, ch: string) => store(ch));

  // Strip safe inline HTML tags that may appear in Markdown notes without touching generics like List<User>.
  line = line
    .replace(/<br\s*\/?>/gi, multiline ? "\n" : " ")
    .replace(/<\/summary\s*>(?=\s*\S)/gi, multiline ? "\n" : " ")
    .replace(/<\/?(?:details|summary)\b[^>]*>/gi, "")
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1")
    .replace(/<\/?(?:mark|strong|b|em|i|u|s|del|ins|sup|sub|span|small)\b[^>]*>/gi, "");

  for (let pass = 0; pass < 2; pass += 1) {
    const prev = line;
    line = line
      .replace(/\*\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*\*/g, "$1")
      .replace(/\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g, "$1")
      .replace(/~~([^\s~](?:[^~\n]*[^\s~])?)~~/g, "$1")
      .replace(/==([^\s=](?:[^=\n]*[^\s=])?)==/g, "$1")
      .replace(/(?<![A-Za-z0-9_])___([^\s_](?:[^_\n]*[^\s_])?)___(?![A-Za-z0-9_])/g, "$1")
      .replace(/(?<![A-Za-z0-9_])__([^\s_](?:[^_\n]*[^\s_])?)__(?![A-Za-z0-9_])/g, "$1")
      .replace(/\*([^\s*](?:[^*\n]*[^\s*])?)\*/g, "$1")
      .replace(/(?<![A-Za-z0-9_])_([^\s_](?:[^_\n]*[^\s_])?)_(?![A-Za-z0-9_])/g, "$1");
    if (line === prev) break;
  }

  // Decode common HTML entities in prose (single pass, leaving protected inline code & URLs untouched).
  line = line.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/gi, (match, name: string) => {
    switch (name.toLowerCase()) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
      case "#39":
        return "'";
      case "nbsp":
        return " ";
      default:
        return match;
    }
  });

  if (saved.length > 0) {
    const tokenRe = new RegExp(`${sentinel}(\\d+)\uE001`, "g");
    line = line.replace(tokenRe, (_, rawIdx: string) => saved[Number(rawIdx)] ?? "");
  }

  return line;
}

function cleanTableRow(line: string): string {
  const trimmed = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return trimmed.replace(/(?<!\\)\|/g, " ").replace(/[ \t]{2,}/g, " ").trim();
}

function splitLinesWithEol(raw: string): { text: string; eol: string }[] {
  const result: { text: string; eol: string }[] = [];
  const re = /\r\n|\n/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    result.push({ text: raw.slice(lastIndex, match.index), eol: match[0] });
    lastIndex = re.lastIndex;
  }
  result.push({ text: raw.slice(lastIndex), eol: "" });
  return result;
}

function markdownToPlainText(content: string, options: PlainTextMarkdownOptions = {}): string {
  const raw = content ?? "";
  if (!raw.trim()) return "";

  const multiline = options.multiline ?? false;
  const stripOrderedListMarkers = options.stripOrderedListMarkers ?? false;
  const lines = splitLinesWithEol(raw);

  // Pre-scan reference-style link definitions outside fenced code blocks.
  const refDefs = new Set<string>();
  const refDefLineIndices = new Set<number>();
  {
    let fenceChar = "";
    let fenceLen = 0;
    let fenceInQuote = false;
    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i].text;
      const quoteStripped = rawLine.replace(/^(?:\s*>\s?)+/, "");
      const hasQuote = quoteStripped !== rawLine;
      const trimmedForFence = (fenceChar ? (fenceInQuote ? quoteStripped : rawLine) : quoteStripped).trim();
      const fenceMatch = trimmedForFence.match(/^(`{3,}|~{3,})(.*)$/);
      if (fenceChar) {
        if (
          fenceMatch &&
          fenceMatch[1][0] === fenceChar &&
          fenceMatch[1].length >= fenceLen &&
          !fenceMatch[2].trim()
        ) {
          fenceChar = "";
          fenceLen = 0;
          fenceInQuote = false;
        }
        continue;
      }
      if (fenceMatch) {
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        fenceInQuote = hasQuote;
        continue;
      }
      const refMatch = rawLine.match(REFERENCE_LINK_DEF_RE);
      if (refMatch) {
        refDefs.add(refMatch[1].trim().toLowerCase());
        refDefLineIndices.add(i);
      }
    }
  }

  const kept: { text: string; eol: string }[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  let fenceLang = "";
  let fenceEol = "";
  let fenceInQuote = false;
  let inTable = false;

  for (let i = 0; i < lines.length; i += 1) {
    const { text: rawLine, eol } = lines[i];
    const trimmed = rawLine.trim();
    const quoteStripped = rawLine.replace(/^(?:\s*>\s?)+/, "");
    const hasQuote = quoteStripped !== rawLine;
    const trimmedForFence = (fenceChar ? (fenceInQuote ? quoteStripped : rawLine) : quoteStripped).trim();
    const fenceMatch = trimmedForFence.match(/^(`{3,}|~{3,})(.*)$/);
    if (fenceChar) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fenceChar &&
        fenceMatch[1].length >= fenceLen &&
        !fenceMatch[2].trim()
      ) {
        kept.push({
          text: isMermaidLanguage(fenceLang) ? "[Mermaid 图表]" : "[代码片段]",
          eol: eol || fenceEol,
        });
        fenceChar = "";
        fenceLen = 0;
        fenceLang = "";
        fenceEol = "";
        fenceInQuote = false;
      }
      continue;
    }

    if (fenceMatch) {
      inTable = false;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      fenceLang = fenceMatch[2].trim().split(/\s+/)[0] ?? "";
      fenceEol = eol;
      fenceInQuote = hasQuote;
      continue;
    }

    if (!trimmed) {
      inTable = false;
      continue;
    }

    if (refDefLineIndices.has(i)) {
      inTable = false;
      continue;
    }

    if (isTableSeparatorLine(rawLine)) {
      inTable = true;
      continue;
    }

    if (isHorizontalRuleLine(rawLine)) {
      inTable = false;
      continue;
    }

    if (/^\s*=+\s*$/.test(rawLine) && kept.length > 0) {
      inTable = false;
      continue;
    }

    const nextIsTableSep = i + 1 < lines.length && isTableSeparatorLine(lines[i + 1].text);
    const isOuterPipedRow = trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 1;
    let line = rawLine;
    if (nextIsTableSep || isOuterPipedRow || (inTable && trimmed.includes("|"))) {
      line = cleanTableRow(line);
      inTable = nextIsTableSep || inTable || isOuterPipedRow;
    } else {
      inTable = false;
      // Strip block prefixes: blockquotes -> headings -> checklists -> bullet lists -> ordered lists.
      line = line.replace(/^(?:\s*>\s?)+/, "");
      const headingMatch = line.match(/^\s*#{1,6}\s+(.*?)\s*#*\s*$/);
      if (headingMatch) {
        line = headingMatch[1];
      } else if (/^\s*#{1,6}\s*$/.test(line)) {
        line = "";
      } else {
        line = line
          .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, "")
          .replace(/^\s*[-*+]\s+\[[ xX]\]\s*$/, "")
          .replace(/^\s*[-*+]\s+/, "")
          .replace(/^\s*[-*+]\s*$/, "");
        if (stripOrderedListMarkers) {
          line = line.replace(/^\s*\d+\.\s+/, "");
        } else {
          line = line.replace(/^\s*(\d+\.)\s+/, "$1 ");
        }
      }
    }

    const stripped = stripInlineMarkdown(line, refDefs, multiline);
    if (multiline) {
      const subLines = stripped.split("\n");
      for (let s = 0; s < subLines.length; s += 1) {
        const cleanedSub = subLines[s].trim();
        if (!cleanedSub) continue;
        kept.push({
          text: cleanedSub,
          eol: s < subLines.length - 1 ? "\n" : eol,
        });
      }
    } else {
      const cleaned = stripped.replace(/\s+/g, " ").trim();
      if (cleaned) {
        kept.push({ text: cleaned, eol: " " });
      }
    }
  }

  if (fenceChar) {
    kept.push({
      text: isMermaidLanguage(fenceLang) ? "[Mermaid 图表]" : "[代码片段]",
      eol: "",
    });
  }

  if (kept.length === 0) return "";
  if (!multiline) {
    return kept
      .map((entry) => entry.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  let out = "";
  for (let i = 0; i < kept.length; i += 1) {
    out += kept[i].text;
    if (i < kept.length - 1) {
      out += kept[i].eol || "\n";
    }
  }
  return out;
}

export function formatTaskNotePreview(content: string | null | undefined): string {
  return markdownToPlainText(content ?? "", {
    multiline: false,
    stripOrderedListMarkers: false,
  });
}

export function formatTaskNoteMultilinePreview(content: string | null | undefined): string {
  return markdownToPlainText(content ?? "", {
    multiline: true,
    stripOrderedListMarkers: false,
  });
}

export function getNoteDisplayTitle(note: { title: string; content: string }): string {
  const title = note.title.trim();
  if (title) return title;
  const firstLine = markdownToPlainText(note.content, {
    multiline: true,
    stripOrderedListMarkers: true,
  })
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine || "未命名便签";
}

export function getNoteExcerpt(content: string): string {
  return (
    markdownToPlainText(content, {
      multiline: false,
      stripOrderedListMarkers: true,
    }) || "暂无内容"
  );
}

export function extractMarkdownHeadings(content: string): MarkdownHeadingItem[] {
  const lines = (content ?? "").replace(/\r\n/g, "\n").split("\n");
  const headings: MarkdownHeadingItem[] = [];
  let inFence = false;
  let headingIdx = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = lines[i].match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (!match) continue;
    const text = match[2]
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
      .replace(/(\*\*|~~|==|\*|`)([^`*~=\n]+)\1/g, "$2")
      .trim();
    if (!text) continue;
    headings.push({
      index: headingIdx,
      level: match[1].length as 1 | 2 | 3 | 4,
      text,
      lineIndex: i,
    });
    headingIdx += 1;
  }

  return headings;
}

export function getNoteContentStats(content: string): NoteContentStats {
  const normalized = (content ?? "").replace(/\r\n/g, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) {
    return { chars: 0, words: 0, lines: 0, tasksTotal: 0, tasksDone: 0 };
  }

  const lines = normalized.split("\n");
  let inFence = false;
  let tasksTotal = 0;
  let tasksDone = 0;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const check = line.match(/^(?:[ \t]*>[ \t]?)*[ \t]*[-*+]\s+\[([ xX])\](?:[ \t]+|$)/);
    if (check) {
      tasksTotal += 1;
      if (check[1].toLowerCase() === "x") tasksDone += 1;
    }
  }

  const plain = normalized
    .replace(/```[^\n]*\n?/g, "")
    .replace(/<\/?(?:details|summary)\b[^>]*>/gi, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/[*_~`=#|>]/g, "");

  const chars = plain.replace(/\s+/g, "").length;
  const cjkCount = (plain.match(/[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/g) ?? []).length;
  const latinWords = plain
    .replace(/[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

  return {
    chars,
    words: cjkCount + latinWords,
    lines: lines.length,
    tasksTotal,
    tasksDone,
  };
}

export function continueMarkdownListOnEnter(
  value: string,
  start: number,
  end: number,
): { value: string; selectionStart: number; selectionEnd: number } | null {
  if (start !== end) return null;
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const lineEndIdx = value.indexOf("\n", start);
  const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
  const currentLine = value.slice(lineStart, lineEnd);
  const beforeCaret = value.slice(lineStart, start);

  // Checklist: - [ ] item or - [x] item
  const checkMatch = currentLine.match(/^(\s*[-*]\s+\[[ xX]\]\s+)(.*)$/);
  if (checkMatch) {
    if (!checkMatch[2].trim() && start === lineEnd) {
      const next = value.slice(0, lineStart) + value.slice(lineEnd);
      return { value: next, selectionStart: lineStart, selectionEnd: lineStart };
    }
    if (beforeCaret.length >= checkMatch[1].length) {
      const prefix = checkMatch[1].replace(/\[[xX]\]/, "[ ]");
      const insert = `\n${prefix}`;
      return {
        value: value.slice(0, start) + insert + value.slice(end),
        selectionStart: start + insert.length,
        selectionEnd: start + insert.length,
      };
    }
  }

  // Unordered list: - item or * item
  const ulMatch = currentLine.match(/^(\s*[-*]\s+)(.*)$/);
  if (ulMatch) {
    if (!ulMatch[2].trim() && start === lineEnd) {
      const next = value.slice(0, lineStart) + value.slice(lineEnd);
      return { value: next, selectionStart: lineStart, selectionEnd: lineStart };
    }
    if (beforeCaret.length >= ulMatch[1].length) {
      const insert = `\n${ulMatch[1]}`;
      return {
        value: value.slice(0, start) + insert + value.slice(end),
        selectionStart: start + insert.length,
        selectionEnd: start + insert.length,
      };
    }
  }

  // Ordered list: 1. item
  const olMatch = currentLine.match(/^(\s*)(\d+)(\.\s+)(.*)$/);
  if (olMatch) {
    const fullPrefixLen = olMatch[1].length + olMatch[2].length + olMatch[3].length;
    if (!olMatch[4].trim() && start === lineEnd) {
      const next = value.slice(0, lineStart) + value.slice(lineEnd);
      return { value: next, selectionStart: lineStart, selectionEnd: lineStart };
    }
    if (beforeCaret.length >= fullPrefixLen) {
      const nextNum = Number.parseInt(olMatch[2], 10) + 1;
      const insert = `\n${olMatch[1]}${nextNum}${olMatch[3]}`;
      return {
        value: value.slice(0, start) + insert + value.slice(end),
        selectionStart: start + insert.length,
        selectionEnd: start + insert.length,
      };
    }
  }

  // Blockquote: > text
  const quoteMatch = currentLine.match(/^(\s*>\s+)(.*)$/);
  if (quoteMatch) {
    if (!quoteMatch[2].trim() && start === lineEnd) {
      const next = value.slice(0, lineStart) + value.slice(lineEnd);
      return { value: next, selectionStart: lineStart, selectionEnd: lineStart };
    }
    if (beforeCaret.length >= quoteMatch[1].length) {
      const insert = `\n${quoteMatch[1]}`;
      return {
        value: value.slice(0, start) + insert + value.slice(end),
        selectionStart: start + insert.length,
        selectionEnd: start + insert.length,
      };
    }
  }

  return null;
}

export function indentMarkdownLines(
  value: string,
  start: number,
  end: number,
  outdent: boolean,
): { value: string; selectionStart: number; selectionEnd: number } {
  const blockStart = value.lastIndexOf("\n", start - 1) + 1;
  const afterEnd = value.indexOf("\n", end);
  const blockEnd = afterEnd === -1 ? value.length : afterEnd;

  if (!outdent && start === end && start === blockStart) {
    const insert = "  ";
    return {
      value: value.slice(0, start) + insert + value.slice(end),
      selectionStart: start + 2,
      selectionEnd: start + 2,
    };
  }

  const lines = value.slice(blockStart, blockEnd).split("\n");
  let firstDelta = 0;
  let totalDelta = 0;

  const updated = lines.map((line, idx) => {
    if (!outdent) {
      if (idx === 0) firstDelta = 2;
      totalDelta += 2;
      return `  ${line}`;
    }
    if (line.startsWith("  ")) {
      if (idx === 0) firstDelta = -2;
      totalDelta -= 2;
      return line.slice(2);
    }
    if (line.startsWith("\t") || line.startsWith(" ")) {
      if (idx === 0) firstDelta = -1;
      totalDelta -= 1;
      return line.slice(1);
    }
    return line;
  });

  const nextValue = value.slice(0, blockStart) + updated.join("\n") + value.slice(blockEnd);
  return {
    value: nextValue,
    selectionStart: Math.max(blockStart, start + firstDelta),
    selectionEnd: Math.max(blockStart, end + totalDelta),
  };
}

export function looksLikeMarkdownPaste(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    /^#{1,6}\s+\S/m.test(trimmed) ||
    /^\s*[-*+]\s+\[[ xX]\]\s+/m.test(trimmed) ||
    /^\s*[-*+]\s+\S/m.test(trimmed) ||
    /^\s*\d+\.\s+\S/m.test(trimmed) ||
    /^\s*>\s+\S/m.test(trimmed) ||
    /^```/m.test(trimmed) ||
    /^\s*<details(?:\s[^>]*)?>[\s\S]*<\/details\s*>/im.test(trimmed) ||
    /^\|.+\|\s*\n\|[\s:|-]+\|/m.test(trimmed) ||
    /\[[^\]\n]+\]\((?:https?:\/\/|mailto:)(?:[^\s()]|\([^\s()]*\))+(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/.test(trimmed) ||
    /(\*\*[^*\n]+\*\*|~~[^~\n]+~~|==[^=\n]+==|`[^`\n]+`)/.test(trimmed)
  );
}

function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ");
}

function stripUrlSchemeAndTrailingSlash(url: string): string {
  return url.replace(/^(?:https?:\/\/|mailto:)/i, "").replace(/\/+$/, "");
}

function isAutoLinkedAnchor(href: string, innerHtml: string): boolean {
  const cleanHref = decodeBasicHtmlEntities(href).trim();
  const cleanLabel = decodeBasicHtmlEntities(innerHtml.replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
  if (!cleanHref || !cleanLabel) return true;
  if (
    cleanHref === cleanLabel ||
    stripUrlSchemeAndTrailingSlash(cleanHref) === stripUrlSchemeAndTrailingSlash(cleanLabel)
  ) {
    return true;
  }
  try {
    if (
      stripUrlSchemeAndTrailingSlash(decodeURI(cleanHref)) ===
      stripUrlSchemeAndTrailingSlash(decodeURI(cleanLabel))
    ) {
      return true;
    }
  } catch {
    // Ignore malformed percent-encoding
  }
  return false;
}

const RICH_HTML_SEMANTIC_TAG_RE =
  /<(?:h[1-6]|ul|ol|li|table|thead|tbody|tfoot|tr|td|th|blockquote|pre|code|hr|img|details|summary|strong|b|em|i|s|del|strike|mark|u|sub|sup)\b/i;

export function hasRichHtmlFormatting(html: string): boolean {
  const trimmed = (html ?? "").trim();
  if (!trimmed) return false;
  if (/data-pm-slice=/i.test(trimmed)) return true;

  const cleaned = trimmed
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<head\b[\s\S]*?<\/head>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<meta\b[^>]*>/gi, "");

  if (RICH_HTML_SEMANTIC_TAG_RE.test(cleaned)) return true;

  const anchorOpenCount = (cleaned.match(/<a\b/gi) ?? []).length;
  if (anchorOpenCount === 0) return false;

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let matchedAnchors = 0;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(cleaned)) !== null) {
    matchedAnchors += 1;
    const attrs = match[1] ?? "";
    const innerHtml = match[2] ?? "";
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const href = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "") : "";
    if (!isAutoLinkedAnchor(href, innerHtml)) {
      return true;
    }
  }

  return matchedAnchors !== anchorOpenCount;
}

export function shouldTreatPasteAsMarkdown(plain: string, html?: string | null): boolean {
  if (!plain || !looksLikeMarkdownPaste(plain)) return false;
  if (!html || !html.trim()) return true;
  return !hasRichHtmlFormatting(html);
}

export interface CodeLanguageOption {
  value: string;
  label: string;
  aliases: readonly string[];
  desc: string;
  icon: string;
}

export const DEFAULT_MERMAID_TEMPLATE = [
  "flowchart LR",
  "  A[开始] --> B[处理]",
  "  B --> C[完成]",
].join("\n");

export const CODE_LANGUAGE_OPTIONS: readonly CodeLanguageOption[] = [
  {
    value: "mermaid",
    label: "Mermaid 图表",
    aliases: ["mermaid", "mmd", "diagram", "flowchart", "sequence", "chart", "图表", "流程图", "时序图"],
    desc: "流程图、时序图、状态图等",
    icon: "◇",
  },
  {
    value: "js",
    label: "JavaScript",
    aliases: ["js", "javascript", "jsx", "mjs", "cjs", "node"],
    desc: "JavaScript / JSX",
    icon: "JS",
  },
  {
    value: "ts",
    label: "TypeScript",
    aliases: ["ts", "typescript", "tsx"],
    desc: "TypeScript / TSX",
    icon: "TS",
  },
  {
    value: "json",
    label: "JSON",
    aliases: ["json", "jsonc"],
    desc: "JSON 数据结构",
    icon: "{}",
  },
  {
    value: "java",
    label: "Java",
    aliases: ["java"],
    desc: "Java 源码",
    icon: "Jv",
  },
  {
    value: "python",
    label: "Python",
    aliases: ["python", "py", "py3"],
    desc: "Python 脚本",
    icon: "Py",
  },
  {
    value: "bash",
    label: "Bash / Shell",
    aliases: ["bash", "sh", "shell", "zsh", "powershell", "ps1"],
    desc: "终端命令与脚本",
    icon: "$_",
  },
  {
    value: "sql",
    label: "SQL",
    aliases: ["sql", "mysql", "postgres", "postgresql", "sqlite"],
    desc: "数据库查询语句",
    icon: "DB",
  },
  {
    value: "rust",
    label: "Rust",
    aliases: ["rust", "rs"],
    desc: "Rust 源码",
    icon: "Rs",
  },
  {
    value: "go",
    label: "Go",
    aliases: ["go", "golang"],
    desc: "Go 源码",
    icon: "Go",
  },
  {
    value: "cpp",
    label: "C / C++",
    aliases: ["cpp", "c++", "c", "cxx", "h"],
    desc: "C / C++ 源码",
    icon: "C+",
  },
  {
    value: "csharp",
    label: "C#",
    aliases: ["csharp", "cs", "c#", "dotnet"],
    desc: "C# 源码",
    icon: "C#",
  },
  {
    value: "yaml",
    label: "YAML",
    aliases: ["yaml", "yml"],
    desc: "YAML 配置",
    icon: "YM",
  },
  {
    value: "html",
    label: "HTML / XML",
    aliases: ["html", "htm", "xml", "svg"],
    desc: "HTML / XML 标记",
    icon: "<>",
  },
  {
    value: "css",
    label: "CSS",
    aliases: ["css", "scss", "less"],
    desc: "样式表",
    icon: "#",
  },
  {
    value: "markdown",
    label: "Markdown",
    aliases: ["markdown", "md"],
    desc: "Markdown 文档",
    icon: "MD",
  },
  {
    value: "",
    label: "纯文本",
    aliases: ["plain", "text", "txt", "纯文本", "文本"],
    desc: "无语言标记代码块",
    icon: "Tx",
  },
];

const CODE_LANGUAGE_ALIAS_MAP: Record<string, string> = {
  mmd: "mermaid",
  javascript: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  typescript: "ts",
  tsx: "ts",
  py: "python",
  py3: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  rs: "rust",
  golang: "go",
  "c++": "cpp",
  cxx: "cpp",
  cs: "csharp",
  "c#": "csharp",
  yml: "yaml",
  htm: "html",
  md: "markdown",
  plain: "",
  text: "",
  txt: "",
};

export function normalizeCodeLanguage(raw: string | null | undefined): string {
  const clean = (raw ?? "").trim().toLowerCase();
  if (!clean) return "";
  return Object.prototype.hasOwnProperty.call(CODE_LANGUAGE_ALIAS_MAP, clean)
    ? CODE_LANGUAGE_ALIAS_MAP[clean]
    : clean;
}

export function isMermaidLanguage(language: string | null | undefined): boolean {
  return normalizeCodeLanguage(language) === "mermaid";
}

export function filterCodeLanguages(query: string): CodeLanguageOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...CODE_LANGUAGE_OPTIONS];

  const scored: { option: CodeLanguageOption; score: number; order: number }[] = [];
  CODE_LANGUAGE_OPTIONS.forEach((option, order) => {
    const val = option.value.toLowerCase();
    const label = option.label.toLowerCase();
    const desc = option.desc.toLowerCase();
    const aliases = option.aliases.map((a) => a.toLowerCase());

    let score = -1;
    if (val === q || aliases.includes(q)) {
      score = 0;
    } else if ((val && val.startsWith(q)) || aliases.some((a) => a.startsWith(q))) {
      score = 1;
    } else if (label.startsWith(q)) {
      score = 2;
    } else if (
      (val && val.includes(q)) ||
      aliases.some((a) => a.includes(q)) ||
      label.includes(q) ||
      desc.includes(q)
    ) {
      score = 3;
    }

    if (score >= 0) {
      scored.push({ option, score, order });
    }
  });

  scored.sort((a, b) => a.score - b.score || a.order - b.order);
  return scored.map((item) => item.option);
}

export function matchCodeFenceTrigger(textBeforeCaret: string): { token: string; query: string } | null {
  const match = textBeforeCaret.match(/^(```([a-zA-Z0-9_+#\u4e00-\u9fff-]+))$/);
  if (!match) return null;
  return {
    token: match[1],
    query: match[2],
  };
}
