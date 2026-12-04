import { useLayoutEffect, useRef, useState } from "react";
import { UPDATE_SOURCE_LABEL } from "../app-update";
import type { useAppUpdate } from "../app-update";
import type { AppSettings, AppUpdateSource } from "../types/dayweave";
import { FluentSelect } from "./FluentSelect";

const UPDATE_MODES = [
  { value: "automatic", label: "自动更新" },
  { value: "manual", label: "手动更新" },
];

type UpdateTone = "idle" | "busy" | "current" | "available" | "ready" | "warning" | "error" | "disabled";

function formatVersion(version: string) {
  return version.startsWith("v") ? version : `v${version}`;
}

function UpdateStatusIcon({ tone }: { tone: UpdateTone }) {
  if (tone === "busy") {
    return (
      <svg className="dw-update-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-3.1-6.8" />
      </svg>
    );
  }
  if (tone === "current") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M8.5 12.2l2.3 2.3 4.8-4.8" />
      </svg>
    );
  }
  if (tone === "available") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 4v11" />
        <path d="M7.5 10.5L12 15l4.5-4.5" />
        <path d="M5 19h14" />
      </svg>
    );
  }
  if (tone === "ready") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6l7-3z" />
        <path d="M9 12.2l2 2 4.2-4.2" />
      </svg>
    );
  }
  if (tone === "warning") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10.3 4.3L2.8 17.5a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z" />
        <path d="M12 9.5v4" />
        <circle cx="12" cy="16.8" r="0.8" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (tone === "error") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v4.5" />
        <circle cx="12" cy="16" r="0.85" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4v4.5h-4.5" />
    </svg>
  );
}

