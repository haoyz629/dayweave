import { useEffect, useRef } from "react";
import { TAG_COLOR_CSS, type Tag, type TagColor } from "../types/dayweave";
import { getQuickTagCreateLabel } from "../utils/quickCapture";
import type {
  ParsedQuickCapture,
  ParsedQuickNoteCapture,
  PendingQuickTagCandidate,
  QuickAutocompleteItem,
  QuickCaptureMode,
} from "../utils/quickCapture";

const QUICK_TAG_COLORS: { color: TagColor; label: string }[] = [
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

interface QuickCaptureAutocompleteMenuProps {
  items: QuickAutocompleteItem[];
  activeIndex: number;
  mode: QuickCaptureMode;
  placement?: "bottom" | "top";
  compact?: boolean;
  createTagCandidate?: PendingQuickTagCandidate | null;
  onHover: (index: number) => void;
  onSelect: (item: QuickAutocompleteItem) => void;
  onRequestCreateTag?: (candidate: PendingQuickTagCandidate) => void;
}

export function QuickCaptureAutocompleteMenu({
  items,
  activeIndex,
  mode,
  placement = "bottom",
  compact = false,
  createTagCandidate = null,
  onHover,
  onSelect,
  onRequestCreateTag,
}: QuickCaptureAutocompleteMenuProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-ac-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (items.length === 0) return null;

  const isCreateOnly = items.length === 1 && items[0].category === "create-tag";
  const showFooterCreate = Boolean(!isCreateOnly && createTagCandidate && onRequestCreateTag);

  return (
    <div
      className={`dw-qc-ac-pop is-${placement}${compact ? " is-compact" : ""}`}
      role="listbox"
      aria-label={mode === "note" ? "选择便签分组" : "快录指令提示"}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="dw-qc-ac-head">
        <span>{mode === "note" ? "便签分组" : isCreateOnly ? "新标签" : "快捷指令 / 标签"}</span>
        <span className="dw-qc-ac-head-kbd">
          {isCreateOnly || (showFooterCreate && activeIndex === items.length)
            ? "Enter 选择 · Esc 取消"
            : "↑↓ 选择 · Enter 补全"}
        </span>
      </div>
      {mode === "task" && !isCreateOnly && items.some((item) => item.category === "tag") && (
        <div className="dw-qc-tag-tip">
          用 <strong>#一级标签#二级标签</strong> 或 <strong>#父标签/子标签</strong> 可一次新建两级
        </div>
      )}
      <div ref={listRef} className="dw-qc-ac-list win-scroll">
        {items.map((item, idx) => {
          const isActive = idx === activeIndex;
          const isCreate = item.category === "create-tag";
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={isActive}
              data-ac-idx={idx}
              className={`dw-qc-ac-item${isActive ? " is-active" : ""}${isCreate ? " is-create-tag" : ""}`}
              onMouseEnter={() => onHover(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
            >
              <span className="dw-qc-ac-main">
                {isCreate ? (
                  <span className="dw-qc-ac-badge is-accent" aria-hidden="true">
                    +
                  </span>
                ) : item.dotColor ? (
                  <span className="dw-qc-ac-dot" style={{ background: item.dotColor }} />
                ) : item.badge ? (
                  <span className={`dw-qc-ac-badge is-${item.badgeTone ?? "neutral"}`}>{item.badge}</span>
                ) : null}
                {isCreate && item.dotColor && (
                  <span className="dw-qc-ac-dot" style={{ background: item.dotColor }} aria-hidden="true" />
                )}
                <span className="dw-qc-ac-label">{item.label}</span>
              </span>
              <span className={`dw-qc-ac-token${isCreate ? " is-create-hint" : " font-mono"}`}>
                {isCreate ? (item.createTag?.parentId ? "继承颜色" : "选颜色") : item.token}
              </span>
            </button>
          );
        })}
      </div>
      {showFooterCreate && createTagCandidate && onRequestCreateTag && (
        <div className="dw-qc-ac-create-foot">
          <button
            type="button"
            role="option"
            aria-selected={activeIndex === items.length}
            data-ac-idx={items.length}
            className={`dw-qc-ac-item is-create-tag${activeIndex === items.length ? " is-active" : ""}`}
            onMouseEnter={() => onHover(items.length)}
            onMouseDown={(e) => {
              e.preventDefault();
              onRequestCreateTag(createTagCandidate);
            }}
          >
            <span className="dw-qc-ac-main">
              <span className="dw-qc-ac-badge is-accent" aria-hidden="true">
                +
              </span>
              {createTagCandidate.inheritedColor && (
                <span
                  className="dw-qc-ac-dot"
                  style={{
                    background: TAG_COLOR_CSS[createTagCandidate.inheritedColor] ?? TAG_COLOR_CSS.blue,
                  }}
                  aria-hidden="true"
                />
              )}
              <span className="dw-qc-ac-label">
                {getQuickTagCreateLabel(createTagCandidate)}
              </span>
            </span>
            <span className="dw-qc-ac-token is-create-hint">{createTagCandidate.parentId ? "继承颜色" : "选颜色"}</span>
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
    const raf = window.requestAnimationFrame(() => {
      confirmBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [candidate.rawToken, candidate.parentId, submitAfterCreate]);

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
          const index = QUICK_TAG_COLORS.findIndex((item) => item.color === color);
          const count = QUICK_TAG_COLORS.length;
          const next = (index + (e.key === "ArrowRight" ? 1 : -1) + count) % count;
          onColorChange(QUICK_TAG_COLORS[next].color);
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
          <div className="dw-qc-tag-confirm-colors" role="radiogroup" aria-label="选择新标签颜色">
            <span className="dw-qc-tag-confirm-color-label" aria-live="polite">
              {QUICK_TAG_COLORS.find((item) => item.color === color)?.label}
            </span>
            {QUICK_TAG_COLORS.map((item) => {
              const selected = color === item.color;
              return (
                <button
                  key={item.color}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={selected ? 0 : -1}
                  aria-label={item.label}
                  title={item.label}
                  disabled={busy}
                  className={`dw-qc-tag-swatch${selected ? " is-selected" : ""}`}
                  onClick={() => onColorChange(item.color)}
                >
                  <span style={{ background: TAG_COLOR_CSS[item.color] }} />
                </button>
              );
            })}
            <span className="dw-qc-swatch-keys" aria-hidden="true">
              <kbd>←</kbd><kbd>→</kbd> 选色
            </span>
          </div>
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
