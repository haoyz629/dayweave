import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { TAG_COLOR_CSS, type Tag, type TagColor } from "../types/dayweave";
import { getQuickTagCreateLabel } from "../utils/quickCapture";
import type {
  ParsedQuickCapture,
  ParsedQuickNoteCapture,
  PendingQuickTagCandidate,
  QuickAutocompleteItem,
  QuickAutocompleteMatch,
  QuickCaptureMode,
} from "../utils/quickCapture";

export const QUICK_TAG_COLORS: { color: TagColor; label: string }[] = [
  { color: "blue", label: "蓝色" },
  { color: "indigo", label: "靛蓝" },
  { color: "emerald", label: "翠绿" },
  { color: "amber", label: "琥珀" },
  { color: "rose", label: "玫红" },
];

interface QuickCaptureModePillProps {
  mode: QuickCaptureMode;
  compact?: boolean;
  onToggle: () => void;
}

export function QuickCaptureModePill({ mode, compact = false, onToggle }: QuickCaptureModePillProps) {
  const isNote = mode === "note";
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`dw-qc-mode-pill${isNote ? " is-note" : " is-task"}${compact ? " is-compact" : ""}`}
      title={isNote ? "当前：记笔记（点击或按 Tab 切换为记任务）" : "当前：记任务（点击或按 Tab 切换为记笔记）"}
      aria-label={isNote ? "当前为记笔记，切换为记任务" : "当前为记任务，切换为记笔记"}
      onMouseDown={(e) => {
        e.preventDefault();
        onToggle();
      }}
    >
      {isNote ? (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 2.5h5.5l3 3V13a.8.8 0 0 1-.8.8H4a.8.8 0 0 1-.8-.8V3.3a.8.8 0 0 1 .8-.8z" />
          <path d="M9.5 2.5v3h3M5.6 8.6h4.8M5.6 11h3.2" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" />
          <path d="M5.7 8.1 7.3 9.7 10.5 6.4" />
        </svg>
      )}
      <span>{isNote ? "笔记" : "任务"}</span>
    </button>
  );
}

export function nextTagColor(color: TagColor, direction: string) {
  const index = QUICK_TAG_COLORS.findIndex((item) => item.color === color);
  const count = QUICK_TAG_COLORS.length;
  return QUICK_TAG_COLORS[(index + (direction === "ArrowRight" ? 1 : -1) + count) % count].color;
}

function QuickTagColors({ color, busy, onChange, inline = false }: {
  color: TagColor;
  busy: boolean;
  onChange: (color: TagColor) => void;
  inline?: boolean;
}) {
  return (
    <div className="dw-qc-tag-confirm-colors" role="radiogroup" aria-label="选择新标签颜色">
      <span className="dw-qc-tag-confirm-color-label" aria-live="polite">
        {QUICK_TAG_COLORS.find((item) => item.color === color)?.label}
      </span>
      {QUICK_TAG_COLORS.map((item) => (
        <button
          key={item.color}
          type="button"
          role="radio"
          aria-checked={color === item.color}
          tabIndex={!inline && color === item.color ? 0 : -1}
          aria-label={item.label}
          title={item.label}
          disabled={busy}
          className={`dw-qc-tag-swatch${color === item.color ? " is-selected" : ""}`}
          onClick={() => onChange(item.color)}
        >
          <span style={{ background: TAG_COLOR_CSS[item.color] }} />
        </button>
      ))}
      <span className="dw-qc-swatch-keys" aria-hidden="true">
        <kbd>←</kbd><kbd>→</kbd> 选色
      </span>
    </div>
  );
}

// A slow save can leave the fieldset disabled past the next animation frame.
export function useTagInputResume(
  input: RefObject<HTMLInputElement | HTMLTextAreaElement>,
  busy: boolean,
  active = true,
) {
  const [caret, resume] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (busy || caret === null) return;
    resume(null);
    if (!active || !input.current) return;
    input.current.focus({ preventScroll: true });
    input.current.setSelectionRange(caret, caret);
  }, [active, busy, caret, input]);
  return resume;
}

