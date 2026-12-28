import { Node, mergeAttributes, type MarkdownToken, type MarkdownTokenizer } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    details: {
      insertDetails: (options?: { summary?: string; open?: boolean }) => ReturnType;
      unsetDetails: () => ReturnType;
    };
  }
}

export interface DetailsStorage {
  autoOpenNonce: number;
  autoOpenPos: number | null;
}

export interface ExtractedDetailsBlock {
  raw: string;
  open: boolean;
  summaryRaw: string;
  bodyRaw: string;
}

interface DetailsMarkdownToken extends MarkdownToken {
  type: "details";
  raw: string;
  open: boolean;
  summaryRaw: string;
  summaryTokens: MarkdownToken[];
  bodyTokens: MarkdownToken[];
}

const DETAILS_OPEN_LINE_RE = /^[ \t]{0,3}<details(?:\s([^>]*))?>/i;
const DETAILS_START_SEARCH_RE = /(?:^|\n)[ \t]{0,3}<details(?:\s[^>]*)?>/i;
const SUMMARY_BLOCK_RE = /^[\t \r\n]*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary\s*>/i;

export function parseDetailsOpenAttr(attrStr: string | undefined): boolean {
  if (!attrStr) return false;
  const match = attrStr.match(/(?:^|\s)open(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?(?=\s|$)/i);
  if (!match) return false;
  const value = match[1] ?? match[2] ?? match[3];
  if (value === undefined) return true;
  const clean = value.trim().toLowerCase();
  return clean !== "false" && clean !== "0";
}

function stripOuterBlankLines(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end).join("\n");
}

function normalizeSummaryMarkdown(raw: string): string {
  const collapsed = raw.replace(/\r\n/g, "\n").replace(/\n+/g, " ").trim();
  if (!collapsed) return "";

  // Preserve inline code spans verbatim while converting simple inline HTML tags
  // commonly copied from GitHub/HTML summaries into equivalent Markdown syntax.
  let sentinel = "\uE010";
  while (collapsed.includes(sentinel)) sentinel += "\uE010";
  const saved: string[] = [];
  const protect = (text: string): string => {
    const idx = saved.length;
    saved.push(text);
    return `${sentinel}${idx}\uE011`;
  };

  let out = "";
  let i = 0;
  while (i < collapsed.length) {
    if (collapsed[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < collapsed.length && collapsed[i + tickLen] === "`") tickLen += 1;
      const ticks = "`".repeat(tickLen);
      let searchFrom = i + tickLen;
      let closeIdx = -1;
      while (searchFrom < collapsed.length) {
        const found = collapsed.indexOf(ticks, searchFrom);
        if (found === -1) break;
        const beforeOk = found === 0 || collapsed[found - 1] !== "`";
        const afterOk = found + tickLen >= collapsed.length || collapsed[found + tickLen] !== "`";
        if (beforeOk && afterOk) {
          closeIdx = found;
          break;
        }
        searchFrom = found + 1;
      }
      if (closeIdx !== -1) {
        out += protect(collapsed.slice(i, closeIdx + tickLen));
        i = closeIdx + tickLen;
        continue;
      }
      out += ticks;
      i += tickLen;
      continue;
    }
    out += collapsed[i];
    i += 1;
  }

  out = out
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_, inner: string) => {
      const clean = inner.trim();
      return clean ? `\`${clean}\`` : "";
    })
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)\s*>/gi, "**$1**")
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)\s*>/gi, "*$1*")
    .replace(/<(?:del|s|strike)\b[^>]*>([\s\S]*?)<\/(?:del|s|strike)\s*>/gi, "~~$1~~")
    .replace(/<mark\b[^>]*>([\s\S]*?)<\/mark\s*>/gi, "==$1==")
    .replace(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (_, d1, d2, d3, label) => {
      const href = (d1 ?? d2 ?? d3 ?? "").trim();
      const text = String(label ?? "").trim();
      return href ? `[${text || href}](${href})` : text;
    })
    .replace(/<\/?(?:h[1-6]|p|div|span)\b[^>]*>/gi, "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (saved.length > 0) {
    const tokenRe = new RegExp(`${sentinel}(\\d+)\uE011`, "g");
    out = out.replace(tokenRe, (_, rawIdx: string) => saved[Number(rawIdx)] ?? "");
  }

  return out;
}

