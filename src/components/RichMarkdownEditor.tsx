import {
  type CSSProperties,
  type ReactNode,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Extension } from "@tiptap/core";
import {
  EditorContent,
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type Editor,
  type NodeViewProps,
} from "@tiptap/react";
import { AllSelection, NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import CodeBlock from "@tiptap/extension-code-block";
import Highlight from "@tiptap/extension-highlight";
import { formatPrimaryShortcut, formatRedoShortcut } from "../utils/platform";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import {
  CleanListItem,
  CleanParagraph,
  CleanTaskItem,
  CleanTaskList,
  DayweaveMarkdown,
} from "../utils/markdownSerialization";
import { openExternalUrl } from "../tauri";
import { copyTextToClipboard } from "../utils/clipboard";
import {
  CODE_LANGUAGE_OPTIONS,
  DEFAULT_MERMAID_TEMPLATE,
  filterCodeLanguages,
  isMermaidLanguage,
  matchCodeFenceTrigger,
  normalizeCodeLanguage,
  shouldTreatPasteAsMarkdown,
  type CodeLanguageOption,
} from "../utils/markdownNote";
import { matchCodeFenceLine, tokenizeCodeBlock } from "../utils/codeHighlight";
import {
  Details,
  DetailsContent,
  DetailsSummary,
  type DetailsStorage,
} from "../utils/markdownDetails";
import {
  formatMermaidError,
  getDocumentThemeSignature,
  mountMermaidSvg,
  renderMermaidDiagram,
  subscribeDocumentThemeChange,
} from "../utils/mermaidRenderer";

export interface RichMarkdownEditorHandle {
  focusStart: () => void;
  focusEnd: () => void;
  scrollToHeading: (index: number) => void;
}

interface RichMarkdownEditorProps {
  id?: string;
  noteId: string;
  value: string;
  placeholder?: string;
  readOnly?: boolean;
  variant?: "document" | "field" | "modal";
  showToolbar?: boolean;
  compact?: boolean;
  minHeight?: number;
  maxHeight?: number;
  fixedHeight?: number;
  onChange: (markdown: string) => void;
  onBlur?: () => void;
  onNotify?: (msg: string, isError?: boolean) => void;
}

function scrollMenuOptionIntoView(container: HTMLElement | null, activeIndex: number) {
  if (!container) return;
  if (activeIndex <= 0) {
    container.scrollTop = 0;
    return;
  }
  const items = container.querySelectorAll<HTMLElement>('[role="option"]');
  const active = items[activeIndex];
  if (!active) return;
  const itemTop = active.offsetTop;
  const itemBottom = itemTop + active.offsetHeight;
  const viewTop = container.scrollTop;
  const viewBottom = viewTop + container.clientHeight;
  const pad = 6;
  if (itemTop - pad < viewTop) {
    container.scrollTop = Math.max(0, itemTop - pad);
  } else if (itemBottom + pad > viewBottom) {
    container.scrollTop = itemBottom + pad - container.clientHeight;
  }
}

interface SlashCommandItem {
  id: string;
  label: string;
  desc: string;
  shortcut: string;
  keywords: string[];
  icon: string;
  run: (editor: Editor) => void;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: "h1",
    label: "一级标题",
    desc: "章节大标题",
    shortcut: "# ",
    keywords: ["h1", "heading", "title", "标题", "一级"],
    icon: "H1",
    run: (editor) => editor.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    id: "h2",
    label: "二级标题",
    desc: "小节标题",
    shortcut: "## ",
    keywords: ["h2", "heading", "标题", "二级", "小节"],
    icon: "H2",
    run: (editor) => editor.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    id: "h3",
    label: "三级标题",
    desc: "子标题",
    shortcut: "### ",
    keywords: ["h3", "heading", "标题", "三级", "子标题"],
    icon: "H3",
    run: (editor) => editor.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    id: "task",
    label: "待办清单",
    desc: "可勾选的检查项",
    shortcut: "- [ ] ",
    keywords: ["todo", "task", "check", "checklist", "清单", "待办", "勾选"],
    icon: "☑",
    run: (editor) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    id: "ul",
    label: "无序列表",
    desc: "项目符号列表",
    shortcut: "- ",
    keywords: ["ul", "bullet", "list", "列表", "无序"],
    icon: "•",
    run: (editor) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: "ol",
    label: "有序列表",
    desc: "数字编号列表",
    shortcut: "1. ",
    keywords: ["ol", "ordered", "number", "列表", "有序", "编号"],
    icon: "1.",
    run: (editor) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: "quote",
    label: "引用块",
    desc: "高亮摘录或要点说明",
    shortcut: "> ",
    keywords: ["quote", "blockquote", "引用", "摘录"],
    icon: "❝",
    run: (editor) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    id: "code",
    label: "代码块",
    desc: "命令、脚本或代码片段",
    shortcut: "```",
    keywords: ["code", "codeblock", "snippet", "代码", "命令"],
    icon: "</>",
    run: (editor) => editor.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: "mermaid",
    label: "Mermaid 图表",
    desc: "流程图、时序图、状态图等",
    shortcut: "```mermaid",
    keywords: ["mermaid", "mmd", "diagram", "flowchart", "sequence", "chart", "图表", "流程图", "时序图", "架构图"],
    icon: "◇",
    run: (editor) =>
      editor
        .chain()
        .focus()
        .insertContent({
          type: "codeBlock",
          attrs: { language: "mermaid" },
          content: [{ type: "text", text: DEFAULT_MERMAID_TEMPLATE }],
        })
        .run(),
  },
  {
    id: "table",
    label: "表格",
    desc: "插入 3×3 数据表",
    shortcut: "| |",
    keywords: ["table", "grid", "表格", "表"],
    icon: "⊞",
    run: (editor) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: "details",
    label: "折叠块",
    desc: "可展开与收起的详情区域",
    shortcut: "<details>",
    keywords: ["details", "summary", "collapse", "toggle", "fold", "accordion", "折叠", "折叠块", "展开", "收起"],
    icon: "▸",
    run: (editor) => editor.chain().focus().insertDetails().run(),
  },
  {
    id: "hr",
    label: "分割线",
    desc: "分隔不同段落主题",
    shortcut: "---",
    keywords: ["hr", "divider", "line", "分割线", "分隔"],
    icon: "―",
    run: (editor) => editor.chain().focus().setHorizontalRule().run(),
  },
];

function normalizeExternalUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function hasDocumentContent(doc: EditorState["doc"]): boolean {
  if (doc.childCount > 1) return true;
  const first = doc.firstChild;
  if (!first) return false;
  return first.type.name !== "paragraph" || first.content.size > 0;
}

function isFullDocumentSelection(state: EditorState): boolean {
  const { selection, doc } = state;
  if (selection.empty || !hasDocumentContent(doc)) return false;
  if (selection instanceof AllSelection) return true;
  if (doc.childCount <= 1) return false;
  const startPos = Selection.atStart(doc).from;
  const endPos = Selection.atEnd(doc).to;
  return selection.from <= startPos && selection.to >= endPos;
}

const SELECTION_VISUAL_PLUGIN_KEY = new PluginKey("dwSelectionVisual");
const CODE_FENCE_CUE_PLUGIN_KEY = new PluginKey("dwCodeFenceCue");
const CODE_HIGHLIGHT_PLUGIN_KEY = new PluginKey("dwCodeHighlight");
const CODE_BLOCK_ENTER_PLUGIN_KEY = new PluginKey("dwCodeBlockEnter");
const COVERABLE_BLOCK_TYPES = new Set(["codeBlock", "table", "blockquote", "horizontalRule", "details"]);

interface CodeBlockEnterStorage {
  recentCreatedPos: number | null;
  recentCreatedAt: number;
  suppressEnterAnim: boolean;
}

function countCodeBlocks(doc: EditorState["doc"]): number {
  let count = 0;
  doc.descendants((node) => {
    if (node.type.name === "codeBlock") {
      count += 1;
      return false;
    }
    return true;
  });
  return count;
}

function buildCodeHighlightDecorations(doc: EditorState["doc"]): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    const rawLang = typeof node.attrs.language === "string" ? node.attrs.language : "";
    const lang = normalizeCodeLanguage(rawLang);
    if (!lang) return false;
    const tokens = tokenizeCodeBlock(node.textContent, lang);
    const contentStart = pos + 1;
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      decos.push(
        Decoration.inline(contentStart + tok.from, contentStart + tok.to, {
          class: `dw-tok-${tok.kind}`,
        }),
      );
    }
    return false;
  });
  return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty;
}

