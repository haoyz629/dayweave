import { FormEvent, type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { applyTimeWheelSelection } from "../time-range-control";
import { DEFAULT_DURATION_ALL_DAY, resolveTimedDuration } from "../types/dayweave";
import type { Draft, DraftInput, Priority, ScheduleMode, Tag, TagColor, TaskInput } from "../types/dayweave";
import { fmtDuration, fmtMinutes, parseTimeToMinutes } from "../utils/dateUtils";
import {
  applyQuickAutocomplete,
  getQuickAutocompleteOptionAt,
  getQuickAutocompleteOptionCount,
  getQuickCaptureAutocomplete,
  parseQuickCapture,
  replacePendingQuickTagToken,
  stripQuickDateTokens,
  stripQuickDurationTokens,
  stripQuickFlexTokens,
  stripQuickPriorityTokens,
  stripQuickTagTokens,
  stripQuickTimeTokens,
  type PendingQuickTagCandidate,
  type QuickAutocompleteItem,
} from "../utils/quickCapture";
import { useSaveAttempt } from "../utils/useSaveAttempt";
import { FluentDatePicker } from "./FluentDatePicker";
import { FluentSelect } from "./FluentSelect";
import { FluentTimeField } from "./FluentTimeField";
import { MarkdownNoteField } from "./MarkdownNoteEditor";
import { QuickCaptureAutocompleteMenu, QuickTagCreateConfirm, useQuickTagAction, useTagInputResume } from "./QuickCaptureAutocomplete";
import { TaskTagSelect, type CreateTagHandler } from "./TaskTagSelect";
import { tip } from "./TooltipHost";

const BASE_POOL_DURATIONS = [15, 30, 45, 60, 90, 120] as const;

function formatPoolDurationLabel(mins: number): string {
  if (mins < 60) return `${mins} 分钟`;
  const hrs = mins / 60;
  if (Number.isInteger(hrs)) return `${hrs} 小时`;
  if (mins % 30 === 0) return `${hrs} 小时`;
  const wholeH = Math.floor(mins / 60);
  const remM = mins % 60;
  return `${wholeH} 小时 ${remM} 分钟`;
}

const PRIORITY_OPTIONS = [
  { value: "" as Priority, label: "普通", dotColor: "var(--w-prio-dot-normal)" },
  { value: "P1" as Priority, label: "P1 紧急", dotColor: "var(--w-prio-dot-p1)" },
  { value: "P2" as Priority, label: "P2 重要", dotColor: "var(--w-prio-dot-p2)" },
];

export interface CreateTaskSeed {
  title?: string;
  note?: string;
  tagId?: string;
  date?: string;
}

interface CreateModalProps {
  selectedDate: string;
  todayDate?: string;
  snapStep?: 15 | 30;
  autoDraft: boolean;
  defaultDuration: number;
  tags: Tag[];
  drafts: Draft[];
  initialDraft: Draft | null;
  initialSeed?: CreateTaskSeed | null;
  onClose: () => void;
  onSubmitTask: (input: TaskInput, fromDraftId: string | null) => Promise<boolean>;
  onSaveDraft: (input: DraftInput) => Promise<boolean>;
  onCreateTag?: CreateTagHandler;
  onPickDraft: (draft: Draft) => void;
  onResetBlank?: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function CreateModal({
  selectedDate,
  todayDate,
  snapStep = 15,
  autoDraft,
  defaultDuration,
  tags,
  drafts,
  initialDraft,
  initialSeed = null,
  onClose,
  onSubmitTask,
  onSaveDraft,
  onCreateTag,
  onPickDraft,
  onResetBlank,
  onNotify,
}: CreateModalProps) {
  const effectiveTodayDate = todayDate || selectedDate;
  const [draftId, setDraftId] = useState<string>(initialDraft?.id ?? "");
  const [title, setTitle] = useState(initialDraft?.title ?? initialSeed?.title ?? "");
  const [note, setNote] = useState(initialDraft?.note ?? initialSeed?.note ?? "");
  const [mode, setMode] = useState<ScheduleMode>(
    initialDraft?.mode ?? (defaultDuration === DEFAULT_DURATION_ALL_DAY ? "flex" : "pool"),
  );
  const [tagId, setTagId] = useState(initialDraft?.tagId ?? initialSeed?.tagId ?? "");
  const [priority, setPriority] = useState<Priority>(initialDraft?.priority ?? "");
  const [duration, setDuration] = useState<number>(
    initialDraft?.duration ?? resolveTimedDuration(defaultDuration),
  );
  const [startStr, setStartStr] = useState<string>(
    initialDraft ? fmtMinutes(initialDraft.startMin) : "15:00",
  );
  const [dateStart, setDateStart] = useState<string>(
    initialDraft?.dateStart || initialSeed?.date || selectedDate,
  );
  const [dateEnd, setDateEnd] = useState<string>(
    initialDraft?.dateEnd || initialSeed?.date || selectedDate,
  );
  const [draftListOpen, setDraftListOpen] = useState(false);
  const [titleCaret, setTitleCaret] = useState((initialDraft?.title ?? initialSeed?.title ?? "").length);
  const [acIdx, setAcIdx] = useState(0);
  const [acDismissed, setAcDismissed] = useState(true);
  const [tagConfirm, setTagConfirm] = useState<{
    candidate: PendingQuickTagCandidate;
    intent: "submit" | "insert";
    submitAfterCreate: boolean;
    color: TagColor;
  } | null>(null);
  const { pending, saving, save } = useSaveAttempt();
  const titleRef = useRef<HTMLInputElement>(null);
  const selectedTagId = tags.some((tg) => tg.id === tagId) ? tagId : "";
  const activeDraft = useMemo(
    () => (draftId ? drafts.find((d) => d.id === draftId) ?? null : null),
    [draftId, drafts],
  );
  const isEditingDraft = Boolean(activeDraft);
  const isFromNote = Boolean(initialSeed && !isEditingDraft);
  const effectiveAutoDraft = autoDraft && !isFromNote;
  const otherDraftCount = isEditingDraft ? Math.max(0, drafts.length - 1) : drafts.length;

  const parsed = useMemo(
    () =>
      parseQuickCapture(title, tags, defaultDuration, snapStep, {
        todayDate: effectiveTodayDate,
        defaultDate: selectedDate,
      }),
    [title, tags, defaultDuration, snapStep, effectiveTodayDate, selectedDate],
  );

  const effectiveTagId = parsed.tagId || selectedTagId;
  const effectivePriority: Priority = parsed.hasExplicitPriority ? parsed.priority : priority;
  const effectiveMode: ScheduleMode = parsed.hasExplicitTime
    ? "timeline"
    : parsed.isFlex
      ? "flex"
      : parsed.datePrefix && mode === "pool"
        ? "flex"
        : mode;
  const effectiveDateStart = parsed.datePrefix && parsed.targetDate ? parsed.targetDate : (dateStart || selectedDate);
  const effectiveDateEnd =
    parsed.datePrefix && parsed.targetDate
      ? parsed.targetDate
      : effectiveMode === "flex" && dateEnd && dateEnd >= effectiveDateStart
        ? dateEnd
        : effectiveDateStart;
  const effectiveStartStr = parsed.hasExplicitTime ? fmtMinutes(parsed.startMin) : startStr;
  const effectiveDuration = parsed.hasExplicitDuration ? parsed.duration : duration;

  const pendingTag = !parsed.tagId && onCreateTag ? parsed.pendingNewTag : null;
  const hasQuickDirectives = Boolean(
    parsed.datePrefix ||
      parsed.hasExplicitTime ||
      parsed.hasExplicitDuration ||
      parsed.isFlex ||
      parsed.hasExplicitPriority ||
      parsed.tagId ||
      pendingTag,
  );
  const previewHasTitle = pendingTag ? parsed.hasTitleWithoutPendingTag : parsed.hasTitle;
  const previewDisplayTitle = pendingTag ? parsed.titleWithoutPendingTag : parsed.title;

  const ac = useMemo(() => {
    if (acDismissed || tagConfirm) return null;
    return getQuickCaptureAutocomplete(title, titleCaret, "task", tags, []);
  }, [acDismissed, tagConfirm, title, titleCaret, tags]);
  const acOptionCount = getQuickAutocompleteOptionCount(ac);
  const activeAcIndex = acOptionCount > 0 ? Math.min(acIdx, acOptionCount - 1) : 0;
  const resumeTagInput = useTagInputResume(titleRef, saving);
  const tagAction = useQuickTagAction(onCreateTag ? ac : null, activeAcIndex, setAcIdx, saving, (candidate, color) =>
    void confirmTagCreate({ candidate, color, intent: "insert", submitAfterCreate: false }),
  );

  const poolDurationOptions = useMemo(() => {
    const vals = new Set<number>(BASE_POOL_DURATIONS);
    vals.add(effectiveDuration);
    return [...vals]
      .sort((a, b) => a - b)
      .map((mins) => ({ value: mins, label: formatPoolDurationLabel(mins) }));
  }, [effectiveDuration]);

  useEffect(() => {
    const titleInput = titleRef.current!;
    const modal = titleInput.closest<HTMLElement>(".dw-modal")!;
    const backdrop = modal.parentElement!;
    const opener = document.activeElement;
    const background = [...backdrop.parentElement!.children].filter(
      (el): el is HTMLElement =>
        el instanceof HTMLElement && !el.inert && el.matches(".dw-titlebar, .dw-workspace-body"),
    );
    background.forEach((el) => {
      el.inert = true;
    });
    titleInput.focus();

    function trapTab(e: KeyboardEvent) {
      if (e.key !== "Tab" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      const stops = [...modal.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href], [tabindex]")]
        .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length > 0);
      const first = stops[0];
      const last = stops.at(-1);
      const active = document.activeElement;
      if (!stops.some((stop) => stop === active) || (e.shiftKey ? active === first : active === last)) {
        e.preventDefault();
        (e.shiftKey ? last ?? modal : first ?? modal).focus();
      }
    }
    window.addEventListener("keydown", trapTab);
    return () => {
      window.removeEventListener("keydown", trapTab);
      background.forEach((el) => {
        el.inert = false;
      });
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus();
      else document.querySelector<HTMLElement>(".dw-quick-detail-btn")?.focus();
    };
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      if (tagConfirm) {
        cancelTagConfirm();
        return;
      }
      if (ac) {
        setAcDismissed(true);
        return;
      }
      if (!e.repeat) void handleDismiss(effectiveAutoDraft);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  function focusTitle(nextCaret?: number) {
    window.requestAnimationFrame(() => {
      const el = titleRef.current;
      if (!el) return;
      el.focus();
      if (nextCaret !== undefined) el.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function openTagCreateConfirm(
    candidate: PendingQuickTagCandidate,
    intent: "submit" | "insert",
    submitAfterCreate = false,
  ) {
    setAcDismissed(true);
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
    focusTitle(caret);
  }

  function handleSelectAutocomplete(item: QuickAutocompleteItem) {
    if (!ac || item.category === "create-tag") return;
    const next = applyQuickAutocomplete(title, ac.triggerStart, ac.triggerEnd, item);
    setTagConfirm(null);
    setAcDismissed(true);
    setTitle(next.value);
    setTitleCaret(next.nextCaret);
    focusTitle(next.nextCaret);
  }

  function handleTitleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (pending.current) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      if (e.key === "Enter") e.preventDefault();
      return;
    }
    if (e.key === "Enter" && e.repeat) {
      e.preventDefault();
      return;
    }
    if (tagAction?.handleKeyDown(e)) return;
    if (ac && acOptionCount > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter")) {
      e.preventDefault();
      if (e.key === "Enter") {
        const chosen = getQuickAutocompleteOptionAt(ac, activeAcIndex);
        if (chosen) handleSelectAutocomplete(chosen);
      } else {
        setAcIdx((activeAcIndex + (e.key === "ArrowDown" ? 1 : -1) + acOptionCount) % acOptionCount);
      }
      return;
    }
    if (e.key === "Escape") {
      if (tagConfirm) {
        e.preventDefault();
        e.stopPropagation();
        cancelTagConfirm();
      } else if (ac) {
        e.preventDefault();
        e.stopPropagation();
        setAcDismissed(true);
      }
    }
  }

  function handleModeChange(nextMode: ScheduleMode) {
    let nextTitle = stripQuickFlexTokens(title);
    if (nextMode !== "timeline") {
      nextTitle = stripQuickTimeTokens(nextTitle);
    }
    if (nextMode === "pool") {
      nextTitle = stripQuickDateTokens(nextTitle, {
        todayDate: effectiveTodayDate,
        defaultDate: selectedDate,
      });
      setDateStart(selectedDate);
      setDateEnd(selectedDate);
    } else if (nextMode === "timeline") {
      setStartStr(effectiveStartStr);
      setDateStart(effectiveDateStart);
      setDateEnd(effectiveDateStart);
    } else {
      setDateStart(effectiveDateStart);
      setDateEnd(effectiveDateEnd);
    }
    if (nextTitle !== title) {
      setTitle(nextTitle);
      setTitleCaret(nextTitle.length);
    }
    setMode(nextMode);
  }

  function handleManualTagChange(nextTag: string) {
    const stripped = stripQuickTagTokens(title, tags);
    if (stripped !== title) {
      setTitle(stripped);
      setTitleCaret(stripped.length);
    }
    setTagId(nextTag);
    setTagConfirm(null);
    setAcDismissed(true);
  }

  function handleManualPriorityChange(nextPrio: Priority) {
    const stripped = stripQuickPriorityTokens(title);
    if (stripped !== title) {
      setTitle(stripped);
      setTitleCaret(stripped.length);
    }
    setPriority(nextPrio);
  }

  function handleManualDateChange(nextStart: string, nextEnd?: string) {
    if (parsed.datePrefix) {
      const stripped = stripQuickDateTokens(title, {
        todayDate: effectiveTodayDate,
        defaultDate: selectedDate,
      });
      if (stripped !== title) {
        setTitle(stripped);
        setTitleCaret(stripped.length);
      }
      if (effectiveMode !== mode) setMode(effectiveMode);
    }
    setDateStart(nextStart);
    setDateEnd(nextEnd ?? nextStart);
  }

  const startMinVal = parseTimeToMinutes(effectiveStartStr);
  const endStr = fmtMinutes(Math.min(24 * 60, startMinVal + effectiveDuration));

  function handleStartChange(val: string) {
    const current = { start: effectiveStartStr, end: endStr };
    const next = applyTimeWheelSelection("start", val, current, {
      minimumDuration: 15,
      allowMidnightEnd: true,
    });
    const nextStart = parseTimeToMinutes(next.start);
    const nextEnd = next.end === "24:00" ? 24 * 60 : parseTimeToMinutes(next.end);
    const nextDur = Math.max(15, nextEnd - nextStart);
    let nextTitle = title;
    if (parsed.hasExplicitTime) {
      setMode("timeline");
      setDateStart(effectiveDateStart);
      setDateEnd(effectiveDateStart);
      nextTitle = stripQuickTimeTokens(nextTitle);
    }
    if (parsed.hasExplicitDuration && nextDur !== effectiveDuration) {
      nextTitle = stripQuickDurationTokens(nextTitle);
    }
    if (nextTitle !== title) {
      setTitle(nextTitle);
      setTitleCaret(nextTitle.length);
    }
    setStartStr(next.start);
    setDuration(nextDur);
  }

  function handleEndChange(val: string) {
    const current = { start: effectiveStartStr, end: endStr };
    const next = applyTimeWheelSelection("end", val, current, {
      minimumDuration: 15,
      allowMidnightEnd: true,
    });
    const nextStart = parseTimeToMinutes(next.start);
    const nextEnd = next.end === "24:00" ? 24 * 60 : parseTimeToMinutes(next.end);
    const nextDur = Math.max(15, nextEnd - nextStart);
    let nextTitle = title;
    if (parsed.hasExplicitTime && next.start !== effectiveStartStr) {
      setMode("timeline");
      setDateStart(effectiveDateStart);
      setDateEnd(effectiveDateStart);
      nextTitle = stripQuickTimeTokens(nextTitle);
    }
    if (parsed.hasExplicitDuration) {
      nextTitle = stripQuickDurationTokens(nextTitle);
    }
    if (nextTitle !== title) {
      setTitle(nextTitle);
      setTitleCaret(nextTitle.length);
    }
    setStartStr(next.start);
    setDuration(nextDur);
  }

  function handleQuickDuration(mins: number) {
    if (parsed.hasExplicitDuration) {
      const stripped = stripQuickDurationTokens(title);
      if (stripped !== title) {
        setTitle(stripped);
        setTitleCaret(stripped.length);
      }
    }
    setDuration(Math.max(15, Math.min(24 * 60 - startMinVal, mins)));
  }

  function handleManualPoolDurationChange(mins: number) {
    if (parsed.hasExplicitDuration) {
      const stripped = stripQuickDurationTokens(title);
      if (stripped !== title) {
        setTitle(stripped);
        setTitleCaret(stripped.length);
      }
    }
    setDuration(mins);
  }

  async function handleDismiss(shouldSaveDraft: boolean) {
    if (pending.current) return;
    if (shouldSaveDraft && (title.trim() || note.trim())) {
      const dStart = effectiveDateStart || selectedDate;
      const dEnd = effectiveMode === "flex" && effectiveDateEnd >= dStart ? effectiveDateEnd : dStart;
      const draftTitle = pendingTag
        ? title.trim()
        : parsed.hasTitle
          ? parsed.title
          : title.trim() || "未命名草稿";
      const saved = await save(() =>
        onSaveDraft({
          id: draftId || undefined,
          title: draftTitle,
          note: note.trim(),
          mode: effectiveMode,
          tagId: effectiveTagId,
          priority: effectivePriority,
          duration: effectiveDuration,
          startMin: startMinVal,
          dateStart: dStart,
          dateEnd: dEnd,
        }),
      );
      if (!saved) return;
    }
    onClose();
  }

  async function executeSubmit(opts?: {
    allowUnmatchedTagAsText?: boolean;
    overrideTitle?: string;
    overrideTagId?: string;
  }) {
    if (pending.current || (tagConfirm && !opts?.allowUnmatchedTagAsText)) return;
    if (!title.trim() && !opts?.overrideTitle) {
      onNotify("请先填写任务标题");
      titleRef.current?.focus();
      return;
    }
    if (!opts?.allowUnmatchedTagAsText && !opts?.overrideTagId && pendingTag && onCreateTag) {
      openTagCreateConfirm(pendingTag, "submit", parsed.hasTitleWithoutPendingTag);
      return;
    }
    const finalTitle =
      opts?.overrideTitle ??
      (parsed.hasTitle ? parsed.title : opts?.allowUnmatchedTagAsText ? title.trim() : "");
    if (!finalTitle) {
      onNotify("请先填写任务标题");
      titleRef.current?.focus();
      return;
    }
    const dStart = effectiveDateStart || selectedDate;
    const dEnd = effectiveMode === "flex" && effectiveDateEnd >= dStart ? effectiveDateEnd : dStart;
    const targetDate = effectiveMode === "timeline" ? dStart : selectedDate;
    const saved = await save(() =>
      onSubmitTask(
        {
          title: finalTitle,
          note: note.trim(),
          mode: effectiveMode,
          tagId: opts?.overrideTagId ?? effectiveTagId,
          priority: effectivePriority,
          done: false,
          date: targetDate,
          startMin: startMinVal,
          duration: effectiveDuration,
          dateStart: dStart,
          dateEnd: dEnd,
          subtasks: [],
        },
        draftId || null,
      ),
    );
    if (saved) onClose();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await executeSubmit();
  }

  async function confirmTagCreate(current = tagConfirm) {
    if (!current || !onCreateTag || pending.current) return;
    const { candidate, color, submitAfterCreate } = current;
    await save(async () => {
      const created = await onCreateTag(
        candidate.name,
        color,
        candidate.parentId || undefined,
        candidate.parentName || undefined,
        submitAfterCreate ? { silentSuccessToast: true } : undefined,
      );
      if (!created) {
        if (!tagConfirm) resumeTagInput(titleCaret);
        return false;
      }
      const replaced = replacePendingQuickTagToken(
        title,
        candidate,
        created,
        titleRef.current?.selectionStart ?? undefined,
      );
      if (submitAfterCreate && parsed.hasTitleWithoutPendingTag) {
        const dStart = effectiveDateStart || selectedDate;
        const dEnd = effectiveMode === "flex" && effectiveDateEnd >= dStart ? effectiveDateEnd : dStart;
        const targetDate = effectiveMode === "timeline" ? dStart : selectedDate;
        const saved = await onSubmitTask(
          {
            title: parsed.titleWithoutPendingTag,
            note: note.trim(),
            mode: effectiveMode,
            tagId: created.id,
            priority: effectivePriority,
            done: false,
            date: targetDate,
            startMin: startMinVal,
            duration: effectiveDuration,
            dateStart: dStart,
            dateEnd: dEnd,
            subtasks: [],
          },
          draftId || null,
        );
        if (!saved) {
          setTitle(replaced.value);
          setTitleCaret(replaced.nextCaret);
          setTagId(created.id);
          setTagConfirm(null);
          resumeTagInput(replaced.nextCaret);
          return false;
        }
        setTagConfirm(null);
        onClose();
        return true;
      }

      setTitle(replaced.value);
      setTitleCaret(replaced.nextCaret);
      setTagId(created.id);
      setTagConfirm(null);
      setAcDismissed(true);
      resumeTagInput(replaced.nextCaret);
      return true;
    });
  }

  function keepPlainTextSubmit() {
    setTagConfirm(null);
    void executeSubmit({ allowUnmatchedTagAsText: true });
  }

  return (
    <div
      className="dw-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleDismiss(effectiveAutoDraft);
      }}
    >
      <div
        className="dw-modal"
        data-modal-popup-root
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dw-create-modal-title"
      >
        <div className="dw-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span id="dw-create-modal-title" className="dw-modal-title">
              {isFromNote ? "转为待办任务" : "新建任务"}
            </span>
            <span style={{ fontSize: 12, color: "var(--w-text-3)" }}>
              {isFromNote
                ? "来自便签 · 关闭不存草稿"
                : autoDraft
                  ? "关闭时自动存草稿"
                  : "关闭时不存草稿"}
            </span>
          </div>
          <button
            type="button"
            className="dw-drawer-close"
            disabled={saving}
            onClick={() => handleDismiss(effectiveAutoDraft)}
            aria-label="关闭弹窗"
            {...tip("关闭弹窗", { shortcut: "Esc", side: "left" })}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        {/* Draft Recovery / Active Restored Draft Banner */}
        {drafts.length > 0 && !isFromNote && (
          <div className={`dw-modal-draft-banner${isEditingDraft ? " is-restored" : ""}`}>
            <div className="dw-modal-draft-row">
              <span>
                {!isEditingDraft
                  ? `你有 ${drafts.length} 条未提交草稿`
                  : otherDraftCount === 0
                    ? "已恢复草稿，可继续编辑"
                    : `正在编辑草稿 · 另有 ${otherDraftCount} 条未提交草稿`}
              </span>
              <div className="dw-modal-draft-actions">
                {isEditingDraft && onResetBlank && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      if (!pending.current) onResetBlank();
                    }}
                    className="dw-modal-draft-action is-subtle"
                  >
                    新建空白
                  </button>
                )}
                {(!isEditingDraft || otherDraftCount > 0) && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setDraftListOpen((v) => !v)}
                    className="dw-modal-draft-action"
                  >
                    <span>
                      {draftListOpen ? "收起" : isEditingDraft ? "切换草稿" : "展开恢复"}
                    </span>
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      style={{ transform: draftListOpen ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 150ms" }}
                      aria-hidden="true"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                )}
              </div>
            </div>
            {draftListOpen && (!isEditingDraft || otherDraftCount > 0) && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                {drafts.map((d) => {
                  const isCurrent = isEditingDraft && d.id === draftId;
                  return (
                    <div
                      key={d.id}
                      role={isCurrent ? undefined : "button"}
                      tabIndex={isCurrent ? undefined : 0}
                      aria-current={isCurrent ? "true" : undefined}
                      className={`dw-modal-draft-item${isCurrent ? " is-current" : ""}`}
                      onClick={() => {
                        if (!isCurrent && !pending.current) {
                          setDraftId(d.id);
                          onPickDraft(d);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (!isCurrent && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          if (!pending.current) {
                            setDraftId(d.id);
                            onPickDraft(d);
                          }
                        }
                      }}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          fontWeight: 500,
                        }}
                      >
                        {d.title || "未命名草稿"}
                      </span>
                      <span
                        className={`dw-modal-draft-item-state${isCurrent ? " is-current" : ""}`}
                      >
                        {isCurrent ? "编辑中" : isEditingDraft ? "切换编辑" : "恢复编辑"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="dw-modal-form win-scroll">
          <fieldset disabled={saving} style={{ display: "contents" }}>
            <div className="dw-modal-title-wrap">
              <div className={`dw-modal-title-shell${tagConfirm ? " is-confirming" : ""}`}>
                <input
                  ref={titleRef}
                  type="text"
                  className="dw-modal-title-input"
                  value={title}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    const nextCaret = e.target.selectionStart ?? nextVal.length;
                    setTagConfirm(null);
                    setTitle(nextVal);
                    setTitleCaret(nextCaret);
                    setAcIdx(0);
                    setAcDismissed(false);
                  }}
                  onSelect={(e) => setTitleCaret(e.currentTarget.selectionStart ?? title.length)}
                  onKeyDown={handleTitleKeyDown}
                  placeholder="准备做什么？（标题，支持 明天 15:00 高优 #标签）"
                />
                {tagConfirm ? (
                  <QuickTagCreateConfirm
                    candidate={tagConfirm.candidate}
                    allowKeepPlainText={tagConfirm.intent === "submit"}
                    submitAfterCreate={tagConfirm.submitAfterCreate}
                    color={tagConfirm.color}
                    busy={saving}
                    placement="inline"
                    onColorChange={(nextColor) =>
                      setTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
                    }
                    onConfirm={() => void confirmTagCreate()}
                    onKeepPlainText={keepPlainTextSubmit}
                    onCancel={cancelTagConfirm}
                  />
                ) : hasQuickDirectives && !ac ? (
                  <div className="dw-modal-quick-preview" role="status" aria-live="polite">
                    <span className="dw-modal-quick-label">标题</span>
                    <span className={`dw-modal-quick-title${!previewHasTitle ? " is-placeholder" : ""}`}>
                      {previewHasTitle ? previewDisplayTitle : "请补充任务标题…"}
                    </span>
                    {pendingTag ? (
                      <button
                        type="button"
                        className="dw-qc-chip is-pending-tag"
                        title={`标签「${pendingTag.parentName ? `${pendingTag.parentName} / ${pendingTag.name}` : pendingTag.name}」不存在，点击确认新建`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => openTagCreateConfirm(pendingTag, "insert", false)}
                      >
                        <span className="dw-qc-pending-plus" aria-hidden="true">
                          +
                        </span>
                        <span className="dw-qc-pending-name">
                          {pendingTag.parentName ? `${pendingTag.parentName} / ${pendingTag.name}` : pendingTag.name}
                        </span>
                        <span className="dw-qc-pending-badge">点击新建</span>
                      </button>
                    ) : (
                      <span className="dw-modal-quick-synced">已同步属性</span>
                    )}
                  </div>
                ) : null}
              </div>
              {ac && (
                <QuickCaptureAutocompleteMenu
                  items={ac.items}
                  activeIndex={activeAcIndex}
                  mode="task"
                  placement="bottom"
                  tagAction={tagAction}
                  onHover={setAcIdx}
                  onSelect={handleSelectAutocomplete}
                />
              )}
            </div>

            <MarkdownNoteField
              value={note}
              onChange={setNote}
              readOnly={saving}
              defaultMode="wysiwyg"
              resetKey={draftId || "new"}
              fixedHeight={96}
              compact
              placeholder="补充说明、清单或链接，支持 Markdown 与 / 插入格式…"
              expandTitle={`新建任务备注${previewHasTitle ? ` · ${previewDisplayTitle}` : ""}`}
              onNotify={onNotify}
            />

            <div className="dw-modal-meta-grid">
              <div>
                <label className="dw-field-label">安排方式</label>
                <FluentSelect<ScheduleMode>
                  ariaLabel="安排方式"
                  value={effectiveMode}
                  onChange={handleModeChange}
                  options={[
                    { value: "pool", label: "待安排" },
                    { value: "timeline", label: "固定时段" },
                    { value: "flex", label: "全天 / 多日" },
                  ]}
                />
              </div>

              <div>
                <label className="dw-field-label">任务标签</label>
                <TaskTagSelect
                  ariaLabel="任务标签"
                  placeholder="无标签（默认）"
                  tags={tags}
                  value={effectiveTagId}
                  pendingTag={pendingTag}
                  pendingTagColor={tagConfirm?.color ?? null}
                  disabled={saving}
                  onCreateTag={onCreateTag}
                  onChange={handleManualTagChange}
                  onAfterSelect={() => focusTitle()}
                />
              </div>

              <div>
                <label className="dw-field-label">优先级</label>
                <FluentSelect<Priority>
                  ariaLabel="优先级"
                  value={effectivePriority}
                  onChange={handleManualPriorityChange}
                  options={PRIORITY_OPTIONS}
                />
              </div>
            </div>

            {effectiveMode === "pool" && (
              <div className="dw-insp-box dw-modal-inline-field">
                <label className="dw-field-label" style={{ marginBottom: 0 }}>
                  预计耗时
                </label>
                <div className="dw-modal-inline-field-ctrl">
                  <FluentSelect<number>
                    ariaLabel="预计耗时"
                    value={effectiveDuration}
                    onChange={handleManualPoolDurationChange}
                    options={poolDurationOptions}
                  />
                </div>
              </div>
            )}

            {effectiveMode === "timeline" && (
              <div className="dw-insp-box">
                <div className="dw-modal-time-grid">
                  <div>
                    <label className="dw-field-label">目标日期</label>
                    <FluentDatePicker
                      ariaLabel="目标日期"
                      value={effectiveDateStart}
                      onChange={(d) => {
                        if (d) handleManualDateChange(d, d);
                      }}
                    />
                  </div>
                  <div>
                    <label className="dw-field-label">开始时间</label>
                    <FluentTimeField edge="start" value={effectiveStartStr} onChange={handleStartChange} />
                  </div>
                  <div>
                    <label className="dw-field-label">结束时间</label>
                    <FluentTimeField edge="end" value={endStr} onChange={handleEndChange} />
                  </div>
                </div>
                <div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: 12,
                      color: "var(--w-text-2)",
                      marginBottom: 6,
                    }}
                  >
                    <span>快捷时长</span>
                    <span className="font-mono tabular-nums" style={{ fontWeight: 600, color: "var(--w-accent-ink)" }}>
                      {fmtDuration(effectiveDuration)}
                    </span>
                  </div>
                  <div className="dw-chip-wrap">
                    {BASE_POOL_DURATIONS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => handleQuickDuration(m)}
                        className={`dw-dur-quick-btn${effectiveDuration === m ? " is-accent" : ""}`}
                      >
                        {fmtDuration(m)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {effectiveMode === "flex" && (
              <div className="dw-insp-box">
                <div className="dw-grid-2">
                  <div>
                    <label className="dw-field-label">开始日期</label>
                    <FluentDatePicker
                      ariaLabel="开始日期"
                      value={effectiveDateStart}
                      onChange={(s) => {
                        if (!s) return;
                        handleManualDateChange(s, effectiveDateEnd < s ? s : effectiveDateEnd);
                      }}
                    />
                  </div>
                  <div>
                    <label className="dw-field-label">结束日期</label>
                    <FluentDatePicker
                      ariaLabel="结束日期"
                      value={effectiveDateEnd}
                      onChange={(end) => {
                        if (!end) return;
                        handleManualDateChange(effectiveDateStart, end < effectiveDateStart ? effectiveDateStart : end);
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className={`dw-modal-footer${tagConfirm ? " is-subdued" : ""}`}>
              {isFromNote ? (
                <span style={{ fontSize: 12, color: "var(--w-text-3)" }}>原便签内容会保留</span>
              ) : (
                <button
                  type="button"
                  className="dw-btn-ghost"
                  disabled={saving || Boolean(tagConfirm)}
                  onClick={() => handleDismiss(true)}
                >
                  {isEditingDraft ? "更新草稿" : "暂存草稿"}
                </button>
              )}
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="dw-btn-text-muted dw-btn-md"
                  disabled={saving || Boolean(tagConfirm)}
                  onClick={() => handleDismiss(false)}
                >
                  {isFromNote ? "取消" : "放弃"}
                </button>
                <button
                  type="submit"
                  className="dw-btn-primary"
                  disabled={saving || Boolean(tagConfirm)}
                >
                  {saving ? "保存中…" : effectiveMode === "timeline" ? "创建并安排" : "确认创建"}
                </button>
              </div>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
