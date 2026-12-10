import { type KeyboardEvent as ReactKeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_NEW_TASK_SHORTCUT,
  eventToNewTaskShortcut,
  type LocalShortcutModifier,
  validateNewTaskShortcut,
} from "../utils/newTaskShortcut";
import { tip } from "./TooltipHost";

function readModifiers(event: Pick<ReactKeyboardEvent, "ctrlKey" | "altKey" | "shiftKey">): LocalShortcutModifier[] {
  const mods: LocalShortcutModifier[] = [];
  if (event.ctrlKey) mods.push("Ctrl");
  if (event.altKey) mods.push("Alt");
  if (event.shiftKey) mods.push("Shift");
  return mods;
}

function ShortcutKeycaps({ keys, holding = false }: { keys: string[]; holding?: boolean }) {
  return (
    <span className="dw-shortcut-keys">
      {keys.map((key, index) => (
        <span key={`${key}-${index}`} className="dw-shortcut-key-group">
          {index > 0 && (
            <span className="dw-shortcut-plus" aria-hidden="true">
              +
            </span>
          )}
          <kbd className={`dw-shortcut-keycap${holding ? " is-holding" : ""}`}>{key}</kbd>
        </span>
      ))}
    </span>
  );
}

export function NewTaskShortcutSetting({
  shortcut,
  floatingShortcut,
  disabled,
  onSave,
}: {
  shortcut: string;
  floatingShortcut: string;
  disabled: boolean;
  onSave: (next: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [heldMods, setHeldMods] = useState<LocalShortcutModifier[]>([]);
  const [status, setStatus] = useState<{ tone: "available" | "active" | "error"; text: string } | null>(null);
  const lastEnabled = useRef(shortcut || DEFAULT_NEW_TASK_SHORTCUT);
  const triggerButton = useRef<HTMLButtonElement>(null);
  const recorder = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const editorId = useId();
  const statusId = `${editorId}-status`;
  const editing = draft !== null;
  const enabled = shortcut.length > 0;
  const isDefault = shortcut === DEFAULT_NEW_TASK_SHORTCUT;

  if (enabled) {
    lastEnabled.current = shortcut;
  }

  useLayoutEffect(() => {
    if (editing) {
      recorder.current?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      triggerButton.current?.focus();
    }
  }, [editing]);

  function openEditor() {
    setDraft("");
    setHeldMods([]);
    setStatus(null);
  }

  function closeEditor() {
    restoreFocus.current = true;
    setDraft(null);
    setHeldMods([]);
    setStatus(null);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (disabled) return;
    if (event.key === "Tab") return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeEditor();
      return;
    }
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      setDraft("");
      setHeldMods([]);
      setStatus(null);
      return;
    }
    if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) {
      event.preventDefault();
      setHeldMods(readModifiers(event));
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setHeldMods([]);

    if (event.metaKey) {
      setDraft("");
      setStatus({ tone: "error", text: "主窗口快捷键不支持 Win 键，请使用 Ctrl 或 Alt 组合。" });
      return;
    }

    const chord = eventToNewTaskShortcut(event);
    if (!chord) {
      setDraft("");
      setStatus({ tone: "error", text: "请使用 Ctrl 或 Alt（可加 Shift）搭配字母、数字或 F1–F11。" });
      return;
    }

    const checked = validateNewTaskShortcut(chord, floatingShortcut);
    if (!checked.ok) {
      setDraft(chord);
      setStatus({ tone: "error", text: checked.reason });
      return;
    }

    setDraft(checked.normalized);
    if (checked.normalized === shortcut) {
      setStatus({ tone: "active", text: "这组快捷键当前已在今序启用。" });
    } else {
      setStatus({ tone: "available", text: "可用于主窗口新建任务" });
    }
  }

  function handleKeyUp(event: ReactKeyboardEvent<HTMLInputElement>) {
    setHeldMods(readModifiers(event));
  }

  function commitSave(nextShortcut: string, closeAfter = false) {
    if (disabled) return;
    onSave(nextShortcut);
    if (closeAfter) {
      closeEditor();
    }
  }

  const currentKeys = enabled ? shortcut.split("+") : [];
  const draftKeys = draft ? draft.split("+") : [];
  const canSave = Boolean(draft && status?.tone === "available" && draft !== shortcut);
  const captureStateClass =
    status?.tone === "available"
      ? " is-available"
      : status?.tone === "error"
        ? " is-error"
        : heldMods.length > 0
          ? " is-holding"
          : "";

  return (
    <div className="dw-settings-row dw-shortcut-setting">
      <div className="dw-shortcut-head">
        <div className="dw-shortcut-meta">
          <div className="dw-settings-row-title">新建任务快捷键</div>
          <div className="dw-settings-row-sub">打开详细新建弹窗 · 仅在主窗口内生效</div>
        </div>

        <div className="dw-shortcut-controls">
          {!isDefault && !editing && (
            <button
              type="button"
              className="dw-btn-ghost dw-shortcut-reset-btn"
              disabled={disabled}
              onClick={() => commitSave(DEFAULT_NEW_TASK_SHORTCUT)}
            >
              恢复默认
            </button>
          )}

          <button
            ref={triggerButton}
            type="button"
            className={`dw-shortcut-trigger${!enabled ? " is-off" : ""}${editing ? " is-editing" : ""}`}
            aria-label={enabled ? `修改新建任务快捷键（当前 ${shortcut}）` : "设置新建任务快捷键"}
            aria-expanded={editing}
            aria-controls={editing ? editorId : undefined}
            disabled={disabled}
            onClick={() => (editing ? closeEditor() : openEditor())}
            {...tip(editing ? "收起按键录入" : "点击修改主窗口新建任务快捷键", { side: "top" })}
          >
            {enabled ? (
              <ShortcutKeycaps keys={currentKeys} />
            ) : (
              <span className="dw-shortcut-off-label">未启用</span>
            )}
            {isDefault && <span className="dw-shortcut-default-tag">默认</span>}
            <span className="dw-shortcut-edit-icon" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
              </svg>
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-label="启用新建任务快捷键"
            aria-checked={enabled}
            disabled={editing || disabled}
            onClick={() => commitSave(enabled ? "" : lastEnabled.current || DEFAULT_NEW_TASK_SHORTCUT)}
            className={`sw-track${enabled ? " on" : ""}`}
            {...tip(enabled ? "关闭新建任务快捷键" : `启用新建任务快捷键（${lastEnabled.current || DEFAULT_NEW_TASK_SHORTCUT}）`, { side: "top" })}
          >
            <div className="sw-thumb" />
          </button>
        </div>
      </div>

      {editing && (
        <div className="dw-shortcut-editor" id={editorId}>
          <div className="dw-shortcut-editor-head">
            <div id={statusId} className="dw-shortcut-status-slot">
              <span
                className={`dw-shortcut-feedback${status ? ` is-${status.tone}` : ""}${!status ? " is-empty" : ""}`}
                role="status"
              >
                <span className="dw-shortcut-feedback-text">{status?.text ?? ""}</span>
              </span>
            </div>
            <span className="dw-shortcut-esc-hint" aria-hidden="true">
              <kbd className="dw-kbd">Esc</kbd>
              <span>取消</span>
            </span>
          </div>

          <div className="dw-shortcut-editor-bar">
            <div className={`dw-shortcut-capture${captureStateClass}`}>
              <div className="dw-shortcut-capture-visual" aria-hidden="true">
                {draftKeys.length > 0 ? (
                  <ShortcutKeycaps keys={draftKeys} />
                ) : heldMods.length > 0 ? (
                  <span className="dw-shortcut-holding-row">
                    <ShortcutKeycaps keys={heldMods} holding />
                    <span className="dw-shortcut-plus">+</span>
                    <span className="dw-shortcut-await">等待主键…</span>
                  </span>
                ) : (
                  <span className="dw-shortcut-prompt">
                    <span className="dw-shortcut-rec-dot" />
                    <span>直接按下组合键，如 Ctrl+Shift+N</span>
                  </span>
                )}
              </div>
              <input
                ref={recorder}
                type="text"
                data-shortcut-recorder="true"
                className="dw-shortcut-capture-input"
                aria-label="录入新建任务快捷键"
                aria-describedby={statusId}
                readOnly
                value={draft}
                aria-invalid={status?.tone === "error"}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
                onBlur={() => setHeldMods([])}
              />
            </div>

            <div className="dw-shortcut-editor-actions">
              <button
                type="button"
                className="dw-btn-primary"
                disabled={disabled || !canSave}
                onClick={() => draft && commitSave(draft, true)}
              >
                保存
              </button>
              <button
                type="button"
                className="dw-btn-ghost"
                disabled={disabled}
                onClick={closeEditor}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