export function useQuickTagAction(
  match: QuickAutocompleteMatch | null,
  activeIndex: number,
  highlight: (index: number) => void,
  busy: boolean,
  create: (candidate: PendingQuickTagCandidate, color: TagColor) => void,
) {
  const candidate = match?.createTagCandidate;
  const index = match?.items[0]?.category === "create-tag" ? 0 : match?.items.length;
  const [selected, setSelected] = useState<TagColor>("blue");
  const hasCandidate = Boolean(candidate);
  useEffect(() => {
    if (!hasCandidate) setSelected("blue");
  }, [hasCandidate]);
  if (!candidate || index === undefined) return null;

  const color = candidate.inheritedColor ?? selected;
  const active = index === activeIndex;
  function confirm() {
    if (candidate && !busy) create(candidate, color);
  }
  function handleKeyDown(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (!active || e.nativeEvent.isComposing || e.keyCode === 229) return false;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) confirm();
      return true;
    }
    const input = e.currentTarget;
    if (
      candidate?.inheritedColor || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey ||
      (e.key !== "ArrowLeft" && e.key !== "ArrowRight") ||
      input.selectionStart !== input.selectionEnd || input.selectionStart !== input.value.length
    ) return false;
    e.preventDefault();
    setSelected(nextTagColor(color, e.key));
    return true;
  }
  return {
    candidate, index, active, color, busy, confirm, handleKeyDown,
    choose(next: TagColor) {
      highlight(index);
      setSelected(next);
    },
  };
}

interface QuickCaptureAutocompleteMenuProps {
  items: QuickAutocompleteItem[];
  activeIndex: number;
  mode: QuickCaptureMode;
  placement?: "bottom" | "top";
  compact?: boolean;
  tagAction?: ReturnType<typeof useQuickTagAction>;
  onHover: (index: number) => void;
  onSelect: (item: QuickAutocompleteItem) => void;
}