/**
 * Scan from index 0 of `src` for a balanced `<details>...</details>` block,
 * respecting nested `<details>` blocks, fenced code blocks, inline code spans,
 * and HTML comments so literal `</details>` examples do not prematurely close it.
 */
export function extractDetailsBlock(src: string): ExtractedDetailsBlock | null {
  const openMatch = DETAILS_OPEN_LINE_RE.exec(src);
  if (!openMatch) return null;

  const openTagEnd = openMatch[0].length;
  const open = parseDetailsOpenAttr(openMatch[1]);

  let depth = 1;
  let pos = openTagEnd;
  let atLineStart = false;
  let fenceChar = "";
  let fenceLen = 0;
  let inComment = false;

  while (pos < src.length) {
    if (inComment) {
      const commentEnd = src.indexOf("-->", pos);
      if (commentEnd === -1) return null;
      pos = commentEnd + 3;
      atLineStart = false;
      continue;
    }

    if (atLineStart) {
      const lineEndIdx = src.indexOf("\n", pos);
      const lineEnd = lineEndIdx === -1 ? src.length : lineEndIdx;
      const line = src.slice(pos, lineEnd);
      const quoteStripped = line.replace(/^(?:\s*>\s?)+/, "");
      const trimmed = quoteStripped.trim();

      if (fenceChar) {
        const closeFence = trimmed.match(/^(`{3,}|~{3,})[ \t\r]*$/);
        if (closeFence && closeFence[1][0] === fenceChar && closeFence[1].length >= fenceLen) {
          fenceChar = "";
          fenceLen = 0;
        }
        pos = lineEndIdx === -1 ? src.length : lineEndIdx + 1;
        atLineStart = true;
        continue;
      }

      const openFence = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
      if (openFence && !(openFence[1][0] === "`" && openFence[2].includes("`"))) {
        fenceChar = openFence[1][0];
        fenceLen = openFence[1].length;
        pos = lineEndIdx === -1 ? src.length : lineEndIdx + 1;
        atLineStart = true;
        continue;
      }
      atLineStart = false;
    }

    if (fenceChar) {
      const nextNl = src.indexOf("\n", pos);
      if (nextNl === -1) return null;
      pos = nextNl + 1;
      atLineStart = true;
      continue;
    }

    const ch = src[pos];
    if (ch === "\n") {
      pos += 1;
      atLineStart = true;
      continue;
    }

    if (ch === "`") {
      let tickLen = 1;
      while (pos + tickLen < src.length && src[pos + tickLen] === "`") tickLen += 1;
      const ticks = "`".repeat(tickLen);
      const lineEndIdx = src.indexOf("\n", pos + tickLen);
      const searchLimit = lineEndIdx === -1 ? src.length : lineEndIdx;
      let searchFrom = pos + tickLen;
      let closeIdx = -1;
      while (searchFrom < searchLimit) {
        const found = src.indexOf(ticks, searchFrom);
        if (found === -1 || found >= searchLimit) break;
        const beforeOk = found === 0 || src[found - 1] !== "`";
        const afterOk = found + tickLen >= src.length || src[found + tickLen] !== "`";
        if (beforeOk && afterOk) {
          closeIdx = found;
          break;
        }
        searchFrom = found + 1;
      }
      if (closeIdx !== -1) {
        pos = closeIdx + tickLen;
      } else {
        pos += tickLen;
      }
      continue;
    }

    if (ch === "<") {
      if (src.startsWith("<!--", pos)) {
        inComment = true;
        pos += 4;
        continue;
      }

      const rest = src.slice(pos);
      const closeMatch = /^<\/details\s*>/i.exec(rest);
      if (closeMatch) {
        depth -= 1;
        if (depth === 0) {
          const closeStart = pos;
          const closeEnd = pos + closeMatch[0].length;
          const trailingMatch = /^[ \t]*(?:\r?\n|$)/.exec(src.slice(closeEnd));
          const rawEnd = closeEnd + (trailingMatch ? trailingMatch[0].length : 0);
          const innerRaw = src.slice(openTagEnd, closeStart);

          let summaryRaw = "";
          let bodySource = innerRaw;
          const summaryMatch = SUMMARY_BLOCK_RE.exec(innerRaw);
          if (summaryMatch) {
            summaryRaw = normalizeSummaryMarkdown(summaryMatch[1] ?? "");
            bodySource = innerRaw.slice(summaryMatch[0].length);
          }

          return {
            raw: src.slice(0, rawEnd),
            open,
            summaryRaw,
            bodyRaw: stripOuterBlankLines(bodySource),
          };
        }
        pos += closeMatch[0].length;
        continue;
      }

      const nestedOpenMatch = /^<details(?:\s[^>]*)?>/i.exec(rest);
      if (nestedOpenMatch && !/\/>\s*$/.test(nestedOpenMatch[0])) {
        depth += 1;
        pos += nestedOpenMatch[0].length;
        continue;
      }
    }

    pos += 1;
  }

  return null;
}

function findAncestorDepth(state: EditorState, nodeName: string): number {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 0; d -= 1) {
    if ($from.node(d).type.name === nodeName) return d;
  }
  return -1;
}

function isDetailsContentEmpty(contentNode: { childCount: number; firstChild: { type: { name: string }; content: { size: number } } | null }): boolean {
  if (contentNode.childCount !== 1) return false;
  const first = contentNode.firstChild;
  return Boolean(first && first.type.name === "paragraph" && first.content.size === 0);
}

export const DetailsSummary = Node.create({
  name: "detailsSummary",
  content: "inline*",
  defining: true,
  isolating: true,
  selectable: false,

  parseHTML() {
    return [{ tag: 'div[data-type="details-summary"]' }, { tag: "summary" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "details-summary",
        class: "dw-rt-details-summary",
      }),
      0,
    ];
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const summaryDepth = findAncestorDepth(state, "detailsSummary");
        if (summaryDepth < 0) return false;
        const detailsDepth = summaryDepth - 1;
        if (detailsDepth < 0 || state.selection.$from.node(detailsDepth).type.name !== "details") {
          return false;
        }

        const detailsNode = state.selection.$from.node(detailsDepth);
        const detailsPos = state.selection.$from.before(detailsDepth);
        const summaryNode = detailsNode.child(0);
        const contentPos = detailsPos + 1 + summaryNode.nodeSize;
        const targetPos = Math.min(state.doc.content.size, contentPos + 2);

        const tr = state.tr;
        tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos)));
        tr.setMeta("detailsRevealPos", detailsPos);
        tr.scrollIntoView();
        view.dispatch(tr);
        return true;
      },

      Backspace: () => {
        const { state } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parent.type.name !== "detailsSummary" || $from.parentOffset !== 0) {
          return false;
        }
        return this.editor.commands.unsetDetails();
      },
    };
  },
});

