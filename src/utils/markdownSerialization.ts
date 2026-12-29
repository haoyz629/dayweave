import {
  type AnyExtension,
  type JSONContent,
  type MarkdownToken,
  parseIndentedBlocks,
  renderNestedMarkdownContent,
} from "@tiptap/core";
import { ListItem, TaskItem, TaskList, getListMarker } from "@tiptap/extension-list";
import Paragraph from "@tiptap/extension-paragraph";
import { Markdown, MarkdownManager, assumeContentType } from "@tiptap/markdown";
import type { marked } from "marked";

const EMPTY_PLACEHOLDER = "&nbsp;";
const NBSP_CHAR = "\u00A0";

const HTML_ENTITY_START_RE = /&(?=(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|(?:lt|gt|quot|amp|nbsp));)/g;

const HTML_TAG_OR_AUTOLINK_RE =
  /<(?:!--[\s\S]*?-->|!--|![A-Za-z][^<>]*>|\?[\s\S]*?\?>|[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>|[^\s<>]+@[^\s<>]+>|\/?([a-zA-Z][\w-]*)(?:\s+[a-zA-Z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>)/g;

const TASK_ITEM_START_RE = /^\s*[-+*]\s+\[([ xX])\](?:[ \t]+|$)/;
const TASK_ITEM_LINE_RE = /^(\s*)([-+*])\s+\[([ xX])\](?:[ \t]+(.*)|[ \t]*)$/;

interface PatchableMarkdownManager {
  codeTypes?: Set<string>;
  isUnrecognizedHtml?: (html: string) => boolean;
  escapeMarkdownSyntax?: (text: string) => string;
  encodeTextForMarkdown?: (text: string, node: JSONContent, parentNode?: JSONContent) => string;
}

function isEmptyPlaceholderTokenList(
  tokens: MarkdownToken[] | undefined,
  parsedContent: JSONContent[] | undefined,
): boolean {
  if (!Array.isArray(tokens) || tokens.length !== 1) return false;
  if (!Array.isArray(parsedContent) || parsedContent.length !== 1) return false;
  const tok = tokens[0];
  const node = parsedContent[0];
  if (tok?.type !== "text" || node?.type !== "text") return false;
  const raw = String(tok.raw ?? "").trim();
  const nodeText = String(node.text ?? "");
  const rawIsNbsp = raw === EMPTY_PLACEHOLDER || raw === NBSP_CHAR;
  const nodeIsNbsp = nodeText === EMPTY_PLACEHOLDER || nodeText === NBSP_CHAR;
  return rawIsNbsp && nodeIsNbsp;
}

/**
 * Encode only the `&` / `<` / `>` sequences that would otherwise be decoded as
 * HTML entities, parsed as recognized HTML/autolink syntax, or collide with
 * empty-item placeholders on roundtrip. Ordinary prose like `redis & mq`,
 * `R&D`, `a -> b`, `1 < 2 && 3 > 2`, and `List<User>` stays clean in source.
 */
export function encodeMinimalHtmlEntities(
  text: string,
  isUnrecognizedTag?: (html: string) => boolean,
): string {
  if (!text) return text;
  const ampSafe = text.replace(HTML_ENTITY_START_RE, "&amp;");
  return ampSafe.replace(HTML_TAG_OR_AUTOLINK_RE, (match, tagName?: string) => {
    if (tagName && isUnrecognizedTag?.(`<${tagName}>`)) {
      return match;
    }
    if (match.endsWith(">")) {
      return `&lt;${match.slice(1, -1)}&gt;`;
    }
    return `&lt;${match.slice(1)}`;
  });
}

/**
 * Ephemerally normalize empty bullet lines (`- `, `  - `, `  -`) into
 * `  - &nbsp;` only while feeding input to `marked`, so empty nested or
 * top-level bullet items parse reliably without turning into setext headings
 * or literal `"- "` paragraphs — while keeping stored Markdown free of `&nbsp;`.
 */
export function preprocessEmptyBulletLines(markdown: string): string {
  if (!markdown) return markdown;
  const lines = markdown.split("\n");
  let fenceChar = "";
  let fenceLen = 0;
  let inList = false;
  let prevKind: "blank" | "list" | "other" = "blank";
  let prevQuotePrefix = "";

  const out = lines.map((rawLine) => {
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    const cr = hasCr ? "\r" : "";

    const quoteMatch = line.match(/^((?:[ \t]{0,3}>[ \t]?)*)/);
    const quotePrefix = quoteMatch ? quoteMatch[1] : "";
    const body = line.slice(quotePrefix.length);
    const trimmed = body.trim();

    if (fenceChar) {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = "";
        fenceLen = 0;
      }
      prevKind = "other";
      return rawLine;
    }

    const openMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (openMatch && !(openMatch[1][0] === "`" && openMatch[2].includes("`"))) {
      fenceChar = openMatch[1][0];
      fenceLen = openMatch[1].length;
      inList = false;
      prevKind = "other";
      return rawLine;
    }

    if (quotePrefix !== prevQuotePrefix) {
      inList = false;
      prevKind = "blank";
      prevQuotePrefix = quotePrefix;
    }

    if (!trimmed) {
      prevKind = "blank";
      return rawLine;
    }

    const wsMatch = body.match(/^([ \t]*)/);
    const ws = wsMatch ? wsMatch[1] : "";
    const indent = ws.replace(/\t/g, "    ").length;

    const emptyBullet = body.match(/^([ \t]*)([-+*])([ \t]*)$/);
    if (emptyBullet) {
      const [, leadWs, marker, trailWs] = emptyBullet;
      const isIndentedCode = !inList && indent >= 4;
      const isSetextUnderline =
        marker === "-" && trailWs.length === 0 && prevKind === "other" && indent <= 3;
      if (!isIndentedCode && !isSetextUnderline) {
        inList = true;
        prevKind = "list";
        return `${quotePrefix}${leadWs}${marker} ${EMPTY_PLACEHOLDER}${cr}`;
      }
    }

    const isListLine = /^[ \t]*(?:[-+*](?:[ \t]+|$)|\d{1,9}[.)](?:[ \t]+|$))/.test(body);
    if (isListLine) {
      inList = true;
      prevKind = "list";
    } else {
      if (indent === 0) inList = false;
      prevKind = "other";
    }
    return rawLine;
  });

  return out.join("\n");
}

function defaultEscapeMarkdownSyntax(text: string): string {
  return text.replace(/([\\`*_[\]~])/g, "\\$1");
}

export function patchMarkdownManager(manager: MarkdownManager): MarkdownManager {
  const target = manager as unknown as PatchableMarkdownManager;
  const origParse = manager.parse.bind(manager);
  const origEscape = target.escapeMarkdownSyntax?.bind(target) ?? defaultEscapeMarkdownSyntax;
  const isUnrecognized =
    typeof target.isUnrecognizedHtml === "function"
      ? target.isUnrecognizedHtml.bind(target)
      : undefined;

  manager.parse = (markdown: string) => origParse(preprocessEmptyBulletLines(markdown));

  target.encodeTextForMarkdown = (text: string, node: JSONContent, parentNode?: JSONContent) => {
    const codeTypes = target.codeTypes ?? new Set(["codeBlock", "code"]);
    const inCodeParent = parentNode?.type != null && codeTypes.has(parentNode.type);
    const hasCodeMark = (node.marks || []).some((m) =>
      codeTypes.has(typeof m === "string" ? m : m.type),
    );
    if (inCodeParent || hasCodeMark) {
      return text;
    }
    return origEscape(encodeMinimalHtmlEntities(text, isUnrecognized));
  };

  return manager;
}

export function createDayweaveMarkdownManager(options: {
  marked?: typeof marked;
  markedOptions?: Parameters<typeof marked.setOptions>[0];
  indentation?: { style?: "space" | "tab"; size?: number };
  extensions: AnyExtension[];
}): MarkdownManager {
  return patchMarkdownManager(new MarkdownManager(options));
}

export const CleanParagraph = Paragraph.extend({
  renderMarkdown: (node, h) => {
    if (!node) return "";
    const content = Array.isArray(node.content) ? node.content : [];
    if (content.length === 0) return "";
    const rendered = h.renderChildren(content);
    return rendered.replace(/^([ ]{0,3})>/gm, "$1\\>");
  },
});

const baseListItemParseMarkdown = ListItem.config.parseMarkdown;

export const CleanListItem = ListItem.extend({
  parseMarkdown: (token, helpers) => {
    const parsed = baseListItemParseMarkdown
      ? baseListItemParseMarkdown.call(
          {
            name: ListItem.name,
            options: ListItem.options,
            storage: ListItem.storage,
            parent: undefined,
          },
          token,
          helpers,
        )
      : [];
    if (!parsed || Array.isArray(parsed) || !("type" in parsed) || parsed.type !== "listItem") {
      return parsed;
    }
    const firstToken = Array.isArray(token.tokens) ? token.tokens[0] : undefined;
    if (
      firstToken &&
      firstToken.type === "text" &&
      Array.isArray(firstToken.tokens) &&
      Array.isArray(parsed.content) &&
      parsed.content[0]?.type === "paragraph" &&
      isEmptyPlaceholderTokenList(firstToken.tokens, parsed.content[0].content)
    ) {
      return {
        ...parsed,
        content: [{ type: "paragraph", content: [] }, ...parsed.content.slice(1)],
      };
    }
    return parsed;
  },
  renderMarkdown: (node, h, ctx) => {
    const getPrefix = (context: typeof ctx) => {
      if (context.parentType === "bulletList") return "- ";
      if (context.parentType === "orderedList") {
        const parentAttrs = context.meta?.parentAttrs as { start?: number; type?: string | null } | undefined;
        const start = parentAttrs?.start || 1;
        return getListMarker(parentAttrs?.type, start - 1 + (context.index || 0), ". ");
      }
      return "- ";
    };
    return renderNestedMarkdownContent(node, h, getPrefix, ctx, {
      alignNestedToPrefix: ctx?.parentType === "orderedList",
    });
  },
});

export const CleanTaskItem = TaskItem.extend({
  parseMarkdown: (token, h) => {
    const content: JSONContent[] = [];
    if (token.tokens && token.tokens.length > 0) {
      const inline = h.parseInline(token.tokens);
      content.push(
        h.createNode("paragraph", {}, isEmptyPlaceholderTokenList(token.tokens, inline) ? [] : inline),
      );
    } else if (token.text) {
      const trimmed = String(token.text).trim();
      content.push(
        h.createNode(
          "paragraph",
          {},
          trimmed === EMPTY_PLACEHOLDER || trimmed === NBSP_CHAR
            ? []
            : [h.createNode("text", { text: token.text })],
        ),
      );
    } else {
      content.push(h.createNode("paragraph", {}, []));
    }
    if (Array.isArray(token.nestedTokens) && token.nestedTokens.length > 0) {
      const nestedContent = h.parseChildren(token.nestedTokens);
      content.push(...nestedContent);
    }
    return h.createNode("taskItem", { checked: Boolean(token.checked) }, content);
  },
});

export const CleanTaskList = TaskList.extend({
  markdownTokenizer: {
    name: "taskList",
    level: "block",
    start(src: string) {
      const idx = src.match(TASK_ITEM_START_RE)?.index;
      return idx !== undefined ? idx : -1;
    },
    tokenize(src, _tokens, lexer) {
      const parseTaskListContent = (content: string): MarkdownToken[] => {
        const nestedResult = parseIndentedBlocks(
          content,
          {
            itemPattern: TASK_ITEM_LINE_RE,
            extractItemData: (match) => ({
              indentLevel: match[1].length,
              mainContent: match[4] ?? "",
              checked: match[3].toLowerCase() === "x",
            }),
            createToken: (data, nestedTokens) => ({
              type: "taskItem",
              raw: "",
              mainContent: data.mainContent,
              indentLevel: data.indentLevel,
              checked: data.checked,
              text: data.mainContent,
              tokens: lexer.inlineTokens(data.mainContent),
              nestedTokens,
            }),
            customNestedParser: parseTaskListContent,
          },
          lexer,
        );
        if (nestedResult) {
          const taskListToken: MarkdownToken = {
            type: "taskList",
            raw: nestedResult.raw,
            items: nestedResult.items,
          };
          const remainder = content.slice(nestedResult.raw.length);
          if (remainder.trim()) {
            return [taskListToken, ...lexer.blockTokens(remainder)];
          }
          return [taskListToken];
        }
        return lexer.blockTokens(content);
      };

      const result = parseIndentedBlocks(
        src,
        {
          itemPattern: TASK_ITEM_LINE_RE,
          extractItemData: (match) => ({
            indentLevel: match[1].length,
            mainContent: match[4] ?? "",
            checked: match[3].toLowerCase() === "x",
          }),
          createToken: (data, nestedTokens) => ({
            type: "taskItem",
            raw: "",
            mainContent: data.mainContent,
            indentLevel: data.indentLevel,
            checked: data.checked,
            text: data.mainContent,
            tokens: lexer.inlineTokens(data.mainContent),
            nestedTokens,
          }),
          customNestedParser: parseTaskListContent,
        },
        lexer,
      );
      if (!result) return undefined;
      return {
        type: "taskList",
        raw: result.raw,
        items: result.items,
      };
    },
  },
});

export const DayweaveMarkdown = Markdown.extend({
  addStorage() {
    return {
      manager: createDayweaveMarkdownManager({
        indentation: this.options.indentation,
        marked: this.options.marked,
        markedOptions: this.options.markedOptions,
        extensions: [],
      }),
    };
  },
  onBeforeCreate() {
    if (this.editor.markdown) {
      console.error(
        "[tiptap][markdown]: There is already a `markdown` property on the editor instance. This might lead to unexpected behavior.",
      );
      return;
    }
    const baseExtensions = (
      this.editor.extensionManager as unknown as { baseExtensions: AnyExtension[] }
    ).baseExtensions;
    const manager = createDayweaveMarkdownManager({
      indentation: this.options.indentation,
      marked: this.options.marked,
      markedOptions: this.options.markedOptions,
      extensions: baseExtensions,
    });
    this.storage.manager = manager;
    this.editor.markdown = manager;
    this.editor.getMarkdown = () => manager.serialize(this.editor.getJSON());

    if (!this.editor.options.contentType) return;
    if (assumeContentType(this.editor.options.content, this.editor.options.contentType) !== "markdown") {
      return;
    }
    if (typeof this.editor.options.content !== "string") {
      throw new Error(
        '[tiptap][markdown]: The `contentType` option is set to "markdown", but the initial content is not a string. Please provide the initial content as a markdown string.',
      );
    }
    const json = manager.parse(this.editor.options.content);
    if (json.content?.length) {
      this.editor.options.content = json;
    }
  },
});
