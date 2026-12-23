import {
  type ReactNode,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  EditorContent,
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type Editor,
  type NodeViewProps,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import CodeBlock from "@tiptap/extension-code-block";
import Highlight from "@tiptap/extension-highlight";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { openExternalUrl } from "../tauri";
import { copyTextToClipboard } from "../utils/clipboard";
import { looksLikeMarkdownPaste } from "../utils/markdownNote";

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

const CODE_LANGUAGES = [
  { value: "", label: "纯文本" },
  { value: "bash", label: "Bash" },
  { value: "ts", label: "TypeScript" },
  { value: "js", label: "JavaScript" },
  { value: "python", label: "Python" },
  { value: "rust", label: "Rust" },
  { value: "sql", label: "SQL" },
  { value: "json", label: "JSON" },
  { value: "yaml", label: "YAML" },
  { value: "html", label: "HTML" },
  { value: "css", label: "CSS" },
  { value: "markdown", label: "Markdown" },
];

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
    id: "table",
    label: "表格",
    desc: "插入 3×3 数据表",
    shortcut: "| |",
    keywords: ["table", "grid", "表格", "表"],
    icon: "⊞",
    run: (editor) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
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

function CodeBlockNodeView({ editor, node, updateAttributes }: NodeViewProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const language = typeof node.attrs.language === "string" ? node.attrs.language : "";
  const isEditable = editor.isEditable;

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(node.textContent);
    if (ok) {
      setCopied(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    }
  };

  const hasPreset = CODE_LANGUAGES.some((item) => item.value === language);

  return (
    <NodeViewWrapper className="dw-rt-codeblock">
      <div className="dw-rt-codeblock-head" contentEditable={false}>
        {isEditable ? (
          <select
            className="dw-rt-code-lang"
            aria-label="代码块语言"
            value={language}
            onChange={(e) => updateAttributes({ language: e.target.value })}
          >
            {CODE_LANGUAGES.map((item) => (
              <option key={item.value || "plain"} value={item.value}>
                {item.label}
              </option>
            ))}
            {!hasPreset && language && <option value={language}>{language}</option>}
          </select>
        ) : (
          <span className="dw-rt-code-lang-readonly">
            {CODE_LANGUAGES.find((item) => item.value === language)?.label ?? (language || "纯文本")}
          </span>
        )}
        <button
          type="button"
          className={`dw-md-code-copy${copied ? " is-copied" : ""}`}
          onClick={() => void handleCopy()}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre>
        <NodeViewContent as={"code" as unknown as "div"} />
      </pre>
    </NodeViewWrapper>
  );
}

const EnhancedCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView);
  },
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => {
        if (!this.editor.isActive("codeBlock")) return false;
        this.editor.commands.insertContent("  ");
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
    const [bubble, setBubble] = useState<BubbleState | null>(null);
    const [bubbleLinkEditing, setBubbleLinkEditing] = useState(false);
    const [bubbleLinkUrl, setBubbleLinkUrl] = useState("");
    const [linkPopover, setLinkPopover] = useState<LinkPopoverState | null>(null);
    const [linkDraftUrl, setLinkDraftUrl] = useState("");

    const slashRef = useRef<SlashState | null>(null);
    slashRef.current = slash;
    const slashIdxRef = useRef(slashIdx);
    slashIdxRef.current = slashIdx;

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

    const executeSlashCommand = useCallback((editorInstance: Editor, item: SlashCommandItem) => {
      const currentSlash = slashRef.current;
      if (!currentSlash) return;
      editorInstance.chain().focus().deleteRange({ from: currentSlash.from, to: currentSlash.to }).run();
      item.run(editorInstance);
      setSlash(null);
      setSlashIdx(0);
    }, []);

    const detectSlashState = useCallback((editorInstance: Editor) => {
      if (readOnlyRef.current || !editorInstance.isEditable) {
        setSlash(null);
        return;
      }
      const { selection } = editorInstance.state;
      if (!selection.empty || editorInstance.isActive("codeBlock")) {
        setSlash(null);
        return;
      }
      const { $from } = selection;
      const parentText = $from.parent.textBetween(0, $from.parentOffset, "\n", "\0");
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
      if (selection.empty || editorInstance.isActive("codeBlock") || !editorInstance.isFocused) {
        setBubble(null);
        setBubbleLinkEditing(false);
        return;
      }
      try {
        const fromCoords = editorInstance.view.coordsAtPos(selection.from);
        const toCoords = editorInstance.view.coordsAtPos(selection.to);
        const midX = (fromCoords.left + toCoords.left) / 2;
        const topY = Math.min(fromCoords.top, toCoords.top) - 44;
        const barW = 316;
        const pad = 12;
        const left = Math.max(pad, Math.min(midX - barW / 2, window.innerWidth - barW - pad));
        const top = topY < pad ? Math.max(fromCoords.bottom, toCoords.bottom) + 8 : topY;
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
          link: {
            openOnClick: false,
            autolink: true,
            linkOnPaste: true,
            HTMLAttributes: {
              class: "dw-rt-link",
              rel: "noopener noreferrer",
            },
          },
        }),
        EnhancedCodeBlock,
        TaskList,
        TaskItem.configure({ nested: true }),
        TableKit.configure({
          table: { resizable: false, renderWrapper: true },
        }),
        Highlight.configure({ multicolor: false }),
        Placeholder.configure({
          placeholder,
          showOnlyWhenEditable: true,
          showOnlyCurrent: true,
        }),
        Markdown.configure({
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
          const currentSlash = slashRef.current;
          if (currentSlash) {
            const list = filteredSlashRef.current;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (list.length > 0) setSlashIdx((i) => (i + 1) % list.length);
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              if (list.length > 0) setSlashIdx((i) => (i - 1 + list.length) % list.length);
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

          // Mod+K opens link editing in bubble or link popover
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
            event.preventDefault();
            if (editor) {
              const currentHref = (editor.getAttributes("link").href as string | undefined) ?? "";
              if (!editor.state.selection.empty) {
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
          const html = event.clipboardData?.getData("text/html");
          const plain = event.clipboardData?.getData("text/plain") ?? "";
          if (html && html.trim()) return false;
          if (!plain || !looksLikeMarkdownPaste(plain)) return false;
          // If pasting a bare URL onto a text selection, let Link's linkOnPaste handle it
          if (!editor.state.selection.empty && /^https?:\/\/\S+$/i.test(plain.trim())) {
            return false;
          }
          event.preventDefault();
          editor.commands.insertContent(plain, { contentType: "markdown" });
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
      onBlur: () => {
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
      lastEmittedRef.current = value;
      try {
        editor.commands.setContent(value || "", { contentType: "markdown", emitUpdate: false });
      } finally {
        syncingRef.current = false;
      }
      setSlash(null);
      setBubble(null);
      setLinkPopover(null);
    }, [editor, noteId, value]);

    // Dismiss floating popovers when clicking outside
    useEffect(() => {
      if (!slash && !linkPopover && !bubbleLinkEditing) return;
      function onPointerDown(e: PointerEvent) {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (
          target.closest(".dw-rt-slash-menu") ||
          target.closest(".dw-rt-bubble") ||
          target.closest(".dw-rt-link-pop")
        ) {
          return;
        }
        setSlash(null);
        setLinkPopover(null);
        setBubbleLinkEditing(false);
      }
      document.addEventListener("pointerdown", onPointerDown, true);
      return () => document.removeEventListener("pointerdown", onPointerDown, true);
    }, [slash, linkPopover, bubbleLinkEditing]);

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
          target.scrollIntoView({ behavior: "smooth", block: "center" });
          target.classList.remove("is-heading-flash");
          void target.offsetWidth;
          target.classList.add("is-heading-flash");
          window.setTimeout(() => target.classList.remove("is-heading-flash"), 1200);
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
    const historyButtons = toolbarVisible && (
      <div className="dw-rt-toolbar-group">
        <button
          type="button"
          className="dw-rt-tbtn"
          title="撤销 (Ctrl+Z)"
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
          title="重做 (Ctrl+Y)"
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
          className="dw-rt-tbtn"
          title="分割线 (---)"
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
              <FormatPicker label="段落样式" caption={["正文", "标题 1", "标题 2", "标题 3"][editor.getAttributes("heading").level || 0]}>
                {([0, 1, 2, 3] as const).map((level) => (
                  <button
                    type="button"
                    key={level}
                    className="dw-rt-tbtn"
                    onClick={() => level ? editor.chain().focus().setHeading({ level }).run() : editor.chain().focus().setParagraph().run()}
                  >
                    {level ? "标题 " + level : "正文"}
                  </button>
                ))}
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
                      className={`dw-rt-tbtn is-text${editor.isActive("heading", { level }) ? " is-active" : ""}`}
                      title={`标题 ${level} (${"#".repeat(level)} 空格)`}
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
                title="加粗 (Ctrl+B)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleBold().run()}
              >
                <strong>B</strong>
              </button>
              <button
                type="button"
                className={`dw-rt-tbtn is-text${editor.isActive("italic") ? " is-active" : ""}`}
                title="斜体 (Ctrl+I)"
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
                title="插入或编辑链接 (Ctrl+K)"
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
                  <button
                    type="button"
                    className={`dw-rt-bbtn${editor.isActive("heading", { level: 2 }) ? " is-active" : ""}`}
                    title="小节标题"
                    onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                  >
                    H2
                  </button>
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
                    title="链接 (Ctrl+K)"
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
                    onMouseEnter={() => setSlashIdx(idx)}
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

function FormatPicker({ label, caption, children }: { label: string; caption: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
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
        onClick={() => setOpen(!open)}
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
