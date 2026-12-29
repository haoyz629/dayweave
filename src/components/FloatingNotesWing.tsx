import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { openExternalUrl } from "../tauri";
import type { FloatingNotesSide, Note, NoteGroup, NoteInput } from "../types/dayweave";
import { copyTextToClipboard } from "../utils/clipboard";
import { tokenizeCodeBlock } from "../utils/codeHighlight";
import { parseDateParts } from "../utils/dateUtils";
import {
  applyMarkdownSnippet,
  continueMarkdownListOnEnter,
  getNoteContentStats,
  getNoteDisplayTitle,
  getNoteExcerpt,
  indentMarkdownLines,
  normalizeCodeLanguage,
  parseMarkdownBlocks,
  toggleMarkdownChecklistLine,
  type MarkdownBlock,
  type MarkdownInlineToken,
  type MarkdownSnippetKind,
} from "../utils/markdownNote";
import {
  applyQuickAutocomplete,
  getQuickAutocompleteOptionAt,
  getQuickAutocompleteOptionCount,
  getQuickCaptureAutocomplete,
  parseQuickNoteCapture,
  type QuickAutocompleteItem,
} from "../utils/quickCapture";
import { QuickCaptureAutocompleteMenu, QuickCaptureCompiledPreview } from "./QuickCaptureAutocomplete";
import { tip } from "./TooltipHost";

export interface FloatingNotesWingProps {
  side: FloatingNotesSide;
  notes: Note[];
  noteGroups: NoteGroup[];
  todayDate: string;
  wingRef?: MutableRefObject<HTMLElement | null>;
  flushRef?: MutableRefObject<(() => Promise<void>) | null>;
  onClose: () => void;
  onHeaderPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
  onResizeBottomPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onFocusLockChange?: (locked: boolean) => void;
  onCreateNote: (input: NoteInput) => Promise<Note>;
  onUpdateNote: (noteId: string, input: NoteInput, expectedUpdatedAt: string) => Promise<Note>;
  onDeleteNote: (noteId: string) => Promise<Note>;
  onRestoreNote: (noteId: string) => Promise<Note>;
  onOpenInMain: (noteId?: string) => void;
}

type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";

interface DraftState {
  noteId: string | null;
  title: string;
  content: string;
  groupId: string;
  pinned: boolean;
  linkedDate: string;
  tagId: string;
}

interface WingToastState {
  text: string;
  isError?: boolean;
  undoLabel?: string;
  onUndo?: () => Promise<void> | void;
}

const ICONS = {
  search: "M16.5 16.5 21 21M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
  plus: "M12 5v14M5 12h14",
  close: "m6 6 12 12M18 6 6 18",
  back: "m10 5-7 7 7 7M3 12h18",
  collapseRight: "m9 6 6 6-6 6M19 5v14",
  collapseLeft: "m15 6-6 6 6 6M5 5v14",
  pin: "m14 3 7 7-3 1-4 4v4l-9-9h4l4-4 1-3ZM9.5 14.5 3 21",
  edit: "M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5Z",
  copy: "M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4.5 16A2 2 0 0 1 3 14V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2",
  trash: "M4 7h16M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11.5v5M14 11.5v5",
  check: "m5 12 5 5L20 6",
  chevronDown: "m6 9 6 6 6-6",
  folder: "M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z",
  inbox: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Zm0 7h4.5l1.5 2h4l1.5-2H20",
  external: "M14 5h5v5M10 14 19 5M19 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5",
  checklist: "M9 6h11M9 12h11M9 18h11M4 6l1.5 1.5L7 5M4 12l1.5 1.5L7 11M4 18h2",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  quote: "M10 8H6a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2v2a2 2 0 0 1-2 2M20 8h-4a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2v2a2 2 0 0 1-2 2",
  bold: "M7 5h6a3.5 3.5 0 0 1 0 7H7V5Zm0 7h7a3.5 3.5 0 0 1 0 7H7v-7Z",
  code: "m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14",
  note: "M6 3.5h8l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 19V5A1.5 1.5 0 0 1 6.5 3.5Zm8 0V8h4M8.5 12h7M8.5 15.5h4.5",
} as const;

