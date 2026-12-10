import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { checkFloatingShortcut, setFloatingShortcut, type FloatingShortcutCheck } from "../tauri";
import { DEFAULT_FLOATING_STATE, type FloatingState } from "../types/dayweave";
import { FluentSelect, type FluentSelectOption } from "./FluentSelect";
import { tip } from "./TooltipHost";

const SHORTCUT_LABEL = "全局呼出与快录快捷键";
const DEFAULT_SHORTCUT = DEFAULT_FLOATING_STATE.shortcut;
const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Win"] as const;
type ModifierKey = (typeof MODIFIER_ORDER)[number];

const MAIN_KEY_OPTIONS: FluentSelectOption<string>[] = [
  { value: "Space", label: "Space（空格）" },
  { value: "Enter", label: "Enter" },
  { value: "Tab", label: "Tab" },
  ...Array.from({ length: 26 }, (_, i) => {
    const ch = String.fromCharCode(65 + i);
    return { value: ch, label: ch };
  }),
  ...Array.from({ length: 10 }, (_, i) => {
    const d = String(i);
    return { value: d, label: d };
  }),
  ...Array.from({ length: 11 }, (_, i) => {
    const fn = `F${i + 1}`;
    return { value: fn, label: fn };
  }),
];

const CHECK_LABELS = {
  checking: "正在检测…",
  available: "Windows 当前可注册",
  active: "这组快捷键已在今序启用。",
  occupied: "该快捷键已被占用，请换一组。",
  reserved: "Windows 不允许注册此快捷键，请换一组。",
  unsupported: "仅 Windows 桌面版支持检测。",
  error: "暂无法检测，请重试。",
  invalid: "请按至少一个修饰键和一个受支持的主键。",
} as const;

type Check = FloatingShortcutCheck | "checking" | "error" | "invalid";
type FeedbackTone = "checking" | "available" | "active" | "warn" | "error";
type EditorMode = "record" | "pick";

function readModifiers(event: Pick<ReactKeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey">): ModifierKey[] {
  const mods: ModifierKey[] = [];
  if (event.ctrlKey) mods.push("Ctrl");
  if (event.altKey) mods.push("Alt");
  if (event.shiftKey) mods.push("Shift");
  if (event.metaKey) mods.push("Win");
  return mods;
}

function resolveShortcutKey(event: ReactKeyboardEvent<HTMLInputElement>): string {
  if (event.location === KeyboardEvent.DOM_KEY_LOCATION_NUMPAD) return "";
  if (event.key === " ") return "Space";
  if (/^[a-z0-9]$/i.test(event.key)) return event.key.toUpperCase();
  if (/^(?:F[1-9]|F1[01]|Enter|Tab)$/.test(event.key)) return event.key;
  // Fallback to physical event.code when Shift alters the character or Windows IME reports key="Process" (e.g. Ctrl+Space).
  if (event.code === "Space") return "Space";
  if (event.code === "Enter" || event.code === "Tab") return event.code;
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
  if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  if (/^(?:F[1-9]|F1[01])$/.test(event.code)) return event.code;
  return "";
}