const CodeFenceCueExtension = Extension.create({
  name: "codeFenceCue",
  addProseMirrorPlugins() {
    const editorInstance = this.editor;
    return [
      new Plugin({
        key: CODE_FENCE_CUE_PLUGIN_KEY,
        props: {
          decorations(state) {
            if (!editorInstance.isEditable) return DecorationSet.empty;
            const { selection } = state;
            if (!selection.empty) return DecorationSet.empty;
            const { $from } = selection;
            if ($from.parent.type.name !== "paragraph") return DecorationSet.empty;
            const lineText = $from.parent.textContent;
            const matched = matchCodeFenceLine(lineText);
            if (!matched) return DecorationSet.empty;

            const blockStart = $from.start();
            const decos: Decoration[] = [
              Decoration.inline(blockStart + matched.ticksFrom, blockStart + matched.ticksTo, {
                class: matched.query ? "dw-rt-fence-ticks is-with-lang" : "dw-rt-fence-ticks is-bare",
              }),
            ];
            if (matched.query) {
              decos.push(
                Decoration.inline(blockStart + matched.langFrom, blockStart + matched.langTo, {
                  class: "dw-rt-fence-lang",
                }),
              );
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

const CodeHighlightExtension = Extension.create({
  name: "codeHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: CODE_HIGHLIGHT_PLUGIN_KEY,
        state: {
          init(_, state) {
            return buildCodeHighlightDecorations(state.doc);
          },
          apply(tr, prev, _oldState, newState) {
            if (!tr.docChanged) return prev;
            return buildCodeHighlightDecorations(newState.doc);
          },
        },
        props: {
          decorations(state) {
            return CODE_HIGHLIGHT_PLUGIN_KEY.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

const SelectionVisualExtension = Extension.create({
  name: "selectionVisual",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: SELECTION_VISUAL_PLUGIN_KEY,
        props: {
          attributes(state): Record<string, string> {
            return isFullDocumentSelection(state) ? { class: "is-all-selected" } : {};
          },
          decorations(state) {
            const { selection, doc } = state;
            if (selection.empty) return DecorationSet.empty;

            const decos: Decoration[] = [];
            if (selection instanceof NodeSelection) {
              if (COVERABLE_BLOCK_TYPES.has(selection.node.type.name)) {
                decos.push(
                  Decoration.node(selection.from, selection.to, {
                    class: "is-selection-covered",
                  }),
                );
              }
              return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty;
            }

            if (isFullDocumentSelection(state)) {
              return DecorationSet.empty;
            }

            const { from, to } = selection;
            doc.nodesBetween(from, to, (node, pos) => {
              if (!COVERABLE_BLOCK_TYPES.has(node.type.name)) return true;
              const nodeEnd = pos + node.nodeSize;
              const fullyCovered =
                node.type.name === "codeBlock" || node.type.name === "details"
                  ? from <= pos && to >= nodeEnd
                  : from <= pos + 1 && to >= nodeEnd - 1;
              if (fullyCovered) {
                decos.push(Decoration.node(pos, nodeEnd, { class: "is-selection-covered" }));
                return false;
              }
              return true;
            });

            return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

function getUniformBlockKind(editor: Editor): string | "mixed" {
  const { selection, doc } = editor.state;
  const toKind = (node: { type: { name: string }; attrs?: Record<string, unknown> }): string => {
    if (node.type.name === "heading") {
      return `heading:${Number(node.attrs?.level) || 1}`;
    }
    if (node.type.name === "codeBlock") return "codeBlock";
    if (node.type.name === "detailsSummary") return "detailsSummary";
    if (node.type.name === "horizontalRule") return "hr";
    return "paragraph";
  };

  if (selection.empty) {
    return toKind(selection.$from.parent);
  }
  if (selection instanceof NodeSelection) {
    return toKind(selection.node);
  }

  const kinds = new Set<string>();
  const { from, to } = selection;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "horizontalRule") {
      if (pos < to && pos + node.nodeSize > from) {
        kinds.add(toKind(node));
      }
      return false;
    }
    if (node.isTextblock) {
      const contentStart = pos + 1;
      const contentEnd = pos + node.nodeSize - 1;
      const included =
        node.content.size > 0
          ? from < contentEnd && to > contentStart
          : from <= pos && to >= pos + node.nodeSize;
      if (included) {
        kinds.add(toKind(node));
      }
      return false;
    }
    return true;
  });

  if (kinds.size === 0) return toKind(selection.$from.parent);
  if (kinds.size === 1) return [...kinds][0];
  return "mixed";
}

function getParagraphStyleCaption(blockKind: string | "mixed"): string {
  if (blockKind === "mixed") return "多样式";
  if (blockKind === "codeBlock") return "代码块";
  if (blockKind === "detailsSummary") return "折叠标题";
  if (blockKind.startsWith("heading:")) {
    const level = Number(blockKind.slice("heading:".length));
    if (level >= 1 && level <= 4) return `标题 ${level}`;
  }
  return "正文";
}

function MermaidSvgHost({
  svg,
  idSuffix,
  className,
  title,
  style,
  onDoubleClick,
}: {
  svg: string;
  idSuffix?: string;
  className?: string;
  title?: string;
  style?: CSSProperties;
  onDoubleClick?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    mountMermaidSvg(host, svg, idSuffix);
    return () => {
      host.replaceChildren();
    };
  }, [svg, idSuffix]);

  return <div ref={hostRef} className={className} title={title} style={style} onDoubleClick={onDoubleClick} />;
}

function getCodeLanguageBadgeText(normalizedLang: string, rawLanguage: string): string {
  switch (normalizedLang) {
    case "mermaid":
      return "MERMAID";
    case "js":
      return "JS";
    case "ts":
      return "TS";
    case "json":
      return "JSON";
    case "python":
      return "PYTHON";
    case "bash":
      return "BASH";
    case "sql":
      return "SQL";
    case "rust":
      return "RUST";
    case "go":
      return "GO";
    case "java":
      return "JAVA";
    case "cpp":
      return "C++";
    case "csharp":
      return "C#";
    case "yaml":
      return "YAML";
    case "html":
      return "HTML";
    case "css":
      return "CSS";
    case "markdown":
      return "MARKDOWN";
    case "":
      return "纯文本";
    default:
      return rawLanguage.trim().toUpperCase() || "纯文本";
  }
}

function getFenceMenuLangName(item: CodeLanguageOption): string {
  switch (item.value) {
    case "mermaid":
      return "mermaid";
    case "js":
      return "javascript";
    case "ts":
      return "typescript";
    case "json":
      return "json";
    case "java":
      return "java";
    case "python":
      return "python";
    case "bash":
      return "bash";
    case "sql":
      return "sql";
    case "rust":
      return "rust";
    case "go":
      return "go";
    case "cpp":
      return "cpp";
    case "csharp":
      return "csharp";
    case "yaml":
      return "yaml";
    case "html":
      return "html";
    case "css":
      return "css";
    case "markdown":
      return "markdown";
    case "":
      return "plain text";
    default:
      return item.label;
  }
}

function CodeLanguageGlyph({ value, fallbackIcon }: { value: string; fallbackIcon: string }) {
  const key = normalizeCodeLanguage(value);
  if (key === "mermaid") {
    return (
      <span className="dw-rt-lang-glyph is-mermaid" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3.5" y="4" width="6.5" height="5" rx="1.4" />
          <rect x="14" y="4" width="6.5" height="5" rx="1.4" />
          <rect x="8.75" y="15" width="6.5" height="5" rx="1.4" />
          <path strokeLinecap="round" d="M6.75 9v2.2c0 1 .8 1.8 1.8 1.8h6.9c1 0 1.8-.8 1.8-1.8V9M12 13v2" />
        </svg>
      </span>
    );
  }
  if (key === "sql") {
    return (
      <span className="dw-rt-lang-glyph is-sql" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <ellipse cx="12" cy="6.5" rx="7" ry="2.8" />
          <path d="M5 6.5v5c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-5" />
          <path d="M5 11.5v5c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-5" />
        </svg>
      </span>
    );
  }
  if (key === "bash") {
    return (
      <span className="dw-rt-lang-glyph is-bash" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 8l4.5 4L5 16M12 16h7" />
        </svg>
      </span>
    );
  }
  if (key === "markdown") {
    return (
      <span className="dw-rt-lang-glyph is-markdown" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 16.5V7.5l4 4.5 4-4.5v9M17.5 8v8m0 0l-2.6-2.6M17.5 16l2.6-2.6" />
        </svg>
      </span>
    );
  }
  if (key === "html") {
    return (
      <span className="dw-rt-lang-glyph is-html" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <path strokeLinecap="round" strokeLinejoin="round" d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5" />
        </svg>
      </span>
    );
  }
  if (key === "json") {
    return (
      <span className="dw-rt-lang-glyph is-json" aria-hidden="true">
        {"{}"}
      </span>
    );
  }
  if (key === "yaml") {
    return (
      <span className="dw-rt-lang-glyph is-yaml" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path strokeLinecap="round" d="M5 7h14M8 12h11M8 17h8" />
        </svg>
      </span>
    );
  }
  const toneClass = key ? ` is-${key}` : " is-plain";
  return (
    <span className={`dw-rt-lang-glyph${toneClass}`} aria-hidden="true">
      {fallbackIcon}
    </span>
  );
}

function CodeLanguagePicker({
  value,
  badgeText,
  displayLabel,
  portalTarget,
  onOpenChange,
  onChange,
}: {
  value: string;
  badgeText: string;
  displayLabel: string;
  portalTarget: Element;
  onOpenChange?: (open: boolean) => void;
  onChange: (nextLang: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrollByKeyRef = useRef(false);

  const setOpenSynced = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setOpen((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (resolved !== prev) {
          onOpenChange?.(resolved);
        }
        return resolved;
      });
    },
    [onOpenChange],
  );

  useEffect(() => {
    return () => {
      onOpenChange?.(false);
    };
  }, [onOpenChange]);

  const options = useMemo<readonly CodeLanguageOption[]>(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      const hasCurrentPreset = CODE_LANGUAGE_OPTIONS.some((item) => item.value === value);
      if (!hasCurrentPreset && value) {
        return [
          {
            value,
            label: displayLabel,
            aliases: [value.toLowerCase()],
            desc: "当前自定义语言",
            icon: "</>",
          },
          ...CODE_LANGUAGE_OPTIONS,
        ];
      }
      return CODE_LANGUAGE_OPTIONS;
    }

    const matched = filterCodeLanguages(trimmed);
    const normalizedCustom = normalizeCodeLanguage(trimmed);
    const hasExact = matched.some(
      (item) =>
        item.value === normalizedCustom ||
        item.label.toLowerCase() === trimmed.toLowerCase(),
    );
    if (hasExact || !normalizedCustom) return matched;
    return [
      ...matched,
      {
        value: normalizedCustom,
        label: trimmed,
        aliases: [trimmed.toLowerCase()],
        desc: "使用自定义语言",
        icon: "</>",
      },
    ];
  }, [query, value, displayLabel]);

  useLayoutEffect(() => {
    if (!open) return;
    function updatePos() {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const panelW = 208;
      const panelH = 296;
      const pad = 10;
      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const top =
        spaceBelow >= 210 ? rect.bottom + 5 : Math.max(pad, rect.top - Math.min(panelH, 286) - 5);
      const preferredLeft = rect.right - panelW;
      const left = Math.max(pad, Math.min(preferredLeft, window.innerWidth - panelW - pad));
      setPos({ top: Math.round(top), left: Math.round(left) });
    }
    updatePos();
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const initialIdx = Math.max(
      0,
      CODE_LANGUAGE_OPTIONS.findIndex((item) => item.value === value),
    );
    const hasCurrentPreset = CODE_LANGUAGE_OPTIONS.some((item) => item.value === value);
    scrollByKeyRef.current = true;
    setActiveIdx(!hasCurrentPreset && value ? 0 : initialIdx);
    window.requestAnimationFrame(() => searchInputRef.current?.focus());

    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpenSynced(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpenSynced(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, value, setOpenSynced]);

  useEffect(() => {
    if (!open || !scrollByKeyRef.current) return;
    scrollMenuOptionIntoView(listRef.current, activeIdx);
  }, [open, activeIdx]);

  const selectLanguage = (nextLang: string) => {
    onChange(nextLang);
    setOpenSynced(false);
  };

  return (
    <div className="dw-rt-code-lang-picker">
      <button
        ref={triggerRef}
        type="button"
        className={`dw-rt-code-lang-btn${open ? " is-open" : ""}${!value ? " is-plain" : ""}`}
        aria-label="代码块语言"
        title={`切换语言（当前：${displayLabel}）`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          setOpenSynced((v) => !v);
        }}
      >
        <span className="dw-rt-code-lang-btn-label">{badgeText}</span>
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="dw-rt-code-lang-pop"
            role="dialog"
            aria-label="选择代码块语言"
            style={{ top: `${pos.top}px`, left: `${pos.left}px` }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dw-rt-code-lang-search">
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                className="dw-rt-code-lang-search-input"
                value={query}
                maxLength={32}
                placeholder="搜索语言…"
                aria-label="搜索代码块语言"
                onChange={(e) => {
                  setQuery(e.target.value);
                  scrollByKeyRef.current = true;
                  setActiveIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && options.length > 0) {
                    e.preventDefault();
                    scrollByKeyRef.current = true;
                    setActiveIdx((i) => (i + 1) % options.length);
                  } else if (e.key === "ArrowUp" && options.length > 0) {
                    e.preventDefault();
                    scrollByKeyRef.current = true;
                    setActiveIdx((i) => (i - 1 + options.length) % options.length);
                  } else if (e.key === "Enter") {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    e.preventDefault();
                    const picked = options[Math.min(activeIdx, options.length - 1)];
                    if (picked) selectLanguage(picked.value);
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  className="dw-rt-code-lang-search-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery("");
                    scrollByKeyRef.current = true;
                    setActiveIdx(0);
                    searchInputRef.current?.focus();
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <div
              ref={listRef}
              className="dw-rt-code-lang-list win-scroll"
              role="listbox"
              aria-label="代码块语言列表"
            >
              {options.length === 0 ? (
                <div className="dw-rt-code-lang-empty">没有匹配的语言</div>
              ) : (
                options.map((item, idx) => {
                  const isSelected = item.value === value;
                  const isActive = idx === activeIdx;
                  return (
                    <button
                      key={item.value || "plain"}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`dw-rt-code-lang-opt${isSelected ? " is-selected" : ""}${
                        isActive ? " is-active" : ""
                      }`}
                      onMouseEnter={() => {
                        scrollByKeyRef.current = false;
                        setActiveIdx(idx);
                      }}
                      onClick={() => selectLanguage(item.value)}
                    >
                      <span className="dw-rt-code-lang-opt-main">
                        <CodeLanguageGlyph value={item.value} fallbackIcon={item.icon} />
                        <span className="dw-rt-code-lang-name">{item.label}</span>
                      </span>
                      {isSelected && (
                        <svg
                          className="dw-rt-code-lang-check"
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.4"
                          aria-hidden="true"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          portalTarget,
        )}
    </div>
  );
}

function isSelectionInsideCodeBlock(state: EditorState, pos: number): boolean {
  const { selection, doc } = state;
  if (selection instanceof AllSelection || selection instanceof NodeSelection || isFullDocumentSelection(state)) {
    return false;
  }
  const liveNode = doc.nodeAt(pos);
  if (!liveNode || liveNode.type.name !== "codeBlock") {
    return false;
  }
  const contentStart = pos + 1;
  const contentEnd = pos + liveNode.nodeSize - 1;
  return selection.from >= contentStart && selection.to <= contentEnd;
}

function CodeBlockNodeView({ editor, node, updateAttributes, getPos }: NodeViewProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const blockRef = useRef<HTMLDivElement | null>(null);
  const nodeRef = useRef(node);
  nodeRef.current = node;
  const getPosRef = useRef(getPos);
  getPosRef.current = getPos;

  const rawLanguage = typeof node.attrs.language === "string" ? node.attrs.language : "";
  const normalizedLang = normalizeCodeLanguage(rawLanguage);
  const isMermaid = isMermaidLanguage(rawLanguage);
  const codeText = node.textContent;
  const isEditable = editor.isEditable;

  const [entering, setEntering] = useState<boolean>(() => {
    const storage = (editor.storage as { codeBlock?: CodeBlockEnterStorage }).codeBlock;
    if (!storage || storage.recentCreatedPos === null) return false;
    const pos = typeof getPos === "function" ? getPos() : null;
    return typeof pos === "number" && pos === storage.recentCreatedPos && performance.now() - storage.recentCreatedAt < 400;
  });

  const [blockFocused, setBlockFocused] = useState<boolean>(() => {
    if (!editor.isEditable || !editor.isFocused || typeof getPos !== "function") return false;
    const pos = getPos();
    if (typeof pos !== "number") return false;
    return isSelectionInsideCodeBlock(editor.state, pos);
  });

  const [langPickerOpen, setLangPickerOpen] = useState(false);
  const langPickerOpenRef = useRef(false);
  langPickerOpenRef.current = langPickerOpen;

  const [zoomOpen, setZoomOpen] = useState(false);
  const zoomOpenRef = useRef(false);
  zoomOpenRef.current = zoomOpen;
  const [zoomScale, setZoomScale] = useState(1);

  const pendingFocusRef = useRef(false);
  const pendingFocusFrameRef = useRef<number | null>(null);
  const prevIsMermaidRef = useRef(isMermaid);
  const [themeSig, setThemeSig] = useState(getDocumentThemeSignature);
  const [svg, setSvg] = useState("");
  const [renderError, setRenderError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    if (!entering) return;
    const handle = window.setTimeout(() => setEntering(false), 260);
    return () => window.clearTimeout(handle);
  }, [entering]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (pendingFocusFrameRef.current !== null) {
        window.cancelAnimationFrame(pendingFocusFrameRef.current);
        pendingFocusFrameRef.current = null;
      }
    };
  }, []);

  const syncFocusFromEditor = useCallback(
    (forceBlurred = false, relatedTarget: HTMLElement | null = null) => {
      if (!editor.isEditable) {
        setBlockFocused(false);
        return;
      }
      if (langPickerOpenRef.current || zoomOpenRef.current) return;

      if (forceBlurred) {
        if (relatedTarget && blockRef.current?.contains(relatedTarget)) return;
        if (pendingFocusFrameRef.current !== null) {
          window.cancelAnimationFrame(pendingFocusFrameRef.current);
          pendingFocusFrameRef.current = null;
        }
        pendingFocusRef.current = false;
        setBlockFocused(false);
        return;
      }

      if (pendingFocusRef.current) return;

      if (!editor.isFocused) {
        if (document.activeElement && blockRef.current?.contains(document.activeElement)) return;
        setBlockFocused(false);
        return;
      }

      const posFn = getPosRef.current;
      if (typeof posFn !== "function") return;
      const pos = posFn();
      if (typeof pos !== "number") return;
      setBlockFocused(isSelectionInsideCodeBlock(editor.state, pos));
    },
    [editor],
  );

  useEffect(() => {
    const onSelectionOrFocus = () => syncFocusFromEditor(false);
    const onBlur = ({ event }: { event: FocusEvent }) => {
      const related = (event?.relatedTarget as HTMLElement | null) ?? null;
      syncFocusFromEditor(true, related);
    };
    editor.on("selectionUpdate", onSelectionOrFocus);
    editor.on("transaction", onSelectionOrFocus);
    editor.on("focus", onSelectionOrFocus);
    editor.on("blur", onBlur);
    return () => {
      editor.off("selectionUpdate", onSelectionOrFocus);
      editor.off("transaction", onSelectionOrFocus);
      editor.off("focus", onSelectionOrFocus);
      editor.off("blur", onBlur);
    };
  }, [editor, syncFocusFromEditor]);

  useEffect(() => {
    if (!isEditable) {
      setBlockFocused(false);
    }
  }, [isEditable]);

  useEffect(() => {
    if (!langPickerOpen && !zoomOpen) {
      const frame = window.requestAnimationFrame(() => syncFocusFromEditor(false));
      return () => window.cancelAnimationFrame(frame);
    }
  }, [langPickerOpen, zoomOpen, syncFocusFromEditor]);

  useEffect(() => {
    if (!isMermaid && prevIsMermaidRef.current) {
      setZoomOpen(false);
      setSvg("");
      setRenderError(null);
    }
    prevIsMermaidRef.current = isMermaid;
  }, [isMermaid]);

  useEffect(() => {
    if (!isMermaid) return;
    setThemeSig(getDocumentThemeSignature());
    return subscribeDocumentThemeChange(setThemeSig);
  }, [isMermaid]);

  useEffect(() => {
    if (!isMermaid) return;
    const trimmed = codeText.trim();
    if (!trimmed) {
      setSvg("");
      setRenderError(null);
      setRendering(false);
      return;
    }

    let cancelled = false;
    setRendering(true);
    const delay = svg ? 160 : 0;
    const handle = window.setTimeout(() => {
      renderMermaidDiagram(trimmed)
        .then((res) => {
          if (cancelled) return;
          setSvg(res.svg);
          setRenderError(null);
          setRendering(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setRenderError(formatMermaidError(err));
          setRendering(false);
        });
    }, delay);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMermaid, codeText, themeSig]);

  useEffect(() => {
    if (!zoomOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setZoomOpen(false);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setZoomScale((s) => Math.min(3, Math.round((s + 0.25) * 100) / 100));
      } else if (e.key === "-") {
        e.preventDefault();
        setZoomScale((s) => Math.max(0.5, Math.round((s - 0.25) * 100) / 100));
      } else if (e.key === "0") {
        e.preventDefault();
        setZoomScale(1);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [zoomOpen]);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(nodeRef.current.textContent);
    if (ok) {
      setCopied(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    }
  };

  const focusCodeBlock = useCallback(() => {
    if (!editor.isEditable || typeof getPosRef.current !== "function") return;
    if (pendingFocusFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingFocusFrameRef.current);
    }
    pendingFocusRef.current = true;
    setBlockFocused(true);
    pendingFocusFrameRef.current = window.requestAnimationFrame(() => {
      pendingFocusFrameRef.current = null;
      const pos = getPosRef.current?.();
      const liveNode = typeof pos === "number" ? editor.state.doc.nodeAt(pos) : null;
      if (typeof pos === "number" && liveNode && liveNode.type.name === "codeBlock") {
        const targetPos = pos + 1 + liveNode.content.size;
        editor.chain().focus().setTextSelection(targetPos).run();
      }
      pendingFocusRef.current = false;
    });
  }, [editor]);

  const hasPreset = CODE_LANGUAGE_OPTIONS.some((item) => item.value === normalizedLang);
  const selectValue = hasPreset ? normalizedLang : rawLanguage.trim();
  const displayLabel =
    CODE_LANGUAGE_OPTIONS.find((item) => item.value === normalizedLang)?.label ?? (rawLanguage.trim() || "纯文本");
  const badgeText = getCodeLanguageBadgeText(normalizedLang, rawLanguage);
  const isMermaidFocused = isMermaid && isEditable && (blockFocused || langPickerOpen);
  const hideCode = isMermaid && !isMermaidFocused;
  const portalTarget = blockRef.current?.closest("dialog, [data-modal-popup-root]") ?? document.body;

  const copyIconSvg = copied ? (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
    </svg>
  ) : (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
    </svg>
  );

  const zoomIconSvg = (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  );

  return (
    <NodeViewWrapper
      ref={blockRef}
      className={`dw-rt-codeblock${isMermaid ? " is-mermaid" : ""}${
        blockFocused || langPickerOpen ? " is-focused" : ""
      }${entering ? " is-entering" : ""}${!selectValue ? " is-plain" : ""}`}
      data-language={selectValue || "plain"}
      data-mermaid-mode={isMermaid ? (isMermaidFocused ? "live" : "preview") : undefined}
    >
      <div className={`dw-rt-codeblock-editor-pane${hideCode ? " is-hidden" : ""}`}>
        <div className="dw-rt-codeblock-corner" contentEditable={false}>
          <button
            type="button"
            className={`dw-rt-code-icon-btn${copied ? " is-copied" : ""}`}
            aria-label={copied ? "已复制代码" : "复制代码"}
            title={copied ? "已复制" : "复制代码"}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              void handleCopy();
            }}
          >
            {copyIconSvg}
          </button>
          {isEditable ? (
            <CodeLanguagePicker
              value={selectValue}
              badgeText={badgeText}
              displayLabel={displayLabel}
              portalTarget={portalTarget}
              onOpenChange={setLangPickerOpen}
              onChange={(nextLang) => {
                updateAttributes({ language: nextLang });
                if (isMermaidLanguage(nextLang)) {
                  focusCodeBlock();
                }
              }}
            />
          ) : (
            selectValue && <span className="dw-rt-code-lang-readonly">{badgeText}</span>
          )}
        </div>

        <pre
          className={hideCode ? "dw-rt-mermaid-code-hidden" : undefined}
          data-empty-mermaid={isMermaid && !codeText.trim() ? "true" : undefined}
        >
          <NodeViewContent as={"code" as unknown as "div"} />
        </pre>
      </div>

      {isMermaid && (
        <div
          className={`dw-rt-mermaid-stage${isMermaidFocused ? " is-live" : " is-standalone"}${
            isEditable && !isMermaidFocused ? " is-clickable" : ""
          }`}
          contentEditable={false}
          title={!isMermaidFocused && isEditable ? "点击编辑 Mermaid 代码并实时预览" : undefined}
          onMouseDown={(e) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest("button, [role='dialog']")) return;
            if (isMermaidFocused) {
              e.preventDefault();
              e.stopPropagation();
            } else if (isEditable && e.button === 0) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          onClick={(e) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest("button, [role='dialog']")) return;
            if (isEditable && !isMermaidFocused) {
              e.preventDefault();
              e.stopPropagation();
              focusCodeBlock();
            }
          }}
        >
          <div className="dw-rt-mermaid-corner" contentEditable={false}>
            {svg && (
              <button
                type="button"
                className="dw-rt-code-icon-btn"
                aria-label="放大查看 Mermaid 全图"
                title="放大查看"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomScale(1);
                  setZoomOpen(true);
                }}
              >
                {zoomIconSvg}
              </button>
            )}
            {!isMermaidFocused && (
              <button
                type="button"
                className={`dw-rt-code-icon-btn${copied ? " is-copied" : ""}`}
                aria-label={copied ? "已复制代码" : "复制代码"}
                title={copied ? "已复制" : "复制代码"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleCopy();
                }}
              >
                {copyIconSvg}
              </button>
            )}
            <span className={`dw-rt-mermaid-badge${isMermaidFocused ? " is-live" : ""}`}>
              {isMermaidFocused ? "mermaid" : "MERMAID"}
            </span>
          </div>

          {!codeText.trim() ? (
            <div className="dw-rt-mermaid-empty">
              <span>{isMermaidFocused ? "输入 Mermaid 语法，实时渲染预览" : "空白 Mermaid 图表 · 点击编写"}</span>
            </div>
          ) : renderError && (!svg || !isMermaidFocused) ? (
            <div className="dw-rt-mermaid-error" role="alert">
              <div className="dw-rt-mermaid-error-head">
                <strong>Mermaid 语法有误</strong>
                {!isMermaidFocused && isEditable && (
                  <span className="dw-rt-mermaid-error-hint">点击修改</span>
                )}
              </div>
              <div className="dw-rt-mermaid-error-msg">{renderError}</div>
            </div>
          ) : rendering && !svg ? (
            <div className="dw-rt-mermaid-loading">正在渲染 Mermaid 图表…</div>
          ) : (
            <>
              <MermaidSvgHost
                svg={svg}
                className={`dw-rt-mermaid-svg win-scroll${renderError && isMermaidFocused ? " is-stale" : ""}`}
                title={isMermaidFocused ? "双击放大查看全图" : undefined}
                onDoubleClick={
                  isMermaidFocused
                    ? () => {
                        if (!svg) return;
                        setZoomScale(1);
                        setZoomOpen(true);
                      }
                    : undefined
                }
              />
              {renderError && isMermaidFocused && (
                <div className="dw-rt-mermaid-inline-err" role="status">
                  <span className="dw-rt-mermaid-inline-err-dot" aria-hidden="true" />
                  <span className="dw-rt-mermaid-inline-err-text">{renderError}</span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {zoomOpen &&
        svg &&
        createPortal(
          <div
            className="dw-rt-mermaid-zoom-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Mermaid 图表放大预览"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) {
                e.stopPropagation();
                setZoomOpen(false);
              }
            }}
          >
            <div className="dw-rt-mermaid-zoom-modal">
              <div className="dw-rt-mermaid-zoom-head">
                <span className="dw-rt-mermaid-zoom-title">Mermaid 图表预览</span>
                <div className="dw-rt-mermaid-zoom-controls">
                  <button
                    type="button"
                    className="dw-md-code-copy"
                    aria-label="缩小"
                    onClick={() => setZoomScale((s) => Math.max(0.5, Math.round((s - 0.25) * 100) / 100))}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="dw-md-code-copy dw-rt-mermaid-zoom-pct"
                    title="重置为 100%"
                    onClick={() => setZoomScale(1)}
                  >
                    {Math.round(zoomScale * 100)}%
                  </button>
                  <button
                    type="button"
                    className="dw-md-code-copy"
                    aria-label="放大"
                    onClick={() => setZoomScale((s) => Math.min(3, Math.round((s + 0.25) * 100) / 100))}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className={`dw-md-code-copy${copied ? " is-copied" : ""}`}
                    onClick={() => void handleCopy()}
                  >
                    {copied ? "已复制" : "复制代码"}
                  </button>
                  <button
                    type="button"
                    className="dw-md-code-copy"
                    onClick={() => setZoomOpen(false)}
                  >
                    关闭
                  </button>
                </div>
              </div>
              <div
                className="dw-rt-mermaid-zoom-body win-scroll"
                onWheel={(e) => {
                  if (!e.ctrlKey && !e.metaKey) return;
                  e.preventDefault();
                  const delta = e.deltaY < 0 ? 0.15 : -0.15;
                  setZoomScale((s) => Math.max(0.5, Math.min(3, Math.round((s + delta) * 100) / 100)));
                }}
              >
                <MermaidSvgHost
                  svg={svg}
                  idSuffix="zoom"
                  className="dw-rt-mermaid-zoom-canvas"
                  style={{ zoom: zoomScale }}
                />
              </div>
            </div>
          </div>,
          portalTarget,
        )}
    </NodeViewWrapper>
  );
}

function selectCodeBlockContent(editor: Editor): boolean {
  const { state, view } = editor;
  const { selection } = state;
  if (selection instanceof AllSelection || selection instanceof NodeSelection) {
    return false;
  }
  const { $from, $to } = selection;
  if (
    $from.parent.type.name !== "codeBlock" ||
    $to.parent.type.name !== "codeBlock" ||
    !$from.sameParent($to)
  ) {
    return false;
  }
  const blockPos = $from.before();
  const domNode = view.nodeDOM(blockPos);
  if (domNode instanceof HTMLElement && domNode.querySelector("pre.dw-rt-mermaid-code-hidden")) {
    return false;
  }
  const start = $from.start();
  const end = $from.end();
  if (selection.from === start && selection.to === end) {
    return true;
  }
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, start, end)));
  return true;
}

const EnhancedCodeBlock = CodeBlock.extend({
  addStorage(): CodeBlockEnterStorage {
    return {
      recentCreatedPos: null,
      recentCreatedAt: 0,
      suppressEnterAnim: false,
    };
  },
  addProseMirrorPlugins() {
    const storage = this.storage as CodeBlockEnterStorage;
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        key: CODE_BLOCK_ENTER_PLUGIN_KEY,
        state: {
          init: () => null,
          apply(tr, _prev, oldState, newState) {
            if (!tr.docChanged || storage.suppressEnterAnim) return null;
            const { $from } = newState.selection;
            if (
              $from.parent.type.name === "codeBlock" &&
              oldState.selection.$from.parent.type.name !== "codeBlock" &&
              countCodeBlocks(newState.doc) > countCodeBlocks(oldState.doc)
            ) {
              storage.recentCreatedPos = $from.before();
              storage.recentCreatedAt = performance.now();
            }
            return null;
          },
        },
      }),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        if (!target) return false;
        return Boolean(target.closest(".dw-rt-codeblock-corner, .dw-rt-mermaid-stage"));
      },
    });
  },
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => {
        if (!this.editor.isActive("codeBlock")) return false;
        this.editor.commands.insertContent("  ");
        return true;
      },
      "Mod-a": () => selectCodeBlockContent(this.editor),
      ArrowDown: () => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.depth < 1 || $from.parent.type.name === "codeBlock") return false;
        if (!view.endOfTextblock("down")) return false;
        const blockDepth = $from.depth;
        const parentDepth = blockDepth - 1;
        const parentNode = $from.node(parentDepth);
        const indexInParent = $from.index(parentDepth);
        if (indexInParent + 1 >= parentNode.childCount) return false;
        const nextSibling = parentNode.child(indexInParent + 1);
        if (nextSibling.type.name !== "codeBlock" || !isMermaidLanguage(String(nextSibling.attrs.language ?? ""))) {
          return false;
        }
        const nextPos = $from.after(blockDepth);
        const dom = view.nodeDOM(nextPos);
        if (!(dom instanceof HTMLElement) || !dom.querySelector("pre.dw-rt-mermaid-code-hidden")) {
          return false;
        }
        view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, nextPos + 1)).scrollIntoView());
        return true;
      },
      ArrowUp: () => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.depth < 1 || $from.parentOffset !== 0 || $from.parent.type.name === "codeBlock") return false;
        const blockDepth = $from.depth;
        const parentDepth = blockDepth - 1;
        const indexInParent = $from.index(parentDepth);
        if (indexInParent <= 0) return false;
        const parentNode = $from.node(parentDepth);
        const prevSibling = parentNode.child(indexInParent - 1);
        if (prevSibling.type.name !== "codeBlock" || !isMermaidLanguage(String(prevSibling.attrs.language ?? ""))) {
          return false;
        }
        const prevEnd = $from.before(blockDepth);
        const prevPos = prevEnd - prevSibling.nodeSize;
        const dom = view.nodeDOM(prevPos);
        if (!(dom instanceof HTMLElement) || !dom.querySelector("pre.dw-rt-mermaid-code-hidden")) {
          return false;
        }
        view.dispatch(
          state.tr
            .setSelection(TextSelection.create(state.doc, prevPos + 1 + prevSibling.content.size))
            .scrollIntoView(),
        );
        return true;
      },
    };
  },
});

