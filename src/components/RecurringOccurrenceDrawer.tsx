import { useCallback, useEffect, useRef, useState } from "react";
import { isDesktopRuntime, pomodoroStart } from "../tauri";
import { resolveTaskDotCss } from "../types/dayweave";
import type { RecurringOccurrence, RecurringRule, Tag } from "../types/dayweave";
import { copyTextToClipboard } from "../utils/clipboard";
import { fmtDuration, fmtMinutes, formatDateShortCn } from "../utils/dateUtils";
import { formatPrimaryShortcut } from "../utils/platform";
import { describeFrequency } from "../utils/recurring";
import { subtaskCompletionLabel } from "../utils/subtaskSchedule";
import { getTagFullPath } from "../utils/tags";
import { useSaveAttempt } from "../utils/useSaveAttempt";
import { CopyIcon } from "./CopyIcon";
import type { FocusTarget } from "./FloatingPomodoro";
import { TaskFocusHistory } from "./FocusHistory";
import { MarkdownNoteField } from "./MarkdownNoteEditor";
import { tip } from "./TooltipHost";

export interface SaveOccurrenceNotePayload {
  overrideNote: string | null;
  syncToRule: boolean;
}

interface RecurringOccurrenceDrawerProps {
  occ: RecurringOccurrence | null;
  rule: RecurringRule | null;
  archivedRule: RecurringRule | null;
  tags: Tag[];
  pendingLeave?: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
  onCancelLeave?: () => void;
  onDiscardAndLeave?: () => void;
  onSaveAndLeave?: (occ: RecurringOccurrence, payload: SaveOccurrenceNotePayload) => Promise<boolean>;
  onSaveNote: (occ: RecurringOccurrence, payload: SaveOccurrenceNotePayload) => Promise<boolean>;
  onToggleDone: (occ: RecurringOccurrence) => void;
  onToggleSubtaskDone: (occ: RecurringOccurrence, subtaskId: string) => void;
  onPostpone: (occ: RecurringOccurrence) => void;
  onSkip: (occ: RecurringOccurrence) => void;
  onInspectRule: (ruleId: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onStartFocus?: (target: FocusTarget) => void | Promise<void>;
}

const CloseIcon = ({ size = 15 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
  </svg>
);

const RecurringIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" />
  </svg>
);

export function RecurringOccurrenceDrawer({
  occ,
  rule,
  archivedRule,
  tags,
  pendingLeave = false,
  onDirtyChange,
  onClose,
  onCancelLeave,
  onDiscardAndLeave,
  onSaveAndLeave,
  onSaveNote,
  onToggleDone,
  onToggleSubtaskDone,
  onPostpone,
  onSkip,
  onInspectRule,
  onNotify,
  onStartFocus,
}: RecurringOccurrenceDrawerProps) {
  const [noteDraft, setNoteDraft] = useState(occ?.note ?? "");
  const [resetToRuleDefault, setResetToRuleDefault] = useState(false);
  const [syncToRule, setSyncToRule] = useState(false);
  const [editorResetSeq, setEditorResetSeq] = useState(0);
  const [noteCopied, setNoteCopied] = useState(false);
  const noteCopyTimerRef = useRef<number | null>(null);
  const leaveDialogRef = useRef<HTMLDialogElement>(null);
  const prevOccIdRef = useRef<string | null>(null);
  const prevSavedNoteRef = useRef<string>(occ?.note ?? "");
  const { pending, saving, save } = useSaveAttempt();

  const isDirty = Boolean(
    occ && (noteDraft !== occ.note || (resetToRuleDefault && Boolean(occ.noteOverridden))),
  );

  // Reset editor state when switching occurrences or closing
  useEffect(() => {
    const nextId = occ?.id ?? null;
    if (prevOccIdRef.current !== nextId) {
      prevOccIdRef.current = nextId;
      prevSavedNoteRef.current = occ?.note ?? "";
      setNoteDraft(occ?.note ?? "");
      setResetToRuleDefault(false);
      setSyncToRule(false);
      setNoteCopied(false);
      setEditorResetSeq((n) => n + 1);
      if (noteCopyTimerRef.current) {
        window.clearTimeout(noteCopyTimerRef.current);
        noteCopyTimerRef.current = null;
      }
      return;
    }
    if (occ && occ.note !== prevSavedNoteRef.current) {
      const wasClean = noteDraft === prevSavedNoteRef.current && !resetToRuleDefault;
      prevSavedNoteRef.current = occ.note;
      if (wasClean) {
        setNoteDraft(occ.note);
        setResetToRuleDefault(false);
        setSyncToRule(false);
        setEditorResetSeq((n) => n + 1);
      }
    }
  }, [occ, noteDraft, resetToRuleDefault]);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange(false);
      if (noteCopyTimerRef.current) window.clearTimeout(noteCopyTimerRef.current);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    if (!pendingLeave) return;
    const dlg = leaveDialogRef.current;
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
  }, [pendingLeave]);

  const buildPayload = useCallback((): SaveOccurrenceNotePayload => {
    if (resetToRuleDefault && rule) {
      return { overrideNote: null, syncToRule: false };
    }
    const normalized = noteDraft.trim().length === 0 ? "" : noteDraft;
    return {
      overrideNote: normalized,
      syncToRule: Boolean(syncToRule && rule && rule.active && normalized !== rule.note),
    };
  }, [noteDraft, resetToRuleDefault, rule, syncToRule]);

  const handleSave = useCallback(async () => {
    if (!occ || pending.current || !isDirty) return;
    const payload = buildPayload();
    const ok = await save(() => onSaveNote(occ, payload));
    if (ok) {
      const nextDisplay = payload.overrideNote === null ? (rule?.note ?? "") : payload.overrideNote;
      prevSavedNoteRef.current = nextDisplay;
      setNoteDraft(nextDisplay);
      setResetToRuleDefault(false);
      setSyncToRule(false);
    }
  }, [occ, pending, isDirty, buildPayload, save, onSaveNote, rule?.note]);

  useEffect(() => {
    if (!occ) return;
    function onKeyDown(e: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (isDirty && !pending.current) void handleSave();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [occ, isDirty, pending, handleSave]);

  const handleCopyNote = useCallback(async () => {
    const text = noteDraft.trim();
    if (!text) return;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setNoteCopied(true);
      if (noteCopyTimerRef.current) window.clearTimeout(noteCopyTimerRef.current);
      noteCopyTimerRef.current = window.setTimeout(() => {
        setNoteCopied(false);
        noteCopyTimerRef.current = null;
      }, 1800);
      onNotify("已复制备注");
    } else {
      onNotify("复制失败，请稍后重试", true);
    }
  }, [noteDraft, onNotify]);

  if (!occ) return null;

  const tag = tags.find((t) => t.id === occ.tagId) ?? null;
  const tagDot = resolveTaskDotCss(tag);
  const tagLabel = tag ? getTagFullPath(tags, tag) : "无标签";
  const occSubs = occ.subtasks ?? [];
  const subDoneCount = occSubs.filter((s) => s.done).length;
  const scheduleSummary =
    occ.mode === "timeline" && occ.startMin !== null
      ? `${fmtMinutes(occ.startMin)}–${fmtMinutes(occ.startMin + occ.duration)} · ${fmtDuration(occ.duration)}`
      : "全天";
  const dateLabel = formatDateShortCn(occ.occurrenceDate);
  const linkedRule = rule ?? archivedRule;
  const isArchivedRule = !rule && Boolean(archivedRule);
  const isPausedRule = Boolean(rule && !rule.active);
  const canRestoreRuleDefault = Boolean(
    rule && (occ.noteOverridden || noteDraft !== rule.note) && !resetToRuleDefault,
  );
  const isEffectiveCustom =
    !resetToRuleDefault && (Boolean(occ.noteOverridden) || (rule ? noteDraft !== rule.note : noteDraft !== occ.note));
  const canSyncToRule = Boolean(
    isDirty && !resetToRuleDefault && rule && rule.active && noteDraft !== rule.note,
  );

  function handleRestoreRuleDefault() {
    if (!rule || saving) return;
    setNoteDraft(rule.note);
    setResetToRuleDefault(true);
    setSyncToRule(false);
    setEditorResetSeq((n) => n + 1);
  }

  return (
    <>
      <div className="dw-drawer-scrim" onClick={() => !saving && onClose()} aria-hidden="true" />
      <aside className="dw-drawer-right" aria-label="重复事项详情抽屉">
        <div className="dw-drawer-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span className="dw-insp-badge dw-occ-drawer-badge">
              <RecurringIcon />
              <span>重复 · {dateLabel}</span>
            </span>
            {isDirty && <span className="dw-insp-dirty-badge">未保存</span>}
            {isDesktopRuntime() && !occ.done && (
              <button
                type="button"
                className="dw-pomo-entry"
                disabled={saving}
                onClick={() => {
                  const target: FocusTarget = {
                    taskId: occ.id,
                    title: occ.title,
                    meta: occ.mode === "timeline" && occ.startMin !== null
                      ? `${fmtMinutes(occ.startMin)}–${fmtMinutes(occ.startMin + occ.duration)}`
                      : "全天",
                  };
                  if (onStartFocus) {
                    void onStartFocus(target);
                  } else {
                    void pomodoroStart({ ...target, phase: "focus", openFloating: true })
                      .catch((err) => onNotify(`开启专注失败：${String(err)}`, true));
                  }
                }}
              >
                番茄专注
              </button>
            )}
          </div>
          <button
            type="button"
            className="dw-drawer-close"
            disabled={saving}
            onClick={onClose}
            aria-label="关闭详情"
            {...tip(isDirty ? "放弃未保存修改并关闭" : "关闭详情", { shortcut: "Esc", side: "left" })}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="dw-drawer-body win-scroll">
          {/* Title & Done */}
          <div className="dw-insp-title-row dw-occ-title-row">
            <input
              type="checkbox"
              className="dw-checkbox"
              style={{ marginTop: 3 }}
              disabled={saving}
              checked={occ.done}
              aria-label={occ.done ? `取消完成：${occ.title}` : `完成：${occ.title}`}
              onChange={() => onToggleDone(occ)}
            />
            <div className="dw-occ-title-main">
              <h3 className={`dw-occ-drawer-title${occ.done ? " is-done" : ""}`}>{occ.title}</h3>
              <div className="dw-occ-title-pills">
                <span className="dw-occ-meta-pill">
                  <span className="dw-section-dot" style={{ background: tagDot }} aria-hidden="true" />
                  <span>{tagLabel}</span>
                </span>
                {occ.priority === "P1" && <span className="dw-prio-badge is-p1">P1</span>}
                {occ.priority === "P2" && <span className="dw-prio-badge is-p2">P2</span>}
                {isPausedRule && <span className="dw-badge-subtle">规则已暂停</span>}
                {isArchivedRule && <span className="dw-badge-subtle">规则已归档</span>}
              </div>
            </div>
          </div>

          <TaskFocusHistory key={occ.id} taskId={occ.id} />

          {/* Schedule & Rule Info Card */}
          <div className="dw-insp-box dw-occ-meta-card">
            <div className="dw-occ-meta-grid">
              <div className="dw-occ-meta-row">
                <span className="dw-occ-meta-label">本次安排</span>
                <span className="dw-occ-meta-val font-mono tabular-nums">
                  {dateLabel} · {scheduleSummary}
                </span>
              </div>
              {linkedRule && (
                <div className="dw-occ-meta-row">
                  <span className="dw-occ-meta-label">重复周期</span>
                  <span className="dw-occ-meta-val">{describeFrequency(linkedRule)}</span>
                </div>
              )}
            </div>
            <div className="dw-occ-meta-foot">
              <span className="dw-occ-meta-foot-hint">
                {isArchivedRule ? "原规则已归档，当前为历史记录" : "标题、标签与周期由重复规则管理"}
              </span>
              {linkedRule && (
                <button
                  type="button"
                  className="dw-occ-rule-link-btn"
                  disabled={saving}
                  onClick={() => onInspectRule(occ.ruleId)}
                >
                  {isArchivedRule ? "查看已归档规则" : "编辑重复规则"}
                  <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          </div>

          {/* Subtasks Checklist */}
          {occSubs.length > 0 && (
            <div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 6,
                }}
              >
                <span className="dw-field-label" style={{ marginBottom: 0 }}>
                  本次子任务
                </span>
                <span style={{ fontSize: 12, color: "var(--w-text-3)" }} className="tabular-nums">
                  {subDoneCount}/{occSubs.length}
                </span>
              </div>
              <div className="dw-subtask-list">
                {occSubs.map((s, idx) => {
                  const completion = s.done ? subtaskCompletionLabel(s, occ.occurrenceDate) : null;
                  return (
                    <div key={s.id} className="dw-subtask-item">
                      <label className="dw-subtask-label">
                        <input
                          type="checkbox"
                          className="dw-checkbox"
                          disabled={saving}
                          checked={s.done}
                          aria-label={s.text}
                          onChange={() => onToggleSubtaskDone(occ, s.id)}
                        />
                        <span className="dw-sub-pop-num tabular-nums">{idx + 1}.</span>
                        <span className={`dw-subtask-text${s.done ? " is-done" : ""}`}>{s.text}</span>
                      </label>
                      {completion && <span className="dw-timeline-child-stamp">{completion}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* B1 Note Section: Inherit Rule Note + Single-Occurrence Override */}
          <div>
            <div className="dw-field-label-row">
              <div className="dw-occ-note-label-left">
                <label className="dw-field-label" htmlFor="dw-occ-inspector-note" style={{ marginBottom: 0 }}>
                  备注
                </label>
                {isEffectiveCustom ? (
                  <span className="dw-occ-note-state-badge is-custom">仅本次自定义</span>
                ) : rule && rule.note.trim().length > 0 ? (
                  <span className="dw-occ-note-state-badge">跟随规则</span>
                ) : null}
              </div>
              <div className="dw-occ-note-actions">
                {canRestoreRuleDefault && (
                  <button
                    type="button"
                    className="dw-occ-note-reset-btn"
                    disabled={saving}
                    onClick={handleRestoreRuleDefault}
                    {...tip("填入规则默认备注，保存后恢复跟随规则", { side: "left" })}
                  >
                    恢复规则默认
                  </button>
                )}
                {noteDraft.trim().length > 0 && (
                  <button
                    type="button"
                    className={`dw-drawer-note-copy-btn${noteCopied ? " is-copied" : ""}`}
                    aria-label={noteCopied ? "已复制备注" : "复制备注"}
                    onClick={() => void handleCopyNote()}
                    {...tip(noteCopied ? "已复制备注" : "复制备注", { side: "left" })}
                  >
                    <CopyIcon copied={noteCopied} size={13} />
                  </button>
                )}
              </div>
            </div>
            <MarkdownNoteField
              id="dw-occ-inspector-note"
              value={noteDraft}
              onChange={(next) => {
                setNoteDraft(next);
                setResetToRuleDefault(false);
              }}
              readOnly={saving}
              defaultMode="wysiwyg"
              resetKey={`${occ.id}:${editorResetSeq}`}
              fixedHeight={200}
              placeholder="为本次重复安排添加备注、清单或链接，支持 Markdown 与 / 插入格式…"
              expandTitle={`重复事项备注 · ${occ.title}`}
              expandSubtitle={`${dateLabel} · ${scheduleSummary}${occ.done ? " · 已完成（允许补充复盘备注）" : ""}`}
              onNotify={onNotify}
            />
            {resetToRuleDefault && occ.noteOverridden && rule && (
              <div className="dw-occ-note-sync-hint" role="status">
                保存后将清除本次自定义覆盖，重新跟随重复规则默认备注
              </div>
            )}
            {canSyncToRule && (
              <label className="dw-occ-sync-rule-check">
                <input
                  type="checkbox"
                  className="dw-checkbox"
                  disabled={saving}
                  checked={syncToRule}
                  onChange={(e) => setSyncToRule(e.target.checked)}
                />
                <span>同时更新重复规则的默认备注</span>
              </label>
            )}
          </div>
        </div>

        <div className="dw-drawer-footer">
          <div className="dw-drawer-footer-left">
            {!occ.done && rule?.active && (
              <button
                type="button"
                className={`dw-btn-text-muted${isDirty ? " is-blocked" : ""}`}
                disabled={saving}
                aria-disabled={isDirty}
                onClick={() => {
                  if (isDirty) {
                    onNotify("请先保存或放弃当前备注修改后再推迟", true);
                    return;
                  }
                  onPostpone(occ);
                }}
                {...tip(isDirty ? "请先保存或放弃当前备注修改" : "将本次重复安排推迟一天", { side: "top" })}
              >
                推迟一天
              </button>
            )}
            <button
              type="button"
              className="dw-btn-text-danger"
              disabled={saving}
              onClick={() => {
                if (isDirty) {
                  onNotify("请先保存或放弃当前备注修改后再移除", true);
                  return;
                }
                onSkip(occ);
              }}
              {...tip(isDirty ? "请先保存或放弃当前备注修改" : "仅移除当日这一次重复安排", { side: "top" })}
            >
              移除本次
            </button>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              className="dw-btn-ghost"
              disabled={saving}
              onClick={onClose}
              {...tip(isDirty ? "放弃修改并还原" : "关闭详情", { shortcut: "Esc", side: "top" })}
            >
              {isDirty ? "取消" : "关闭"}
            </button>
            <button
              type="button"
              className="dw-btn-primary"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
              {...tip(isDirty ? "保存备注并生效" : "当前暂无改动", {
                shortcut: isDirty ? formatPrimaryShortcut("S") : undefined,
                side: "top",
              })}
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      </aside>

      {pendingLeave && (
        <dialog
          ref={leaveDialogRef}
          className="dw-modal"
          aria-labelledby="dw-occ-leave-dirty-title"
          aria-describedby="dw-occ-leave-dirty-desc"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation();
          }}
          onCancel={(e) => {
            if (pending.current) e.preventDefault();
          }}
          onClose={() => {
            if (pending.current) return;
            onCancelLeave?.();
          }}
        >
          <div className="dw-modal-header">
            <span className="dw-modal-title" id="dw-occ-leave-dirty-title">
              放弃未保存备注？
            </span>
          </div>
          <div className="dw-modal-form">
            <p id="dw-occ-leave-dirty-desc" style={{ margin: 0, overflowWrap: "anywhere" }}>
              重复事项「{occ.title}」（{dateLabel}）的备注还有尚未保存的改动，离开后将丢失这些修改。
            </p>
            <div className="dw-modal-footer">
              <button
                type="button"
                className="dw-btn-ghost"
                autoFocus
                disabled={saving}
                onClick={() => {
                  leaveDialogRef.current?.close();
                  onCancelLeave?.();
                }}
              >
                继续编辑
              </button>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="dw-btn-danger-outline"
                  disabled={saving}
                  onClick={() => {
                    leaveDialogRef.current?.close();
                    onDiscardAndLeave?.();
                  }}
                >
                  放弃修改
                </button>
                <button
                  type="button"
                  className="dw-btn-primary"
                  disabled={saving}
                  onClick={async () => {
                    if (pending.current) return;
                    const payload = buildPayload();
                    const ok = await save(() => (onSaveAndLeave ?? onSaveNote)(occ, payload));
                    if (ok) {
                      leaveDialogRef.current?.close();
                    }
                  }}
                >
                  {saving ? "保存中…" : "保存并离开"}
                </button>
              </div>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