function parseChordParts(chord: string): { mods: ModifierKey[]; key: string } {
  const parts = chord.split("+").filter(Boolean);
  const modSet = new Set<ModifierKey>();
  let key = "";
  for (const part of parts) {
    if ((MODIFIER_ORDER as readonly string[]).includes(part)) {
      modSet.add(part as ModifierKey);
    } else if (MAIN_KEY_OPTIONS.some((opt) => opt.value === part)) {
      key = part;
    }
  }
  return {
    mods: MODIFIER_ORDER.filter((mod) => modSet.has(mod)),
    key,
  };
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

function StatusIcon({ tone }: { tone: FeedbackTone }) {
  if (tone === "checking") {
    return (
      <svg className="dw-shortcut-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-3.1-6.8" />
      </svg>
    );
  }
  if (tone === "available") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M8.5 12.2l2.3 2.3 4.8-4.8" />
      </svg>
    );
  }
  if (tone === "error") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v4.5" />
        <circle cx="12" cy="16" r="0.9" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (tone === "warn") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10.3 4.3L2.8 17.5a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z" />
        <path d="M12 9.5v4" />
        <circle cx="12" cy="16.8" r="0.85" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11.5v4.5" />
      <circle cx="12" cy="8.2" r="0.85" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function FloatingShortcutSetting({
  shortcut,
  onChange,
  onNotify,
}: {
  shortcut: string;
  onChange: (next: FloatingState) => void;
  onNotify: (message: string, isError?: boolean) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [mode, setMode] = useState<EditorMode>("record");
  const [heldMods, setHeldMods] = useState<ModifierKey[]>([]);
  const [interceptedMods, setInterceptedMods] = useState<ModifierKey[] | null>(null);
  const [pickedMods, setPickedMods] = useState<ModifierKey[]>([]);
  const [pickedKey, setPickedKey] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const checkId = useRef(0);
  const heldModsRef = useRef<ModifierKey[]>([]);
  const lastEnabled = useRef(shortcut || DEFAULT_SHORTCUT);
  const triggerButton = useRef<HTMLButtonElement>(null);
  const recorder = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const editorId = useId();
  const statusId = `${editorId}-status`;
  const editing = draft !== null;
  const enabled = shortcut.length > 0;
  const isDefault = shortcut === DEFAULT_SHORTCUT;

  if (enabled) {
    lastEnabled.current = shortcut;
  }

  function updateHeldMods(next: ModifierKey[]) {
    heldModsRef.current = next;
    setHeldMods(next);
  }

  useLayoutEffect(() => {
    if (editing && mode === "record") {
      recorder.current?.focus();
    } else if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      triggerButton.current?.focus();
    }
  }, [editing, mode]);

  useEffect(() => {
    if (!editing || mode !== "record") return;
    function handleWindowBlur() {
      if (heldModsRef.current.length === 0) return;
      const captured = [...heldModsRef.current];
      updateHeldMods([]);
      setInterceptedMods(captured);
    }
    window.addEventListener("blur", handleWindowBlur);
    return () => window.removeEventListener("blur", handleWindowBlur);
  }, [editing, mode]);

  function openEditor() {
    ++checkId.current;
    setMode("record");
    setDraft("");
    updateHeldMods([]);
    setInterceptedMods(null);
    setPickedMods([]);
    setPickedKey("");
    setCheck(null);
    setSaveError("");
  }

  function closeEditor() {
    ++checkId.current;
    restoreFocus.current = true;
    setDraft(null);
    setMode("record");
    updateHeldMods([]);
    setInterceptedMods(null);
    setPickedMods([]);
    setPickedKey("");
    setCheck(null);
    setSaveError("");
  }

  function switchMode(nextMode: EditorMode, seedMods?: ModifierKey[]) {
    if (pending.current) return;
    if (nextMode === mode) {
      if (mode === "record") recorder.current?.focus();
      return;
    }
    setMode(nextMode);
    updateHeldMods([]);
    setInterceptedMods(null);
    if (nextMode === "record") {
      ++checkId.current;
      setDraft("");
      setCheck(null);
      setSaveError("");
    } else {
      if (seedMods && seedMods.length > 0) {
        ++checkId.current;
        setDraft("");
        setCheck(null);
        setSaveError("");
        setPickedMods(MODIFIER_ORDER.filter((mod) => seedMods.includes(mod)));
        setPickedKey("");
      } else if (draft) {
        const parsed = parseChordParts(draft);
        setPickedMods(parsed.mods);
        setPickedKey(parsed.key);
      } else {
        setPickedMods([]);
        setPickedKey("");
      }
    }
  }

  async function detect(candidate: string) {
    const id = ++checkId.current;
    setDraft(candidate);
    updateHeldMods([]);
    setInterceptedMods(null);
    setCheck("checking");
    setSaveError("");
    try {
      const result = await checkFloatingShortcut(candidate);
      if (checkId.current === id) setCheck(result);
    } catch {
      if (checkId.current === id) setCheck("error");
    }
  }

  function applyPicker(nextMods: ModifierKey[], nextKey: string) {
    const orderedMods = MODIFIER_ORDER.filter((mod) => nextMods.includes(mod));
    setPickedMods(orderedMods);
    setPickedKey(nextKey);
    if (orderedMods.length > 0 && nextKey) {
      void detect([...orderedMods, nextKey].join("+"));
    } else {
      ++checkId.current;
      setDraft("");
      setCheck(null);
      setSaveError("");
    }
  }

  function togglePickedMod(mod: ModifierKey) {
    if (pending.current) return;
    const nextMods = pickedMods.includes(mod)
      ? pickedMods.filter((item) => item !== mod)
      : [...pickedMods, mod];
    applyPicker(nextMods, pickedKey);
  }

  function record(event: ReactKeyboardEvent<HTMLInputElement>) {
    event.stopPropagation();
    const key = resolveShortcutKey(event);
    const reportedMods = readModifiers(event);
    const imeKey = event.nativeEvent.isComposing || event.key === "Process" || event.key === "Unidentified";
    const mods = imeKey && key === "Space" && reportedMods.length === 0 && heldModsRef.current.includes("Ctrl")
      ? heldModsRef.current
      : reportedMods;
    if (imeKey && (mods.length === 0 || !key)) return;
    if ((event.key === "Tab" || event.code === "Tab") && mods.length === 0) return;
    event.preventDefault();
    if (event.repeat || pending.current) return;
    const isModifierKey =
      ["Control", "Alt", "AltGraph", "Shift", "Meta"].includes(event.key) ||
      /^(?:Control|Alt|Shift|Meta)(?:Left|Right)$/.test(event.code);
    if (isModifierKey) {
      if (!event.getModifierState("AltGraph") && mods.length > 0) {
        setInterceptedMods(null);
        updateHeldMods(mods);
      }
      return;
    }

    if (mods.length && key && !event.getModifierState("AltGraph")) {
      void detect([...mods, key].join("+"));
    } else {
      ++checkId.current;
      setDraft("");
      updateHeldMods([]);
      setInterceptedMods(null);
      setCheck("invalid");
      setSaveError("");
    }
  }

  function handleRecorderKeyUp(event: ReactKeyboardEvent<HTMLInputElement>) {
    const held = heldModsRef.current;
    if (held.length === 0) return;
    const mods = readModifiers(event);
    // An IME can hide Space's keydown but still deliver its keyup while Ctrl is held.
    if (!pending.current && held.includes("Ctrl") && mods.includes("Ctrl") &&
        resolveShortcutKey(event) === "Space" && !event.getModifierState("AltGraph")) {
      event.preventDefault();
      event.stopPropagation();
      void detect([...mods, "Space"].join("+"));
      return;
    }
    updateHeldMods(mods);
  }

  async function save(value: string, custom = false) {
    if (pending.current || value === shortcut) return;
    pending.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const next = await setFloatingShortcut(value);
      onChange(next);
      if (custom) closeEditor();
      onNotify(next.shortcut ? `全局快录快捷键已设为 ${next.shortcut}` : "已关闭全局快录快捷键");
    } catch (err) {
      if (custom) setSaveError(String(err));
      else onNotify(String(err), true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const draftKeys = draft ? draft.split("+").filter(Boolean) : [];
  const currentKeys = shortcut ? shortcut.split("+").filter(Boolean) : [];
  const pickIncompleteText =
    mode === "pick" && !saveError && !check
      ? pickedMods.length > 0 && !pickedKey
        ? "请选择一个主键即可免触发检测占用状态。"
        : pickedMods.length === 0 && pickedKey
          ? "请至少点选一个修饰键（Ctrl / Alt / Shift / Win）。"
          : ""
      : "";
  const showInterceptHint = mode === "record" && Boolean(interceptedMods) && !saveError;
  const feedbackText = showInterceptHint
    ? `按住 ${interceptedMods!.join("+")} 时失焦，可能已被系统或其他应用截获`
    : saveError || (check ? CHECK_LABELS[check] : pickIncompleteText);
  const feedbackTone: FeedbackTone | null = showInterceptHint
    ? "warn"
    : saveError
      ? "error"
      : check === "checking"
        ? "checking"
        : check === "available"
          ? "available"
          : check === "active"
            ? "active"
            : check === "unsupported"
              ? "warn"
              : check
                ? "error"
                : pickIncompleteText
                  ? "active"
                  : null;
  const captureStateClass =
    feedbackTone === "error"
      ? " is-error"
      : feedbackTone === "available"
        ? " is-available"
        : feedbackTone === "checking"
          ? " is-checking"
          : feedbackTone === "warn"
            ? " is-warn"
            : "";
  const isInvalid = check === "invalid" || check === "occupied" || check === "reserved" || Boolean(saveError);

  return (
    <div
      className="dw-settings-row dw-shortcut-setting"
      onKeyDownCapture={(event) => {
        if (!editing || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!pending.current) closeEditor();
      }}
    >
      <div className="dw-shortcut-head">
        <div className="dw-shortcut-meta">
          <div className="dw-settings-row-title">{SHORTCUT_LABEL}</div>
          <div className="dw-settings-row-sub">
            任意应用下按下即可唤出浮窗并聚焦快录；贴边时控制展开/收回，未贴边时控制显示/隐藏
          </div>
        </div>

        <div className="dw-shortcut-controls">
          {enabled && !isDefault && (
            <button
              type="button"
              className="dw-btn-ghost dw-shortcut-reset-btn"
              disabled={editing || saving}
              onClick={() => void save(DEFAULT_SHORTCUT)}
              {...tip(`恢复为默认快捷键 ${DEFAULT_SHORTCUT}`, { side: "top" })}
            >
              恢复默认
            </button>
          )}

          <button
            type="button"
            ref={triggerButton}
            className={`dw-shortcut-trigger${editing ? " is-editing" : ""}${!enabled ? " is-off" : ""}`}
            disabled={saving}
            aria-label={enabled ? `${SHORTCUT_LABEL}：${shortcut}，点击修改` : `${SHORTCUT_LABEL}：已关闭，点击录入`}
            aria-expanded={editing}
            aria-controls={editing ? editorId : undefined}
            onClick={() => {
              if (editing) {
                if (!pending.current) closeEditor();
              } else {
                openEditor();
              }
            }}
            {...tip(editing ? "收起快捷键录入" : enabled ? "点击录入新的自定义快捷键" : "点击直接录入新的全局快捷键", { side: "top" })}
          >
            {enabled ? (
              <>
                <ShortcutKeycaps keys={currentKeys} />
                {isDefault && <span className="dw-shortcut-default-tag">默认</span>}
              </>
            ) : (
              <span className="dw-shortcut-off-label">已关闭 · 点击录入</span>
            )}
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
            aria-label="启用全局呼出与快录快捷键"
            aria-checked={enabled}
            disabled={editing || saving}
            onClick={() => void save(enabled ? "" : lastEnabled.current || DEFAULT_SHORTCUT)}
            className={`sw-track${enabled ? " on" : ""}`}
            {...tip(enabled ? "关闭全局快捷键" : `启用全局快捷键（${lastEnabled.current || DEFAULT_SHORTCUT}）`, { side: "top" })}
          >
            <div className="sw-thumb" />
          </button>
        </div>
      </div>

      {editing && (
        <div className="dw-shortcut-editor" id={editorId}>
          <div className="dw-shortcut-editor-head">
            <div className="dw-shortcut-mode-seg" role="group" aria-label="快捷键输入方式">
              <button
                type="button"
                className={`dw-shortcut-mode-btn${mode === "record" ? " is-active" : ""}`}
                aria-pressed={mode === "record"}
                disabled={saving}
                onClick={() => switchMode("record")}
              >
                按键录入
              </button>
              <button
                type="button"
                className={`dw-shortcut-mode-btn${mode === "pick" ? " is-active" : ""}`}
                aria-pressed={mode === "pick"}
                disabled={saving}
                onClick={() => switchMode("pick")}
                {...tip("不触发系统或其他应用的全局快捷键，直接点选并检测占用状态", { side: "top" })}
              >
                点选组合
              </button>
            </div>

            <div id={statusId} className="dw-shortcut-status-slot">
              <span
                className={`dw-shortcut-feedback${feedbackTone ? ` is-${feedbackTone}` : ""}${!feedbackText ? " is-empty" : ""}`}
                role="status"
              >
                {feedbackTone && (
                  <span className="dw-shortcut-feedback-icon" aria-hidden="true">
                    <StatusIcon tone={feedbackTone} />
                  </span>
                )}
                <span className="dw-shortcut-feedback-text">{feedbackText}</span>
              </span>
              {showInterceptHint && !saving && (
                <button
                  type="button"
                  className="dw-btn-ghost dw-shortcut-switch-btn"
                  onClick={() => switchMode("pick", interceptedMods ?? undefined)}
                >
                  改用点选组合
                </button>
              )}
            </div>

            <span className="dw-shortcut-esc-hint" aria-hidden="true">
              <kbd className="dw-kbd">Esc</kbd>
              <span>取消</span>
            </span>
          </div>

          <div className="dw-shortcut-editor-bar">
            {mode === "record" ? (
              <div className={`dw-shortcut-capture${captureStateClass}`}>
                <div className="dw-shortcut-capture-visual" aria-hidden="true">
                  {draftKeys.length > 0 ? (
                    <>
                      <ShortcutKeycaps keys={draftKeys} />
                      {feedbackTone && !showInterceptHint && (
                        <span className={`dw-shortcut-capture-badge is-${feedbackTone}`}>
                          <StatusIcon tone={feedbackTone} />
                        </span>
                      )}
                    </>
                  ) : heldMods.length > 0 ? (
                    <span className="dw-shortcut-holding-row">
                      <ShortcutKeycaps keys={heldMods} holding />
                      <span className="dw-shortcut-plus">+</span>
                      <span className="dw-shortcut-await">等待主键…</span>
                    </span>
                  ) : (
                    <span className="dw-shortcut-prompt">
                      <span className="dw-shortcut-rec-dot" />
                      <span>直接按下组合键，如 {DEFAULT_SHORTCUT}</span>
                    </span>
                  )}
                </div>
                <input
                  ref={recorder}
                  type="text"
                  data-shortcut-recorder="true"
                  className="dw-shortcut-capture-input"
                  aria-label="录入快捷键"
                  aria-describedby={statusId}
                  readOnly
                  value={draft}
                  aria-invalid={isInvalid}
                  onKeyDown={record}
                  onKeyUp={handleRecorderKeyUp}
                  onBlur={() => updateHeldMods([])}
                />
              </div>
            ) : (
              <div className="dw-shortcut-picker">
                <div className="dw-shortcut-mod-group" role="group" aria-label="选择修饰键">
                  {MODIFIER_ORDER.map((mod) => {
                    const active = pickedMods.includes(mod);
                    return (
                      <button
                        key={mod}
                        type="button"
                        className={`dw-shortcut-mod-btn${active ? " is-active" : ""}`}
                        aria-pressed={active}
                        disabled={saving}
                        onClick={() => togglePickedMod(mod)}
                      >
                        {mod}
                      </button>
                    );
                  })}
                </div>
                <span className="dw-shortcut-plus" aria-hidden="true">+</span>
                <FluentSelect<string>
                  ariaLabel="选择主键"
                  placeholder="选择主键"
                  style={{ width: 136, height: 36 }}
                  value={pickedKey}
                  disabled={saving}
                  onChange={(nextKey) => applyPicker(pickedMods, nextKey)}
                  options={MAIN_KEY_OPTIONS}
                />
              </div>
            )}

            <div className="dw-shortcut-editor-actions">
              <button
                type="button"
                className="dw-btn-primary"
                disabled={saving || check !== "available" || draft === shortcut}
                onClick={() => void save(draft, true)}
              >
                {saving ? "保存中…" : "保存"}
              </button>
              <button
                type="button"
                className="dw-btn-ghost"
                disabled={saving}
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