function DetailsNodeView({ editor, node, getPos }: NodeViewProps) {
  const blockRef = useRef<HTMLDivElement | null>(null);
  const nodeRef = useRef(node);
  nodeRef.current = node;
  const getPosRef = useRef(getPos);
  getPosRef.current = getPos;

  const attrOpen = Boolean(node.attrs.open);
  const prevAttrOpenRef = useRef(attrOpen);

  const [isOpen, setIsOpen] = useState<boolean>(() => {
    if (attrOpen) return true;
    if (typeof getPos === "function") {
      const pos = getPos();
      const detailsStorage = (editor.storage as { details?: DetailsStorage }).details;
      if (typeof pos === "number" && detailsStorage && detailsStorage.autoOpenPos === pos) {
        return true;
      }
    }
    return false;
  });

  useEffect(() => {
    const detailsStorage = (editor.storage as { details?: DetailsStorage }).details;
    if (!detailsStorage || detailsStorage.autoOpenPos === null) return;
    const pos = typeof getPosRef.current === "function" ? getPosRef.current() : null;
    if (typeof pos === "number" && detailsStorage.autoOpenPos === pos) {
      setIsOpen(true);
      const nonce = detailsStorage.autoOpenNonce;
      const frame = window.requestAnimationFrame(() => {
        if (detailsStorage.autoOpenNonce === nonce) {
          detailsStorage.autoOpenPos = null;
        }
      });
      return () => window.cancelAnimationFrame(frame);
    }
  }, [editor]);

  useEffect(() => {
    if (attrOpen !== prevAttrOpenRef.current) {
      prevAttrOpenRef.current = attrOpen;
      setIsOpen(attrOpen);
    }
  }, [attrOpen]);

  useEffect(() => {
    const el = blockRef.current;
    if (!el) return;
    const onExpand = () => setIsOpen(true);
    el.addEventListener("dw-details-expand", onExpand);
    return () => el.removeEventListener("dw-details-expand", onExpand);
  }, []);

  useEffect(() => {
    const handleTransaction = ({ transaction }: { transaction: { getMeta: (key: string) => unknown } }) => {
      const posFn = getPosRef.current;
      if (typeof posFn !== "function") return;
      const pos = posFn();
      if (typeof pos !== "number") return;

      if (transaction.getMeta("detailsRevealPos") === pos) {
        setIsOpen(true);
        return;
      }

      const { state } = editor;
      const { selection } = state;
      if (selection instanceof AllSelection || selection instanceof NodeSelection || isFullDocumentSelection(state)) {
        return;
      }
      const currentNode = nodeRef.current;
      const summaryNode = currentNode.firstChild;
      if (!summaryNode) return;
      const contentStart = pos + 1 + summaryNode.nodeSize;
      const contentEnd = pos + currentNode.nodeSize - 1;
      const inContent = selection.empty
        ? selection.from > contentStart && selection.from < contentEnd
        : selection.from >= contentStart && selection.to <= contentEnd;
      if (inContent) {
        setIsOpen(true);
      }
    };

    editor.on("transaction", handleTransaction);
    return () => {
      editor.off("transaction", handleTransaction);
    };
  }, [editor]);

  const toggleOpen = useCallback(() => {
    if (isOpen && editor.isEditable && typeof getPosRef.current === "function") {
      const pos = getPosRef.current();
      const currentNode = nodeRef.current;
      const summaryNode = currentNode.firstChild;
      if (typeof pos === "number" && summaryNode) {
        const contentStart = pos + 1 + summaryNode.nodeSize;
        const contentEnd = pos + currentNode.nodeSize - 1;
        const { from, to } = editor.state.selection;
        if (from >= contentStart && to <= contentEnd) {
          const summaryEnd = pos + 1 + summaryNode.nodeSize - 1;
          editor.commands.setTextSelection(summaryEnd);
        }
      }
    }
    setIsOpen((prev) => !prev);
  }, [editor, isOpen]);

  return (
    <NodeViewWrapper
      ref={blockRef}
      className={`dw-rt-details${isOpen ? " is-open" : " is-closed"}`}
      data-type="details"
      data-open={isOpen ? "true" : "false"}
      onClick={(e: { target: EventTarget | null; preventDefault: () => void; stopPropagation: () => void }) => {
        if (editor.isEditable) return;
        const target = e.target as HTMLElement | null;
        if (!target || target.closest("a, button, input")) return;
        const ownerDetails = target.closest('[data-type="details"]');
        if (ownerDetails !== blockRef.current) return;
        if (target.closest('[data-type="details-summary"]')) {
          e.preventDefault();
          e.stopPropagation();
          toggleOpen();
        }
      }}
    >
      <button
        type="button"
        className="dw-rt-details-toggle"
        contentEditable={false}
        aria-expanded={isOpen}
        aria-label={isOpen ? "收起折叠块" : "展开折叠块"}
        title={isOpen ? "收起折叠块" : "展开折叠块"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleOpen();
        }}
      >
        <svg
          className="dw-rt-details-chevron"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" />
        </svg>
      </button>
      <NodeViewContent className="dw-rt-details-body" />
    </NodeViewWrapper>
  );
}