export const DetailsContent = Node.create({
  name: "detailsContent",
  content: "block+",
  defining: true,
  isolating: true,
  selectable: false,

  parseHTML() {
    return [{ tag: 'div[data-type="details-content"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "details-content",
        class: "dw-rt-details-content",
      }),
      0,
    ];
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parent.type.name !== "paragraph" || $from.parent.content.size !== 0) {
          return false;
        }
        const contentDepth = $from.depth - 1;
        if (contentDepth < 1 || $from.node(contentDepth).type.name !== "detailsContent") {
          return false;
        }
        const detailsDepth = contentDepth - 1;
        if ($from.node(detailsDepth).type.name !== "details") {
          return false;
        }
        const contentNode = $from.node(contentDepth);
        const indexInContent = $from.index(contentDepth);
        if (contentNode.childCount < 2 || indexInContent !== contentNode.childCount - 1) {
          return false;
        }

        const paragraphStart = $from.before($from.depth);
        const paragraphEnd = $from.after($from.depth);
        const detailsEnd = $from.after(detailsDepth);
        const paragraphType = state.schema.nodes.paragraph;
        if (!paragraphType) return false;

        const tr = state.tr;
        tr.delete(paragraphStart, paragraphEnd);
        const mappedAfterDetails = tr.mapping.map(detailsEnd);
        tr.insert(mappedAfterDetails, paragraphType.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(mappedAfterDetails + 1)));
        tr.scrollIntoView();
        view.dispatch(tr);
        return true;
      },

      "Mod-Enter": () => {
        const { state, view } = this.editor;
        const detailsDepth = findAncestorDepth(state, "details");
        if (detailsDepth < 0) return false;
        const paragraphType = state.schema.nodes.paragraph;
        if (!paragraphType) return false;
        const afterDetails = state.selection.$from.after(detailsDepth);
        const tr = state.tr.insert(afterDetails, paragraphType.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(afterDetails + 1)));
        tr.scrollIntoView();
        view.dispatch(tr);
        return true;
      },
    };
  },
});