function WingIcon({ name, size = 14 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

function formatNoteTime(updatedAt: string, todayDate: string): string {
  if (!updatedAt) return "刚刚";
  const datePart = updatedAt.slice(0, 10);
  if (datePart === todayDate) {
    const timeMatch = updatedAt.match(/T(\d{2}:\d{2})/);
    return timeMatch ? timeMatch[1] : "今天";
  }
  const todayMs = Date.parse(`${todayDate}T00:00:00Z`);
  const itemMs = Date.parse(`${datePart}T00:00:00Z`);
  if (!Number.isNaN(todayMs) && !Number.isNaN(itemMs)) {
    const diffDays = Math.round((todayMs - itemMs) / 86400000);
    if (diffDays === 1) return "昨天";
    if (diffDays === 2) return "前天";
  }
  const m = datePart.match(/^\d{4}-(\d{2})-(\d{2})$/);
  return m ? `${Number(m[1])}/${Number(m[2])}` : datePart;
}

function formatQuickPreviewDateChip(dateStr: string, prefix: string | null, todayDate: string): string {
  if (dateStr === todayDate) return "今日";
  const parts = parseDateParts(dateStr);
  const md =
    dateStr.slice(0, 4) !== todayDate.slice(0, 4)
      ? `${parts.year}/${parts.month}/${parts.day}`
      : `${parts.month}/${parts.day}`;
  if (prefix && !/\d/.test(prefix)) return `${prefix} ${md}`;
  return md;
}

interface WingGroupDropdownProps {
  value: string;
  groups: NoteGroup[];
  groupCounts: Map<string, number>;
  ungroupedCount: number;
  variant: "chip" | "field";
  ariaLabel: string;
  onChange: (groupId: string) => void;
  onOpenChange?: (open: boolean) => void;
}

function WingGroupDropdown({
  value,
  groups,
  groupCounts,
  ungroupedCount,
  variant,
  ariaLabel,
  onChange,
  onOpenChange,
}: WingGroupDropdownProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<"bottom" | "top">("bottom");
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const options = useMemo(
    () => [
      { id: "", name: "未分组", count: ungroupedCount, isUngrouped: true },
      ...groups.map((g) => ({
        id: g.id,
        name: g.name,
        count: groupCounts.get(g.id) ?? 0,
        isUngrouped: false,
      })),
    ],
    [groupCounts, groups, ungroupedCount],
  );

  const selectedOption = useMemo(
    () => options.find((opt) => opt.id === value) ?? options[0],
    [options, value],
  );

  useEffect(() => {
    onOpenChange?.(open);
    return () => {
      if (open) onOpenChange?.(false);
    };
  }, [onOpenChange, open]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const wing = trigger.closest<HTMLElement>(".dw-fl-notes-wing");
    const bottomLimit = wing ? wing.getBoundingClientRect().bottom - 10 : window.innerHeight - 10;
    const estHeight = Math.min(220, options.length * 30 + 18);
    setPlacement(bottomLimit - rect.bottom >= estHeight ? "bottom" : "top");
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const selectedIndex = Math.max(
      0,
      options.findIndex((o) => o.id === value),
    );
    setActiveIdx(selectedIndex);

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx((prev) => (prev + 1) % options.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx((prev) => (prev - 1 + options.length) % options.length);
      } else if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx(0);
      } else if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx(options.length - 1);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        const chosen = options[activeIdx];
        if (chosen) {
          onChange(chosen.id);
        }
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [activeIdx, onChange, open, options, value]);

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;
    const activeEl = menu.querySelector<HTMLElement>(`[data-opt-idx="${activeIdx}"]`);
    if (!activeEl) return;
    const top = activeEl.offsetTop;
    const bottom = top + activeEl.offsetHeight;
    if (top < menu.scrollTop + 4) {
      menu.scrollTop = Math.max(0, top - 4);
    } else if (bottom > menu.scrollTop + menu.clientHeight - 4) {
      menu.scrollTop = bottom - menu.clientHeight + 4;
    }
  }, [activeIdx, open]);

  return (
    <div
      ref={wrapRef}
      className={`dw-fln-dd is-${variant}${open ? " is-open" : ""}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`dw-fln-dd-trigger is-${variant}${value ? " has-group" : ""}${open ? " is-open" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="dw-fln-dd-ico">
          <WingIcon name={value ? "folder" : "inbox"} size={11.5} />
        </span>
        <span className="dw-fln-dd-label">{selectedOption.name}</span>
        <span className="dw-fln-dd-chev">
          <WingIcon name="chevronDown" size={11} />
        </span>
      </button>

      {open && (
        <div
          ref={menuRef}
          className={`dw-fln-dd-menu is-${placement} win-scroll`}
          role="listbox"
          aria-label={ariaLabel}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.id === value;
            const isActive = idx === activeIdx;
            return (
              <div key={opt.id || "__ungrouped"}>
                {idx === 1 && <div className="dw-fln-dd-sep" role="separator" />}
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-opt-idx={idx}
                  className={`dw-fln-dd-opt${isSelected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                  }}
                >
                  <span className="dw-fln-dd-opt-main">
                    <span className="dw-fln-dd-opt-ico">
                      <WingIcon name={opt.isUngrouped ? "inbox" : "folder"} size={12} />
                    </span>
                    <span className="dw-fln-dd-opt-name">{opt.name}</span>
                  </span>
                  <span className="dw-fln-dd-opt-right">
                    {opt.count > 0 && <span className="dw-fln-dd-opt-count font-mono">{opt.count}</span>}
                    <span className="dw-fln-dd-opt-check" aria-hidden="true">
                      {isSelected ? <WingIcon name="check" size={12} /> : null}
                    </span>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function renderHighlightedCode(code: string, rawLang: string) {
  const lang = normalizeCodeLanguage(rawLang);
  if (!lang) return code;
  const tokens = tokenizeCodeBlock(code, lang);
  if (tokens.length === 0) return code;

  const nodes: (string | JSX.Element)[] = [];
  let cursor = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.from > cursor) {
      nodes.push(code.slice(cursor, tok.from));
    }
    nodes.push(
      <span key={i} className={`dw-tok-${tok.kind}`}>
        {code.slice(tok.from, tok.to)}
      </span>,
    );
    cursor = tok.to;
  }
  if (cursor < code.length) {
    nodes.push(code.slice(cursor));
  }
  return nodes;
}

export function FloatingNotesWing({
  side,
  notes,
  noteGroups,
  todayDate,
  wingRef,
  flushRef,
  onClose,
  onHeaderPointerDown,
  onResizeBottomPointerDown,
  onFocusLockChange,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onRestoreNote,
  onOpenInMain,
}: FloatingNotesWingProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<boolean>(false);
  const [creatingNew, setCreatingNew] = useState<boolean>(false);
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [query, setQuery] = useState<string>("");
  const [quickInput, setQuickInput] = useState<string>("");
  const [quickCaret, setQuickCaret] = useState<number>(0);
  const [quickAcIdx, setQuickAcIdx] = useState<number>(0);
  const [quickAcDismissed, setQuickAcDismissed] = useState<boolean>(false);
  const [quickSubmitting, setQuickSubmitting] = useState<boolean>(false);
  const [freshId, setFreshId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>("");
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [inputFocused, setInputFocused] = useState<boolean>(false);
  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const [wingToast, setWingToast] = useState<WingToastState | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<number>(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const freshTimerRef = useRef<number | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const savingPromiseRef = useRef<Promise<Note | null> | null>(null);
  const editFocusTargetRef = useRef<"title" | "body" | null>(null);

  const activeNotes = useMemo(() => notes.filter((n) => !n.deletedAt), [notes]);
  const groupNameMap = useMemo(() => new Map(noteGroups.map((g) => [g.id, g.name])), [noteGroups]);
  const { groupCounts, ungroupedCount } = useMemo(() => {
    const counts = new Map<string, number>();
    let ungrouped = 0;
    for (const n of activeNotes) {
      if (n.groupId) {
        counts.set(n.groupId, (counts.get(n.groupId) ?? 0) + 1);
      } else {
        ungrouped += 1;
      }
    }
    return { groupCounts: counts, ungroupedCount: ungrouped };
  }, [activeNotes]);

  const selectedNote = useMemo(
    () => (selectedId ? activeNotes.find((n) => n.id === selectedId) ?? null : null),
    [activeNotes, selectedId],
  );

  const notesRef = useRef(activeNotes);
  notesRef.current = activeNotes;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // Hold dock expansion while typing, editing, or choosing from the custom group dropdown
  useEffect(() => {
    onFocusLockChange?.(inputFocused || editing || dropdownOpen);
  }, [dropdownOpen, editing, inputFocused, onFocusLockChange]);

  useEffect(() => {
    return () => {
      onFocusLockChange?.(false);
    };
  }, [onFocusLockChange]);

  // If the selected note was deleted externally (e.g. from main window or MCP), return cleanly to list
  useEffect(() => {
    if (selectedId && !creatingNew && !selectedNote) {
      setSelectedId(null);
      setEditing(false);
      setDraft(null);
      setSaveStatus("idle");
    }
  }, [creatingNew, selectedId, selectedNote]);

  // Reset group filter if that group no longer exists
  useEffect(() => {
    if (groupFilter !== "all" && groupFilter !== "ungrouped" && !groupNameMap.has(groupFilter)) {
      setGroupFilter("all");
    }
  }, [groupFilter, groupNameMap]);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setWingToast(null);
  }, []);

  const notifyWing = useCallback(
    (text: string, isError = false, undo?: { label?: string; action: () => Promise<void> | void }) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setWingToast({
        text,
        isError,
        undoLabel: undo?.label ?? (undo ? "撤销" : undefined),
        onUndo: undo?.action,
      });
      toastTimerRef.current = window.setTimeout(() => {
        setWingToast(null);
        toastTimerRef.current = null;
      }, undo ? 4600 : 2200);
    },
    [],
  );

  const flashFreshNote = useCallback((id: string) => {
    if (freshTimerRef.current) window.clearTimeout(freshTimerRef.current);
    setFreshId(id);
    freshTimerRef.current = window.setTimeout(() => setFreshId((cur) => (cur === id ? null : cur)), 2400);
  }, []);

  const hasUngrouped = ungroupedCount > 0;

  const filteredNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activeNotes
      .filter((n) => {
        if (groupFilter === "ungrouped" && n.groupId) return false;
        if (groupFilter !== "all" && groupFilter !== "ungrouped" && n.groupId !== groupFilter) return false;
        if (!q) return true;
        const gName = n.groupId ? (groupNameMap.get(n.groupId) ?? "") : "未分组";
        return `${n.title}\n${n.content}\n${gName}`.toLowerCase().includes(q);
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  }, [activeNotes, groupFilter, groupNameMap, query]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (freshTimerRef.current) window.clearTimeout(freshTimerRef.current);
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    if (!selectedId && !creatingNew && listRef.current) {
      listRef.current.scrollTop = listScrollRef.current;
    }
  }, [selectedId, creatingNew]);

  useLayoutEffect(() => {
    if (!editing || !editFocusTargetRef.current) return;
    const target = editFocusTargetRef.current;
    editFocusTargetRef.current = null;
    if (target === "body" && bodyTextareaRef.current) {
      const el = bodyTextareaRef.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    } else if (target === "title" && titleInputRef.current) {
      titleInputRef.current.focus();
    }
  }, [editing, creatingNew]);

  const handleOpenLink = useCallback(
    async (url: string) => {
      try {
        await openExternalUrl(url);
      } catch (err) {
        notifyWing(err instanceof Error ? err.message : "无法打开链接", true);
      }
    },
    [notifyWing],
  );

  const copyText = useCallback(
    async (text: string, key: string) => {
      const ok = await copyTextToClipboard(text);
      if (!ok) {
        notifyWing("复制失败，请手动选中复制", true);
        return;
      }
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      setCopiedKey(key);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(""), 1400);
    },
    [notifyWing],
  );

  const isDraftChanged = useCallback((d: DraftState | null): boolean => {
    if (!d) return false;
    if (!d.noteId) {
      return Boolean(d.title.trim() || d.content.trim());
    }
    const existing = notesRef.current.find((n) => n.id === d.noteId);
    if (!existing) return false;
    return (
      d.title.trim() !== existing.title.trim() ||
      d.content !== existing.content ||
      d.groupId !== existing.groupId ||
      d.pinned !== existing.pinned
    );
  }, []);

  const persistDraft = useCallback(
    async (explicitDraft?: DraftState | null): Promise<Note | null> => {
      if (savingPromiseRef.current) {
        await savingPromiseRef.current;
      }
      const target = explicitDraft ?? draftRef.current;
      if (!target) return null;
      if (!isDraftChanged(target)) {
        setSaveStatus("saved");
        return target.noteId ? notesRef.current.find((n) => n.id === target.noteId) ?? null : null;
      }
      let run: Promise<Note | null> | null = null;
      run = (async (): Promise<Note | null> => {
        setSaveStatus("saving");
        try {
          if (!target.noteId) {
            const created = await onCreateNote({
              title: target.title.trim(),
              content: target.content,
              tagId: target.tagId,
              groupId: target.groupId,
              pinned: target.pinned,
              linkedDate: target.linkedDate || todayDate,
            });
            setCreatingNew(false);
            setSelectedId(created.id);
            flashFreshNote(created.id);
            setDraft((prev) => (prev && !prev.noteId ? { ...prev, noteId: created.id } : prev));
            setSaveStatus("saved");
            return created;
          }
          const existing = notesRef.current.find((n) => n.id === target.noteId);
          if (!existing) {
            setSaveStatus("error");
            return null;
          }
          const saved = await onUpdateNote(
            existing.id,
            {
              title: target.title.trim(),
              content: target.content,
              tagId: existing.tagId,
              groupId: target.groupId,
              pinned: target.pinned,
              linkedDate: existing.linkedDate,
            },
            existing.updatedAt,
          );
          setSaveStatus("saved");
          return saved;
        } catch (err) {
          setSaveStatus("error");
          notifyWing(`保存便签失败：${String(err)}`, true);
          return null;
        } finally {
          if (savingPromiseRef.current === run) {
            savingPromiseRef.current = null;
          }
        }
      })();
      savingPromiseRef.current = run;
      return run;
    },
    [flashFreshNote, isDraftChanged, notifyWing, onCreateNote, onUpdateNote, todayDate],
  );

  const flushPendingEdit = useCallback(async () => {
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    const cur = draftRef.current;
    if (editing && cur && (cur.noteId || cur.title.trim() || cur.content.trim())) {
      await persistDraft(cur);
    }
  }, [editing, persistDraft]);

  useEffect(() => {
    if (!flushRef) return;
    flushRef.current = flushPendingEdit;
    return () => {
      flushRef.current = null;
    };
  }, [flushPendingEdit, flushRef]);

  const handleCollapseWing = useCallback(async () => {
    await flushPendingEdit();
    onClose();
  }, [flushPendingEdit, onClose]);

  const scheduleAutosave = useCallback(
    (next: DraftState) => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
      if (!next.noteId) {
        setSaveStatus(next.title.trim() || next.content.trim() ? "dirty" : "idle");
        return;
      }
      setSaveStatus("dirty");
      autosaveTimerRef.current = window.setTimeout(() => {
        void persistDraft(draftRef.current);
      }, 550);
    },
    [persistDraft],
  );

  const openRead = useCallback((note: Note) => {
    if (listRef.current) listScrollRef.current = listRef.current.scrollTop;
    setFreshId(null);
    setCreatingNew(false);
    setEditing(false);
    setDraft(null);
    setSaveStatus("idle");
    setSelectedId(note.id);
  }, []);

  const enterEdit = useCallback(
    (note: Note, focusBody = false) => {
      if (listRef.current && !selectedId) listScrollRef.current = listRef.current.scrollTop;
      setFreshId(null);
      setCreatingNew(false);
      setSelectedId(note.id);
      setDraft({
        noteId: note.id,
        title: note.title,
        content: note.content,
        groupId: note.groupId,
        pinned: note.pinned,
        linkedDate: note.linkedDate,
        tagId: note.tagId,
      });
      editFocusTargetRef.current = focusBody ? "body" : "title";
      setEditing(true);
      setSaveStatus("saved");
    },
    [selectedId],
  );

  const startNewNote = useCallback(() => {
    if (listRef.current) listScrollRef.current = listRef.current.scrollTop;
    const defaultGroup = groupFilter !== "all" && groupFilter !== "ungrouped" ? groupFilter : "";
    setSelectedId(null);
    setCreatingNew(true);
    editFocusTargetRef.current = "title";
    setEditing(true);
    setSaveStatus("idle");
    setDraft({
      noteId: null,
      title: "",
      content: "",
      groupId: defaultGroup,
      pinned: false,
      linkedDate: todayDate,
      tagId: "",
    });
  }, [groupFilter, todayDate]);

  const finishEdit = useCallback(async () => {
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    const current = draftRef.current;
    if (!current) {
      setEditing(false);
      setCreatingNew(false);
      return;
    }
    if (!current.noteId && !current.title.trim() && !current.content.trim()) {
      setEditing(false);
      setCreatingNew(false);
      setDraft(null);
      setSelectedId(null);
      setSaveStatus("idle");
      return;
    }
    const saved = await persistDraft(current);
    if (saved || !isDraftChanged(current)) {
      if (saved) setSelectedId(saved.id);
      setCreatingNew(false);
      setEditing(false);
      setDraft(null);
    }
  }, [isDraftChanged, persistDraft]);

  const handleBackToList = useCallback(async () => {
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    const prevId = selectedId;
    await flushPendingEdit();
    setEditing(false);
    setCreatingNew(false);
    setDraft(null);
    setSelectedId(null);
    setSaveStatus("idle");
    if (prevId) {
      window.requestAnimationFrame(() => {
        document.getElementById(`fln-row-${prevId}`)?.focus({ preventScroll: true });
      });
    }
  }, [flushPendingEdit, selectedId]);

  const handleTogglePin = useCallback(
    async (note: Note) => {
      try {
        const saved = await onUpdateNote(
          note.id,
          {
            title: note.title,
            content: note.content,
            tagId: note.tagId,
            groupId: note.groupId,
            pinned: !note.pinned,
            linkedDate: note.linkedDate,
          },
          note.updatedAt,
        );
        notifyWing(saved.pinned ? "已置顶便签" : "已取消置顶");
      } catch (err) {
        notifyWing(`更新置顶失败：${String(err)}`, true);
      }
    },
    [notifyWing, onUpdateNote],
  );

  const handleDeleteNoteFromList = useCallback(
    async (note: Note) => {
      const displayTitle = getNoteDisplayTitle(note);
      try {
        await onDeleteNote(note.id);
        notifyWing(`已移入回收站「${displayTitle}」`, false, {
          label: "撤销",
          action: async () => {
            try {
              const restored = await onRestoreNote(note.id);
              flashFreshNote(restored.id);
              notifyWing(`已恢复「${getNoteDisplayTitle(restored)}」`);
            } catch (err) {
              notifyWing(`恢复便签失败：${String(err)}`, true);
            }
          },
        });
      } catch (err) {
        notifyWing(`删除便签失败：${String(err)}`, true);
      }
    },
    [flashFreshNote, notifyWing, onDeleteNote, onRestoreNote],
  );

  const handleQuickGroupChange = useCallback(
    async (note: Note, nextGroupId: string) => {
      if (nextGroupId === note.groupId) return;
      try {
        await onUpdateNote(
          note.id,
          {
            title: note.title,
            content: note.content,
            tagId: note.tagId,
            groupId: nextGroupId,
            pinned: note.pinned,
            linkedDate: note.linkedDate,
          },
          note.updatedAt,
        );
        const label = nextGroupId ? (groupNameMap.get(nextGroupId) ?? "分组") : "未分组";
        notifyWing(`已移至「${label}」`);
      } catch (err) {
        notifyWing(`修改分组失败：${String(err)}`, true);
      }
    },
    [groupNameMap, notifyWing, onUpdateNote],
  );

  const handleToggleChecklist = useCallback(
    async (note: Note, lineIndex: number) => {
      const nextContent = toggleMarkdownChecklistLine(note.content, lineIndex);
      if (nextContent === note.content) return;
      try {
        await onUpdateNote(
          note.id,
          {
            title: note.title,
            content: nextContent,
            tagId: note.tagId,
            groupId: note.groupId,
            pinned: note.pinned,
            linkedDate: note.linkedDate,
          },
          note.updatedAt,
        );
      } catch (err) {
        notifyWing(`更新清单失败：${String(err)}`, true);
      }
    },
    [notifyWing, onUpdateNote],
  );

  // Unified quick-capture autocomplete & compiled preview (same rules as TopQuickCapture & FloatingApp)
  const quickAcMatch = useMemo(() => {
    if (quickAcDismissed || !quickInput) return null;
    return getQuickCaptureAutocomplete(quickInput, quickCaret, "note", [], noteGroups);
  }, [noteGroups, quickAcDismissed, quickCaret, quickInput]);

  const quickAcOptionCount = getQuickAutocompleteOptionCount(quickAcMatch);
  const activeQuickAcIdx = quickAcOptionCount > 0 ? Math.min(quickAcIdx, quickAcOptionCount - 1) : 0;

  const fallbackFilterGroupId =
    groupFilter !== "all" && groupFilter !== "ungrouped" && groupNameMap.has(groupFilter) ? groupFilter : "";

  const quickCompiledPreview = useMemo(() => {
    const clean = quickInput.trim();
    if (!clean) return null;
    const parsed = parseQuickNoteCapture(clean, noteGroups, { todayDate });
    if (!parsed.groupId && fallbackFilterGroupId) {
      return {
        ...parsed,
        groupId: fallbackFilterGroupId,
        groupName: groupNameMap.get(fallbackFilterGroupId) ?? "",
      };
    }
    return parsed;
  }, [fallbackFilterGroupId, groupNameMap, noteGroups, quickInput, todayDate]);

  const quickPreviewDateLabel = useMemo(() => {
    if (!quickCompiledPreview?.linkedDate) return "";
    return formatQuickPreviewDateChip(quickCompiledPreview.linkedDate, quickCompiledPreview.datePrefix, todayDate);
  }, [quickCompiledPreview, todayDate]);

  const handleSelectQuickAutocomplete = useCallback(
    (item: QuickAutocompleteItem) => {
      if (!quickAcMatch) return;
      const applied = applyQuickAutocomplete(quickInput, quickAcMatch.triggerStart, quickAcMatch.triggerEnd, item);
      setQuickInput(applied.value);
      setQuickCaret(applied.nextCaret);
      setQuickAcIdx(0);
      setQuickAcDismissed(false);
      window.requestAnimationFrame(() => {
        const el = quickInputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(applied.nextCaret, applied.nextCaret);
      });
    },
    [quickAcMatch, quickInput],
  );

  const handleQuickNoteSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const raw = quickInput.trim();
      if (!raw || quickSubmitting) return;
      const parsed = parseQuickNoteCapture(raw, noteGroups, { todayDate });
      if (!parsed.hasContent) {
        notifyWing("请输入便签内容", true);
        return;
      }
      const targetGroupId = parsed.groupId || fallbackFilterGroupId;
      setQuickSubmitting(true);
      try {
        const created = await onCreateNote({
          title: "",
          content: parsed.content,
          tagId: "",
          groupId: targetGroupId,
          pinned: false,
          linkedDate: parsed.linkedDate ?? todayDate,
        });
        setQuickInput("");
        setQuickCaret(0);
        setQuickAcIdx(0);
        setQuickAcDismissed(false);
        flashFreshNote(created.id);
        const groupLabel = parsed.groupName || (targetGroupId ? (groupNameMap.get(targetGroupId) ?? "") : "");
        const suffix = groupLabel ? ` · ${groupLabel}` : "";
        notifyWing(`已记便签「${parsed.displayTitle}」${suffix}`);
      } catch (err) {
        notifyWing(`保存便签失败：${String(err)}`, true);
      } finally {
        setQuickSubmitting(false);
      }
    },
    [
      fallbackFilterGroupId,
      flashFreshNote,
      groupNameMap,
      noteGroups,
      notifyWing,
      onCreateNote,
      quickInput,
      quickSubmitting,
      todayDate,
    ],
  );

  const updateDraftField = useCallback(
    (patch: Partial<DraftState>) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next = { ...prev, ...patch };
        draftRef.current = next;
        scheduleAutosave(next);
        return next;
      });
    },
    [scheduleAutosave],
  );

  const handleSnippet = useCallback(
    (kind: MarkdownSnippetKind) => {
      const ta = bodyTextareaRef.current;
      const current = draftRef.current;
      if (!ta || !current) return;
      const start = ta.selectionStart ?? current.content.length;
      const end = ta.selectionEnd ?? current.content.length;
      const res = applyMarkdownSnippet(current.content, start, end, kind);
      updateDraftField({ content: res.value });
      window.requestAnimationFrame(() => {
        ta.focus();
        ta.setSelectionRange(res.selectionStart, res.selectionEnd);
      });
    },
    [updateDraftField],
  );

  const handleBodyKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
        const key = e.key.toLowerCase();
        if (key === "s") {
          e.preventDefault();
          if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
          void persistDraft(draftRef.current).then((saved) => {
            if (saved) notifyWing("便签已保存");
          });
          return;
        }
        if (key === "b") {
          e.preventDefault();
          handleSnippet("bold");
          return;
        }
        if (key === "i") {
          e.preventDefault();
          handleSnippet("italic");
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const ta = e.currentTarget;
        const res = continueMarkdownListOnEnter(ta.value, ta.selectionStart, ta.selectionEnd);
        if (res) {
          e.preventDefault();
          updateDraftField({ content: res.value });
          window.requestAnimationFrame(() => ta.setSelectionRange(res.selectionStart, res.selectionEnd));
          return;
        }
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const ta = e.currentTarget;
        const res = indentMarkdownLines(ta.value, ta.selectionStart, ta.selectionEnd, e.shiftKey);
        updateDraftField({ content: res.value });
        window.requestAnimationFrame(() => ta.setSelectionRange(res.selectionStart, res.selectionEnd));
      }
    },
    [handleSnippet, notifyWing, persistDraft, updateDraftField],
  );

  // Scoped keyboard shortcuts (Layered Escape + Ctrl/Cmd+E to edit from reading view)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest(".dw-fl-main-pane")) return;
      const inWing = Boolean(targetEl?.closest(".dw-fl-notes-wing") || document.activeElement === document.body);
      if (!inWing) return;

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "e" && selectedNote && !editing) {
        e.preventDefault();
        enterEdit(selectedNote, true);
        return;
      }

      if (e.key !== "Escape") return;
      e.preventDefault();
      if (editing) {
        void finishEdit();
        return;
      }
      if (selectedId) {
        void handleBackToList();
        return;
      }
      if (query) {
        setQuery("");
        searchInputRef.current?.focus();
        return;
      }
      void handleCollapseWing();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editing, enterEdit, finishEdit, handleBackToList, handleCollapseWing, query, selectedId, selectedNote]);

  const renderInlineTokens = useCallback(
    (tokens: MarkdownInlineToken[], keyPrefix: string) =>
      tokens.map((tok, idx) => {
        const key = `${keyPrefix}-${idx}`;
        if (tok.type === "strong") return <strong key={key}>{tok.text}</strong>;
        if (tok.type === "em") return <em key={key}>{tok.text}</em>;
        if (tok.type === "strong_em") {
          return (
            <strong key={key}>
              <em>{tok.text}</em>
            </strong>
          );
        }
        if (tok.type === "strike") return <del key={key} className="dw-fln-strike">{tok.text}</del>;
        if (tok.type === "highlight") return <mark key={key} className="dw-fln-mark">{tok.text}</mark>;
        if (tok.type === "br") return <br key={key} />;
        if (tok.type === "code") return <code key={key} className="dw-fln-inline-code">{tok.text}</code>;
        if (tok.type === "link") {
          return (
            <a
              key={key}
              href={tok.url}
              className="dw-fln-link"
              title={tok.url}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void handleOpenLink(tok.url);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <span>{tok.label}</span>
              <span className="dw-fln-link-arrow" aria-hidden="true">↗</span>
            </a>
          );
        }
        return <span key={key}>{tok.text}</span>;
      }),
    [handleOpenLink],
  );

  const renderWingToast = () =>
    wingToast && (
      <div className={`dw-fl-toast dw-fln-toast${wingToast.isError ? " is-error" : ""}`} role="status">
        <span className="dw-fl-toast-msg">{wingToast.text}</span>
        {wingToast.onUndo && (
          <div className="dw-fl-toast-acts">
            <button
              type="button"
              className="dw-fl-toast-undo"
              onClick={() => {
                const fn = wingToast.onUndo;
                dismissToast();
                void fn?.();
              }}
            >
              {wingToast.undoLabel ?? "撤销"}
            </button>
            <button
              type="button"
              className="dw-fl-toast-close"
              aria-label="关闭提示"
              onClick={dismissToast}
            >
              <WingIcon name="close" size={11} />
            </button>
          </div>
        )}
      </div>
    );

  const renderBody = () => {
    if (creatingNew || selectedNote) {
      const isEditMode = editing && draft;

      if (isEditMode) {
        const charCount = draft.content.replace(/\s+/g, "").length;
        const statusText =
          saveStatus === "saving"
            ? "保存中…"
            : saveStatus === "saved"
              ? "已保存"
              : saveStatus === "dirty"
                ? "未保存"
                : saveStatus === "error"
                  ? "保存失败"
                  : "";
        return (
          <section className="dw-fln-root dw-fln-editor dw-fln-view-in" aria-label={creatingNew ? "新建便签" : "编辑便签"}>
            <div className="dw-fln-bar">
              <button
                type="button"
                className="dw-fln-btn-ghost dw-fln-back"
                onClick={() => void handleBackToList()}
              >
                <WingIcon name="back" size={14} />
                <span>列表</span>
              </button>
              <div className="dw-fln-bar-right">
                {statusText && (
                  <span
                    className={`dw-fln-save-state is-${saveStatus}`}
                    aria-live="polite"
                  >
                    <span className="dw-fln-save-dot" aria-hidden="true" />
                    <span>{statusText}</span>
                  </span>
                )}
                <button
                  type="button"
                  className="dw-fln-btn-primary"
                  onClick={() => void finishEdit()}
                >
                  完成
                </button>
              </div>
            </div>

            <div className="dw-fln-edit-meta">
              <div className="dw-fln-group-select-wrap">
                <span className="dw-fln-meta-label">分组</span>
                <WingGroupDropdown
                  value={draft.groupId}
                  groups={noteGroups}
                  groupCounts={groupCounts}
                  ungroupedCount={ungroupedCount}
                  variant="field"
                  ariaLabel="选择便签分组"
                  onChange={(groupId) => updateDraftField({ groupId })}
                  onOpenChange={setDropdownOpen}
                />
              </div>
              <button
                type="button"
                className={`dw-fln-pin-toggle${draft.pinned ? " is-active" : ""}`}
                aria-pressed={draft.pinned}
                onClick={() => updateDraftField({ pinned: !draft.pinned })}
              >
                <WingIcon name="pin" size={12} />
                <span>{draft.pinned ? "已置顶" : "置顶"}</span>
              </button>
            </div>

            <div className="dw-fln-edit-body">
              <input
                ref={titleInputRef}
                type="text"
                className="dw-fln-title-input"
                placeholder="无标题便签"
                aria-label="便签标题"
                value={draft.title}
                onFocus={() => setInputFocused(true)}
                onBlur={() => setInputFocused(false)}
                onChange={(e) => updateDraftField({ title: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    bodyTextareaRef.current?.focus();
                  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
                    void persistDraft(draftRef.current).then((saved) => {
                      if (saved) notifyWing("便签已保存");
                    });
                  }
                }}
              />
              <textarea
                ref={bodyTextareaRef}
                className="dw-fln-textarea win-scroll"
                placeholder="写下内容，支持 Markdown 标题、- [ ] 清单、引用和代码块…"
                aria-label="便签正文"
                value={draft.content}
                onFocus={() => setInputFocused(true)}
                onBlur={() => setInputFocused(false)}
                onChange={(e) => updateDraftField({ content: e.target.value })}
                onKeyDown={handleBodyKeyDown}
              />
            </div>

            {renderWingToast()}

            <div className="dw-fln-format-bar" role="toolbar" aria-label="快捷格式">
              <button
                type="button"
                className="dw-fln-fmt-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSnippet("check")}
                {...tip("插入清单项", { side: "top" })}
              >
                <WingIcon name="checklist" size={13} />
                <span>清单</span>
              </button>
              <button
                type="button"
                className="dw-fln-fmt-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSnippet("ul")}
                {...tip("插入列表项", { side: "top" })}
              >
                <WingIcon name="list" size={13} />
                <span>列表</span>
              </button>
              <button
                type="button"
                className="dw-fln-fmt-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSnippet("quote")}
                {...tip("插入引用块", { side: "top" })}
              >
                <WingIcon name="quote" size={12.5} />
                <span>引用</span>
              </button>
              <button
                type="button"
                className="dw-fln-fmt-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSnippet("bold")}
                {...tip("加粗选中内容 (Ctrl+B)", { side: "top" })}
              >
                <WingIcon name="bold" size={12} />
                <span>加粗</span>
              </button>
              <button
                type="button"
                className="dw-fln-fmt-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSnippet("code")}
                {...tip("插入代码块", { side: "top" })}
              >
                <WingIcon name="code" size={13} />
                <span>代码</span>
              </button>
              <span className="dw-fln-char-count font-mono">{charCount} 字</span>
            </div>
          </section>
        );
      }

      if (!selectedNote) return null;
      const blocks = parseMarkdownBlocks(selectedNote.content);
      const stats = getNoteContentStats(selectedNote.content);
      const allChecksDone = stats.tasksTotal > 0 && stats.tasksDone === stats.tasksTotal;

      const renderBlocks = (list: MarkdownBlock[], prefix: string) =>
        list.map((block, bIdx) => {
          const key = `${prefix}-${bIdx}`;
          if (block.type === "heading") {
            const Tag = block.level === 1 ? "h3" : block.level === 2 ? "h4" : block.level === 3 ? "h5" : "h6";
            const clsLvl = Math.min(4, block.level);
            return (
              <Tag key={key} className={`dw-fln-md-h dw-fln-md-h${clsLvl}`}>
                {renderInlineTokens(block.tokens, key)}
              </Tag>
            );
          }
          if (block.type === "paragraph") {
            return (
              <p
                key={key}
                className={`dw-fln-md-p${block.indent ? " is-indented" : ""}`}
                style={block.indent ? ({ "--fln-indent": block.indent } as CSSProperties) : undefined}
              >
                {renderInlineTokens(block.tokens, key)}
              </p>
            );
          }
          if (block.type === "hr") {
            return <hr key={key} className="dw-fln-md-hr" />;
          }
          if (block.type === "blockquote") {
            return (
              <blockquote
                key={key}
                className={`dw-fln-md-quote${block.indent ? " is-indented" : ""}`}
                style={block.indent ? ({ "--fln-indent": block.indent } as CSSProperties) : undefined}
              >
                {block.blocks.length > 0
                  ? renderBlocks(block.blocks, `${key}-q`)
                  : renderInlineTokens(block.tokens, key)}
              </blockquote>
            );
          }
          if (block.type === "ul") {
            return (
              <ul key={key} className="dw-fln-md-ul">
                {block.items.map((item, i) => (
                  <li
                    key={`${key}-li-${i}`}
                    className={item.depth > 0 ? "is-nested" : undefined}
                    style={item.depth > 0 ? ({ "--fln-depth": item.depth } as CSSProperties) : undefined}
                  >
                    {renderInlineTokens(item.tokens, `${key}-li-${i}`)}
                  </li>
                ))}
              </ul>
            );
          }
          if (block.type === "ol") {
            return (
              <ol key={key} className="dw-fln-md-ol">
                {block.items.map((item, i) => (
                  <li
                    key={`${key}-oi-${i}`}
                    value={item.num}
                    className={item.depth > 0 ? "is-nested" : undefined}
                    style={item.depth > 0 ? ({ "--fln-depth": item.depth } as CSSProperties) : undefined}
                  >
                    {renderInlineTokens(item.tokens, `${key}-oi-${i}`)}
                  </li>
                ))}
              </ol>
            );
          }
          if (block.type === "checklist") {
            return (
              <ul key={key} className="dw-fln-md-checks">
                {block.items.map((item) => (
                  <li
                    key={`${key}-chk-${item.lineIndex}`}
                    className={`${item.done ? "is-done" : ""}${item.depth > 0 ? " is-nested" : ""}`.trim() || undefined}
                    style={item.depth > 0 ? ({ "--fln-depth": item.depth } as CSSProperties) : undefined}
                  >
                    <label onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="dw-fl-check is-sm"
                        checked={item.done}
                        onChange={() => void handleToggleChecklist(selectedNote, item.lineIndex)}
                      />
                      <span className="dw-fln-check-text">
                        {item.tokens.length > 0 ? (
                          renderInlineTokens(item.tokens, `${key}-chk-${item.lineIndex}`)
                        ) : (
                          <span className="dw-fln-check-empty">空清单项</span>
                        )}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            );
          }
          if (block.type === "table") {
            return (
              <div key={key} className="dw-fln-md-table-wrap win-scroll" onDoubleClick={(e) => e.stopPropagation()}>
                <table className="dw-fln-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((cells, ci) => (
                        <th key={ci} style={{ textAlign: block.alignments[ci] ?? "left" }}>
                          {renderInlineTokens(cells, `${key}-th-${ci}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cells, ci) => (
                          <td key={ci} style={{ textAlign: block.alignments[ci] ?? "left" }}>
                            {renderInlineTokens(cells, `${key}-td-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }
          if (block.type === "code") {
            const codeKey = `code-${key}`;
            const isCopied = copiedKey === codeKey;
            return (
              <div key={key} className="dw-fln-md-code-wrap" onDoubleClick={(e) => e.stopPropagation()}>
                <div className="dw-fln-md-code-head">
                  <span className="font-mono dw-fln-md-code-lang">{block.lang || "text"}</span>
                  <button
                    type="button"
                    className={`dw-fln-code-copy${isCopied ? " is-copied" : ""}`}
                    onClick={() => void copyText(block.code, codeKey)}
                  >
                    {isCopied ? "已复制" : "复制"}
                  </button>
                </div>
                <pre className="dw-fln-md-pre win-scroll">
                  <code>{renderHighlightedCode(block.code, block.lang)}</code>
                </pre>
              </div>
            );
          }
          if (block.type === "details") {
            return (
              <details key={key} className="dw-fln-md-details" open={block.open} onDoubleClick={(e) => e.stopPropagation()}>
                <summary>{renderInlineTokens(block.summary, `${key}-sum`)}</summary>
                <div className="dw-fln-md-details-body">{renderBlocks(block.blocks, `${key}-sub`)}</div>
              </details>
            );
          }
          return null;
        });

      return (
        <section className="dw-fln-root dw-fln-detail dw-fln-view-in" aria-label="便签详情">
          <div className="dw-fln-bar">
            <button
              type="button"
              className="dw-fln-btn-ghost dw-fln-back"
              onClick={() => void handleBackToList()}
            >
              <WingIcon name="back" size={14} />
              <span>列表</span>
            </button>

            <div className="dw-fln-bar-right">
              <button
                type="button"
                className="dw-fln-btn-edit"
                {...tip("编辑便签 (双击正文或 Ctrl+E)", { side: "bottom" })}
                onClick={() => enterEdit(selectedNote, true)}
              >
                <WingIcon name="edit" size={12.5} />
                <span>编辑</span>
              </button>
              <button
                type="button"
                className={`dw-fln-ico-btn${selectedNote.pinned ? " is-active" : ""}`}
                aria-label={selectedNote.pinned ? "取消置顶" : "置顶便签"}
                aria-pressed={selectedNote.pinned}
                {...tip(selectedNote.pinned ? "取消置顶" : "置顶便签", { side: "bottom" })}
                onClick={() => void handleTogglePin(selectedNote)}
              >
                <WingIcon name="pin" size={13.5} />
              </button>
              <button
                type="button"
                className={`dw-fln-ico-btn${copiedKey === "detail-copy" ? " is-copied" : ""}`}
                aria-label="复制全文"
                {...tip(copiedKey === "detail-copy" ? "已复制" : "复制全文", { side: "bottom" })}
                onClick={() =>
                  void copyText(
                    selectedNote.title ? `${selectedNote.title}\n\n${selectedNote.content}` : selectedNote.content,
                    "detail-copy",
                  )
                }
              >
                <WingIcon name={copiedKey === "detail-copy" ? "check" : "copy"} size={13.5} />
              </button>
            </div>
          </div>

          <article
            className="dw-fln-reader win-scroll"
            onDoubleClick={() => enterEdit(selectedNote, true)}
          >
            <header className="dw-fln-reader-head">
              <h2 className="dw-fln-reader-title">
                {selectedNote.title || getNoteDisplayTitle(selectedNote)}
              </h2>
              <div className="dw-fln-reader-meta">
                <WingGroupDropdown
                  value={selectedNote.groupId}
                  groups={noteGroups}
                  groupCounts={groupCounts}
                  ungroupedCount={ungroupedCount}
                  variant="chip"
                  ariaLabel="更改分组"
                  onChange={(groupId) => void handleQuickGroupChange(selectedNote, groupId)}
                  onOpenChange={setDropdownOpen}
                />
                <span className="dw-fln-dot" aria-hidden="true">·</span>
                <span className="dw-fln-meta-time font-mono">
                  更新于 {formatNoteTime(selectedNote.updatedAt, todayDate)}
                </span>
                {stats.tasksTotal > 0 && (
                  <span className={`dw-fln-progress-pill font-mono${allChecksDone ? " is-all-done" : ""}`}>
                    <WingIcon name="check" size={10.5} />
                    <span>{stats.tasksDone}/{stats.tasksTotal}</span>
                  </span>
                )}
              </div>
            </header>

            <div className="dw-fln-md">
              {blocks.length > 0 ? (
                renderBlocks(blocks, "b")
              ) : (
                <button
                  type="button"
                  className="dw-fln-empty-edit"
                  onClick={() => enterEdit(selectedNote, true)}
                >
                  暂无正文，点击开始编写…
                </button>
              )}
            </div>
          </article>

          {renderWingToast()}
        </section>
      );
    }

    return (
      <section className="dw-fln-root dw-fln-list-view dw-fln-view-in" aria-label="便签列表">
        <div className="dw-fln-toolbar">
          <div className="dw-fln-search-box">
            <span className="dw-fln-search-ico">
              <WingIcon name="search" size={13} />
            </span>
            <input
              ref={searchInputRef}
              type="search"
              className="dw-fln-search-input"
              aria-label="搜索便签"
              placeholder="搜索标题、正文或分组"
              value={query}
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              onChange={(e) => {
                listScrollRef.current = 0;
                setQuery(e.target.value);
              }}
            />
            {query && (
              <button
                type="button"
                className="dw-fln-search-clear"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
              >
                <WingIcon name="close" size={12} />
              </button>
            )}
          </div>
          <button type="button" className="dw-fln-new-btn" onClick={startNewNote}>
            <WingIcon name="plus" size={13} />
            <span>新建</span>
          </button>
        </div>

        {noteGroups.length > 0 && (
          <div className="dw-fln-groups" role="tablist" aria-label="按分组筛选便签">
            <button
              type="button"
              role="tab"
              aria-selected={groupFilter === "all"}
              className={`dw-fln-group-pill${groupFilter === "all" ? " is-active" : ""}`}
              onClick={() => setGroupFilter("all")}
            >
              全部
              <span className="dw-fln-group-count font-mono">{activeNotes.length}</span>
            </button>
            {noteGroups.map((g) => {
              const count = groupCounts.get(g.id) ?? 0;
              return (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  aria-selected={groupFilter === g.id}
                  className={`dw-fln-group-pill${groupFilter === g.id ? " is-active" : ""}`}
                  onClick={() => setGroupFilter(g.id)}
                >
                  {g.name}
                  {count > 0 && <span className="dw-fln-group-count font-mono">{count}</span>}
                </button>
              );
            })}
            {hasUngrouped && (
              <button
                type="button"
                role="tab"
                aria-selected={groupFilter === "ungrouped"}
                className={`dw-fln-group-pill${groupFilter === "ungrouped" ? " is-active" : ""}`}
                onClick={() => setGroupFilter("ungrouped")}
              >
                未分组
              </button>
            )}
          </div>
        )}

        <div
          ref={listRef}
          className="dw-fln-list win-scroll"
          onScroll={(e) => {
            listScrollRef.current = e.currentTarget.scrollTop;
          }}
        >
          {filteredNotes.length === 0 ? (
            <div className="dw-fln-empty">
              <p>{query || groupFilter !== "all" ? "没有找到匹配的便签" : "还没有便签"}</p>
              {query || groupFilter !== "all" ? (
                <button
                  type="button"
                  className="dw-fln-empty-action"
                  onClick={() => {
                    setQuery("");
                    setGroupFilter("all");
                  }}
                >
                  查看全部便签
                </button>
              ) : (
                <button type="button" className="dw-fln-empty-action" onClick={startNewNote}>
                  新建第一条便签
                </button>
              )}
            </div>
          ) : (
            filteredNotes.map((n) => {
              const title = getNoteDisplayTitle(n);
              const excerpt = getNoteExcerpt(n.content);
              const stats = getNoteContentStats(n.content);
              const gName = n.groupId ? groupNameMap.get(n.groupId) : "";
              const showExcerpt = excerpt && excerpt !== title;
              const allDone = stats.tasksTotal > 0 && stats.tasksDone === stats.tasksTotal;
              return (
                <div
                  key={n.id}
                  className={`dw-fln-row${n.id === freshId ? " is-fresh" : ""}`}
                >
                  <button
                    type="button"
                    id={`fln-row-${n.id}`}
                    className="dw-fln-row-main"
                    onClick={() => openRead(n)}
                  >
                    <span className="dw-fln-row-top">
                      {n.pinned && (
                        <span className="dw-fln-pin-mark" aria-label="已置顶">
                          <WingIcon name="pin" size={11.5} />
                        </span>
                      )}
                      <strong className="dw-fln-row-title">{title}</strong>
                      <span className="dw-fln-row-time font-mono">
                        {formatNoteTime(n.updatedAt, todayDate)}
                      </span>
                    </span>
                    <span className="dw-fln-row-sub">
                      <span className="dw-fln-row-excerpt">
                        {showExcerpt ? excerpt : gName || "未分组"}
                      </span>
                      <span className="dw-fln-row-meta">
                        {stats.tasksTotal > 0 && (
                          <span className={`dw-fln-row-checks font-mono${allDone ? " is-all-done" : ""}`}>
                            {stats.tasksDone}/{stats.tasksTotal}
                          </span>
                        )}
                        {groupFilter === "all" && gName && showExcerpt && (
                          <span className="dw-fln-row-group">{gName}</span>
                        )}
                      </span>
                    </span>
                  </button>
                  <div className="dw-fln-row-hover">
                    <button
                      type="button"
                      className={`dw-fln-hover-ico${n.pinned ? " is-active" : ""}`}
                      aria-label={n.pinned ? `取消置顶 ${title}` : `置顶 ${title}`}
                      {...tip(n.pinned ? "取消置顶" : "置顶", { side: "top" })}
                      onClick={() => void handleTogglePin(n)}
                    >
                      <WingIcon name="pin" size={13} />
                    </button>
                    <button
                      type="button"
                      className="dw-fln-hover-ico"
                      aria-label={`编辑 ${title}`}
                      {...tip("直接编辑", { side: "top" })}
                      onClick={() => enterEdit(n, true)}
                    >
                      <WingIcon name="edit" size={13} />
                    </button>
                    <button
                      type="button"
                      className="dw-fln-hover-ico"
                      aria-label={`复制 ${title}`}
                      {...tip(copiedKey === `row-${n.id}` ? "已复制" : "复制全文", { side: "top" })}
                      onClick={() =>
                        void copyText(n.title ? `${n.title}\n\n${n.content}` : n.content, `row-${n.id}`)
                      }
                    >
                      <WingIcon name={copiedKey === `row-${n.id}` ? "check" : "copy"} size={13} />
                    </button>
                    <button
                      type="button"
                      className="dw-fln-hover-ico is-danger"
                      aria-label={`删除 ${title}`}
                      {...tip("移入回收站", { side: "top" })}
                      onClick={() => void handleDeleteNoteFromList(n)}
                    >
                      <WingIcon name="trash" size={13} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {renderWingToast()}

        <div className="dw-fln-quick-wrap">
          {quickAcMatch && (
            <QuickCaptureAutocompleteMenu
              items={quickAcMatch.items}
              activeIndex={activeQuickAcIdx}
              mode="note"
              placement="top"
              compact
              onHover={setQuickAcIdx}
              onSelect={handleSelectQuickAutocomplete}
            />
          )}
          <form className="dw-fl-quick-line dw-fln-quick-line" onSubmit={(e) => void handleQuickNoteSubmit(e)}>
            <span className="dw-fln-quick-badge" aria-hidden="true">
              <WingIcon name="note" size={12.5} />
              <span>笔记</span>
            </span>
            <input
              ref={quickInputRef}
              type="text"
              className="dw-fl-quick-input"
              aria-label="快速新建便签"
              placeholder="随手记便签，支持 今天/明天 与 #分组"
              value={quickInput}
              disabled={quickSubmitting}
              onFocus={(e) => {
                setInputFocused(true);
                setQuickCaret(e.currentTarget.selectionStart ?? quickInput.length);
              }}
              onBlur={() => setInputFocused(false)}
              onClick={(e) => setQuickCaret(e.currentTarget.selectionStart ?? quickInput.length)}
              onKeyUp={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                  setQuickCaret(e.currentTarget.selectionStart ?? quickInput.length);
                }
              }}
              onChange={(e) => {
                const next = e.target.value;
                setQuickInput(next);
                setQuickCaret(e.currentTarget.selectionStart ?? next.length);
                setQuickAcIdx(0);
                setQuickAcDismissed(false);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                  if (e.key === "Enter") e.preventDefault();
                  return;
                }
                if (quickAcMatch && quickAcOptionCount > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setQuickAcIdx((prev) => (prev + 1) % quickAcOptionCount);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setQuickAcIdx((prev) => (prev - 1 + quickAcOptionCount) % quickAcOptionCount);
                    return;
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const chosen = getQuickAutocompleteOptionAt(quickAcMatch, activeQuickAcIdx);
                    if (chosen) handleSelectQuickAutocomplete(chosen);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuickAcDismissed(true);
                    return;
                  }
                }
                if (e.key === "Escape" && quickInput) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuickInput("");
                  setQuickCaret(0);
                  setQuickAcDismissed(false);
                }
              }}
            />
            {quickInput.trim() && (
              <button type="submit" className="dw-fl-quick-go" disabled={quickSubmitting}>
                保存
              </button>
            )}
          </form>
          {quickCompiledPreview && (
            <QuickCaptureCompiledPreview
              compact
              mode="note"
              taskPreview={null}
              notePreview={quickCompiledPreview}
              noteDateLabel={quickPreviewDateLabel}
            />
          )}
        </div>
      </section>
    );
  };

  return (
    <aside
      ref={wingRef}
      className={`dw-fl-notes-wing is-side-${side}`}
      aria-label="便签侧栏"
    >
      <header className="dw-fln-wing-head" onPointerDown={onHeaderPointerDown}>
        <div className="dw-fln-wing-title-wrap">
          <span className="dw-fln-wing-title">便签</span>
          <span className="dw-fln-wing-count font-mono">{activeNotes.length}</span>
        </div>
        <div className="dw-fln-wing-actions">
          <button
            type="button"
            className="dw-fl-ico"
            aria-label="在主窗口打开便签"
            {...tip("在主窗口打开便签", { side: "bottom" })}
            onClick={() => onOpenInMain(selectedNote?.id)}
          >
            <WingIcon name="external" size={13} />
          </button>
          <button
            type="button"
            className="dw-fl-ico dw-fln-wing-close"
            aria-label="收起便签侧栏"
            {...tip("收起便签侧栏", { side: "bottom" })}
            onClick={() => void handleCollapseWing()}
          >
            <WingIcon name={side === "left" ? "collapseRight" : "collapseLeft"} size={14} />
          </button>
        </div>
      </header>
      {renderBody()}
      <div
        className="dw-fln-resize-bar"
        aria-hidden="true"
        onPointerDown={onResizeBottomPointerDown}
      />
    </aside>
  );
}