function isDetailsDomClosed(view: Editor["view"], detailsPos: number): boolean {
  const dom = view.nodeDOM(detailsPos);
  if (!(dom instanceof HTMLElement)) return false;
  return dom.classList.contains("is-closed") || Boolean(dom.querySelector(":scope > .dw-rt-details.is-closed"));
}

const EnhancedDetails = Details.extend({
  addNodeView() {
    return ReactNodeViewRenderer(DetailsNodeView);
  },
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      ArrowDown: () => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parent.type.name !== "detailsSummary") return false;
        const detailsDepth = $from.depth - 1;
        if (detailsDepth < 0 || $from.node(detailsDepth).type.name !== "details") return false;
        const detailsPos = $from.before(detailsDepth);
        if (!isDetailsDomClosed(view, detailsPos)) return false;

        const afterDetails = $from.after(detailsDepth);
        if (afterDetails < state.doc.content.size) {
          const tr = state.tr.setSelection(TextSelection.near(state.doc.resolve(afterDetails), 1)).scrollIntoView();
          view.dispatch(tr);
        }
        return true;
      },
      ArrowUp: () => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parentOffset !== 0 || $from.depth < 1) return false;
        const blockDepth = $from.depth;
        const parentDepth = blockDepth - 1;
        const indexInParent = $from.index(parentDepth);
        if (indexInParent <= 0) return false;

        const parentNode = $from.node(parentDepth);
        const prevSibling = parentNode.child(indexInParent - 1);
        if (prevSibling.type.name !== "details") return false;

        const prevDetailsEnd = $from.before(blockDepth);
        const prevDetailsPos = prevDetailsEnd - prevSibling.nodeSize;
        if (!isDetailsDomClosed(view, prevDetailsPos)) return false;

        const summaryNode = prevSibling.firstChild;
        if (!summaryNode) return false;
        const summaryEnd = prevDetailsPos + 1 + summaryNode.nodeSize - 1;
        const tr = state.tr.setSelection(TextSelection.create(state.doc, summaryEnd)).scrollIntoView();
        view.dispatch(tr);
        return true;
      },
    };
  },
});

