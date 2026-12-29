import { useEffect, useRef, useState } from "react";
import {
  cancelWorkspaceRestore,
  exportWorkspaceBackup,
  isDesktopRuntime,
  previewWorkspaceBackup,
  restoreWorkspaceBackup,
  revealExportedFile,
  type WorkspaceBackupPreview,
} from "../tauri";

const backupTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});

export function DataBackupSettings({ restoreBlocked: editing, timerActive }: { restoreBlocked: boolean; timerActive: boolean }) {
  const restoreBlocked = editing || timerActive;
  const desktop = isDesktopRuntime();
  const mounted = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<WorkspaceBackupPreview | null>(null);
  const [busy, setBusy] = useState<"export" | "preview" | "restore" | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ text: string; path: string } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!preview) return;
    dialog.current?.showModal();
    return () => {
      void cancelWorkspaceRestore(preview.token).catch(() => {});
      if (mounted.current) restoreButton.current?.focus();
    };
  }, [preview]);

  async function chooseBackup() {
    setBusy("preview");
    setError("");
    try {
      const next = await previewWorkspaceBackup();
      if (!next) return;
      if (mounted.current) setPreview(next);
      else await cancelWorkspaceRestore(next.token);
    } catch (e) {
      setError(`无法打开备份：${String(e)}`);
    } finally {
      setBusy(null);
    }
  }

  async function exportBackup() {
    setBusy("export");
    setError("");
    try {
      const path = await exportWorkspaceBackup();
      if (path) setResult({ text: "备份已导出", path });
    } catch (e) {
      setError(`导出失败：${String(e)}`);
    } finally {
      setBusy(null);
    }
  }

  async function confirmRestore() {
    if (!preview || busy || restoreBlocked) return;
    // Disabling both buttons can leave focus outside the dialog while the IPC runs.
    dialog.current?.setAttribute("closedby", "none");
    setBusy("restore");
    setError("");
    try {
      const path = await restoreWorkspaceBackup(preview.token);
      setResult({ text: "已恢复数据。恢复前的本机数据已另存为备份", path });
    } catch (e) {
      setError(`恢复失败，当前数据未替换。${String(e)}。请重新选择备份。`);
    } finally {
      dialog.current?.close();
      setPreview(null);
      setBusy(null);
    }
  }

  return (
    <div className="dw-settings-card">
      <div id="dw-settings-heading-data" className="dw-settings-card-title">离线备份与恢复</div>
      <div className="dw-settings-row">
        <div>
          <div className="dw-settings-row-title">导出本机数据</div>
          <div className="dw-settings-row-sub">包含任务、子任务、排期、标签、笔记与分组、草稿、重复事项、完成历史和回收站；不含设备设置和访问令牌。备份文件未加密，请妥善保存。</div>
        </div>
        <button type="button" className="dw-btn-ghost" disabled={!desktop || busy !== null} onClick={() => void exportBackup()}>
          {busy === "export" ? "正在导出…" : "导出备份"}
        </button>
      </div>
      <div className="dw-settings-row">
        <div>
          <div className="dw-settings-row-title">从备份恢复</div>
          <div id="dw-data-restore-help" className="dw-settings-row-sub">
            {!desktop ? "请在桌面应用中使用备份与恢复。" : timerActive ? "请先结束当前计时，再恢复备份。" : restoreBlocked
              ? "请先完成或关闭未保存的编辑，再恢复备份。"
              : "先查看备份摘要，确认后替换本机数据。恢复前的原数据会自动保存在今序数据目录的 backups 文件夹。"}
          </div>
        </div>
        <button ref={restoreButton} type="button" className="dw-btn-ghost" aria-describedby="dw-data-restore-help"
          disabled={!desktop || busy !== null || restoreBlocked} onClick={() => void chooseBackup()}>
          {busy === "preview" ? "正在读取…" : "选择备份文件"}
        </button>
      </div>
      {error && (
        <div className="dw-settings-row" role="alert" style={{ color: "var(--w-rose-text)", overflowWrap: "anywhere" }}>{error}</div>
      )}
      {result && (
        <div className="dw-settings-row">
          <div role="status" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
            <div className="dw-settings-row-title">{result.text}</div>
            <div className="dw-settings-row-sub" title={result.path}>{result.path.split(/[/\\]/).pop()}</div>
          </div>
          <button type="button" className="dw-btn-ghost" onClick={() => {
            void revealExportedFile(result.path).catch((e) => setError(`无法打开文件位置：${String(e)}`));
          }}>打开文件位置</button>
        </div>
      )}
      {preview && (
        <dialog ref={dialog} className="dw-modal" aria-labelledby="dw-restore-backup-title" aria-describedby="dw-restore-backup-warning"
          aria-busy={busy === "restore"}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            if (busy === "restore") e.preventDefault();
          }}
          onCancel={(e) => { if (busy === "restore") e.preventDefault(); }}
          onClose={() => {
            if (busy === "restore") dialog.current?.showModal();
            else setPreview(null);
          }}>
          <div className="dw-modal-header">
            <span id="dw-restore-backup-title" className="dw-modal-title">从备份恢复？</span>
          </div>
          <div className="dw-modal-form">
            <p style={{ margin: 0, overflowWrap: "anywhere" }}>
              <strong>{preview.fileName}</strong><br />
              {backupTime.format(new Date(preview.exportedAt))}（北京时间）<br />
              任务 {preview.tasks} 项 · 笔记 {preview.notes ?? 0} 条（{preview.noteGroups ?? 0} 个分组） · 回收站 {preview.trash} 项 · 草稿 {preview.drafts} 份 · 重复规则 {preview.recurringRules} 条
            </p>
            <p id="dw-restore-backup-warning" style={{ margin: 0 }}>
              此操作会<strong>替换</strong>本机任务、标签、笔记与分组、草稿、重复规则、历史和回收站，不会合并。今序会先备份这些数据，再进行替换；设备设置保持不变。
            </p>
            {timerActive && <p role="alert">请先结束当前计时，再恢复备份。</p>}
            <div className="dw-modal-footer">
              <button type="button" className="dw-btn-ghost" disabled={busy === "restore"} onClick={() => dialog.current?.close()}>取消</button>
              <button type="button" className="dw-btn-danger-outline" disabled={busy === "restore" || restoreBlocked}
                onClick={() => void confirmRestore()}>
                {busy === "restore" ? "正在恢复…" : "备份本机并替换"}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
