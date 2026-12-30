import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TAG_COLOR_CSS, UNTAGGED_COLOR_CSS, type Tag, type TagColor } from "../types/dayweave";
import {
  buildHierarchicalTagSelectOptions,
  getParentTag,
  getTagEffectiveColor,
  getTagFullPath,
} from "../utils/tags";
import { inspectNewTagInput, type PendingQuickTagCandidate } from "../utils/quickCapture";
import { useSaveAttempt } from "../utils/useSaveAttempt";

const TAG_COLORS: { color: TagColor; label: string }[] = [
  { color: "blue", label: "蓝色" },
  { color: "indigo", label: "靛蓝" },
  { color: "emerald", label: "翠绿" },
  { color: "amber", label: "琥珀" },
  { color: "rose", label: "玫红" },
];

export type CreateTagHandler = (
  name: string,
  color: TagColor,
  parentId?: string,
  parentName?: string,
  options?: { silentSuccessToast?: boolean },
) => Promise<Tag | null>;

export interface TaskTagSelectProps {
  tags: Tag[];
  value: string;
  pendingTag?: PendingQuickTagCandidate | null;
  pendingTagColor?: TagColor | null;
  onChange: (tagId: string) => void;
  onCreateTag?: CreateTagHandler;
  ariaLabel?: string;
  placeholder?: string;
  untaggedLabel?: string;
  compact?: boolean;
  disabled?: boolean;
  align?: "left" | "right";
  menuMinWidth?: number;
  style?: React.CSSProperties;
  onAfterSelect?: () => void;
}

interface SelectableTagItem {
  value: string;
  label: string;
  parentPrefix?: string;
  title: string;
  dotColor: string;
  depth: 0 | 1;
}