interface SlashState {
  from: number;
  to: number;
  query: string;
  top: number;
  left: number;
}

interface FenceState {
  from: number;
  to: number;
  query: string;
  top: number;
  left: number;
}

interface BubbleState {
  top: number;
  left: number;
}

interface LinkPopoverState {
  href: string;
  top: number;
  left: number;
  editing: boolean;
}

export const RichMarkdownEditor = forwardRef<RichMarkdownEditorHandle, RichMarkdownEditorProps>(
  function RichMarkdownEditor(
    {
      id,
      noteId,
      value,
      placeholder = "开始记录，支持 Markdown 语法或输入 / 插入格式…",
      readOnly = false,
      variant = "document",
      showToolbar = variant !== "field",
      compact = false,
      minHeight,
      maxHeight,
      fixedHeight,
      onChange,
      onBlur,
      onNotify,
    },
    ref,
  ) {
    const wrapperRef = useRef<HTMLDivElement>(null);
    const lastEmittedRef = useRef<string>(value);
    const syncingRef = useRef<boolean>(false);
    const readOnlyRef = useRef<boolean>(readOnly);
    readOnlyRef.current = readOnly;
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onBlurRef = useRef(onBlur);
    onBlurRef.current = onBlur;
    const onNotifyRef = useRef(onNotify);
    onNotifyRef.current = onNotify;

    const [, setSelectionTick] = useState(0);
    const [slash, setSlash] = useState<SlashState | null>(null);
    const [slashIdx, setSlashIdx] = useState(0);
    const [fence, setFence] = useState<FenceState | null>(null);
    const [fenceIdx, setFenceIdx] = useState(0);
    const [bubble, setBubble] = useState<BubbleState | null>(null);
    const [bubbleLinkEditing, setBubbleLinkEditing] = useState(false);
    const [bubbleLinkUrl, setBubbleLinkUrl] = useState("");
    const [linkPopover, setLinkPopover] = useState<LinkPopoverState | null>(null);
    const [linkDraftUrl, setLinkDraftUrl] = useState("");

    const slashMenuRef = useRef<HTMLDivElement>(null);
    const slashScrollByKeyRef = useRef(false);
    const fenceMenuRef = useRef<HTMLDivElement>(null);
    const fenceScrollByKeyRef = useRef(false);
    const dismissedFenceRef = useRef<string | null>(null);

    const slashRef = useRef<SlashState | null>(null);
    slashRef.current = slash;
    const slashIdxRef = useRef(slashIdx);
    slashIdxRef.current = slashIdx;
    const fenceRef = useRef<FenceState | null>(null);
    fenceRef.current = fence;
    const fenceIdxRef = useRef(fenceIdx);
    fenceIdxRef.current = fenceIdx;

    const filteredSlash = useMemo(() => {
      if (!slash) return [];
      const q = slash.query.trim().toLowerCase();
      if (!q) return SLASH_COMMANDS;
      return SLASH_COMMANDS.filter(
        (cmd) =>
          cmd.label.toLowerCase().includes(q) ||
          cmd.desc.toLowerCase().includes(q) ||
          cmd.keywords.some((kw) => kw.includes(q)),
      );
    }, [slash]);

    const filteredSlashRef = useRef(filteredSlash);
    filteredSlashRef.current = filteredSlash;

    const filteredFenceLangs = useMemo<CodeLanguageOption[]>(() => {
      if (!fence) return [];
      const matched = filterCodeLanguages(fence.query);
      if (matched.length > 0) return matched;
      const custom = fence.query.trim();
      if (!custom) return [];
      return [
        {
          value: normalizeCodeLanguage(custom),
          label: custom,
          aliases: [custom.toLowerCase()],
          desc: "使用自定义语言创建代码块",
          icon: "</>",
        },
      ];
    }, [fence]);

    const filteredFenceLangsRef = useRef(filteredFenceLangs);
    filteredFenceLangsRef.current = filteredFenceLangs;

    useEffect(() => {
      if (!slash || !slashScrollByKeyRef.current) return;
      scrollMenuOptionIntoView(slashMenuRef.current, slashIdx);
    }, [slash, slashIdx]);

    useEffect(() => {
      if (!fence || !fenceScrollByKeyRef.current) return;
      scrollMenuOptionIntoView(fenceMenuRef.current, fenceIdx);
    }, [fence, fenceIdx]);

    const executeSlashCommand = useCallback((editorInstance: Editor, item: SlashCommandItem) => {
      const currentSlash = slashRef.current;
      if (!currentSlash) return;
      editorInstance.chain().focus().deleteRange({ from: currentSlash.from, to: currentSlash.to }).run();
      item.run(editorInstance);
      setSlash(null);
      setSlashIdx(0);
    }, []);

    const executeFenceLanguage = useCallback((editorInstance: Editor, item: CodeLanguageOption) => {
      const currentFence = fenceRef.current;
      if (!currentFence) return;
      dismissedFenceRef.current = null;
      editorInstance
        .chain()
        .focus()
        .deleteRange({ from: currentFence.from, to: currentFence.to })
        .setCodeBlock({ language: item.value })
        .run();
      setFence(null);
      setFenceIdx(0);
    }, []);

    const detectSlashState = useCallback((editorInstance: Editor) => {
      if (readOnlyRef.current || !editorInstance.isEditable) {
        setSlash(null);
        setFence(null);
        return;
      }
      const { selection } = editorInstance.state;
      if (!selection.empty || editorInstance.isActive("codeBlock") || editorInstance.isActive("detailsSummary")) {
        setSlash(null);
        setFence(null);
        return;
      }
      const { $from } = selection;
      const parentText = $from.parent.textBetween(0, $from.parentOffset, "\n", "\0");

      const fenceMatch = matchCodeFenceTrigger(parentText);
      if (fenceMatch) {
        const to = selection.from;
        const from = to - fenceMatch.token.length;
        const dismissKey = `${from}:${fenceMatch.query}`;
        setSlash(null);
        if (dismissedFenceRef.current === dismissKey) {
          setFence(null);
          return;
        }
        dismissedFenceRef.current = null;
        try {
          const anchorCoords = editorInstance.view.coordsAtPos(Math.min(to, from + 3));
          const matchedCount = Math.max(1, filterCodeLanguages(fenceMatch.query).length);
          const menuW = 196;
          const menuH = Math.min(244, matchedCount * 31 + 12);
          const pad = 12;
          const left = Math.max(pad, Math.min(anchorCoords.left - 4, window.innerWidth - menuW - pad));
          const spaceBelow = window.innerHeight - anchorCoords.bottom - pad;
          const top =
            spaceBelow >= Math.min(180, menuH)
              ? anchorCoords.bottom + 6
              : Math.max(pad, anchorCoords.top - menuH - 6);
          fenceScrollByKeyRef.current = true;
          setFence({ from, to, query: fenceMatch.query, top: Math.round(top), left: Math.round(left) });
          setFenceIdx(0);
        } catch {
          setFence(null);
        }
        return;
      }

      dismissedFenceRef.current = null;
      setFence(null);

      const match = parentText.match(/(?:^|\s)(\/([^\s/]*))$/);
      if (!match) {
        setSlash(null);
        return;
      }
      const slashToken = match[1];
      const query = match[2] ?? "";
      const to = selection.from;
      const from = to - slashToken.length;
      try {
        const coords = editorInstance.view.coordsAtPos(to);
        const menuW = 248;
        const menuH = 310;
        const pad = 12;
        const left = Math.max(pad, Math.min(coords.left, window.innerWidth - menuW - pad));
        const spaceBelow = window.innerHeight - coords.bottom - pad;
        const top =
          spaceBelow >= 200 ? coords.bottom + 6 : Math.max(pad, coords.top - Math.min(menuH, 280) - 6);
        slashScrollByKeyRef.current = true;
        setSlash({ from, to, query, top: Math.round(top), left: Math.round(left) });
        setSlashIdx(0);
      } catch {
        setSlash(null);
      }
    }, []);

    const updateBubblePosition = useCallback((editorInstance: Editor) => {
      if (readOnlyRef.current || !editorInstance.isEditable) {
        setBubble(null);
        setBubbleLinkEditing(false);
        return;
      }
      const { selection } = editorInstance.state;
      if (
        selection.empty ||
        selection instanceof NodeSelection ||
        isFullDocumentSelection(editorInstance.state) ||
        editorInstance.isActive("codeBlock") ||
        !editorInstance.isFocused
      ) {
        setBubble(null);
        setBubbleLinkEditing(false);
        return;
      }
      try {
        const view = editorInstance.view;
        const fromCoords = view.coordsAtPos(selection.from);
        const toCoords = view.coordsAtPos(selection.to);

        let selLeft = Math.min(fromCoords.left, toCoords.left);
        let selRight = Math.max(fromCoords.right, toCoords.right);
        let selTop = Math.min(fromCoords.top, toCoords.top);
        let selBottom = Math.max(fromCoords.bottom, toCoords.bottom);

        const domSel = window.getSelection();
        if (domSel && domSel.rangeCount > 0 && domSel.anchorNode && view.dom.contains(domSel.anchorNode)) {
          const rangeRect = domSel.getRangeAt(0).getBoundingClientRect();
          if (rangeRect.width > 0 || rangeRect.height > 0) {
            selLeft = rangeRect.left;
            selRight = rangeRect.right;
            selTop = rangeRect.top;
            selBottom = rangeRect.bottom;
          }
        }

        const barW = 316;
        const barH = 38;
        const pad = 12;
        const shellRect = wrapperRef.current?.getBoundingClientRect();
        const toolbarRect = wrapperRef.current?.querySelector(".dw-rt-toolbar")?.getBoundingClientRect();
        const minTop = Math.max(pad, toolbarRect ? toolbarRect.bottom + 6 : shellRect ? shellRect.top + 4 : pad);

        if (selBottom < minTop - 4 || selTop > window.innerHeight - pad) {
          setBubble(null);
          return;
        }

        const minLeft = shellRect ? Math.max(pad, shellRect.left) : pad;
        const maxRight = shellRect
          ? Math.min(window.innerWidth - pad, shellRect.right)
          : window.innerWidth - pad;
        const midX = (selLeft + selRight) / 2;
        let left = midX - barW / 2;
        if (maxRight - minLeft >= barW) {
          left = Math.max(minLeft, Math.min(left, maxRight - barW));
        } else {
          left = Math.max(pad, Math.min(left, window.innerWidth - barW - pad));
        }

        const preferredTop = selTop - barH - 8;
        const fallbackBottom = Math.min(selBottom + 8, window.innerHeight - barH - pad);
        const top = preferredTop >= minTop ? preferredTop : Math.max(minTop, fallbackBottom);

        setBubble({ top: Math.round(top), left: Math.round(left) });
      } catch {
        setBubble(null);
      }
    }, []);

    const handleOpenLink = useCallback(async (url: string) => {
      try {
        await openExternalUrl(url);
      } catch (err) {
        onNotifyRef.current?.(err instanceof Error ? err.message : "无法打开链接", true);
      }
    }, []);

    const editor = useEditor({
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3, 4] },
          codeBlock: false,
          paragraph: false,
          listItem: false,
          link: {
            openOnClick: false,
            autolink: true,
            linkOnPaste: true,
            markdownLinks: true,
            HTMLAttributes: {
              class: "dw-rt-link",
              rel: "noopener noreferrer",
            },
          },
        }),
        CleanParagraph,
        CleanListItem,
        EnhancedCodeBlock,
        CodeFenceCueExtension,
        CodeHighlightExtension,
        EnhancedDetails,
        DetailsSummary,
        DetailsContent,
        SelectionVisualExtension,
        CleanTaskList,
        CleanTaskItem.configure({ nested: true }),
        TableKit.configure({
          table: { resizable: false, renderWrapper: true },
        }),
        Highlight.configure({ multicolor: false }),
        Placeholder.configure({
          placeholder: ({ editor: ed, node, pos }) => {
            if (node.type.name === "detailsSummary") {
              return "折叠标题";
            }
            if (node.type.name !== "paragraph") return "";
            const doc = ed.state.doc;
            if (doc.childCount === 1 && doc.firstChild === node && ed.isEmpty) {
              return placeholder;
            }
            if (typeof pos === "number" && pos > 0 && pos <= doc.content.size) {
              const $pos = doc.resolve(pos);
              if ($pos.parent.type.name === "detailsContent" && $pos.parent.childCount === 1) {
                return "输入折叠内容…";
              }
            }
            return "";
          },
          showOnlyWhenEditable: true,
          showOnlyCurrent: false,
        }),
        DayweaveMarkdown.configure({
          markedOptions: {
            gfm: true,
            breaks: true,
          },
        }),
      ],
      content: value || "",
      contentType: "markdown",
      editable: !readOnly,
      immediatelyRender: true,
      editorProps: {
        attributes: {
          ...(id ? { id } : {}),
          class: `dw-rt-prosemirror${variant === "field" ? " is-field" : variant === "modal" ? " is-modal" : ""}`,
          spellcheck: "false",
          "aria-label": variant === "document" ? "便签正文编辑器" : "任务备注编辑器",
        },
        handleKeyDown: (view, event) => {
          if (readOnlyRef.current) return false;
          const currentFence = fenceRef.current;
          if (currentFence) {
            const list = filteredFenceLangsRef.current;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (list.length > 0) {
                fenceScrollByKeyRef.current = true;
                setFenceIdx((i) => (i + 1) % list.length);
              }
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              if (list.length > 0) {
                fenceScrollByKeyRef.current = true;
                setFenceIdx((i) => (i - 1 + list.length) % list.length);
              }
              return true;
            }
            if ((event.key === "Enter" || event.key === "Tab") && list.length > 0) {
              event.preventDefault();
              const chosen = list[Math.min(fenceIdxRef.current, list.length - 1)];
              if (chosen && editor) {
                executeFenceLanguage(editor, chosen);
              }
              return true;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              dismissedFenceRef.current = `${currentFence.from}:${currentFence.query}`;
              setFence(null);
              return true;
            }
          }

          const currentSlash = slashRef.current;
          if (currentSlash) {
            const list = filteredSlashRef.current;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (list.length > 0) {
                slashScrollByKeyRef.current = true;
                setSlashIdx((i) => (i + 1) % list.length);
              }
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              if (list.length > 0) {
                slashScrollByKeyRef.current = true;
                setSlashIdx((i) => (i - 1 + list.length) % list.length);
              }
              return true;
            }
            if (event.key === "Enter" && list.length > 0) {
              event.preventDefault();
              const chosen = list[Math.min(slashIdxRef.current, list.length - 1)];
              if (chosen && editor) {
                executeSlashCommand(editor, chosen);
              }
              return true;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setSlash(null);
              return true;
            }
          }

          // Bare ``` + Enter creates a plain code block smoothly (without popup)
          if (
            !currentFence &&
            !currentSlash &&
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.isComposing &&
            editor
          ) {
            const { selection } = editor.state;
            if (
              selection.empty &&
              selection.$from.parent.type.name === "paragraph" &&
              selection.$from.parent.textContent === "```" &&
              selection.$from.parentOffset === 3
            ) {
              event.preventDefault();
              editor
                .chain()
                .focus()
                .deleteRange({ from: selection.from - 3, to: selection.from })
                .setCodeBlock({ language: "" })
                .run();
              return true;
            }
          }

          // Mod+K opens link editing in bubble or link popover
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
            event.preventDefault();
            if (editor) {
              const currentHref = (editor.getAttributes("link").href as string | undefined) ?? "";
              if (!editor.state.selection.empty && !isFullDocumentSelection(editor.state)) {
                updateBubblePosition(editor);
                setBubbleLinkUrl(currentHref);
                setBubbleLinkEditing(true);
              } else {
                const coords = view.coordsAtPos(editor.state.selection.from);
                const pad = 12;
                setLinkDraftUrl(currentHref);
                setLinkPopover({
                  href: currentHref,
                  top: Math.round(Math.min(coords.bottom + 8, window.innerHeight - 96)),
                  left: Math.round(Math.max(pad, Math.min(coords.left, window.innerWidth - 310))),
                  editing: true,
                });
              }
            }
            return true;
          }
          return false;
        },
        handleClick: (_view, _pos, event) => {
          const target = event.target as HTMLElement | null;
          const anchor = target?.closest("a.dw-rt-link") as HTMLAnchorElement | null;
          if (!anchor) {
            setLinkPopover(null);
            return false;
          }
          const href = anchor.getAttribute("href") ?? "";
          if (!href) return false;
          if (readOnlyRef.current || event.ctrlKey || event.metaKey) {
            event.preventDefault();
            void handleOpenLink(href);
            return true;
          }
          const rect = anchor.getBoundingClientRect();
          const pad = 12;
          const popW = 296;
          setLinkDraftUrl(href);
          setLinkPopover({
            href,
            top: Math.round(Math.min(rect.bottom + 6, window.innerHeight - 92)),
            left: Math.round(Math.max(pad, Math.min(rect.left, window.innerWidth - popW - pad))),
            editing: false,
          });
          return false;
        },
        handlePaste: (_view, event) => {
          if (!editor) return false;
          if (editor.isActive("codeBlock")) return false;
          const html = event.clipboardData?.getData("text/html") ?? "";
          const plain = event.clipboardData?.getData("text/plain") ?? "";
          if (!plain) return false;
          // If pasting a bare URL onto a text selection, let Link's linkOnPaste handle it
          if (!editor.state.selection.empty && /^https?:\/\/\S+$/i.test(plain.trim())) {
            return false;
          }
          if (!shouldTreatPasteAsMarkdown(plain, html)) return false;
          event.preventDefault();
          const parsed = editor.markdown?.parse(plain);
          const insertPayload =
            parsed?.type === "doc" && Array.isArray(parsed.content)
              ? parsed.content.length === 1 && parsed.content[0]?.type === "paragraph"
                ? (parsed.content[0].content ?? [])
                : parsed.content
              : null;
          if (insertPayload && insertPayload.length > 0) {
            editor.chain().insertContent(insertPayload).unsetMark("link").setMeta("preventAutolink", true).run();
          } else {
            editor.chain().insertContent(plain, { contentType: "markdown" }).unsetMark("link").setMeta("preventAutolink", true).run();
          }
          return true;
        },
      },
      onUpdate: ({ editor: ed }) => {
        if (syncingRef.current) return;
        const nextMd = ed.isEmpty ? "" : ed.getMarkdown().replace(/\n+$/, "");
        lastEmittedRef.current = nextMd;
        onChangeRef.current(nextMd);
        setSelectionTick((t) => t + 1);
        detectSlashState(ed);
        updateBubblePosition(ed);
      },
      onSelectionUpdate: ({ editor: ed }) => {
        setSelectionTick((t) => t + 1);
        detectSlashState(ed);
        updateBubblePosition(ed);
      },
      onFocus: ({ editor: ed }) => {
        setSelectionTick((t) => t + 1);
        updateBubblePosition(ed);
      },
      onBlur: ({ event }) => {
        const nextFocused = (event as FocusEvent | undefined)?.relatedTarget as HTMLElement | null;
        if (!nextFocused?.closest(".dw-rt-bubble")) {
          setBubble(null);
          setBubbleLinkEditing(false);
        }
        onBlurRef.current?.();
      },
    });

    // Sync editable state without emitting spurious update transactions
    useEffect(() => {
      if (!editor) return;
      const shouldEdit = !readOnly;
      if (editor.isEditable !== shouldEdit) {
        editor.setEditable(shouldEdit, false);
      }
      if (readOnly) {
        setSlash(null);
        setFence(null);
        setBubble(null);
        setBubbleLinkEditing(false);
        setLinkPopover(null);
      }
    }, [editor, readOnly]);

    // Sync external content changes (note switch or returning from source mode)
    useEffect(() => {
      if (!editor) return;
      if (value === lastEmittedRef.current) return;
      syncingRef.current = true;
      const codeBlockStorage = (editor.storage as { codeBlock?: CodeBlockEnterStorage }).codeBlock;
      if (codeBlockStorage) codeBlockStorage.suppressEnterAnim = true;
      lastEmittedRef.current = value;
      try {
        editor.commands.setContent(value || "", { contentType: "markdown", emitUpdate: false });
      } finally {
        if (codeBlockStorage) codeBlockStorage.suppressEnterAnim = false;
        syncingRef.current = false;
      }
      setSlash(null);
      setFence(null);
      setBubble(null);
      setLinkPopover(null);
    }, [editor, noteId, value]);

    // Scope Ctrl/Cmd+A to the active code block in read-only mode as well
    useEffect(() => {
      if (!readOnly) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
        if (e.key.toLowerCase() !== "a") return;
        const shell = wrapperRef.current;
        if (!shell) return;
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const findCodePre = (node: Node | null): HTMLElement | null => {
          const el = node instanceof Element ? node : node?.parentElement ?? null;
          const pre = el?.closest(".dw-rt-codeblock pre:not(.dw-rt-mermaid-code-hidden)") as HTMLElement | null;
          return pre && shell.contains(pre) ? pre : null;
        };
        const anchorPre = findCodePre(sel.anchorNode);
        const focusPre = findCodePre(sel.focusNode);
        if (!anchorPre || anchorPre !== focusPre) return;
        const codeEl = anchorPre.querySelector("code") ?? anchorPre;
        const range = document.createRange();
        range.selectNodeContents(codeEl);
        sel.removeAllRanges();
        sel.addRange(range);
        e.preventDefault();
        e.stopPropagation();
      };
      document.addEventListener("keydown", onKeyDown, true);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }, [readOnly]);

    // Dismiss floating popovers when clicking outside
    useEffect(() => {
      if (!slash && !fence && !linkPopover && !bubbleLinkEditing) return;
      function onPointerDown(e: PointerEvent) {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (
          target.closest(".dw-rt-slash-menu") ||
          target.closest(".dw-rt-fence-menu") ||
          target.closest(".dw-rt-bubble") ||
          target.closest(".dw-rt-link-pop")
        ) {
          return;
        }
        setSlash(null);
        setFence(null);
        setLinkPopover(null);
        setBubbleLinkEditing(false);
      }
      document.addEventListener("pointerdown", onPointerDown, true);
      return () => document.removeEventListener("pointerdown", onPointerDown, true);
    }, [slash, fence, linkPopover, bubbleLinkEditing]);

    // Keep floating selection bubble aligned or hidden during scroll / resize
    useEffect(() => {
      if (!bubble || !editor) return;
      const syncBubble = () => updateBubblePosition(editor);
      window.addEventListener("scroll", syncBubble, true);
      window.addEventListener("resize", syncBubble);
      return () => {
        window.removeEventListener("scroll", syncBubble, true);
        window.removeEventListener("resize", syncBubble);
      };
    }, [bubble, editor, updateBubblePosition]);

    useImperativeHandle(
      ref,
      () => ({
        focusStart: () => {
          editor?.chain().focus("start").run();
        },
        focusEnd: () => {
          editor?.chain().focus("end").run();
        },
        scrollToHeading: (index: number) => {
          const root = wrapperRef.current?.querySelector(".dw-rt-prosemirror");
          if (!root) return;
          const headings = root.querySelectorAll("h1, h2, h3, h4");
          const target = headings[index] as HTMLElement | undefined;
          if (!target) return;

          let ancestor = target.parentElement;
          let expandedAny = false;
          while (ancestor && ancestor !== root) {
            if (ancestor.matches(".dw-rt-details.is-closed")) {
              ancestor.dispatchEvent(new CustomEvent("dw-details-expand"));
              expandedAny = true;
            }
            ancestor = ancestor.parentElement;
          }

          const reveal = () => {
            target.scrollIntoView({ behavior: "smooth", block: "center" });
            target.classList.remove("is-heading-flash");
            void target.offsetWidth;
            target.classList.add("is-heading-flash");
            window.setTimeout(() => target.classList.remove("is-heading-flash"), 1200);
          };

          if (expandedAny) {
            window.requestAnimationFrame(() => window.requestAnimationFrame(reveal));
          } else {
            reveal();
          }
        },
      }),
      [editor],
    );

    const applyLinkFromBubble = () => {
      if (!editor) return;
      const normalized = normalizeExternalUrl(bubbleLinkUrl);
      if (!normalized) {
        editor.chain().focus().extendMarkRange("link").unsetLink().run();
      } else {
        editor.chain().focus().extendMarkRange("link").setLink({ href: normalized }).run();
      }
      setBubbleLinkEditing(false);
    };

    const applyLinkFromPopover = () => {
      if (!editor) return;
      const normalized = normalizeExternalUrl(linkDraftUrl);
      if (!normalized) {
        editor.chain().focus().extendMarkRange("link").unsetLink().run();
      } else if (editor.state.selection.empty && !editor.isActive("link")) {
        editor
          .chain()
          .focus()
          .insertContent({
            type: "text",
            text: normalized,
            marks: [{ type: "link", attrs: { href: normalized } }],
          })
          .run();
      } else {
        editor.chain().focus().extendMarkRange("link").setLink({ href: normalized }).run();
      }
      setLinkPopover(null);
    };

    const inTable = !readOnly && (editor?.isActive("table") ?? false);
    const inDetailsSummary = !readOnly && (editor?.isActive("detailsSummary") ?? false);
    const portalTarget = wrapperRef.current?.closest("dialog, [data-modal-popup-root]") ?? document.body;
    const resolvedFixedHeight =
      fixedHeight ?? (minHeight !== undefined && maxHeight !== undefined && minHeight === maxHeight ? minHeight : undefined);
    const contentStyle =
      variant === "field"
        ? resolvedFixedHeight !== undefined
          ? {
              height: resolvedFixedHeight,
              minHeight: resolvedFixedHeight,
              maxHeight: resolvedFixedHeight,
              flex: "none" as const,
            }
          : {
              minHeight: minHeight ?? 84,
              maxHeight: maxHeight ?? 260,
            }
        : undefined;

    const isDocument = variant === "document";
    const toolbarVisible = editor && !readOnly && showToolbar;
    const uniformBlockKind = editor ? getUniformBlockKind(editor) : "paragraph";
    const paragraphCaption = getParagraphStyleCaption(uniformBlockKind);
    const historyButtons = toolbarVisible && (
      <div className="dw-rt-toolbar-group">
        <button
          type="button"
          className="dw-rt-tbtn"
          title={`撤销 (${formatPrimaryShortcut("Z")})`}
          disabled={!editor.can().undo()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 14L4 9l5-5" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 9h10.5a5.5 5.5 0 010 11H11" />
          </svg>
        </button>
        <button
          type="button"
          className="dw-rt-tbtn"
          title={`重做 (${formatRedoShortcut()})`}
          disabled={!editor.can().redo()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 14l5-5-5-5" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M20 9H9.5a5.5 5.5 0 000 11H13" />
          </svg>
        </button>
      </div>
    );
    const inlineCode = toolbarVisible && (
      <button
        type="button"
        className={`dw-rt-tbtn${editor.isActive("code") ? " is-active" : ""}`}
        title="行内代码 (`代码`)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleCode().run()}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M8 9l-4 3 4 3M16 9l4 3-4 3M14 6l-4 12" />
        </svg>
        {isDocument && <span>行内代码</span>}
      </button>
    );
    const blockTools = toolbarVisible && (
      <>
        <button
          type="button"
          className={`dw-rt-tbtn${editor.isActive("codeBlock") ? " is-active" : ""}`}
          title="代码块 (```)"
          disabled={inDetailsSummary}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 9l-2.5 3L9 15M15 9l2.5 3L15 15" />
          </svg>
          {isDocument && <span>代码块</span>}
        </button>
        <button
          type="button"
          className={`dw-rt-tbtn${inTable ? " is-active" : ""}`}
          title="插入 3×3 表格"
          disabled={inDetailsSummary}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M3 10h18M9 5v14M15 5v14" />
          </svg>
          {isDocument && <span>插入 3×3 表格</span>}
        </button>
        <button
          type="button"
          className={`dw-rt-tbtn${editor.isActive("details") ? " is-active" : ""}`}
          title="折叠块 (<details>)"
          disabled={inDetailsSummary}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().insertDetails().run()}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 6.5l3.5 2.5L5 11.5V6.5z" fill="currentColor" stroke="none" />
            <path strokeLinecap="round" d="M11 9h9M8 14h12M8 18h9" />
          </svg>
          {isDocument && <span>折叠块</span>}
        </button>
        <button
          type="button"
          className="dw-rt-tbtn"
          title="分割线 (---)"
          disabled={inDetailsSummary}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" d="M4 12h16" />
          </svg>
          {isDocument && <span>分割线</span>}
        </button>
      </>
    );

    return (
      <div
        ref={wrapperRef}
        className={`dw-rt-editor-shell is-${variant}${compact ? " is-compact" : ""}${readOnly ? " is-readonly" : ""}`}
      >
        {toolbarVisible && (
          <div className={`dw-rt-toolbar${compact || variant === "field" ? " is-compact" : ""}`} role="toolbar" aria-label="Markdown 格式工具栏">
            {isDocument ? (
              <FormatPicker label="段落样式" caption={paragraphCaption} disabled={inDetailsSummary}>
                {([0, 1, 2, 3] as const).map((level) => {
                  const active = level === 0 ? uniformBlockKind === "paragraph" : uniformBlockKind === `heading:${level}`;
                  return (
                    <button
                      type="button"
                      key={level}
                      className={`dw-rt-tbtn${active ? " is-active" : ""}`}
                      disabled={inDetailsSummary}
                      onClick={() => level ? editor.chain().focus().setHeading({ level }).run() : editor.chain().focus().setParagraph().run()}
                    >
                      {level ? "标题 " + level : "正文"}
                    </button>
                  );
                })}
              </FormatPicker>
            ) : (
              <>
                {historyButtons}
                <span className="dw-rt-toolbar-sep" aria-hidden="true" />
                <div className="dw-rt-toolbar-group">
                  {([1, 2, 3] as const).map((level) => (
                    <button
                      key={level}
                      type="button"
                      className={`dw-rt-tbtn is-text${uniformBlockKind === `heading:${level}` ? " is-active" : ""}`}
                      title={`标题 ${level} (${"#".repeat(level)} 空格)`}
                      disabled={inDetailsSummary}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editor.chain().focus().toggleHeading({ level }).run()}
                    >
                      H{level}
                    </button>
                  ))}
                </div>
              </>
            )}

            <span className="dw-rt-toolbar-sep" aria-hidden="true" />

            <div className="dw-rt-toolbar-group">
              <button
                type="button"
                className={`dw-rt-tbtn is-text${editor.isActive("bold") ? " is-active" : ""}`}
                title={`加粗 (${formatPrimaryShortcut("B")})`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleBold().run()}
              >
                <strong>B</strong>
              </button>
              <button
                type="button"
                className={`dw-rt-tbtn is-text${editor.isActive("italic") ? " is-active" : ""}`}
                title={`斜体 (${formatPrimaryShortcut("I")})`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleItalic().run()}
              >
                <em>I</em>
              </button>
              <button
                type="button"
                className={`dw-rt-tbtn is-text${editor.isActive("strike") ? " is-active" : ""}`}
                title="删除线 (~~文字~~)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleStrike().run()}
              >
                <span style={{ textDecoration: "line-through" }}>S</span>
              </button>
              <button
                type="button"
                className={`dw-rt-tbtn${editor.isActive("highlight") ? " is-active" : ""}`}
                title="高亮 (==文字==)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleHighlight().run()}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 20h9" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 3.5a2.12 2.12 0 113 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
              </button>
              {!isDocument && inlineCode}
              <button
                type="button"
                className={`dw-rt-tbtn${editor.isActive("link") ? " is-active" : ""}`}
                title={`插入或编辑链接 (${formatPrimaryShortcut("K")})`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const currentHref = (editor.getAttributes("link").href as string | undefined) ?? "";
                  setLinkDraftUrl(currentHref);
                  setLinkPopover({
                    href: currentHref,
                    top: Math.round(rect.bottom + 6),
                    left: Math.round(Math.max(12, Math.min(rect.left, window.innerWidth - 310))),
                    editing: true,
                  });
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
                </svg>
              </button>
            </div>

            <span className="dw-rt-toolbar-sep" aria-hidden="true" />

            <div className="dw-rt-toolbar-group">
              <button
                type="button"
                className={`dw-rt-tbtn${editor.isActive("taskList") ? " is-active" : ""}`}
                title="待办清单 (- [ ] )"
                disabled={inDetailsSummary}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleTaskList().run()}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="5" width="6" height="6" rx="1.5" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 8l1.2 1.2L8 6.8M13 8h8M13 16h8" />
                  <rect x="3" y="13" width="6" height="6" rx="1.5" />
                </svg>
              </button>
              <button
                type="button"
                className={`dw-rt-tbtn${editor.isActive("bulletList") ? " is-active" : ""}`}
                title="无序列表 (- )"
                disabled={inDetailsSummary}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleBulletList().run()}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="5" cy="7" r="1.2" fill="currentColor" stroke="none" />
                  <circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" />
                  <circle cx="5" cy="17" r="1.2" fill="currentColor" stroke="none" />
                  <path strokeLinecap="round" d="M9 7h11M9 12h11M9 17h11" />
                </svg>
              </button>
              <button
                type="button"
                className={`dw-rt-tbtn${editor.isActive("orderedList") ? " is-active" : ""}`}
                title="有序列表 (1. )"
                disabled={inDetailsSummary}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleOrderedList().run()}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" d="M10 7h10M10 12h10M10 17h10" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h1.5v4M4 10h3M4 15.2a1.3 1.3 0 012.3.8c0 1.2-2.3 1.8-2.3 3h2.6" />
                </svg>
              </button>
              <button
                type="button"
                className={`dw-rt-tbtn${editor.isActive("blockquote") ? " is-active" : ""}`}
                title="引用 (> )"
                disabled={inDetailsSummary}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 6v12M9 8h11M9 12h11M9 16h7" />
                </svg>
              </button>
              {isDocument ? (
                <FormatPicker label="更多格式" caption="•••">
                  {inlineCode}
                  {blockTools}
                </FormatPicker>
              ) : blockTools}
            </div>
            {isDocument && <div className="edit-history">{historyButtons}</div>}
          </div>
        )}

        {editor && inTable && (
          <div className="dw-rt-table-bar" role="toolbar" aria-label="表格操作">
            <span className="dw-rt-table-bar-label">表格</span>
            <button
              type="button"
              className="dw-rt-table-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().addRowAfter().run()}
            >
              + 下方插行
            </button>
            <button
              type="button"
              className="dw-rt-table-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().addColumnAfter().run()}
            >
              + 右侧插列
            </button>
            <button
              type="button"
              className="dw-rt-table-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().deleteRow().run()}
            >
              删行
            </button>
            <button
              type="button"
              className="dw-rt-table-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().deleteColumn().run()}
            >
              删列
            </button>
            <button
              type="button"
              className="dw-rt-table-btn is-danger"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().deleteTable().run()}
            >
              删除表格
            </button>
          </div>
        )}

        <EditorContent
          editor={editor}
          className={`dw-rt-content${variant === "field" || variant === "modal" ? " win-scroll" : ""}`}
          style={contentStyle}
        />

        {/* Selection Floating Bubble Toolbar */}
        {editor &&
          !readOnly &&
          bubble &&
          !slash &&
          !fence &&
          createPortal(
            <div
              className="dw-rt-bubble"
              style={{ top: `${bubble.top}px`, left: `${bubble.left}px` }}
              onMouseDown={(e) => {
                if (!(e.target as HTMLElement).closest("input")) {
                  e.preventDefault();
                }
              }}
            >
              {bubbleLinkEditing ? (
                <div className="dw-rt-bubble-link-form">
                  <input
                    type="text"
                    className="dw-rt-link-input"
                    value={bubbleLinkUrl}
                    autoFocus
                    placeholder="输入链接地址 https://…"
                    onChange={(e) => setBubbleLinkUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyLinkFromBubble();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setBubbleLinkEditing(false);
                        editor.commands.focus();
                      }
                    }}
                  />
                  <button type="button" className="dw-rt-link-apply" onClick={applyLinkFromBubble}>
                    应用
                  </button>
                </div>
              ) : (
                <>
                  {!inDetailsSummary && (
                    <button
                      type="button"
                      className={`dw-rt-bbtn${editor.isActive("heading", { level: 2 }) ? " is-active" : ""}`}
                      title="小节标题"
                      onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                    >
                      H2
                    </button>
                  )}
                  <button
                    type="button"
                    className={`dw-rt-bbtn${editor.isActive("bold") ? " is-active" : ""}`}
                    title="加粗"
                    onClick={() => editor.chain().focus().toggleBold().run()}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    className={`dw-rt-bbtn${editor.isActive("italic") ? " is-active" : ""}`}
                    title="斜体"
                    onClick={() => editor.chain().focus().toggleItalic().run()}
                  >
                    <em>I</em>
                  </button>
                  <button
                    type="button"
                    className={`dw-rt-bbtn${editor.isActive("strike") ? " is-active" : ""}`}
                    title="删除线"
                    onClick={() => editor.chain().focus().toggleStrike().run()}
                  >
                    <span style={{ textDecoration: "line-through" }}>S</span>
                  </button>
                  <button
                    type="button"
                    className={`dw-rt-bbtn${editor.isActive("highlight") ? " is-active" : ""}`}
                    title="高亮"
                    onClick={() => editor.chain().focus().toggleHighlight().run()}
                  >
                    高亮
                  </button>
                  <button
                    type="button"
                    className={`dw-rt-bbtn${editor.isActive("code") ? " is-active" : ""}`}
                    title="行内代码"
                    onClick={() => editor.chain().focus().toggleCode().run()}
                  >
                    {"</>"}
                  </button>
                  <button
                    type="button"
                    className={`dw-rt-bbtn${editor.isActive("link") ? " is-active" : ""}`}
                    title={`链接 (${formatPrimaryShortcut("K")})`}
                    onClick={() => {
                      setBubbleLinkUrl((editor.getAttributes("link").href as string | undefined) ?? "");
                      setBubbleLinkEditing(true);
                    }}
                  >
                    链接
                  </button>
                </>
              )}
            </div>,
            portalTarget,
          )}

        {/* Slash Command Menu */}
        {editor &&
          !readOnly &&
          slash &&
          createPortal(
            <div
              ref={slashMenuRef}
              className="dw-rt-slash-menu win-scroll"
              role="listbox"
              aria-label="插入 Markdown 块"
              style={{ top: `${slash.top}px`, left: `${slash.left}px` }}
              onMouseDown={(e) => e.preventDefault()}
            >
              <div className="dw-rt-slash-head">
                <span>插入格式</span>
                {slash.query && <span className="dw-rt-slash-query">/{slash.query}</span>}
              </div>
              {filteredSlash.length === 0 ? (
                <div className="dw-rt-slash-empty">没有匹配的格式指令</div>
              ) : (
                filteredSlash.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={idx === slashIdx}
                    className={`dw-rt-slash-item${idx === slashIdx ? " is-active" : ""}`}
                    onMouseEnter={() => {
                      slashScrollByKeyRef.current = false;
                      setSlashIdx(idx);
                    }}
                    onClick={() => executeSlashCommand(editor, item)}
                  >
                    <span className="dw-rt-slash-icon">{item.icon}</span>
                    <span className="dw-rt-slash-meta">
                      <span className="dw-rt-slash-label">{item.label}</span>
                      <span className="dw-rt-slash-desc">{item.desc}</span>
                    </span>
                    <span className="dw-rt-slash-kbd">{item.shortcut.trim()}</span>
                  </button>
                ))
              )}
            </div>,
            portalTarget,
          )}

        {/* Code Fence Language Autocomplete Menu (```lang) */}
        {editor &&
          !readOnly &&
          fence &&
          createPortal(
            <div
              ref={fenceMenuRef}
              className="dw-rt-fence-menu win-scroll"
              role="listbox"
              aria-label="选择代码块语言"
              style={{ top: `${fence.top}px`, left: `${fence.left}px` }}
              onMouseDown={(e) => e.preventDefault()}
            >
              {filteredFenceLangs.length === 0 ? (
                <div className="dw-rt-slash-empty">没有匹配的语言</div>
              ) : (
                filteredFenceLangs.map((item, idx) => (
                  <button
                    key={item.value || "plain"}
                    type="button"
                    role="option"
                    aria-selected={idx === fenceIdx}
                    className={`dw-rt-fence-item${idx === fenceIdx ? " is-active" : ""}`}
                    onMouseEnter={() => {
                      fenceScrollByKeyRef.current = false;
                      setFenceIdx(idx);
                    }}
                    onClick={() => executeFenceLanguage(editor, item)}
                  >
                    <CodeLanguageGlyph value={item.value} fallbackIcon={item.icon} />
                    <span className="dw-rt-fence-label">{getFenceMenuLangName(item)}</span>
                  </button>
                ))
              )}
            </div>,
            portalTarget,
          )}

        {/* Link Inspect / Edit Popover */}
        {editor &&
          !readOnly &&
          linkPopover &&
          createPortal(
            <div
              className="dw-rt-link-pop"
              style={{ top: `${linkPopover.top}px`, left: `${linkPopover.left}px` }}
            >
              {linkPopover.editing ? (
                <div className="dw-rt-bubble-link-form">
                  <input
                    type="text"
                    className="dw-rt-link-input"
                    value={linkDraftUrl}
                    autoFocus
                    placeholder="输入链接地址 https://…"
                    onChange={(e) => setLinkDraftUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyLinkFromPopover();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setLinkPopover(null);
                      }
                    }}
                  />
                  <button type="button" className="dw-rt-link-apply" onClick={applyLinkFromPopover}>
                    确定
                  </button>
                </div>
              ) : (
                <div className="dw-rt-link-preview-row">
                  <span className="dw-rt-link-url" title={linkPopover.href}>
                    {linkPopover.href}
                  </span>
                  <button
                    type="button"
                    className="dw-rt-link-action"
                    onClick={() => {
                      void handleOpenLink(linkPopover.href);
                      setLinkPopover(null);
                    }}
                  >
                    打开 ↗
                  </button>
                  <button
                    type="button"
                    className="dw-rt-link-action"
                    onClick={() => setLinkPopover((cur) => (cur ? { ...cur, editing: true } : null))}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="dw-rt-link-action is-danger"
                    onClick={() => {
                      editor.chain().focus().extendMarkRange("link").unsetLink().run();
                      setLinkPopover(null);
                    }}
                  >
                    移除
                  </button>
                </div>
              )}
            </div>,
            portalTarget,
          )}
      </div>
    );
  },
);

function FormatPicker({
  label,
  caption,
  disabled = false,
  children,
}: {
  label: string;
  caption: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      ref.current?.querySelector("button")?.focus();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return (
    <div className="format-menu" ref={ref} onMouseDown={(event) => event.preventDefault()}>
      <button
        type="button"
        className="dw-rt-tbtn"
        title={label}
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen(!open);
        }}
      >
        {caption}
        {label === "段落样式" && (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m6 9 6 6 6-6" />
          </svg>
        )}
      </button>
      {open && <div className="format-pop" onClick={() => setOpen(false)}>{children}</div>}
    </div>
  );
}
