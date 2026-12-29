import { useState, useRef, useEffect, useLayoutEffect, useMemo, type KeyboardEvent } from "react";
import { TAG_COLOR_CSS, type AppModule, type Draft, type Note, type NoteGroup, type NoteInput, type Tag, type TagColor } from "../types/dayweave";
import { getTagFullPath, orderTagsHierarchically } from "../utils/tags";
import { CaptureIcon, CaptureModes } from "./CaptureModes";
import { tip } from "./TooltipHost";
import { snapMinutes } from "../utils/timelineLayout";
import { useSaveAttempt } from "../utils/useSaveAttempt";
import type {
  PendingQuickTagCandidate,
  QuickAutocompleteItem,
  QuickCaptureMode,
  QuickDirectiveKind,
} from "../utils/quickCapture";
import { getNoteDisplayTitle } from "../utils/markdownNote";
import { NoteGroupPicker } from "./NoteGroupPicker";
import { FluentDatePicker } from "./FluentDatePicker";
import { QuickCaptureAutocompleteMenu, QuickTagCreateConfirm } from "./QuickCaptureAutocomplete";
import {
  extractNoteDateFromText,
  extractNoteGroupFromText,
  parseQuickNoteCapture,
  getActiveQuickDirectives,
  parseQuickCapture,
  applyQuickAutocomplete,
  getQuickAutocompleteOptionAt,
  getQuickAutocompleteOptionCount,
  getQuickCaptureAutocomplete,
  replacePendingQuickTagToken,
  toggleQuickDirective,
  toggleQuickDatePrefix,
} from "../utils/quickCapture";
import { formatDateShortCn, fmtMinutes } from "../utils/dateUtils";
import { formatShortcutDisplay, isMacOS } from "../utils/platform";

