import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Priority, Tag, TagColor } from "../types/dayweave";
import { fmtDuration, fmtMinutes, formatDateShortCn } from "../utils/dateUtils";
import {
  applyQuickAutocomplete,
  getQuickAutocompleteOptionAt,
  getQuickAutocompleteOptionCount,
  getQuickCaptureAutocomplete,
  parseTimelineQuickSyntax,
  replacePendingQuickTagToken,
  stripQuickPriorityTokens,
  stripQuickTagTokens,
  type PendingQuickTagCandidate,
  type QuickAutocompleteItem,
} from "../utils/quickCapture";
import { FluentSelect } from "./FluentSelect";
import { QuickCaptureAutocompleteMenu, QuickTagCreateConfirm, useQuickTagAction, useTagInputResume } from "./QuickCaptureAutocomplete";
import { TaskTagSelect, type CreateTagHandler } from "./TaskTagSelect";
import { tip } from "./TooltipHost";

const TOTAL_MINS = 24 * 60;

const PRIORITY_OPTIONS = [
  { value: "" as Priority, label: "普通", dotColor: "var(--w-prio-dot-normal)" },
  { value: "P1" as Priority, label: "P1 紧急", dotColor: "var(--w-prio-dot-p1)" },
  { value: "P2" as Priority, label: "P2 重要", dotColor: "var(--w-prio-dot-p2)" },
];

export interface TimelineInlineCreateProps {
  date: string;
  startMin: number;
  duration: number;
  title: string;
  tagId: string;
  priority: Priority;
  tags: Tag[];
  saving: boolean;
  pending: MutableRefObject<boolean>;
  save: (write: () => Promise<boolean>) => Promise<boolean>;
  inputRef: RefObject<HTMLInputElement>;
  className?: string;
  style?: CSSProperties;
  onTitleChange: (nextTitle: string) => void;
  onTagIdChange: (nextTagId: string) => void;
  onPriorityChange: (nextPriority: Priority) => void;
  onAdjustDuration: (delta: number) => void;
  onCreateTag?: CreateTagHandler;
  onSubmitTask: (title: string, tagId: string, priority: Priority) => Promise<boolean>;
  onEmptyTitle?: () => void;
  onClose: () => void;
}