interface Props {
  update: ReturnType<typeof useAppUpdate>;
  autoCheck: boolean;
  disabled: boolean;
  hasUnsavedWork: boolean;
  onUpdateSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

export function AppUpdateSettings({ update, autoCheck, disabled, hasUnsavedWork, onUpdateSetting }: Props) {
  const { source, info, infoFailed, available, busy, value } = update;
  const confirmation = useRef<HTMLDialogElement>(null);
  const [confirming, setConfirming] = useState(false);

  useLayoutEffect(() => {
    const dialog = confirmation.current;
    if (confirming && dialog && !dialog.open) dialog.showModal();
  }, [confirming]);

  const locked = disabled || busy;
  const options = (Object.keys(UPDATE_SOURCE_LABEL) as AppUpdateSource[]).map((item) => ({
    value: item,
    label: `${UPDATE_SOURCE_LABEL[item]}${info && !info.sources.includes(item) ? "（未启用）" : ""}`,
  }));

  const tone: UpdateTone = infoFailed
    ? "error"
    : !info
      ? "busy"
      : !info.sources.length
        ? "disabled"
        : !available
          ? "warning"
          : value?.phase === "checking" || value?.phase === "downloading" || value?.phase === "installing"
            ? "busy"
            : value?.phase === "current"
              ? "current"
              : value?.phase === "available"
                ? "available"
                : value?.phase === "ready"
                  ? value.error
                    ? "error"
                    : hasUnsavedWork
                      ? "warning"
                      : "ready"
                  : value?.phase === "failed"
                    ? "error"
                    : "idle";

  const headline = infoFailed
    ? "无法读取更新配置"
    : !info
      ? "正在准备更新服务"
      : !info.sources.length
        ? "未启用应用内更新"
        : !available
          ? "更新源尚未配置"
          : value?.phase === "checking"
            ? "正在连接更新源"
            : value?.phase === "current"
              ? "当前已是最新版本"
              : value?.phase === "available"
                ? "有新版本可下载"
                : value?.phase === "downloading"
                  ? "正在获取更新包"
                  : value?.phase === "installing"
                    ? "即将退出并安装"
                    : value?.phase === "ready"
                      ? value.error
                        ? "安装启动失败"
                        : hasUnsavedWork
                          ? "更新已就绪，等待保存"
                          : "新版本已准备就绪"
                      : value?.phase === "failed"
                        ? "更新操作未完成"
                        : "应用更新";

  const status = infoFailed
    ? "无法读取更新配置，请重启后重试"
    : !info
      ? "正在读取更新配置…"
      : !info.sources.length
        ? "此安装包未启用应用内更新"
        : !available
          ? `${UPDATE_SOURCE_LABEL[source]} 更新源尚未配置，请切换来源后重试`
          : value?.phase === "checking"
            ? "正在检查更新…"
            : value?.phase === "current"
              ? "已是此来源的最新版本"
              : value?.phase === "available"
                ? `发现新版本 ${value.version}`
                : value?.phase === "downloading"
                  ? `正在下载并校验 ${value.version}…`
                  : value?.phase === "installing"
                    ? "正在启动安装程序…"
                    : value?.phase === "ready"
                      ? (value.error ?? (hasUnsavedWork ? "请先保存或关闭当前编辑，再安装更新" : "安装包已通过签名校验，确认后将退出并安装"))
                      : value?.phase === "failed"
                        ? value.error
                        : "尚未检查更新";

  const currentVersion = info?.version ?? null;
  const targetVersion = value && "version" in value ? value.version : null;

  return (
    <section className="dw-app-update" aria-label="应用更新">
      <div className={`dw-update-banner is-${tone}`}>
        <div className="dw-update-banner-main">
          <div className="dw-update-icon">
            <UpdateStatusIcon tone={tone} />
          </div>
          <div className="dw-update-copy">
            <div className="dw-update-headline-row">
              <span className="dw-update-headline">{headline}</span>
              {targetVersion && (
                <span className="dw-update-ver-pill font-mono tabular-nums">
                  {currentVersion ? (
                    <>
                      <span className="dw-update-ver-from">{formatVersion(currentVersion)}</span>
                      <span className="dw-update-ver-arrow" aria-hidden="true">→</span>
                      <span className="dw-update-ver-to">{formatVersion(targetVersion)}</span>
                    </>
                  ) : (
                    <span className="dw-update-ver-to">{formatVersion(targetVersion)}</span>
                  )}
                </span>
              )}
            </div>
            <div className="dw-update-status" role="status">{status}</div>
          </div>
        </div>

        <div className="dw-update-action">
          {value?.phase === "available" ? (
            <button type="button" className="dw-btn-primary" disabled={locked || !available} onClick={() => void update.download()}>
              下载更新
            </button>
          ) : value?.phase === "ready" ? (
            <button
              type="button"
              className="dw-btn-primary"
              disabled={locked || !available || hasUnsavedWork}
              onClick={() => {
                const dialog = confirmation.current;
                if (dialog && !dialog.open) dialog.showModal();
                setConfirming(true);
              }}
            >
              退出并安装
            </button>
          ) : value?.phase === "checking" ? (
            <button type="button" className="dw-btn-ghost" disabled>检查中…</button>
          ) : value?.phase === "downloading" ? (
            <button type="button" className="dw-btn-primary" disabled>下载中…</button>
          ) : value?.phase === "installing" ? (
            <button type="button" className="dw-btn-primary" disabled>安装中…</button>
          ) : (
            <button type="button" className="dw-btn-ghost" disabled={locked || !available} onClick={() => void update.check()}>
              检查更新
            </button>
          )}
        </div>

        {busy && <div className="dw-update-progress" aria-hidden="true" />}
      </div>

      <div className="dw-update-prefs">
        <div className="dw-update-pref">
          <div className="dw-update-pref-head">
            <span className="dw-settings-row-title">更新源</span>
            <FluentSelect
              value={source}
              options={options}
              ariaLabel="更新源"
              compact
              style={{ width: 148 }}
              disabled={locked || !info?.sources.length}
              onChange={(next) => onUpdateSetting("appUpdateSource", next)}
            />
          </div>
        </div>

        <div className="dw-update-pref">
          <div className="dw-update-pref-head">
            <span className="dw-settings-row-title">更新方式</span>
            <FluentSelect
              value={autoCheck ? "automatic" : "manual"}
              options={UPDATE_MODES}
              ariaLabel="更新方式"
              compact
              style={{ width: 118 }}
              disabled={locked || !info?.sources.length}
              onChange={(next) => onUpdateSetting("autoCheckAppUpdates", next === "automatic")}
            />
          </div>
        </div>
      </div>

      {confirming && (
        <dialog
          ref={confirmation}
          className="dw-modal dw-update-modal"
          aria-labelledby="dw-app-update-title"
          aria-describedby="dw-app-update-confirm"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation();
          }}
          onClose={() => {
            if (!confirmation.current?.open) setConfirming(false);
          }}
        >
          <div className="dw-update-modal-top">
            <div className="dw-update-modal-badge" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6l7-3z" />
                <path d="M9 12.2l2 2 4.2-4.2" />
              </svg>
            </div>
            <div className="dw-update-modal-heading">
              <h3 id="dw-app-update-title" className="dw-update-modal-title">安装应用更新</h3>
              <div className="dw-update-modal-meta">
                {targetVersion && (
                  <>
                    <span className="font-mono tabular-nums">
                      {currentVersion ? (
                        <>
                          {formatVersion(currentVersion)}
                          <span className="dw-update-modal-arrow" aria-hidden="true"> → </span>
                          <strong className="dw-update-modal-target">{formatVersion(targetVersion)}</strong>
                        </>
                      ) : (
                        <strong className="dw-update-modal-target">{formatVersion(targetVersion)}</strong>
                      )}
                    </span>
                    <span className="dw-update-modal-sep" aria-hidden="true">·</span>
                  </>
                )}
                <span className="dw-update-modal-verified">已通过签名校验</span>
              </div>
            </div>
          </div>

          <form method="dialog" className="dw-update-modal-form">
            <p id="dw-app-update-confirm" className="dw-update-modal-lead">
              今序主窗口及桌面浮窗将退出，随后自动运行安装程序。
            </p>
            <div className="dw-update-modal-notes">
              <div className="dw-update-modal-note">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <path d="M16 17l5-5-5-5" />
                  <path d="M21 12H9" />
                </svg>
                <span>如有未提交的快录或编辑内容，请先保存后再继续</span>
              </div>
              <div className="dw-update-modal-note is-safe">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <ellipse cx="12" cy="5" rx="8" ry="3" />
                  <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
                  <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
                </svg>
                <span>已保存的任务、日程与偏好设置均完整保留，不会被清除</span>
              </div>
            </div>
            <div className="dw-update-modal-footer">
              <button type="submit" className="dw-btn-ghost" autoFocus>稍后</button>
              <button
                type="button"
                className="dw-btn-primary"
                disabled={locked || hasUnsavedWork}
                onClick={() => {
                  confirmation.current?.close();
                  void update.install();
                }}
              >
                确认安装
              </button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}