export function TaskTagSelect({
  tags,
  value,
  pendingTag = null,
  pendingTagColor = null,
  onChange,
  onCreateTag,
  ariaLabel = "任务标签",
  placeholder = "无标签（默认）",
  untaggedLabel = "无标签（默认）",
  compact = false,
  disabled = false,
  align = "left",
  menuMinWidth = 228,
  style,
  onAfterSelect,
}: TaskTagSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [newColor, setNewColor] = useState<TagColor>("blue");
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 228,
  });
  const { pending, saving: creating, save } = useSaveAttempt();

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const selectedTag = useMemo(() => tags.find((t) => t.id === value) ?? null, [tags, value]);
  const selectedDotColor = useMemo(() => {
    if (!selectedTag) return UNTAGGED_COLOR_CSS;
    const eff = getTagEffectiveColor(tags, selectedTag);
    return eff ? (TAG_COLOR_CSS[eff] ?? TAG_COLOR_CSS.blue) : UNTAGGED_COLOR_CSS;
  }, [tags, selectedTag]);

  const hierarchicalOptions = useMemo<SelectableTagItem[]>(
    () =>
      buildHierarchicalTagSelectOptions(tags, {
        includeUntagged: true,
        untaggedLabel,
        untaggedFirst: true,
      }).map((opt) => ({
        value: opt.value,
        label: opt.label,
        title: opt.title,
        dotColor: opt.dotColor ?? UNTAGGED_COLOR_CSS,
        depth: opt.depth,
      })),
    [tags, untaggedLabel],
  );

  const trimmedQuery = query.trim();
  const normalizedSearch = useMemo(
    () => trimmedQuery.replace(/^[#＃]+/, "").trim().toLowerCase().replace(/[＃]/g, "#").replace(/[／]/g, "/"),
    [trimmedQuery],
  );

  const visibleOptions = useMemo<SelectableTagItem[]>(() => {
    if (!normalizedSearch) return hierarchicalOptions;
    const matched: SelectableTagItem[] = [];
    for (const opt of hierarchicalOptions) {
      if (opt.value === "") continue;
      const tag = tags.find((t) => t.id === opt.value);
      const parent = tag ? getParentTag(tags, tag) : null;
      const searchTargets = [opt.label.toLowerCase(), opt.title.toLowerCase()];
      if (parent) {
        searchTargets.push(`${parent.name}/${opt.label}`.toLowerCase());
        searchTargets.push(`${parent.name}#${opt.label}`.toLowerCase());
      }
      if (searchTargets.some((s) => s.includes(normalizedSearch))) {
        matched.push({
          ...opt,
          parentPrefix: parent?.name,
          depth: 0,
        });
      }
    }
    return matched;
  }, [hierarchicalOptions, normalizedSearch, tags]);

  const createInspection = useMemo(() => {
    if (!onCreateTag || !trimmedQuery) return null;
    return inspectNewTagInput(trimmedQuery, tags);
  }, [onCreateTag, trimmedQuery, tags]);

  const createSpec = createInspection?.ok ? createInspection.spec : null;
  const canCreate = Boolean(onCreateTag && createSpec);
  const totalInteractiveCount = visibleOptions.length + (canCreate ? 1 : 0);

  const createButtonLabel = useMemo(() => {
    if (!createSpec) return "";
    if (!createSpec.parentName) return `新建标签「${createSpec.name}」`;
    const action = createSpec.parentId ? "新建二级标签" : "同时新建两级标签";
    return `${action}「${createSpec.parentName} / ${createSpec.name}」`;
  }, [createSpec]);

  useLayoutEffect(() => {
    if (!open) return;
    function updatePosition() {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const minW = Math.max(rect.width, menuMinWidth);
      const maxW = Math.max(minW, 276);
      const measuredW = menuRef.current ? Math.min(Math.max(minW, menuRef.current.offsetWidth), maxW) : minW;
      const measuredH = menuRef.current ? menuRef.current.offsetHeight : 292;
      const pad = 10;
      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const spaceAbove = rect.top - pad;
      const openBelow = spaceBelow >= 280 || spaceBelow >= spaceAbove;
      const preferredLeft = align === "right" ? rect.right - measuredW : rect.left;
      const left = Math.max(pad, Math.min(preferredLeft, window.innerWidth - measuredW - pad));
      if (openBelow) {
        const top = Math.max(pad, Math.min(window.innerHeight - measuredH - pad, rect.bottom + 5));
        setMenuPos({ top: Math.round(top), left: Math.round(left), width: Math.round(minW) });
      } else {
        const bottom = Math.max(
          pad,
          Math.min(window.innerHeight - measuredH - pad, window.innerHeight - rect.top + 5),
        );
        setMenuPos({ bottom: Math.round(bottom), left: Math.round(left), width: Math.round(minW) });
      }
    }
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, visibleOptions.length, canCreate, trimmedQuery, align, menuMinWidth]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const currentIdx = hierarchicalOptions.findIndex((o) => o.value === value);
    setHighlightIdx(currentIdx >= 0 ? currentIdx : 0);
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });

    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    }
    function handleEsc(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleEsc, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleEsc, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (trimmedQuery) {
      setHighlightIdx(0);
    } else {
      const currentIdx = hierarchicalOptions.findIndex((o) => o.value === value);
      setHighlightIdx(currentIdx >= 0 ? currentIdx : 0);
    }
  }, [trimmedQuery, open]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-tag-opt-idx="${highlightIdx}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [highlightIdx, open]);

  function finishSelection(nextTagId: string) {
    onChange(nextTagId);
    setOpen(false);
    setQuery("");
    if (onAfterSelect) {
      onAfterSelect();
    } else {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }

  async function handleCreateNew() {
    if (!onCreateTag || !createSpec || pending.current) return;
    const effectiveColor = createSpec.inheritedColor ?? newColor;
    let created: Tag | null = null;
    await save(async () => {
      created = await onCreateTag(
        createSpec.name,
        effectiveColor,
        createSpec.parentId || undefined,
        createSpec.parentName || undefined,
      );
      return created !== null;
    });
    if (created) {
      finishSelection((created as Tag).id);
    }
  }

  function handleTriggerKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
    }
  }

  function handleSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      if (e.key === "Enter") e.preventDefault();
      return;
    }
    if (e.key === "ArrowDown" && totalInteractiveCount > 0) {
      e.preventDefault();
      setHighlightIdx((i) => (i + 1) % totalInteractiveCount);
    } else if (e.key === "ArrowUp" && totalInteractiveCount > 0) {
      e.preventDefault();
      setHighlightIdx((i) => (i - 1 + totalInteractiveCount) % totalInteractiveCount);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (highlightIdx >= 0 && highlightIdx < visibleOptions.length) {
        finishSelection(visibleOptions[highlightIdx].value);
      } else if (canCreate) {
        void handleCreateNew();
      }
    }
  }

  const showPending = !selectedTag && Boolean(pendingTag);
  const pendingFullPath = pendingTag
    ? pendingTag.parentName
      ? `${pendingTag.parentName} / ${pendingTag.name}`
      : pendingTag.name
    : "";
  const displayDotColor = showPending
    ? pendingTagColor
      ? (TAG_COLOR_CSS[pendingTagColor] ?? TAG_COLOR_CSS.blue)
      : pendingTag?.inheritedColor
        ? (TAG_COLOR_CSS[pendingTag.inheritedColor] ?? TAG_COLOR_CSS.blue)
        : "var(--w-amber)"
    : selectedDotColor;
  const displayLabel = selectedTag
    ? selectedTag.name
    : showPending
      ? pendingFullPath
      : placeholder;
  const displayTitle = selectedTag
    ? getTagFullPath(tags, selectedTag)
    : showPending
      ? `待新建标签：${pendingFullPath}（提交时确认新建，或点击此处选择已有标签）`
      : placeholder;
  const isCreateHighlighted = canCreate && highlightIdx === visibleOptions.length;
  const activeCreateColor = createSpec?.inheritedColor ?? newColor;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={displayTitle}
        disabled={disabled}
        style={style}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={handleTriggerKeyDown}
        className={`dw-fselect-trigger${compact ? " is-compact" : ""}${open ? " is-open" : ""}${
          showPending ? " is-pending-tag" : ""
        }`}
      >
        <span className={`dw-fselect-value${!selectedTag && !showPending ? " is-placeholder" : ""}`}>
          <span className="dw-fselect-dot" style={{ background: displayDotColor }} />
          <span className="dw-fselect-label">{displayLabel}</span>
          {showPending && <span className="dw-fselect-pending-pill">待新建</span>}
        </span>
        <span className="dw-fselect-chevron" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
          </svg>
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="dialog"
            aria-label={`${ariaLabel}面板`}
            className="dw-fselect-menu dw-tag-select-menu"
            style={{
              ...(menuPos.top !== undefined ? { top: `${menuPos.top}px` } : { bottom: `${menuPos.bottom ?? 10}px` }),
              left: `${menuPos.left}px`,
              minWidth: `${menuPos.width}px`,
              maxWidth: `${Math.max(menuPos.width, 276)}px`,
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dw-tag-select-search">
              <svg
                width="13"
                height="13"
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
                className="dw-tag-select-search-input"
                value={query}
                maxLength={52}
                disabled={creating}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={onCreateTag ? "搜索或新建标签…" : "搜索标签…"}
                aria-label={onCreateTag ? "搜索或新建标签" : "搜索标签"}
              />
              {query && (
                <button
                  type="button"
                  className="dw-tag-select-search-clear"
                  aria-label="清空标签搜索"
                  disabled={creating}
                  onClick={() => {
                    setQuery("");
                    searchInputRef.current?.focus({ preventScroll: true });
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <div ref={listRef} className="dw-tag-select-list win-scroll" role="listbox" aria-label={ariaLabel}>
              {visibleOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightIdx;
                return (
                  <button
                    key={opt.value || "__untagged__"}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-tag-opt-idx={idx}
                    title={opt.title}
                    disabled={creating}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onClick={() => finishSelection(opt.value)}
                    className={`dw-fselect-option${isSelected ? " is-selected" : ""}${
                      isHighlighted ? " is-highlighted" : ""
                    }${opt.depth === 1 ? " is-nested" : ""}`}
                  >
                    <span className="dw-fselect-opt-main">
                      {opt.depth === 1 && <span className="dw-fselect-branch" aria-hidden="true" />}
                      <span className="dw-fselect-dot" style={{ background: opt.dotColor }} />
                      <span className="dw-fselect-label">
                        {opt.parentPrefix && (
                          <span className="dw-tag-select-parent-prefix">{opt.parentPrefix} / </span>
                        )}
                        {opt.label}
                      </span>
                    </span>
                    {isSelected && (
                      <span className="dw-fselect-opt-right">
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          aria-hidden="true"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      </span>
                    )}
                  </button>
                );
              })}

              {visibleOptions.length === 0 && !canCreate && (
                <div className="dw-tag-select-empty">
                  {createInspection && !createInspection.ok ? createInspection.reason : "没有匹配的标签"}
                </div>
              )}
            </div>

            {onCreateTag && !trimmedQuery && (
              <div className="dw-tag-select-tip">
                输入名称可新建，支持 <strong>一级#二级</strong> 或 <strong>一级/二级</strong>
              </div>
            )}

            {canCreate && createSpec && (
              <div className="dw-tag-select-create">
                {createSpec.parentId ? (
                  <div className="dw-tag-select-inherit">
                    <span
                      className="dw-fselect-dot"
                      style={{ background: TAG_COLOR_CSS[activeCreateColor] }}
                      aria-hidden="true"
                    />
                    <span>沿用「{createSpec.parentName}」颜色</span>
                  </div>
                ) : (
                  <div
                    className="dw-tag-select-colors"
                    role="radiogroup"
                    aria-label="选择新标签颜色"
                    onKeyDown={(e) => {
                      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                      e.preventDefault();
                      e.stopPropagation();
                      const idx = TAG_COLORS.findIndex((c) => c.color === newColor);
                      const next = (idx + (e.key === "ArrowRight" ? 1 : -1) + TAG_COLORS.length) % TAG_COLORS.length;
                      setNewColor(TAG_COLORS[next].color);
                      e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
                    }}
                  >
                    <span className="dw-tag-select-color-label">
                      {TAG_COLORS.find((c) => c.color === newColor)?.label}
                    </span>
                    {TAG_COLORS.map((item) => {
                      const selected = newColor === item.color;
                      return (
                        <button
                          key={item.color}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          tabIndex={selected ? 0 : -1}
                          aria-label={item.label}
                          title={item.label}
                          disabled={creating}
                          className={`dw-tag-select-swatch${selected ? " is-selected" : ""}`}
                          onClick={() => setNewColor(item.color)}
                        >
                          <span style={{ background: TAG_COLOR_CSS[item.color] }} />
                        </button>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  className={`dw-tag-select-create-btn${isCreateHighlighted ? " is-highlighted" : ""}`}
                  disabled={creating}
                  onMouseEnter={() => setHighlightIdx(visibleOptions.length)}
                  onClick={() => void handleCreateNew()}
                >
                  <span className="dw-tag-select-create-plus" aria-hidden="true">
                    +
                  </span>
                  <span
                    className="dw-fselect-dot"
                    style={{ background: TAG_COLOR_CSS[activeCreateColor] }}
                    aria-hidden="true"
                  />
                  <span className="dw-tag-select-create-text">
                    {creating ? "创建中…" : createButtonLabel}
                  </span>
                </button>
              </div>
            )}
          </div>,
          triggerRef.current?.closest("[data-modal-popup-root]") ?? document.body,
        )}
    </>
  );
}