export function TimelineInlineCreate({
  date,
  startMin,
  duration,
  title,
  tagId,
  priority,
  tags,
  saving,
  pending,
  save,
  inputRef,
  className = "dw-inline-create",
  style,
  onTitleChange,
  onTagIdChange,
  onPriorityChange,
  onAdjustDuration,
  onCreateTag,
  onSubmitTask,
  onEmptyTitle,
  onClose,
}: TimelineInlineCreateProps) {
  const [caret, setCaret] = useState(title.length);
  const [acIdx, setAcIdx] = useState(0);
  const [acDismissed, setAcDismissed] = useState(true);
  const [acPlacement, setAcPlacement] = useState<"bottom" | "top">("bottom");
  const [tagConfirm, setTagConfirm] = useState<{
    candidate: PendingQuickTagCandidate;
    intent: "submit" | "insert";
    submitAfterCreate: boolean;
    color: TagColor;
  } | null>(null);
  const inputWrapRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(() => parseTimelineQuickSyntax(title, tags), [title, tags]);
  const resolvedTagId = parsed.tagId || (tags.some((tg) => tg.id === tagId) ? tagId : "");
  const resolvedPriority: Priority = parsed.hasExplicitPriority ? parsed.priority : priority;
  const pendingTag = !parsed.tagId && onCreateTag ? parsed.pendingNewTag : null;

  const ac = useMemo(() => {
    if (acDismissed || tagConfirm) return null;
    return getQuickCaptureAutocomplete(title, caret, "task", tags, [], { onlyTagAndPriority: true });
  }, [acDismissed, tagConfirm, title, caret, tags]);

  const acOptionCount = getQuickAutocompleteOptionCount(ac);
  const activeAcIndex = acOptionCount > 0 ? Math.min(acIdx, acOptionCount - 1) : 0;
  const resumeTagInput = useTagInputResume(inputRef, saving);
  const tagAction = useQuickTagAction(onCreateTag ? ac : null, activeAcIndex, setAcIdx, saving, (candidate, color) =>
    void confirmTagCreate({ candidate, color, intent: "insert", submitAfterCreate: false }),
  );

  useLayoutEffect(() => {
    if (!ac || !inputWrapRef.current) return;
    const rect = inputWrapRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setAcPlacement(spaceBelow < 210 && spaceAbove > spaceBelow ? "top" : "bottom");
  }, [ac, acOptionCount]);

  // Layered Escape: dismiss tagConfirm or autocomplete before allowing parent to close inline-create.
  useEffect(() => {
    if (!ac && !tagConfirm) return;
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (tagConfirm) {
        cancelTagConfirm();
      } else if (ac) {
        setAcDismissed(true);
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [ac, tagConfirm]);

  function focusInput(nextCaret?: number) {
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      if (nextCaret !== undefined) {
        el.setSelectionRange(nextCaret, nextCaret);
      }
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
    const nextCaret = tagConfirm?.candidate.end;
    setTagConfirm(null);
    focusInput(nextCaret);
  }

  function handleSelectAutocomplete(item: QuickAutocompleteItem) {
    if (!ac || item.category === "create-tag") return;
    const next = applyQuickAutocomplete(title, ac.triggerStart, ac.triggerEnd, item);
    setTagConfirm(null);
    setAcDismissed(true);
    onTitleChange(next.value);
    setCaret(next.nextCaret);
    focusInput(next.nextCaret);
  }

  async function executeSubmit(opts?: { allowUnmatchedTagAsText?: boolean }) {
    if (pending.current || (tagConfirm && !opts?.allowUnmatchedTagAsText)) return;
    const raw = title.trim();
    if (!raw) {
      onEmptyTitle?.();
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (!opts?.allowUnmatchedTagAsText && pendingTag && onCreateTag) {
      openTagCreateConfirm(pendingTag, "submit", parsed.hasTitleWithoutPendingTag);
      return;
    }
    const finalTitle = parsed.hasTitle ? parsed.title : (opts?.allowUnmatchedTagAsText ? raw : "");
    if (!finalTitle) {
      onEmptyTitle?.();
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    const ok = await save(() => onSubmitTask(finalTitle, resolvedTagId, resolvedPriority));
    if (!ok) return;
    setTagConfirm(null);
    onClose();
    onTitleChange("");
    onPriorityChange("");
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void executeSubmit();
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
        if (!tagConfirm) resumeTagInput(caret);
        return false;
      }

      const replaced = replacePendingQuickTagToken(
        title,
        candidate,
        created,
        inputRef.current?.selectionStart ?? undefined,
      );
      if (submitAfterCreate && parsed.hasTitleWithoutPendingTag) {
        const ok = await onSubmitTask(parsed.titleWithoutPendingTag, created.id, resolvedPriority);
        if (!ok) {
          onTitleChange(replaced.value);
          onTagIdChange(created.id);
          setCaret(replaced.nextCaret);
          setTagConfirm(null);
          resumeTagInput(replaced.nextCaret);
          return false;
        }
        setTagConfirm(null);
        onClose();
        onTitleChange("");
        onPriorityChange("");
        return true;
      }

      onTitleChange(replaced.value);
      onTagIdChange(created.id);
      setCaret(replaced.nextCaret);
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

  function handleInputKeyDown(e: KeyboardEvent<HTMLInputElement>) {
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
      e.preventDefault();
      e.stopPropagation();
      if (tagConfirm) {
        cancelTagConfirm();
      } else if (ac) {
        setAcDismissed(true);
      } else if (!pending.current) {
        onClose();
      }
    }
  }

  return (
    <div
      className={className}
      style={style}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="dw-inline-create-top">
        <div className="dw-inline-create-meta">
          <span className="dw-inline-create-date">安排到 {formatDateShortCn(date)}</span>
          <span className="dw-inline-create-pill font-mono tabular-nums">
            {fmtMinutes(startMin)}–{fmtMinutes(startMin + duration)} · {fmtDuration(duration)}
          </span>
          <div className="dw-inline-dur-step" role="group" aria-label="微调时长">
            <button
              type="button"
              className="dw-inline-dur-btn"
              disabled={saving || duration <= 15}
              onClick={() => onAdjustDuration(-15)}
              aria-label="减少 15 分钟"
              {...tip("-15 分钟", { side: "top" })}
            >
              −
            </button>
            <button
              type="button"
              className="dw-inline-dur-btn"
              disabled={saving || startMin + duration >= TOTAL_MINS}
              onClick={() => onAdjustDuration(15)}
              aria-label="增加 15 分钟"
              {...tip("+15 分钟", { side: "top" })}
            >
              +
            </button>
          </div>
        </div>
        <button
          type="button"
          className="dw-drawer-close"
          disabled={saving}
          onClick={onClose}
          aria-label="关闭快速创建"
          {...tip("关闭", { shortcut: "Esc", side: "left" })}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <div ref={inputWrapRef} className="dw-inline-input-wrap">
        <form onSubmit={handleFormSubmit} className="dw-inline-create-form">
          <input
            ref={inputRef}
            type="text"
            readOnly={saving}
            value={title}
            onChange={(e) => {
              const nextVal = e.target.value;
              const nextCaret = e.target.selectionStart ?? nextVal.length;
              setTagConfirm(null);
              onTitleChange(nextVal);
              setCaret(nextCaret);
              setAcIdx(0);
              setAcDismissed(false);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? title.length)}
            onKeyDown={handleInputKeyDown}
            placeholder="输入安排标题（支持 高优 / #标签），回车创建"
            className="dw-input"
            style={{ flex: 1, height: 32, padding: "0 10px" }}
          />
          <button type="submit" className="dw-btn-primary" disabled={saving || Boolean(tagConfirm)}>
            {saving ? "保存中…" : "创建"}
          </button>
        </form>

        {ac && (
          <QuickCaptureAutocompleteMenu
            items={ac.items}
            activeIndex={activeAcIndex}
            mode="task"
            placement={acPlacement}
            compact
            tagAction={tagAction}
            onHover={setAcIdx}
            onSelect={handleSelectAutocomplete}
          />
        )}
      </div>

      {tagConfirm ? (
        <QuickTagCreateConfirm
          candidate={tagConfirm.candidate}
          allowKeepPlainText={tagConfirm.intent === "submit"}
          submitAfterCreate={tagConfirm.submitAfterCreate}
          color={tagConfirm.color}
          busy={saving}
          compact
          placement="inline"
          onColorChange={(nextColor) =>
            setTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
          }
          onConfirm={() => void confirmTagCreate()}
          onKeepPlainText={keepPlainTextSubmit}
          onCancel={cancelTagConfirm}
        />
      ) : (
        <>
          {pendingTag && !ac && (
            <div className="dw-inline-pending-row">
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
                <span className="dw-qc-pending-badge">未建</span>
              </button>
              <span className="dw-inline-pending-hint">回车或点击可新建标签</span>
            </div>
          )}

          <div className="dw-inline-attrs">
            <div className="dw-inline-attr-field">
              <TaskTagSelect
                compact
                ariaLabel="任务标签"
                placeholder="无标签（默认）"
                tags={tags}
                value={resolvedTagId}
                pendingTag={pendingTag}
                disabled={saving}
                onCreateTag={onCreateTag}
                onChange={(nextTag) => {
                  const stripped = stripQuickTagTokens(title, tags);
                  if (stripped !== title) {
                    onTitleChange(stripped);
                    setCaret(stripped.length);
                  }
                  onTagIdChange(nextTag);
                  setTagConfirm(null);
                  setAcDismissed(true);
                }}
                onAfterSelect={() => inputRef.current?.focus({ preventScroll: true })}
              />
            </div>
            <div className="dw-inline-attr-prio">
              <FluentSelect<Priority>
                compact
                ariaLabel="优先级"
                value={resolvedPriority}
                disabled={saving}
                options={PRIORITY_OPTIONS}
                onChange={(nextPrio) => {
                  const stripped = stripQuickPriorityTokens(title);
                  if (stripped !== title) {
                    onTitleChange(stripped);
                    setCaret(stripped.length);
                  }
                  onPriorityChange(nextPrio);
                  inputRef.current?.focus({ preventScroll: true });
                }}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
