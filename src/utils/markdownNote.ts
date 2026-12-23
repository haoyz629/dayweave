export type MarkdownInlineToken =
  | { type: "text"; text: string }
  | { type: "strong"; text: string }
  | { type: "em"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; label: string; url: string };

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3; tokens: MarkdownInlineToken[] }
  | { type: "paragraph"; tokens: MarkdownInlineToken[] }
  | { type: "blockquote"; tokens: MarkdownInlineToken[] }
  | { type: "ul"; items: MarkdownInlineToken[][] }
  | { type: "ol"; items: MarkdownInlineToken[][] }
  | { type: "checklist"; items: { lineIndex: number; done: boolean; tokens: MarkdownInlineToken[] }[] }
  | { type: "code"; lang: string; code: string };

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

export function parseInlineMarkdown(raw: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = [];
  const pattern =
    /(`[^`\n]+`)|(\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))|(\*\*([^*\n]+)\*\*)|(\*([^*\n]+)\*)|(https?:\/\/[^\s<>\u3000-\u303F\uFF00-\uFFEF\u4E00-\u9FFF]+)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", text: raw.slice(lastIndex, match.index) });
    }
    if (match[1]) {
      tokens.push({ type: "code", text: match[1].slice(1, -1) });
    } else if (match[2]) {
      tokens.push({ type: "link", label: match[3], url: match[4] });
    } else if (match[5]) {
      tokens.push({ type: "strong", text: match[6] });
    } else if (match[7]) {
      tokens.push({ type: "em", text: match[8] });
    } else if (match[9]) {
      const { url, trailing } = trimUrlTrailing(match[9]);
      if (url.length > 8) {
        tokens.push({ type: "link", label: url, url });
        if (trailing) tokens.push({ type: "text", text: trailing });
      } else {
        tokens.push({ type: "text", text: match[9] });
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < raw.length) {
    tokens.push({ type: "text", text: raw.slice(lastIndex) });
  }
  return tokens;
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const normalized = (raw ?? "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let inCode = false;
  let codeLang = "";
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith("```")) {
      if (!inCode) {
        inCode = true;
        codeLang = trimmed.slice(3).trim();
        codeLines = [];
      } else {
        blocks.push({ type: "code", lang: codeLang || "text", code: codeLines.join("\n") });
        inCode = false;
        codeLang = "";
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) continue;

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length as 1 | 2 | 3,
        tokens: parseInlineMarkdown(headingMatch[2]),
      });
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      blocks.push({
        type: "blockquote",
        tokens: parseInlineMarkdown(quoteMatch[1]),
      });
      continue;
    }

    const checkMatch = line.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (checkMatch) {
      const item = {
        lineIndex: i,
        done: checkMatch[1].toLowerCase() === "x",
        tokens: parseInlineMarkdown(checkMatch[2]),
      };
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "checklist") {
        prev.items.push(item);
      } else {
        blocks.push({ type: "checklist", items: [item] });
      }
      continue;
    }

    const ulMatch = line.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      const tokens = parseInlineMarkdown(ulMatch[1]);
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "ul") {
        prev.items.push(tokens);
      } else {
        blocks.push({ type: "ul", items: [tokens] });
      }
      continue;
    }

    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      const tokens = parseInlineMarkdown(olMatch[1]);
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "ol") {
        prev.items.push(tokens);
      } else {
        blocks.push({ type: "ol", items: [tokens] });
      }
      continue;
    }

    blocks.push({
      type: "paragraph",
      tokens: parseInlineMarkdown(line),
    });
  }

  if (inCode) {
    blocks.push({ type: "code", lang: codeLang || "text", code: codeLines.join("\n") });
  }

  return blocks;
}

export function toggleMarkdownChecklistLine(content: string, lineIndex: number): string {
  const hasCrlf = content.includes("\r\n");
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lineIndex < 0 || lineIndex >= lines.length) return content;
  lines[lineIndex] = lines[lineIndex].replace(/^([-*]\s+\[)([ xX])(\]\s+)/, (_, p1, mark, p3) => {
    return `${p1}${mark.toLowerCase() === "x" ? " " : "x"}${p3}`;
  });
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

export function getNoteDisplayTitle(note: { title: string; content: string }): string {
  const title = note.title.trim();
  if (title) return title;
  const firstLine = note.content
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/^#+\s*/, "")
        .replace(/^[-*]\s+\[[ xX]\]\s*/, "")
        .replace(/^[-*]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/^>\s*/, "")
        .replace(/^[-*_]{3,}$/, "")
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
        .replace(/(\*\*|~~|==)([^*~=]+)\1/g, "$2")
        .replace(/`([^`]+)`/g, "$1")
        .trim(),
    )
    .find(Boolean);
  return firstLine || "未命名便签";
}

export function getNoteExcerpt(content: string): string {
  const cleaned = (content ?? "")
    .replace(/```[\s\S]*?```/g, "[代码片段]")
    .replace(/^\s*\|?[-:\s|]+\|?\s*$/gm, " ")
    .replace(/^#+\s*/gm, "")
    .replace(/^[-*]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^[-*]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^[-*_]{3,}$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/==([^=]+)==/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "暂无内容";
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
    const check = line.match(/^\s*[-*]\s+\[([ xX])\]\s+/);
    if (check) {
      tasksTotal += 1;
      if (check[1].toLowerCase() === "x") tasksDone += 1;
    }
  }

  const plain = normalized
    .replace(/```[^\n]*\n?/g, "")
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
    /^\|.+\|\s*\n\|[\s:|-]+\|/m.test(trimmed) ||
    /\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)/.test(trimmed) ||
    /(\*\*[^*\n]+\*\*|~~[^~\n]+~~|==[^=\n]+==|`[^`\n]+`)/.test(trimmed)
  );
}