export interface TopQuickCaptureProps {
  activeModule: AppModule;
  tags: Tag[];
  noteGroups: NoteGroup[];
  notes: Note[];
  todayDate: string;
  selectedDate: string;
  nowMinutes: number;
  defaultDuration: number;
  snapStep: number;
  newTaskShortcut: string;
  modalOpen: boolean;
  quickText: string;
  onQuickTextChange: (text: string) => void;
  onNoteDraftChange: (dirty: boolean) => void;
  getNotesContext: () => { groupFilter?: string; selectedNoteId: string | null } | undefined;
  onQuickCapture: (rawText: string, extraTags?: Tag[]) => Promise<boolean>;
  onQuickCaptureNote: (input: NoteInput, targetId: string) => Promise<boolean>;
  onCreateTag: (
    name: string,
    color: TagColor,
    parentId?: string,
    parentName?: string,
    options?: { silentSuccessToast?: boolean },
  ) => Promise<Tag | null>;
  onCreateNoteGroup: (name: string) => Promise<NoteGroup | null>;
  onOpenCreateModal: (draft: Draft | null) => void;
}
export function TopQuickCapture({
  activeModule,
  noteGroups: groups,
  tags,
  todayDate: today,
  notes,
  onCreateTag,
  onCreateNoteGroup: createGroup,
  onQuickCaptureNote: saveNote,
  getNotesContext,
  onOpenCreateModal,
  modalOpen,
  onQuickCapture,
  quickText: task,
  onQuickTextChange: setTask,
  onNoteDraftChange,
  selectedDate,
  nowMinutes,
  defaultDuration,
  snapStep,
  newTaskShortcut,
}: TopQuickCaptureProps) {
  const [mode, setMode] = useState<QuickCaptureMode>(activeModule === "notes" ? "note" : "task");
  const [context, setContext] = useState<ReturnType<typeof getNotesContext>>();
  const [open, setOpen] = useState(false);
  const [large, expand] = useState(false);
  const [details, showDetails] = useState(false);
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [dateOverride, setDateOverride] = useState<{ forParsed: string | null; value: string } | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const note = mode === "note";
  const [pinned, pin] = useState(false);
  const [target, setTarget] = useState("");
  const [picker, pick] = useState(false);
  const [query, search] = useState("");
  const [pos, setPos] = useState(0);
  const [idx, highlight] = useState(0);
  const [dismissed, dismiss] = useState(true);
  const [tagConfirm, setTagConfirm] = useState<{
    candidate: PendingQuickTagCandidate;
    intent: "submit" | "insert";
    submitAfterCreate: boolean;
    color: TagColor;
  } | null>(null);
  const { pending, saving: busy, save } = useSaveAttempt();
  const box = useRef<HTMLDivElement>(null),
    editor = useRef<HTMLTextAreaElement>(null);
  const dest = notes.find((n) => n.id === target);
  const value = note ? body : task;
  const wide = open && note && large;
  const preferredGroup = folder ?? context?.groupFilter;
  const groupDefault = groups.find((g) => g.id === preferredGroup)?.id ?? "";
  const parsed = parseQuickNoteCapture(body, groups, { todayDate: today });
  const parsedTitle =
    !parsed.linkedDate && title.trim()
      ? extractNoteDateFromText(title.trim(), { todayDate: today })
      : null;
  const parsedNoteDate = parsed.linkedDate ?? parsedTitle?.linkedDate ?? null;
  const selected = parsed.groupId || groupDefault;
  const content = parsed.content;
  const cleanedTitle = parsedTitle ? parsedTitle.cleaned : title.trim();
  const activeDateOverride =
    dateOverride && dateOverride.forParsed === parsedNoteDate ? dateOverride.value : null;
  const date = activeDateOverride !== null ? activeDateOverride : (parsedNoteDate ?? today);
  const preview = useMemo(
    () => parseQuickCapture(task, tags, defaultDuration, snapStep, { todayDate: today, defaultDate: selectedDate }),
    [task, tags, defaultDuration, snapStep, today, selectedDate],
  );
  const suggestedTime = fmtMinutes(Math.min(24 * 60 - snapStep, snapMinutes(nowMinutes, snapStep)));
  const active = getActiveQuickDirectives(task, tags);
  const time =
    preview.mode === "timeline"
      ? fmtMinutes(preview.startMin) + "–" + fmtMinutes(Math.min(preview.startMin + preview.duration, 1440))
      : "全天";
  const when =
    preview.mode === "pool"
      ? "待安排"
      : (preview.targetDate && preview.targetDate !== today ? formatDateShortCn(preview.targetDate) : "今天") +
        " · " +
        time;
  const matchedTag = tags.find((t) => t.id === preview.tagId) ?? null;
  const pendingTag = !matchedTag ? preview.pendingNewTag : null;
  const previewHasTitle = pendingTag ? preview.hasTitleWithoutPendingTag : preview.hasTitle;
  const previewDisplayTitle = pendingTag ? preview.titleWithoutPendingTag : preview.title;
  const ready = note ? !!(target ? dest && body.trim() : content || cleanedTitle) : !!(preview.hasTitle && task.trim());
  const ac =
    open && !dismissed && !picker && !tagConfirm && (!note || !target)
      ? getQuickCaptureAutocomplete(value, pos, mode, tags, groups, {
          hasGroup: note && Boolean(groupDefault),
        })
      : null;
  const acOptionCount = getQuickAutocompleteOptionCount(ac);
  const choice = acOptionCount > 0 ? Math.min(idx, acOptionCount - 1) : 0;
  const recent = useMemo(
    () =>
      picker
        ? notes
            .filter((n) => getNoteDisplayTitle(n).toLowerCase().includes(query.trim().toLowerCase()))
            .sort(
              (a, b) =>
                Number(b.id === context?.selectedNoteId) - Number(a.id === context?.selectedNoteId) ||
                b.updatedAt.localeCompare(a.updatedAt),
            )
        : [],
    [notes, query, context, picker],
  );
  const focus = (cursor?: number) =>
    queueMicrotask(() => {
      const e = editor.current;
      if (!e || !box.current?.querySelector(".opened")) return;
      e.focus();
      if (cursor != null) e.setSelectionRange(cursor, cursor);
    });
  function openTagCreateConfirm(
    candidate: PendingQuickTagCandidate,
    intent: "submit" | "insert",
    submitAfterCreate = false,
  ) {
    dismiss(true);
    showDetails(false);
    setTagConfirm({
      candidate,
      intent,
      submitAfterCreate,
      color: candidate.inheritedColor ?? "blue",
    });
  }
  function cancelTagConfirm() {
    const caret = tagConfirm?.candidate.end;
    setTagConfirm(null);
    focus(caret);
  }
  function close() {
    setOpen(false);
    dismiss(true);
    pick(false);
    showDetails(false);
    setTagConfirm(null);
    if (document.activeElement instanceof HTMLElement && box.current?.contains(document.activeElement))
      document.activeElement.blur();
  }
  function change(m: QuickCaptureMode) {
    if (pending.current) return;
    setContext(getNotesContext());
    setMode(m);
    setOpen(true);
    pick(false);
    dismiss(true);
    showDetails(false);
    setTagConfirm(null);
    focus(m === "note" ? body.length : task.length);
  }
  useEffect(() => {
    if (!task && !body && !title && !target && activeModule !== "trash")
      setMode(activeModule === "notes" ? "note" : "task");
  }, [activeModule]);
  useEffect(() => {
    onNoteDraftChange(Boolean(body.trim() || title.trim()));
  }, [body, title, onNoteDraftChange]);
  useEffect(() => {
    if (modalOpen) close();
  }, [modalOpen]);
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent | FocusEvent) {
      if (!(e.target instanceof Element)) return;
      if (e.target.closest(".dw-note-tag-popover,.dw-date-popover")) return;
      if (!box.current?.contains(e.target)) close();
      else if (!e.target.closest(".destination,.add-here")) pick(false);
    }
    function esc(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (tagConfirm) cancelTagConfirm();
      else if (ac) dismiss(true);
      else if (picker) {
        pick(false);
        focus();
      } else if (details) showDetails(false);
      else close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", esc);
    };
  }, [open, tagConfirm, ac, picker, details]);
  useLayoutEffect(() => {
    const e = editor.current;
    if (!e || !wide) return;
    e.style.height = "auto";
    e.style.height = Math.min(185, Math.max(93, e.scrollHeight)) + "px";
  }, [wide, value]);
  function edit(next: string, pos: number) {
    if (note && folder === null && next.trim()) setFolder(groupDefault);
    setTagConfirm(null);
    if (note) {
      setBody(next);
      if (!wide && next.includes("\n")) {
        expand(true);
        requestAnimationFrame(() => focus(pos));
      }
    } else {
      setTask(next.replace(/\n/g, " "));
      if (/[/、]$/.test(next)) showDetails(true);
      else if (!next.trim()) showDetails(false);
    }
    setPos(pos);
    highlight(0);
    dismiss(false);
  }
  function select(item: QuickAutocompleteItem) {
    if (!ac) return;
    if (item.category === "create-tag" && item.createTag) {
      openTagCreateConfirm(item.createTag, "insert");
      return;
    }
    const next = applyQuickAutocomplete(value, ac.triggerStart, ac.triggerEnd, item);
    if (note) {
      const stripped = value.slice(0, ac.triggerStart) + value.slice(ac.triggerEnd);
      setFolder(item.id.slice(6));
      setBody(stripped.replace(/[ \t]+$/, ""));
      focus(ac.triggerStart);
    } else {
      setTagConfirm(null);
      setTask(next.value);
      focus(next.nextCaret);
    }
    dismiss(true);
  }
  function assign(id: string) {
    setFolder(id);
    if (parsed.matchedGroupToken) {
      setBody(extractNoteGroupFromText(body.trim(), groups).cleaned.trim());
    }
    dismiss(true);
    focus();
  }
  async function submit(opts?: { allowUnmatchedTagAsText?: boolean }) {
    if (!ready || pending.current) return;
    if (!note && !opts?.allowUnmatchedTagAsText && preview.pendingNewTag) {
      openTagCreateConfirm(preview.pendingNewTag, "submit", preview.hasTitleWithoutPendingTag);
      return;
    }
    const ok = await save(() =>
      note
        ? saveNote(
            {
              title: target ? title.trim() : cleanedTitle,
              content: target ? body.trim() : content,
              tagId: "",
              groupId: selected,
              pinned,
              linkedDate: date,
            },
            target,
          )
        : onQuickCapture(task.trim()),
    );
    if (!ok) return;
    if (note) {
      setTitle("");
      setBody("");
      setDateOverride(null);
      setFolder(null);
      pin(false);
      setTarget("");
      expand(false);
    } else {
      setTask("");
      setTagConfirm(null);
    }
    close();
  }
  async function confirmTagCreate() {
    if (!tagConfirm || pending.current) return;
    const { candidate, color, submitAfterCreate } = tagConfirm;
    await save(async () => {
      const created = await onCreateTag(
        candidate.name,
        color,
        candidate.parentId || undefined,
        candidate.parentName,
        submitAfterCreate ? { silentSuccessToast: true } : undefined,
      );
      if (!created) return false;
      const replaced = replacePendingQuickTagToken(task, candidate, created, editor.current?.selectionStart);
      if (submitAfterCreate) {
        const ok = await onQuickCapture(replaced.value.trim(), [created]);
        if (!ok) {
          setTask(replaced.value);
          setTagConfirm(null);
          requestAnimationFrame(() => focus(replaced.nextCaret));
          return false;
        }
        setTask("");
        setTagConfirm(null);
        close();
        return true;
      }
      setTask(replaced.value);
      setTagConfirm(null);
      requestAnimationFrame(() => focus(replaced.nextCaret));
      return true;
    });
  }
  function keepPlainTextSubmit() {
    setTagConfirm(null);
    void submit({ allowUnmatchedTagAsText: true });
  }
  function keys(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (pending.current) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      if (e.key === "Enter") e.preventDefault();
      return;
    }
    if (ac && acOptionCount > 0 && ["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) {
      e.preventDefault();
      if (e.key === "Enter") {
        const chosen = getQuickAutocompleteOptionAt(ac, choice);
        if (chosen) select(chosen);
      } else {
        highlight((choice + (e.key === "ArrowDown" ? 1 : -1) + acOptionCount) % acOptionCount);
      }
      return;
    }
    if (e.key === "Tab" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      change(note ? "task" : "note");
      return;
    }
    if (e.key === "Enter") {
      if (wide && !e.ctrlKey && !e.metaKey) return;
      if (note && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const { selectionStart: a, selectionEnd: b } = e.currentTarget;
        edit(body.slice(0, a) + "\n" + body.slice(b), a + 1);
        return;
      }
      e.preventDefault();
      void submit();
    }
  }
  function insert(kind: "bold" | "link" | "list" | "todo" | "quote") {
    const e = editor.current;
    if (!e) return;
    const a = e.selectionStart,
      b = e.selectionEnd;
    const s = body.slice(a, b),
      start = body.slice(0, a),
      end = body.slice(b);
    const [prefix, suffix] =
      kind === "bold"
        ? ["**", "**"]
        : kind === "link"
          ? ["[", "](https://)"]
          : [(a && !start.endsWith("\n") ? "\n" : "") + { list: "- ", todo: "- [ ] ", quote: "> " }[kind], ""];
    const next = start + prefix + s + suffix + end;
    setBody(next);
    focus(start.length + prefix.length + s.length);
  }
  function directive(kind: QuickDirectiveKind | "date", token: string) {
    const next = kind === "date" ? toggleQuickDatePrefix(task, token) : toggleQuickDirective(task, kind, token, tags);
    setTagConfirm(null);
    setTask(next);
    focus(next.length);
    dismiss(true);
  }
  function chip(kind: QuickDirectiveKind | "date", token: string, checked: boolean) {
    return (
      <button
        type="button"
        className="plain dw-hint-chip"
        key={token}
        aria-pressed={checked}
        onClick={() => directive(kind, token)}
      >
        {token}
      </button>
    );
  }
  function detailed() {
    const date = preview.targetDate || selectedDate;
    const input: Draft | null = task.trim()
      ? {
          updatedAt: "",
          id: "",
          title: preview.hasTitle ? preview.title : "",
          note: "",
          mode: preview.mode,
          priority: preview.priority,
          tagId: preview.tagId || "",
          duration: preview.duration,
          startMin: preview.hasExplicitTime ? preview.startMin : 900,
          dateStart: date,
          dateEnd: date,
        }
      : null;
    setTagConfirm(null);
    setOpen(false);
    onOpenCreateModal(input);
  }
  const expandLabel = wide ? "收起正文" : "展开写";
  const draft = note && (body || title || target);
  return (
    <div ref={box} className="dw-quick-wrap dw-top-capture" role="group" aria-label="快速记录">
      <form
        className="dw-quick-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={busy}>
          <div className={"composer" + (open ? " opened" : "") + (wide ? " wide" : "")}>
            <div className="compose-top">
              <CaptureModes value={mode} change={change} />
              {!wide ? (
                <textarea
                  ref={editor}
                  value={value}
                  rows={1}
                  spellCheck={false}
                  className="dw-quick-input write single"
                  aria-label={note ? "便签快录" : "任务快录"}
                  aria-keyshortcuts="Tab"
                  placeholder={note ? (open ? "记下想法，支持 今天/明天 与 #分组" : "随手记点什么…") : "明天 下午3点 评审 半小时"}
                  onFocus={() => {
                    setContext(getNotesContext());
                    setOpen(true);
                    if (note && large) requestAnimationFrame(() => focus(body.length));
                  }}
                  onChange={(e) => edit(e.target.value, e.target.selectionStart)}
                  onSelect={(e) => setPos(e.currentTarget.selectionStart)}
                  onKeyDown={keys}
                />
              ) : (
                <span className="hotkeys">
                  Enter 换行
                  <span />
                  {isMacOS() ? "⌘" : "Ctrl"} + Enter {target ? "追加" : "保存"}
                </span>
              )}
              {!open && Boolean(note ? draft : task) && <span className="switch-tip">草稿</span>}
              {open && !wide && note && !value && <span className="shortcut">Shift + Enter 换行</span>}
              {wide && !target && (
                <button
                  type="button"
                  className="plain"
                  title={pinned ? "取消置顶" : "置顶便签"}
                  aria-label={pinned ? "取消置顶" : "置顶便签"}
                  aria-pressed={pinned}
                  onClick={() => pin(!pinned)}
                >
                  <CaptureIcon name="pin" size={14} filled={pinned} strokeWidth={2} />
                </button>
              )}
              {note ? (
                <button
                  type="button"
                  className="plain expand"
                  aria-label={expandLabel}
                  title={expandLabel}
                  onClick={() => {
                    setContext(getNotesContext());
                    setOpen(true);
                    expand(!wide);
                    dismiss(true);
                    focus(value.length);
                  }}
                >
                  <CaptureIcon name={wide ? "shrink" : "expand"} />
                  {open && !wide && <span>展开写</span>}
                </button>
              ) : (
                <button
                  type="button"
                  className="plain expand dw-quick-detail-btn"
                  aria-label="详细新建任务"
                  {...tip("打开详细新建弹窗", {
                    shortcut: newTaskShortcut
                      ? formatShortcutDisplay(newTaskShortcut, isMacOS(), { localPrimary: true })
                      : undefined,
                    side: "bottom",
                  })}
                  onClick={detailed}
                >
                  <CaptureIcon name="expand" />
                  <span>详细</span>
                </button>
              )}
            </div>
            {wide && (
              <div className="sheet">
                {(!target || title) && (
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="标题（可选）"
                    aria-label="快录标题"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.ctrlKey || e.metaKey) void submit();
                        else focus(0);
                      }
                    }}
                  />
                )}
                <textarea
                  className="dw-quick-input write multi win-scroll"
                  placeholder={target ? "补充到便签末尾…" : "写下想法，支持 Markdown…"}
                  ref={editor}
                  value={body}
                  aria-label="便签正文"
                  onChange={(e) => edit(e.target.value, e.target.selectionStart)}
                  onSelect={(e) => setPos(e.currentTarget.selectionStart)}
                  onKeyDown={keys}
                />
                <div className="formats">
                  {(
                    [
                      ["bold", "加粗"],
                      ["todo", "清单"],
                      ["list", "列表"],
                      ["quote", "引用"],
                      ["link", "链接"],
                    ] as const
                  ).map(([name, hint]) => (
                    <button
                      type="button"
                      key={name}
                      className="plain"
                      onMouseDown={(e) => e.preventDefault()}
                      title={hint}
                      onClick={() => insert(name)}
                    >
                      {name === "bold" ? <b>B</b> : <CaptureIcon name={name} size={16} />}
                    </button>
                  ))}
                  <span>{body.replace(/\s/g, "").length} 字</span>
                </div>
              </div>
            )}
            {open && !note && details && (
              <div className="rules win-scroll" aria-label="快捷输入提示">
                <div className="dw-quick-hint-row">
                  <span>时间</span>
                  {chip("time", suggestedTime, active.timeToken === suggestedTime)}
                  {chip("duration", "半小时", active.durationToken === "30m")}
                  {chip("duration", "1小时", active.durationToken === "1h")}
                  {chip("flex", "全天", active.isFlex)}
                </div>
                <div className="dw-quick-hint-row">
                  <span>日期</span>
                  {["今天", "明天", "后天", "下周一"].map((t) => chip("date", t, active.datePrefix === t))}
                </div>
                <div className="dw-quick-hint-row">
                  <span>属性</span>
                  {chip("priority", "高优", active.isP1)}
                  {chip("priority", "中优", active.isP2)}
                  {orderTagsHierarchically(tags).map((t) => {
                    const fullPath = getTagFullPath(tags, t);
                    return (
                      <button
                        type="button"
                        className="plain dw-hint-chip"
                        key={t.id}
                        title={fullPath}
                        aria-pressed={active.tagId === t.id}
                        onClick={() => directive("tag", "#" + t.name)}
                      >
                        <span
                          className="dw-qc-ac-dot"
                          style={{ background: TAG_COLOR_CSS[t.color] ?? TAG_COLOR_CSS.blue }}
                          aria-hidden="true"
                        />
                        <span>{t.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {open && !note && tagConfirm ? (
              <QuickTagCreateConfirm
                candidate={tagConfirm.candidate}
                allowKeepPlainText={tagConfirm.intent === "submit"}
                submitAfterCreate={tagConfirm.submitAfterCreate}
                color={tagConfirm.color}
                busy={busy}
                placement="inline"
                onColorChange={(nextColor) =>
                  setTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
                }
                onConfirm={() => void confirmTagCreate()}
                onKeepPlainText={keepPlainTextSubmit}
                onCancel={cancelTagConfirm}
              />
            ) : open && (
              <div className="compose-bottom">
                {note ? (
                  target ? (
                    <button
                      type="button"
                      className="plain chosen"
                      onClick={() => {
                        setTarget("");
                        focus();
                      }}
                      title="取消追加，改为新建"
                    >
                      <CaptureIcon name="append" />
                      追加到<span>{dest ? getNoteDisplayTitle(dest) : "便签已被删除"}</span>
                      <CaptureIcon name="x" />
                    </button>
                  ) : (
                    <>
                      <NoteGroupPicker groups={groups} value={selected} onChange={assign} onCreateGroup={createGroup} />
                      <FluentDatePicker
                        showTodayLabel
                        todayDate={today}
                        value={date}
                        onChange={(nextDate) => setDateOverride({ forParsed: parsedNoteDate, value: nextDate })}
                        clearable
                        placeholder="关联日期"
                        ariaLabel="快录关联日期"
                      />
                    </>
                  )
                ) : (
                  <div className="task-info dw-quick-preview">
                    <CaptureIcon name="calendar" />
                    <span>{when}</span>
                    {preview.priority && (
                      <strong className={preview.priority === "P1" ? "dw-badge-p1" : "dw-badge-p2"}>
                        {preview.priority}
                      </strong>
                    )}
                    {matchedTag && (
                      <span
                        className="dw-qc-chip is-tag dw-quick-preview-tag"
                        title={`标签：${getTagFullPath(tags, matchedTag)}`}
                      >
                        <span
                          className="dw-qc-ac-dot"
                          style={{ background: TAG_COLOR_CSS[matchedTag.color] ?? TAG_COLOR_CSS.blue }}
                          aria-hidden="true"
                        />
                        <span className="dw-quick-preview-tag-name">{matchedTag.name}</span>
                      </span>
                    )}
                    {pendingTag && (
                      <button
                        type="button"
                        className="dw-qc-chip is-pending-tag dw-quick-preview-tag"
                        title={`标签「${pendingTag.parentName ? `${pendingTag.parentName} / ${pendingTag.name}` : pendingTag.name}」不存在，点击确认新建`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => openTagCreateConfirm(pendingTag, "insert")}
                      >
                        <span className="dw-qc-pending-plus" aria-hidden="true">
                          +
                        </span>
                        <span className="dw-quick-preview-tag-name">{pendingTag.name}</span>
                        <span className="dw-qc-pending-badge">未建</span>
                      </button>
                    )}
                    {previewHasTitle && <b>{previewDisplayTitle}</b>}
                  </div>
                )}
                <div className="capture-space" />
                {!note && (
                  <button
                    type="button"
                    className="plain task-options dw-quick-help-btn"
                    title="组合快录指令（/）"
                    aria-expanded={details}
                    onClick={() => {
                      showDetails(!details);
                      dismiss(true);
                      focus(value.length);
                    }}
                  >
                    选项
                    <CaptureIcon name="down" size={13} />
                  </button>
                )}
                {note && !target && (
                  <button
                    type="button"
                    title="追加到已有便签"
                    className="plain add-here"
                    aria-expanded={picker}
                    onClick={() => {
                      setContext(getNotesContext());
                      pick(!picker);
                      search("");
                      dismiss(true);
                    }}
                  >
                    <CaptureIcon name="append" />
                    追加到
                    <CaptureIcon name="down" size={12} />
                  </button>
                )}
                <button type="submit" className="dw-btn-primary commit" disabled={!ready || busy}>
                  {note ? (target ? "追加" : "保存") : "创建"}
                  {!wide && <CaptureIcon name="enter" size={14} />}
                </button>
              </div>
            )}
            {ac && (
              <QuickCaptureAutocompleteMenu
                items={ac.items}
                activeIndex={choice}
                mode={mode}
                createTagCandidate={ac.createTagCandidate}
                onHover={highlight}
                onSelect={select}
                onRequestCreateTag={(cand) => openTagCreateConfirm(cand, "insert")}
              />
            )}
            {open && picker && (
              <div className="destination">
                <label>
                  <CaptureIcon name="search" />
                  <input
                    autoFocus
                    placeholder="搜索已有便签"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.preventDefault();
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && recent.length) {
                        setTarget(recent[0].id);
                        pick(false);
                        focus();
                      }
                    }}
                  />
                </label>
                <div className="win-scroll">
                  {!recent.length && <p>没有匹配的便签</p>}
                  {recent.map((n) => (
                    <button
                      type="button"
                      className="plain"
                      key={n.id}
                      onClick={() => {
                        setTarget(n.id);
                        pick(false);
                        focus();
                      }}
                    >
                      <CaptureIcon name="note" />
                      <span>{getNoteDisplayTitle(n)}</span>
                      <small>
                        {activeModule === "notes" && context?.selectedNoteId === n.id
                          ? "正在编辑"
                          : groups.find((g) => g.id === n.groupId)?.name || "未分组"}
                      </small>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </fieldset>
      </form>
    </div>
  );
}