const detailsMarkdownTokenizer: MarkdownTokenizer = {
  name: "details",
  level: "block",
  start(src: string) {
    const match = DETAILS_START_SEARCH_RE.exec(src);
    if (!match) return -1;
    return match[0].startsWith("\n") ? match.index + 1 : match.index;
  },
  tokenize(src, _tokens, lexer): DetailsMarkdownToken | undefined {
    const extracted = extractDetailsBlock(src);
    if (!extracted) return undefined;
    const summaryTokens = extracted.summaryRaw ? lexer.inlineTokens(extracted.summaryRaw) : [];
    const bodyTokens = extracted.bodyRaw ? lexer.blockTokens(extracted.bodyRaw) : [];
    return {
      type: "details",
      raw: extracted.raw,
      open: extracted.open,
      summaryRaw: extracted.summaryRaw,
      summaryTokens,
      bodyTokens,
    };
  },
};

export const Details = Node.create({
  name: "details",
  group: "block",
  content: "detailsSummary detailsContent",
  defining: true,
  isolating: true,

  addStorage(): DetailsStorage {
    return {
      autoOpenNonce: 0,
      autoOpenPos: null,
    };
  },

  addAttributes() {
    return {
      open: {
        default: false,
        parseHTML: (element: HTMLElement) => {
          if (element.tagName.toLowerCase() === "details") {
            if (!element.hasAttribute("open")) return false;
            const val = (element.getAttribute("open") ?? "").trim().toLowerCase();
            return val !== "false" && val !== "0";
          }
          return element.getAttribute("data-open") === "true";
        },
        renderHTML: (attributes: { open?: boolean }) => ({
          "data-open": attributes.open ? "true" : "false",
        }),
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="details"]' },
      { tag: "details" },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "details",
        class: "dw-rt-details",
      }),
      0,
    ];
  },

  markdownTokenName: "details",
  markdownTokenizer: detailsMarkdownTokenizer,

  parseMarkdown: (token, helpers) => {
    const detailsToken = token as DetailsMarkdownToken;
    const summaryContent =
      Array.isArray(detailsToken.summaryTokens) && detailsToken.summaryTokens.length > 0
        ? helpers.parseInline(detailsToken.summaryTokens)
        : [];
    const parseBlockChildren = helpers.parseBlockChildren ?? helpers.parseChildren;
    const parsedBody =
      Array.isArray(detailsToken.bodyTokens) && detailsToken.bodyTokens.length > 0
        ? parseBlockChildren(detailsToken.bodyTokens)
        : [];
    const bodyNodes = Array.isArray(parsedBody) ? parsedBody : parsedBody ? [parsedBody] : [];
    const contentNodes =
      bodyNodes.length > 0 ? bodyNodes : [helpers.createNode("paragraph", undefined, [])];

    return helpers.createNode("details", { open: Boolean(detailsToken.open) }, [
      helpers.createNode("detailsSummary", undefined, summaryContent),
      helpers.createNode("detailsContent", undefined, contentNodes),
    ]);
  },

  renderMarkdown: (node, helpers) => {
    const children = Array.isArray(node.content) ? node.content : [];
    const summaryNode = children.find((child) => child.type === "detailsSummary");
    const contentNode = children.find((child) => child.type === "detailsContent");

    const summaryText = summaryNode
      ? helpers.renderChildren(summaryNode.content || []).replace(/\r?\n/g, " ").trim()
      : "";
    const bodyText = contentNode
      ? helpers.renderChildren(contentNode.content || [], "\n\n")
      : "";

    const openTag = node.attrs?.open ? "<details open>" : "<details>";
    const summaryLine = `<summary>${summaryText}</summary>`;
    const trimmedBody = bodyText.replace(/^\n+|\n+$/g, "");

    if (!trimmedBody) {
      return `${openTag}\n${summaryLine}\n\n</details>`;
    }
    return `${openTag}\n${summaryLine}\n\n${trimmedBody}\n\n</details>`;
  },

  addCommands() {
    return {
      insertDetails:
        (options) =>
        ({ state, tr, dispatch }) => {
          const { schema, selection } = state;
          const detailsType = schema.nodes.details;
          const summaryType = schema.nodes.detailsSummary;
          const contentType = schema.nodes.detailsContent;
          const paragraphType = schema.nodes.paragraph;
          if (!detailsType || !summaryType || !contentType || !paragraphType) return false;

          // Prevent nesting a details block inside a summary line
          if (findAncestorDepth(state, "detailsSummary") >= 0) return false;

          const open = Boolean(options?.open);
          const summaryText = options?.summary ?? "";
          const summaryNode = summaryType.create(
            null,
            summaryText ? [schema.text(summaryText)] : [],
          );

          if (!dispatch) return true;

          let insertPos = selection.from;
          let detailsNode: ProseMirrorNode | null = null;

          if (!selection.empty) {
            const range = selection.$from.blockRange(selection.$to);
            if (range && range.depth >= 0) {
              const collected: ProseMirrorNode[] = [];
              const parent = range.parent;
              for (let idx = range.startIndex; idx < range.endIndex; idx += 1) {
                collected.push(parent.child(idx));
              }
              const validBlocks = collected.filter((child) => child.isBlock);
              if (validBlocks.length > 0 && contentType.validContent(Fragment.fromArray(validBlocks))) {
                const startPos = range.start;
                const endPos = range.end;
                detailsNode = detailsType.create(
                  { open },
                  [summaryNode, contentType.create(null, validBlocks)],
                );
                tr.replaceRangeWith(startPos, endPos, detailsNode);
                insertPos = startPos;
              }
            }
          }

          if (!detailsNode) {
            const { $from } = selection;
            const currentBlock = $from.parent;
            detailsNode = detailsType.create(
              { open },
              [summaryNode, contentType.create(null, [paragraphType.create()])],
            );

            if (
              selection.empty &&
              currentBlock.type === paragraphType &&
              currentBlock.content.size === 0 &&
              $from.depth >= 1
            ) {
              const blockStart = $from.before($from.depth);
              const blockEnd = $from.after($from.depth);
              tr.replaceRangeWith(blockStart, blockEnd, detailsNode);
              insertPos = blockStart;
            } else {
              tr.replaceSelectionWith(detailsNode);
              insertPos = Math.max(0, tr.selection.from - detailsNode.nodeSize);
              const resolved = tr.doc.resolve(Math.min(insertPos, tr.doc.content.size));
              if (resolved.nodeAfter?.type !== detailsType) {
                // Find the inserted details node near the selection
                tr.doc.nodesBetween(
                  Math.max(0, tr.selection.from - detailsNode.nodeSize - 4),
                  Math.min(tr.doc.content.size, tr.selection.to + 4),
                  (node, pos) => {
                    if (node.type === detailsType) {
                      insertPos = pos;
                      return false;
                    }
                    return true;
                  },
                );
              }
            }
          }

          const summaryCursorPos = Math.min(tr.doc.content.size, insertPos + 2 + summaryText.length);
          tr.setSelection(TextSelection.near(tr.doc.resolve(summaryCursorPos)));
          tr.setMeta("detailsRevealPos", insertPos);
          this.storage.autoOpenPos = insertPos;
          this.storage.autoOpenNonce += 1;
          tr.scrollIntoView();
          dispatch(tr);
          return true;
        },

      unsetDetails:
        () =>
        ({ state, tr, dispatch }) => {
          const detailsDepth = findAncestorDepth(state, "details");
          if (detailsDepth < 0) return false;

          const { schema, selection } = state;
          const paragraphType = schema.nodes.paragraph;
          if (!paragraphType) return false;

          const detailsNode = selection.$from.node(detailsDepth);
          const detailsPos = selection.$from.before(detailsDepth);
          const detailsEnd = selection.$from.after(detailsDepth);

          const summaryNode = detailsNode.child(0);
          const contentNode = detailsNode.child(1);

          if (!dispatch) return true;

          const replacementNodes: ProseMirrorNode[] = [];
          const hasSummary = summaryNode.content.size > 0;
          const contentEmpty = isDetailsContentEmpty(contentNode);

          if (hasSummary) {
            replacementNodes.push(paragraphType.create(null, summaryNode.content));
          }
          if (!contentEmpty || !hasSummary) {
            contentNode.forEach((child) => {
              replacementNodes.push(child);
            });
          }

          const fragment = Fragment.fromArray(replacementNodes);
          tr.replaceWith(detailsPos, detailsEnd, fragment);
          const cursorPos = Math.min(tr.doc.content.size, detailsPos + 1);
          tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
          tr.scrollIntoView();
          dispatch(tr);
          return true;
        },
    };
  },
});

export const MarkdownDetailsExtensions = [Details, DetailsSummary, DetailsContent];