export function QuickCaptureAutocompleteMenu({
  items,
  activeIndex,
  mode,
  placement = "bottom",
  compact = false,
  tagAction,
  onHover,
  onSelect,
}: QuickCaptureAutocompleteMenuProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-ac-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (items.length === 0) return null;

  const isCreateOnly = items.length === 1 && items[0].category === "create-tag";
  if (isCreateOnly && !tagAction) return null;
  const candidate = tagAction?.candidate;
  const path = candidate && (candidate.parentName ? `${candidate.parentName} / ${candidate.name}` : candidate.name);
  const action = candidate?.parentId ? "新建子标签" : candidate?.parentName ? "新建两级标签" : "新建标签";

  return (
    <div
      className={`dw-qc-ac-pop is-${placement}${compact ? " is-compact" : ""}${isCreateOnly ? " is-create-only" : ""}`}
      onMouseDown={(e) => e.preventDefault()}
    >
      {!isCreateOnly && (
        <>
          <div className="dw-qc-ac-head">
            <span>{mode === "note" ? "便签分组" : "快捷指令 / 标签"}</span>
            <span className="dw-qc-ac-head-kbd">↑↓ 选择 · Enter 确认</span>
          </div>
          {mode === "task" && !candidate && items.some((item) => item.category === "tag") && (
            <div className="dw-qc-tag-tip">
              输入 <strong>#父标签/子标签</strong> 或 <strong>#一级标签#二级标签</strong> 可新建两级
            </div>
          )}
          <div ref={listRef} className="dw-qc-ac-list win-scroll" role="listbox" aria-label={mode === "note" ? "选择便签分组" : "快录指令提示"}>
            {items.map((item, idx) => (
              <button
                disabled={tagAction?.busy}
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                data-ac-idx={idx}
                className={`dw-qc-ac-item${idx === activeIndex ? " is-active" : ""}`}
                onMouseMove={() => onHover(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(item);
                }}
              >
                <span className="dw-qc-ac-main">
                  {item.dotColor ? (
                    <span className="dw-qc-ac-dot" style={{ background: item.dotColor }} />
                  ) : item.badge ? (
                    <span className={`dw-qc-ac-badge is-${item.badgeTone ?? "neutral"}`}>{item.badge}</span>
                  ) : null}
                  <span className="dw-qc-ac-label">{item.label}</span>
                </span>
                <span className="dw-qc-ac-token font-mono">{item.token}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {tagAction && candidate && (
        <div className="dw-qc-ac-create-foot" onMouseMove={() => onHover(tagAction.index)}>
          <span className="dw-qc-tag-confirm-name" title={path}>
            <span className="dw-qc-ac-dot" style={{ background: TAG_COLOR_CSS[tagAction.color] }} aria-hidden="true" />
            <span>{path}</span>
          </span>
          {candidate.parentId ? (
            <span className="dw-qc-tag-confirm-inherit">沿用父标签颜色</span>
          ) : (
            <QuickTagColors inline color={tagAction.color} busy={tagAction.busy} onChange={tagAction.choose} />
          )}
          <button
            type="button"
            aria-label={getQuickTagCreateLabel(candidate)}
            className={`dw-qc-new-tag${tagAction.active ? " is-active" : ""}`}
            disabled={tagAction.busy}
            onClick={tagAction.confirm}
          >
            {tagAction.busy ? "新建中…" : action}
            {tagAction.active && <svg aria-hidden="true" width="14" height="14" fill="none" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M13 3v6H3m3-3L3 9l3 3" />
            </svg>}
          </button>
        </div>
      )}
    </div>
  );
}

export interface QuickTagCreateConfirmProps {
  candidate: PendingQuickTagCandidate;
  allowKeepPlainText?: boolean;
  submitAfterCreate?: boolean;
  color: TagColor;
  busy?: boolean;
  compact?: boolean;
  placement?: "inline" | "top" | "bottom";
  onColorChange: (color: TagColor) => void;
  onConfirm: () => void;
  onKeepPlainText?: () => void;
  onCancel: () => void;
}

export function QuickTagCreateConfirm({
  candidate,
  allowKeepPlainText = false,
  submitAfterCreate = false,
  color,
  busy = false,
  compact = false,
  placement = "inline",
  onColorChange,
  onConfirm,
  onKeepPlainText,
  onCancel,
}: QuickTagCreateConfirmProps) {
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (busy) return;
    const raf = window.requestAnimationFrame(() => {
      confirmBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [candidate.rawToken, candidate.parentId, submitAfterCreate, busy]);

  const isSubTag = Boolean(candidate.parentId && candidate.parentName);
  const displayName = candidate.parentName ? `${candidate.parentName} / ${candidate.name}` : candidate.name;
  const primaryLabel = busy ? "创建中…" : submitAfterCreate ? "新建并创建任务" : "新建并继续输入";

  return (
    <div
      className={`dw-qc-tag-confirm is-${placement}${compact ? " is-compact" : ""}`}
      role="alertdialog"
      aria-modal="false"
      aria-label={getQuickTagCreateLabel(candidate)}
      onKeyDown={(e) => {
        if (busy || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter" && e.repeat) {
          e.preventDefault();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
          return;
        }
        if (isSubTag || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          const nextColor = nextTagColor(color, e.key);
          const next = QUICK_TAG_COLORS.findIndex((item) => item.color === nextColor);
          onColorChange(nextColor);
          e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
        } else if (e.key === "Enter" && e.target instanceof Element && e.target.matches('[role="radio"]')) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) onConfirm();
        }
      }}
    >
      <div className="dw-qc-tag-confirm-head">
        <span className="dw-qc-tag-confirm-msg">
          {isSubTag ? "新建二级标签" : candidate.parentName ? "同时新建两级标签" : "新建标签"}
        </span>
        <strong className="dw-qc-tag-confirm-name" title={`#${displayName}`}>
          <span className="dw-qc-ac-dot" style={{ background: TAG_COLOR_CSS[color] }} aria-hidden="true" />
          <span>#{displayName}</span>
        </strong>
      </div>

      <div className="dw-qc-tag-confirm-meta">
        {isSubTag ? (
          <span className="dw-qc-tag-confirm-inherit">
            沿用一级标签的颜色
          </span>
        ) : (
          <QuickTagColors color={color} busy={busy} onChange={onColorChange} />
        )}

        <div className="dw-qc-tag-confirm-actions">
          <button
            type="button"
            className="dw-qc-tag-btn is-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          {allowKeepPlainText && onKeepPlainText && (
            <button
              type="button"
              className="dw-qc-tag-btn is-secondary"
              disabled={busy}
              title={`不新建标签，将 ${candidate.rawToken} 保留在任务标题中并创建`}
              onClick={onKeepPlainText}
            >
              按原文提交
            </button>
          )}
          <button
            ref={confirmBtnRef}
            type="button"
            className="dw-btn-primary dw-qc-tag-btn is-primary"
            disabled={busy}
            onClick={onConfirm}
          >
            {primaryLabel}
            <svg aria-hidden="true" width="14" height="14" fill="none" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M13 3v6H3m3-3L3 9l3 3" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

interface QuickCaptureCompiledPreviewProps {
  mode: QuickCaptureMode;
  taskPreview: ParsedQuickCapture | null;
  notePreview: ParsedQuickNoteCapture | null;
  scheduleLabel?: string;
  noteDateLabel?: string;
  tag?: Tag | null;
  compact?: boolean;
  onRequestCreateTag?: (candidate: PendingQuickTagCandidate) => void;
}

export function QuickCaptureCompiledPreview({
  mode,
  taskPreview,
  notePreview,
  scheduleLabel,
  noteDateLabel,
  tag,
  compact = false,
  onRequestCreateTag,
}: QuickCaptureCompiledPreviewProps) {
  if (mode === "note") {
    if (!notePreview) return null;
    return (
      <div className={`dw-qc-compiled${compact ? " is-compact" : ""} is-note`} role="status" aria-live="polite">
        <span className={`dw-qc-compiled-title${!notePreview.hasContent ? " is-placeholder" : ""}`}>
          {notePreview.hasContent ? notePreview.displayTitle : "输入笔记内容…"}
        </span>
        <span className="dw-qc-compiled-chips">
          {noteDateLabel && <span className="dw-qc-chip is-accent font-mono tabular-nums">{noteDateLabel}</span>}
          <span className={`dw-qc-chip is-group${notePreview.groupName ? " has-group" : ""}`}>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.2 4.3a1.1 1.1 0 0 1 1.1-1.1h2.8l1.2 1.4h5.4a1.1 1.1 0 0 1 1.1 1.1v6a1.1 1.1 0 0 1-1.1 1.1H3.3a1.1 1.1 0 0 1-1.1-1.1v-7.4z" />
            </svg>
            <span>{notePreview.groupName || "未分组"}</span>
          </span>
        </span>
      </div>
    );
  }

  if (!taskPreview) return null;
  const pendingTag = !tag ? taskPreview.pendingNewTag : null;
  const hasDisplayTitle = pendingTag ? taskPreview.hasTitleWithoutPendingTag : taskPreview.hasTitle;
  const displayTitle = pendingTag ? taskPreview.titleWithoutPendingTag : taskPreview.title;

  return (
    <div className={`dw-qc-compiled${compact ? " is-compact" : ""}`} role="status" aria-live="polite">
      <span className={`dw-qc-compiled-title${!hasDisplayTitle ? " is-placeholder" : ""}`}>
        {hasDisplayTitle ? displayTitle : "请输入任务标题…"}
      </span>
      <span className="dw-qc-compiled-chips">
        {scheduleLabel && <span className="dw-qc-chip is-accent font-mono tabular-nums">{scheduleLabel}</span>}
        {taskPreview.priority === "P1" && <span className="dw-qc-chip is-p1">P1</span>}
        {taskPreview.priority === "P2" && <span className="dw-qc-chip is-p2">P2</span>}
        {tag && (
          <span className="dw-qc-chip is-tag">
            <span className="dw-qc-ac-dot" style={{ background: TAG_COLOR_CSS[tag.color] ?? TAG_COLOR_CSS.blue }} />
            <span>{tag.name}</span>
          </span>
        )}
        {pendingTag && (
          <button
            type="button"
            className="dw-qc-chip is-pending-tag"
            title={`标签「${pendingTag.parentName ? `${pendingTag.parentName} / ${pendingTag.name}` : pendingTag.name}」不存在，点击确认新建`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onRequestCreateTag?.(pendingTag)}
          >
            <span className="dw-qc-pending-plus" aria-hidden="true">
              +
            </span>
            <span className="dw-qc-pending-name">{pendingTag.name}</span>
            <span className="dw-qc-pending-badge">未建</span>
          </button>
        )}
      </span>
    </div>
  );
}
