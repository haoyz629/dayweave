import { type ReactNode, useContext, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isDesktopRuntime } from "../tauri";
import { copyTextToClipboard } from "../utils/clipboard";
import { isMacOS } from "../utils/platform";
import {
  CloudContext,
  EyeIcon,
  SyncDialog,
  control,
  services,
  time,
  labels,
  type Provider,
  type Config,
} from "./CloudSync";

interface Preview {
  token: string;
  newSpace: boolean;
  same: number;
  different: number;
  local: number;
  remote: number;
  conflicts: number;
  recoveryKey?: string;
  deleted: number;
  cloudDeleted: number;
  emptyLocal: boolean;
  devices: { name: string; at: string }[];
  details: { type: string; title: string; state: string }[];
}

interface BaseFile {
  id: string;
  fileName: string;
}

const modes = {
  merge: {
    label: "智能合并",
    desc: "按原始编号去重并保留两边新增内容；仅对同时修改的冲突弹框引导确认。",
  },
  remote: {
    label: "以云端为准",
    desc: "适合刚安装好的新设备。用云端记录替换本机内容，本机独有修改将被移除。",
  },
  local: {
    label: "以本机为准",
    desc: "用当前电脑数据覆盖云端内容，其他已连接设备也会收到此次变更。",
  },
} as const;
type Mode = keyof typeof modes;

const PROVIDER_META: Record<
  Provider,
  { tag: string; rec?: boolean; desc: string; icon: ReactNode }
> = {
  webdav: {
    tag: "常用推荐",
    rec: true,
    desc: "坚果云、Nextcloud、群晖 NAS、Alist 等个人网盘",
    icon: (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
      </svg>
    ),
  },
  github: {
    tag: "开发者常用",
    desc: "个人专用私有仓库，自带完整提交历史记录",
    icon: (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
        <path d="M9 18c-4.51 2-5-2-7-2" />
      </svg>
    ),
  },
  gitee: {
    tag: "国内直连",
    desc: "码云个人专用私有仓库，国内网络访问更稳定",
    icon: (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M16 8h-5a3 3 0 0 0-3 3v5h5a3 3 0 0 0 3-3v-1h-4" />
      </svg>
    ),
  },
  s3: {
    tag: "进阶存储",
    desc: "阿里云 OSS、Cloudflare R2、MinIO 等兼容服务",
    icon: (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <ellipse cx="12" cy="5" rx="8" ry="3" />
        <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
        <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
      </svg>
    ),
  },
};

const blank: Config = {
  provider: "webdav",
  endpoint: "",
  prefix: "Dayweave",
  user: "",
  region: "us-east-1",
  bucket: "",
  virtualHost: false,
  repo: "",
  branch: "main",
  deviceName: isMacOS() ? "我的 Mac" : "我的 Windows 电脑",
};

function trimConfig(cfg: Config): Config {
  return {
    ...cfg,
    endpoint: cfg.endpoint.trim(),
    user: cfg.user.trim(),
    prefix: cfg.prefix.trim(),
    region: cfg.region.trim(),
    bucket: cfg.bucket.trim(),
    repo: cfg.repo.trim(),
    branch: cfg.branch.trim(),
    deviceName: cfg.deviceName.trim(),
  };
}

function sameLocation(a: Config, b: Config): boolean {
  return (
    a.provider === b.provider &&
    a.prefix === b.prefix &&
    a.repo === b.repo &&
    a.branch === b.branch &&
    a.bucket === b.bucket &&
    a.endpoint.replace(/\/+$/, "") === b.endpoint.replace(/\/+$/, "")
  );
}

function passwordStrength(pass: string): { level: 0 | 1 | 2 | 3; text: string } {
  const len = pass.trim().length;
  if (len === 0) return { level: 0, text: "至少 10 个字符" };
  if (len < 10) return { level: 1, text: `还差 ${10 - len} 个字符` };
  const kinds = [/[a-z]/.test(pass), /[A-Z]/.test(pass), /\d/.test(pass), /[^a-zA-Z0-9]/.test(pass)].filter(Boolean).length;
  if (len >= 14 && kinds >= 3) return { level: 3, text: "强度：高" };
  if (len >= 10 && kinds >= 2) return { level: 2, text: "强度：良好" };
  return { level: 2, text: "长度达标，建议混合数字或符号" };
}

function formatLocation(c: Config): string {
  if (c.repo) return `${c.repo}${c.branch ? ` (${c.branch})` : ""} / ${c.prefix}`;
  if (c.bucket) return `${c.bucket} / ${c.prefix}`;
  return `${c.endpoint.replace(/^https?:\/\//, "").replace(/\/+$/, "")} / ${c.prefix}`;
}

export function CloudSettings({ blocked }: { blocked: boolean }) {
  const { status: s, refresh, open } = useContext(CloudContext);
  const [provider, setProvider] = useState<Provider>();
  const [showRefreshModal, setShowRefreshModal] = useState(false);
  const [showExplainer, setShowExplainer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unlink, setUnlink] = useState(false);
  const [switching, setSwitching] = useState(false);
  const disabled = busy || s.busy || !isDesktopRuntime();

  async function act(action: string) {
    setBusy(true);
    setError("");
    try {
      await control(action);
      setUnlink(false);
      setSwitching(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  const config = s.config;
  const activeError = error || s.error;
  const badge = !config
    ? { cls: "is-neutral", label: "未配置" }
    : s.restored
      ? { cls: "is-amber", label: "待重新合并" }
      : s.busy || busy
        ? { cls: "is-accent", label: "同步中" }
        : activeError
          ? { cls: "is-rose", label: "连接异常" }
          : s.conflicts.length > 0
            ? { cls: "is-amber", label: `${s.conflicts.length} 项待确认` }
            : s.auto
              ? { cls: "is-success", label: "已开启" }
              : { cls: "is-neutral", label: "已暂停" };

  return (
    <div className="dw-settings-card dw-sync-card">
      <div className="dw-sync-card-head">
        <div className="dw-sync-card-head-left">
          <span className="dw-settings-card-title" id="dw-settings-heading-data">
            云同步
          </span>
          <span className={`dw-sync-badge ${badge.cls}`}>
            {(s.busy || busy) && <span className="dw-sync-spinner" aria-hidden="true" />}
            {badge.label}
          </span>
        </div>
        {!config ? (
          <button
            type="button"
            className="dw-sync-link"
            onClick={() => setShowExplainer((v) => !v)}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <path d="M12 16v-4" />
              <path d="M12 8h.01" />
            </svg>
            {showExplainer ? "收起原理说明" : "密码与网盘账号有什么区别？"}
          </button>
        ) : (
          <button
            type="button"
            className="dw-btn-ghost"
            disabled={disabled || s.restored || blocked}
            onClick={() => void act("run")}
          >
            {busy || s.busy ? "请稍候…" : "立即同步"}
          </button>
        )}
      </div>

      {!config && showExplainer && (
        <div className="dw-sync-explainer">
          <div className="dw-sync-explainer-item">
            <div className="dw-sync-explainer-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
              </svg>
            </div>
            <div>
              <div className="dw-sync-explainer-title">① 网盘/仓库凭据（进门权限）</div>
              <div className="dw-sync-explainer-desc">
                如 WebDAV 账号与应用密码、GitHub 令牌，只用来连上你自己的云存储目录，并非今序账号。
              </div>
            </div>
          </div>
          <div className="dw-sync-explainer-item">
            <div className="dw-sync-explainer-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            </div>
            <div>
              <div className="dw-sync-explainer-title">② 同步密码与恢复密钥（数据加密）</div>
              <div className="dw-sync-explainer-desc">
                上传前在本机端到端加密。平时用你自设的「同步密码」解锁，忘密码时用系统生成的「恢复密钥」找回。
              </div>
            </div>
          </div>
        </div>
      )}

      {config && (
        <>
          <div className="dw-sync-conn-row">
            <div className="dw-sync-conn-main">
              <div className="dw-sync-provider-icon">{PROVIDER_META[config.provider].icon}</div>
              <div className="dw-sync-conn-info">
                <div className="dw-sync-conn-title">
                  {services[config.provider]} · {config.deviceName}
                </div>
                <div className="dw-sync-conn-path">{formatLocation(config)}</div>
                <div className="dw-sync-conn-meta">
                  {s.restored
                    ? "本机已从备份恢复，自动同步已暂停"
                    : (s.lastOk ? "上次成功：" + time(s.lastOk) : "等待首次核对")}
                  {!s.restored && s.pending > 0 && (
                    <>
                      {" · "}
                      <span className="dw-sync-conn-pending">待传 {s.pending} 项</span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          {s.restored && (
            <div className="dw-sync-banner is-amber" role="status">
              <div className="dw-sync-banner-text">
                <strong>本机数据已从备份恢复</strong>
                <span>为避免意外覆盖云端，自动同步已暂停。请重新连接并核对本机与云端的差异。</span>
              </div>
              <div className="dw-sync-banner-actions">
                <button
                  type="button"
                  className="dw-btn-primary"
                  disabled={disabled || blocked}
                  onClick={() => setProvider(config.provider)}
                >
                  重新连接并核对
                </button>
              </div>
            </div>
          )}

          {activeError && (
            <div className="dw-sync-banner is-rose" role="alert">
              <div className="dw-sync-banner-text">
                <strong>同步遇到问题</strong>
                <span>{activeError}</span>
              </div>
              <div className="dw-sync-banner-actions">
                {!s.restored && (
                  <button
                    type="button"
                    className="dw-btn-primary"
                    disabled={disabled || blocked}
                    onClick={() => setShowRefreshModal(true)}
                  >
                    {s.pending > 0 ? `更新授权（保留待传 ${s.pending} 项）` : "更新授权"}
                  </button>
                )}
                {!s.restored && (
                  <button
                    type="button"
                    className="dw-btn-ghost"
                    disabled={disabled || blocked}
                    onClick={() => void act("run")}
                  >
                    重试
                  </button>
                )}
              </div>
            </div>
          )}

          {s.conflicts.length > 0 && (
            <div className="dw-sync-banner is-amber" role="status">
              <div className="dw-sync-banner-text">
                <strong>{s.conflicts.length} 项记录在多台设备上有不同修改</strong>
                <span>未冲突内容已自动合并；冲突项在确认前暂沿用共同版本，不会丢失任何修改。</span>
              </div>
              <div className="dw-sync-banner-actions">
                <button type="button" className="dw-btn-primary" onClick={() => open()}>
                  处理冲突
                </button>
              </div>
            </div>
          )}

          <div className="dw-settings-row" style={{ paddingTop: 12, borderTop: "1px solid var(--w-border)" }}>
            <div>
              <div className="dw-settings-row-title">自动同步</div>
              <div className="dw-settings-row-sub">
                本机修改后自动加密上传，启动和回到前台时拉取其他设备的修改。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={s.auto}
              aria-label="自动同步"
              className={`sw-track${s.auto ? " on" : ""}`}
              disabled={disabled || s.restored}
              onClick={() => void act(s.auto ? "pause" : "auto")}
            >
              <div className="sw-thumb" />
            </button>
          </div>

          <div className="dw-sync-actions-bar">
            <div className="dw-sync-actions">
              {!s.restored && (
                <button
                  type="button"
                  className="dw-btn-ghost"
                  disabled={disabled || blocked}
                  onClick={() => setShowRefreshModal(true)}
                >
                  更新授权与设备名
                </button>
              )}
              <button
                type="button"
                className="dw-btn-ghost"
                disabled={disabled || blocked}
                onClick={() => setSwitching((v) => !v)}
              >
                {switching ? "收起更换服务" : "更换存储服务"}
              </button>
            </div>
            <button
              type="button"
              className="dw-btn-danger-outline"
              disabled={disabled}
              onClick={() => setUnlink(true)}
            >
              断开连接
            </button>
          </div>
        </>
      )}

      {blocked && (
        <div className="dw-settings-row-sub">请先结束当前计时并保存未提交的编辑，再配置或手动同步。</div>
      )}

      {!config && activeError && (
        <div className="dw-sync-banner is-rose" role="alert">
          <div className="dw-sync-banner-text">
            <span>{activeError}</span>
          </div>
        </div>
      )}

      {(!config || switching) && (
        <>
          <div className="dw-sync-provider-intro" style={config ? { paddingTop: 4 } : undefined}>
            <div className="dw-settings-row-title">
              {config ? "选择要切换的新存储位置" : "选择一个个人存储位置开始配置"}
            </div>
            <div className="dw-settings-row-sub">
              任务、标签、便签、草稿、重复事项、回收站与专注历史将加密同步；设备设置和运行中的计时仅留在本机。
            </div>
            {config && !s.restored && s.pending > 0 && (
              <div className="dw-sync-banner is-amber" style={{ marginTop: 8 }}>
                <div className="dw-sync-banner-text">
                  <span>
                    当前有 {s.pending} 项未上传变更，切换新存储位置前需先同步或断开连接。如果只是令牌/密码过期，请点上方「更新授权与设备名」。
                  </span>
                </div>
              </div>
            )}
          </div>
          <div className="dw-sync-provider-grid">
            {(Object.keys(services) as Provider[]).map((k) => {
              const meta = PROVIDER_META[k];
              return (
                <button
                  key={k}
                  type="button"
                  className="dw-sync-provider-option"
                  disabled={disabled || blocked}
                  onClick={() => {
                    setError("");
                    setProvider(k);
                  }}
                >
                  <div className="dw-sync-provider-icon">{meta.icon}</div>
                  <div className="dw-sync-provider-meta">
                    <div className="dw-sync-provider-head">
                      <span className="dw-sync-provider-name">{services[k]}</span>
                      <span className={`dw-sync-provider-tag${meta.rec ? " is-rec" : ""}`}>{meta.tag}</span>
                    </div>
                    <div className="dw-sync-provider-desc">{meta.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}

      {unlink && (
        <SyncDialog title="断开云同步连接？" size="sm" busy={busy} close={() => setUnlink(false)}>
          <div className="dw-sync-body">
            <p>
              断开后会<strong>完整保留本机和云端已有数据</strong>，仅移除本机系统凭据、同步状态记录和待传队列。
            </p>
            {(s.pending > 0 || s.conflicts.length > 0 || s.restored) && (
              <div className="dw-sync-banner is-amber" role="alert">
                <div className="dw-sync-banner-text">
                  <strong>仍有未完成项</strong>
                  <span>当前存在未上传变更或待确认版本，建议先完成同步并导出离线备份。</span>
                </div>
              </div>
            )}
            {error && (
              <div className="dw-sync-banner is-rose" role="alert">
                <div className="dw-sync-banner-text">
                  <span>{error}</span>
                </div>
              </div>
            )}
          </div>
          <footer>
            <div />
            <div className="dw-sync-footer-actions">
              <button type="button" disabled={busy} className="dw-btn-ghost" onClick={() => setUnlink(false)}>
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                className="dw-btn-danger-outline"
                onClick={() => void act("disconnect")}
              >
                确认断开
              </button>
            </div>
          </footer>
        </SyncDialog>
      )}

      {showRefreshModal && config && !s.restored && (
        <RefreshAccessDialog
          config={config}
          pending={s.pending}
          blocked={blocked}
          close={() => {
            setShowRefreshModal(false);
            void refresh();
          }}
        />
      )}

      {provider && (
        <SetupWizard
          initial={
            config?.provider === provider
              ? config
              : { ...blank, provider, deviceName: config?.deviceName ?? blank.deviceName }
          }
          blocked={blocked}
          close={() => {
            setProvider(undefined);
            setSwitching(false);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

function RefreshAccessDialog({
  config,
  pending,
  blocked,
  close,
}: {
  config: Config;
  pending: number;
  blocked: boolean;
  close: () => void;
}) {
  const isGit = config.provider === "github" || config.provider === "gitee";
  const isS3 = config.provider === "s3";
  const [user, setUser] = useState(config.user);
  const [deviceName, setDeviceName] = useState(config.deviceName);
  const [secret, setSecret] = useState("");
  const [pass, setPass] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy || blocked) return;
    if ((!isGit && !user.trim()) || !secret.trim() || !pass.trim() || !deviceName.trim()) {
      setError("请填写完整的凭据、同步密码/密钥与本机名称");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const nextCfg: Config = trimConfig({ ...config, user, deviceName });
      await invoke("sync_refresh_access", { config: nextCfg, secret, pass, recovery });
      close();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SyncDialog
      title={`更新 ${services[config.provider]} 授权与设备名`}
      subtitle={`保持原存储位置不变${pending > 0 ? `，保留待传队列（${pending} 项）` : ""}`}
      busy={busy}
      close={close}
    >
      <form autoComplete="off" onSubmit={(e) => void save(e)}>
        <div className="dw-sync-body">
          <div className="dw-sync-banner is-accent">
            <div className="dw-sync-banner-text">
              <strong>为什么需要同时填写两项？</strong>
              <span>
                ① 新的{isGit ? "访问令牌" : isS3 ? "访问密钥" : "网盘应用密码"}用于恢复云端读写权限；②{" "}
                同步密码用于核验远端仍是你的原同步空间，防止误连错目录。
              </span>
            </div>
          </div>

          <fieldset disabled={busy}>
            {!isGit && (
              <div className="dw-sync-field">
                <label className="dw-sync-field-label" htmlFor="dw-ref-user">
                  {isS3 ? "Access Key ID" : "网盘账号（用户名）"}
                </label>
                <input
                  id="dw-ref-user"
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  placeholder={isS3 ? "Access Key ID" : "网盘登录账号"}
                />
              </div>
            )}

            <div className="dw-sync-field">
              <label className="dw-sync-field-label" htmlFor="dw-ref-secret">
                新的{isGit ? "个人访问令牌 (Token)" : isS3 ? "Secret Access Key" : "网盘应用密码"}
              </label>
              <div className="dw-sync-input-wrap">
                <input
                  id="dw-ref-secret"
                  type={showSecret ? "text" : "password"}
                  className="has-eye"
                  autoComplete="new-password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={`粘贴新的${isGit ? "访问令牌" : isS3 ? "Secret Access Key" : "应用密码"}`}
                />
                <button
                  type="button"
                  className="dw-sync-eye"
                  aria-label={showSecret ? "隐藏凭据" : "显示凭据"}
                  aria-pressed={showSecret}
                  onClick={() => setShowSecret((v) => !v)}
                >
                  <EyeIcon visible={showSecret} />
                </button>
              </div>
            </div>

            <div className="dw-sync-field">
              <div className="dw-sync-field-head">
                <label className="dw-sync-field-label" htmlFor="dw-ref-pass">
                  {recovery ? "恢复密钥" : "同步密码"}
                </label>
                <button
                  type="button"
                  className="dw-sync-link"
                  onClick={() => {
                    setRecovery((v) => !v);
                    setPass("");
                  }}
                >
                  {recovery ? "改用同步密码" : "改用恢复密钥"}
                </button>
              </div>
              <div className="dw-sync-input-wrap">
                <input
                  id="dw-ref-pass"
                  type={showPass ? "text" : "password"}
                  className="has-eye"
                  autoComplete="new-password"
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                  placeholder={recovery ? "粘贴首次创建时保存的恢复密钥" : "输入同步密码以核验原同步空间"}
                />
                <button
                  type="button"
                  className="dw-sync-eye"
                  aria-label={showPass ? "隐藏密码" : "显示密码"}
                  aria-pressed={showPass}
                  onClick={() => setShowPass((v) => !v)}
                >
                  <EyeIcon visible={showPass} />
                </button>
              </div>
            </div>

            <div className="dw-sync-field">
              <label className="dw-sync-field-label" htmlFor="dw-ref-device">
                本机名称
              </label>
              <input
                id="dw-ref-device"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="例如 公司电脑 / 家里 Mac"
              />
            </div>
          </fieldset>

          {error && (
            <div className="dw-sync-banner is-rose" role="alert">
              <div className="dw-sync-banner-text">
                <span>{error}</span>
              </div>
            </div>
          )}
          {blocked && <p role="alert">请先结束当前计时并保存编辑。</p>}
        </div>
        <footer>
          <span className="dw-sync-footer-hint">不会重新合并数据或清空待传队列</span>
          <div className="dw-sync-footer-actions">
            <button type="button" className="dw-btn-ghost" disabled={busy} onClick={close}>
              取消
            </button>
            <button type="submit" className="dw-btn-primary" disabled={busy || blocked}>
              {busy ? "正在更新…" : "保存并更新授权"}
            </button>
          </div>
        </footer>
      </form>
    </SyncDialog>
  );
}

function SetupWizard({ initial, close, blocked }: { initial: Config; close: () => void; blocked: boolean }) {
  const { status } = useContext(CloudContext);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [cfg, setCfg] = useState<Config>(initial);
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [probedNewSpace, setProbedNewSpace] = useState<boolean>(true);
  const [pass, setPass] = useState("");
  const [passConfirm, setPassConfirm] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [base, setBase] = useState<BaseFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [mode, setMode] = useState<Mode>("merge");
  const [confirmed, setConfirmed] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [savedKeyName, setSavedKeyName] = useState("");

  const isGit = cfg.provider === "github" || cfg.provider === "gitee";
  const isS3 = cfg.provider === "s3";

  useEffect(
    () => () => {
      void control("cancel").catch(() => {});
    },
    [],
  );

  function setCfgField<K extends keyof Config>(key: K, val: Config[K]) {
    setCfg((prev) => ({ ...prev, [key]: val }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setError("");
  }

  function validateStep1(c: Config): Record<string, string> {
    const errs: Record<string, string> = {};
    if (c.provider === "webdav") {
      if (!/^https:\/\/[^/\s@]+/.test(c.endpoint) || c.endpoint.includes("?") || c.endpoint.includes("#")) {
        errs.endpoint = "请填写以 https:// 开头的最终 WebDAV 地址（不含账号密码或查询参数）";
      }
      if (!c.user) errs.user = "请填写你的网盘登录账号（如注册邮箱或用户名）";
      if (!secret.trim()) errs.secret = "请填写网盘后台生成的第三方应用密码";
    } else if (c.provider === "s3") {
      if (!/^https:\/\/[^/\s@]+/.test(c.endpoint) || c.endpoint.includes("?") || c.endpoint.includes("#")) {
        errs.endpoint = "请填写以 https:// 开头的 S3 服务端点";
      }
      if (!c.bucket || c.bucket.includes("/")) errs.bucket = "请填写有效的存储桶名称";
      if (!c.region) errs.region = "请填写区域代码（如 cn-hangzhou、us-east-1 或 auto）";
      if (!c.user) errs.user = "请填写 Access Key ID";
      if (!secret.trim()) errs.secret = "请填写 Secret Access Key";
    } else {
      if (!/^[^/\s]+\/[^/\s]+$/.test(c.repo)) errs.repo = "请按「用户名/仓库名」格式填写专用私有仓库";
      if (!c.branch || /\s/.test(c.branch)) errs.branch = "请填写已存在的分支名（如 main）";
      if (!secret.trim()) errs.secret = "请填写具备仓库内容读写权限的访问令牌";
    }
    if (!c.prefix || /\s|\.\./.test(c.prefix)) {
      errs.prefix = "同步目录不能为空，且不可包含空格或 ..";
    }
    if (!c.deviceName) errs.deviceName = "请填写本机名称（用于区分多台设备）";
    else if (c.deviceName.length > 48) errs.deviceName = "本机名称请控制在 48 个字符以内";
    return errs;
  }

  function validateStep2(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (probedNewSpace) {
      if (pass.trim().length < 10) {
        errs.pass = "请设置至少 10 个字符的同步密码";
      }
      if (pass !== passConfirm) {
        errs.passConfirm = "两次输入的同步密码不一致，请核对";
      }
    } else if (!pass.trim()) {
      errs.pass = recovery ? "请粘贴首次创建空间时保存的恢复密钥" : "请输入同步密码以解锁云端数据";
    }
    return errs;
  }

  async function handleStep1Next() {
    if (busy || blocked) return;
    const cleaned = trimConfig(cfg);
    setCfg(cleaned);
    const errs = validateStep1(cleaned);
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setBusy(true);
    setError("");
    setFieldErrors({});
    try {
      const result = await invoke<Preview>("sync_preview", {
        config: cleaned,
        secret,
        pass: "",
        recovery: false,
        base: null,
        probe: true,
      });
      if (result.newSpace && status.config && sameLocation(status.config, cleaned)) {
        setError("未找到原同步空间，请核对存储位置与同步目录。");
        return;
      }
      setProbedNewSpace(Boolean(result.newSpace));
      setPass("");
      setPassConfirm("");
      setRecovery(false);
      setBase(null);
      setStep(2);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleChooseBase() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const picked = await invoke<BaseFile | string | null>("sync_choose_base");
      if (!picked) return;
      if (typeof picked === "string") {
        setBase({ id: picked, fileName: "已选择原始备份" });
      } else {
        setBase(picked);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleStep2Next() {
    if (busy || blocked) return;
    const errs = validateStep2();
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setBusy(true);
    setError("");
    setFieldErrors({});
    try {
      const cleaned = trimConfig(cfg);
      const result = await invoke<Preview>("sync_preview", {
        config: cleaned,
        secret,
        pass,
        recovery: probedNewSpace ? false : recovery,
        base: probedNewSpace ? null : base?.id ?? null,
        probe: false,
      });
      setMode(result.newSpace ? "local" : result.emptyLocal ? "remote" : "merge");
      setConfirmed(false);
      setCopiedKey(false);
      setSavedKeyName("");
      setPreview(result);
      setStep(3);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm() {
    if (busy || blocked || !preview) return;
    setBusy(true);
    setError("");
    try {
      await invoke("sync_confirm", { token: preview.token, mode });
      close();
    } catch (e) {
      setError(String(e));
      setPreview(undefined);
      setStep(2);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyKey() {
    if (!preview?.recoveryKey) return;
    setError("");
    const ok = await copyTextToClipboard(preview.recoveryKey);
    if (ok) {
      setCopiedKey(true);
    } else {
      setCopiedKey(false);
      setError("无法自动写入剪贴板，请手动选中上方恢复密钥复制，或点击「保存为 .txt 文件」。");
    }
  }

  async function handleDownloadKey() {
    if (!preview?.recoveryKey || busy) return;
    setError("");
    const location = `${services[cfg.provider]} · ${formatLocation(cfg)}`;
    if (isDesktopRuntime()) {
      setBusy(true);
      try {
        const saved = await invoke<string | null>("sync_save_recovery_key", {
          token: preview.token,
          location,
        });
        if (saved) setSavedKeyName(saved);
      } catch (e) {
        setError(`保存恢复密钥失败：${String(e)}`);
      } finally {
        setBusy(false);
      }
      return;
    }
    const text = [
      "今序（Dayweave）云同步恢复密钥",
      "================================",
      `存储位置：${location}`,
      `恢复密钥：${preview.recoveryKey}`,
      "",
      "用途：忘记同步密码时，可用于直接解锁云端同步空间及本机 .dw-safe 加密快照。",
      "请妥善离线保管，切勿分享给他人。",
    ].join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "dayweave-recovery-key.txt";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setSavedKeyName("dayweave-recovery-key.txt");
  }

  const safeNewDeviceDownload = Boolean(preview && !preview.newSpace && preview.emptyLocal && mode === "remote");
  const confirmNeeded =
    Boolean(preview) &&
    !safeNewDeviceDownload &&
    (preview!.newSpace || mode !== "merge" || preview!.deleted + preview!.cloudDeleted > 0);
  const cloudTotal = preview ? preview.same + preview.remote : 0;
  const localDefaultCount = preview ? preview.same + preview.local : 0;
  const strength = passwordStrength(pass);

  return (
    <SyncDialog
      title={`连接 ${services[cfg.provider]}`}
      subtitle="两步分离存储凭据与端到端加密，流程透明可回退"
      busy={busy}
      close={close}
    >
      <div className="dw-sync-stepper" aria-label="配置步骤">
        <div className={`dw-sync-step${step === 1 ? " is-active" : " is-done"}`}>
          <span className="dw-sync-step-num">{step > 1 ? "✓" : "1"}</span>
          连接存储
        </div>
        <div className={`dw-sync-step-line${step > 1 ? " is-done" : ""}`} />
        <div className={`dw-sync-step${step === 2 ? " is-active" : step > 2 ? " is-done" : ""}`}>
          <span className="dw-sync-step-num">{step > 2 ? "✓" : "2"}</span>
          {step > 1 ? (probedNewSpace ? "设置加密密码" : "解锁同步空间") : "数据加密"}
        </div>
        <div className={`dw-sync-step-line${step > 2 ? " is-done" : ""}`} />
        <div className={`dw-sync-step${step === 3 ? " is-active" : ""}`}>
          <span className="dw-sync-step-num">3</span>
          {step === 3 && preview?.newSpace ? "保存密钥并上传" : "核对并开启"}
        </div>
      </div>

      <form
        autoComplete="off"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 1) void handleStep1Next();
          else if (step === 2) void handleStep2Next();
          else if (!confirmNeeded || confirmed) void handleConfirm();
        }}
      >
        <div className="dw-sync-body">
          {step === 1 && (
            <fieldset disabled={busy}>
              <div className="dw-sync-banner is-accent">
                <div className="dw-sync-banner-text">
                  <strong>第 1 步：只填写你的 {services[cfg.provider]} 登录与目录信息</strong>
                  <span>这里仅用于验证能否访问云端目录；端到端加密密码将在下一步单独设置。</span>
                </div>
              </div>

              {isGit ? (
                <div className="dw-sync-fields">
                  <div className="dw-sync-field">
                    <label className="dw-sync-field-label" htmlFor="dw-sync-repo">
                      私有仓库
                    </label>
                    <input
                      id="dw-sync-repo"
                      required
                      className={fieldErrors.repo ? "is-invalid" : undefined}
                      value={cfg.repo}
                      placeholder="用户名/仓库名"
                      onChange={(e) => setCfgField("repo", e.target.value)}
                    />
                    <div className="dw-sync-field-hint">请使用已初始化的专用私有仓库</div>
                    {fieldErrors.repo && <div className="dw-sync-field-err">{fieldErrors.repo}</div>}
                  </div>
                  <div className="dw-sync-field">
                    <label className="dw-sync-field-label" htmlFor="dw-sync-branch">
                      分支
                    </label>
                    <input
                      id="dw-sync-branch"
                      required
                      className={fieldErrors.branch ? "is-invalid" : undefined}
                      value={cfg.branch}
                      placeholder="main"
                      onChange={(e) => setCfgField("branch", e.target.value)}
                    />
                    <div className="dw-sync-field-hint">仓库中已存在的分支名</div>
                    {fieldErrors.branch && <div className="dw-sync-field-err">{fieldErrors.branch}</div>}
                  </div>
                </div>
              ) : (
                <div className="dw-sync-field">
                  <label className="dw-sync-field-label" htmlFor="dw-sync-endpoint">
                    {isS3 ? "服务端点 (Endpoint)" : "WebDAV 服务器地址"}
                  </label>
                  <input
                    id="dw-sync-endpoint"
                    required
                    className={fieldErrors.endpoint ? "is-invalid" : undefined}
                    value={cfg.endpoint}
                    placeholder={isS3 ? "https://s3.example.com" : "https://dav.jianguoyun.com/dav/"}
                    onChange={(e) => setCfgField("endpoint", e.target.value)}
                  />
                  <div className="dw-sync-field-hint">请填写最终的 HTTPS 地址（不含账号、密码和查询参数）</div>
                  {fieldErrors.endpoint && <div className="dw-sync-field-err">{fieldErrors.endpoint}</div>}
                </div>
              )}

              {isS3 && (
                <>
                  <div className="dw-sync-fields">
                    <div className="dw-sync-field">
                      <label className="dw-sync-field-label" htmlFor="dw-sync-bucket">
                        存储桶 (Bucket)
                      </label>
                      <input
                        id="dw-sync-bucket"
                        required
                        className={fieldErrors.bucket ? "is-invalid" : undefined}
                        value={cfg.bucket}
                        placeholder="my-dayweave-bucket"
                        onChange={(e) => setCfgField("bucket", e.target.value)}
                      />
                      {fieldErrors.bucket && <div className="dw-sync-field-err">{fieldErrors.bucket}</div>}
                    </div>
                    <div className="dw-sync-field">
                      <label className="dw-sync-field-label" htmlFor="dw-sync-region">
                        区域 (Region)
                      </label>
                      <input
                        id="dw-sync-region"
                        required
                        className={fieldErrors.region ? "is-invalid" : undefined}
                        value={cfg.region}
                        placeholder="cn-hangzhou / auto"
                        onChange={(e) => setCfgField("region", e.target.value)}
                      />
                      {fieldErrors.region && <div className="dw-sync-field-err">{fieldErrors.region}</div>}
                    </div>
                  </div>
                  <label className="dw-sync-check">
                    <input
                      type="checkbox"
                      checked={cfg.virtualHost}
                      onChange={(e) => setCfgField("virtualHost", e.target.checked)}
                    />
                    <span>使用虚拟主机模式（把桶名放在域名前，阿里云 OSS 等通常需要勾选）</span>
                  </label>
                </>
              )}

              <div className={isGit ? "dw-sync-field" : "dw-sync-fields"}>
                {!isGit && (
                  <div className="dw-sync-field">
                    <label className="dw-sync-field-label" htmlFor="dw-sync-user">
                      {isS3 ? "Access Key ID" : "网盘账号（用户名）"}
                    </label>
                    <input
                      id="dw-sync-user"
                      required
                      className={fieldErrors.user ? "is-invalid" : undefined}
                      value={cfg.user}
                      placeholder={isS3 ? "输入 Access Key ID" : "例如 坚果云注册邮箱"}
                      onChange={(e) => setCfgField("user", e.target.value)}
                    />
                    <div className="dw-sync-field-hint">
                      {isS3 ? "云服务商签发的访问键 ID" : "用于登录网盘，不是今序账号"}
                    </div>
                    {fieldErrors.user && <div className="dw-sync-field-err">{fieldErrors.user}</div>}
                  </div>
                )}
                <div className="dw-sync-field">
                  <label className="dw-sync-field-label" htmlFor="dw-sync-secret">
                    {isGit ? "个人访问令牌 (Token)" : isS3 ? "Secret Access Key" : "网盘应用密码"}
                  </label>
                  <div className="dw-sync-input-wrap">
                    <input
                      id="dw-sync-secret"
                      required
                      type={showSecret ? "text" : "password"}
                      className={`has-eye${fieldErrors.secret ? " is-invalid" : ""}`}
                      autoComplete="new-password"
                      value={secret}
                      placeholder={
                        isGit
                          ? "具备该仓库内容读写权限的访问令牌"
                          : isS3
                            ? "粘贴 Secret Access Key"
                            : "网盘后台生成的第三方应用密码"
                      }
                      onChange={(e) => {
                        setSecret(e.target.value);
                        setError("");
                        setFieldErrors((prev) => {
                          if (!prev.secret) return prev;
                          const next = { ...prev };
                          delete next.secret;
                          return next;
                        });
                      }}
                    />
                    <button
                      type="button"
                      className="dw-sync-eye"
                      aria-label={showSecret ? "隐藏凭据" : "显示凭据"}
                      aria-pressed={showSecret}
                      onClick={() => setShowSecret((v) => !v)}
                    >
                      <EyeIcon visible={showSecret} />
                    </button>
                  </div>
                  <div className="dw-sync-field-hint">
                    {isGit
                      ? "仅保存在本机系统凭据库，不会上传"
                      : isS3
                        ? "用于请求签名，仅保存在本机"
                        : "并非加密密码，仅用来获得网盘读写权限"}
                  </div>
                  {fieldErrors.secret && <div className="dw-sync-field-err">{fieldErrors.secret}</div>}
                </div>
              </div>

              <div className="dw-sync-fields">
                <div className="dw-sync-field">
                  <label className="dw-sync-field-label" htmlFor="dw-sync-prefix">
                    云端同步目录
                  </label>
                  <input
                    id="dw-sync-prefix"
                    required
                    className={fieldErrors.prefix ? "is-invalid" : undefined}
                    value={cfg.prefix}
                    placeholder="Dayweave"
                    onChange={(e) => setCfgField("prefix", e.target.value)}
                  />
                  <div className="dw-sync-field-hint">
                    实际路径：<code>{(cfg.prefix.trim() || "Dayweave") + "/dayweave-v1"}</code>
                  </div>
                  {fieldErrors.prefix && <div className="dw-sync-field-err">{fieldErrors.prefix}</div>}
                </div>
                <div className="dw-sync-field">
                  <label className="dw-sync-field-label" htmlFor="dw-sync-device">
                    本机名称
                  </label>
                  <input
                    id="dw-sync-device"
                    required
                    className={fieldErrors.deviceName ? "is-invalid" : undefined}
                    value={cfg.deviceName}
                    placeholder="如 公司电脑 / 家里 Mac"
                    onChange={(e) => setCfgField("deviceName", e.target.value)}
                  />
                  <div className="dw-sync-field-hint">用于在多设备合并与冲突时标识来源</div>
                  {fieldErrors.deviceName && <div className="dw-sync-field-err">{fieldErrors.deviceName}</div>}
                </div>
              </div>
            </fieldset>
          )}

          {step === 2 && (
            <fieldset disabled={busy}>
              {probedNewSpace ? (
                <>
                  <div className="dw-sync-banner is-success">
                    <div className="dw-sync-banner-text">
                      <strong>已连接到 {services[cfg.provider]} · 目标目录为空</strong>
                      <span>将在此目录创建全新的加密同步空间，请设置独立的「同步密码」（上传前在本机加密）。</span>
                    </div>
                  </div>

                  <div className="dw-sync-field">
                    <label className="dw-sync-field-label" htmlFor="dw-sync-pass">
                      设置同步密码（端到端加密）
                    </label>
                    <div className="dw-sync-input-wrap">
                      <input
                        id="dw-sync-pass"
                        required
                        type={showPass ? "text" : "password"}
                        className={`has-eye${fieldErrors.pass ? " is-invalid" : ""}`}
                        autoComplete="new-password"
                        value={pass}
                        placeholder="至少 10 个字符，与网盘登录密码无关"
                        onChange={(e) => {
                          setPass(e.target.value);
                          setError("");
                          setFieldErrors((p) => ({ ...p, pass: "" }));
                        }}
                      />
                      <button
                        type="button"
                        className="dw-sync-eye"
                        aria-label={showPass ? "隐藏密码" : "显示密码"}
                        aria-pressed={showPass}
                        onClick={() => setShowPass((v) => !v)}
                      >
                        <EyeIcon visible={showPass} />
                      </button>
                    </div>
                    <div className="dw-sync-strength">
                      <div className="dw-sync-strength-bars" aria-hidden="true">
                        {[0, 1, 2].map((i) => (
                          <div
                            key={i}
                            className={`dw-sync-strength-bar${
                              strength.level > i
                                ? strength.level === 1
                                  ? " is-weak"
                                  : strength.level === 2
                                    ? " is-ok"
                                    : " is-good"
                                : ""
                            }`}
                          />
                        ))}
                      </div>
                      <span className="dw-sync-strength-label">{strength.text}</span>
                    </div>
                    <div className="dw-sync-field-hint">
                      其他电脑接入此云同步空间时输入该密码即可解锁；下一步将为你生成应急「恢复密钥」。
                    </div>
                    {fieldErrors.pass && <div className="dw-sync-field-err">{fieldErrors.pass}</div>}
                  </div>

                  <div className="dw-sync-field">
                    <label className="dw-sync-field-label" htmlFor="dw-sync-pass-confirm">
                      再次确认同步密码
                    </label>
                    <input
                      id="dw-sync-pass-confirm"
                      required
                      type={showPass ? "text" : "password"}
                      className={fieldErrors.passConfirm ? "is-invalid" : undefined}
                      autoComplete="new-password"
                      value={passConfirm}
                      placeholder="请再输入一次同步密码，避免手误"
                      onChange={(e) => {
                        setPassConfirm(e.target.value);
                        setError("");
                        setFieldErrors((p) => ({ ...p, passConfirm: "" }));
                      }}
                    />
                    {fieldErrors.passConfirm && <div className="dw-sync-field-err">{fieldErrors.passConfirm}</div>}
                  </div>
                </>
              ) : (
                <>
                  <div className="dw-sync-banner is-accent">
                    <div className="dw-sync-banner-text">
                      <strong>已检测到云端同步空间</strong>
                      <span>请输入你在第一台电脑设置的同步密码，以解锁云端数据并预览差异。</span>
                    </div>
                  </div>

                  <div className="dw-sync-field">
                    <div className="dw-sync-field-head">
                      <label className="dw-sync-field-label" htmlFor="dw-sync-pass">
                        {recovery ? "恢复密钥" : "同步密码"}
                      </label>
                      <button
                        type="button"
                        className="dw-sync-link"
                        onClick={() => {
                          setRecovery((v) => !v);
                          setPass("");
                          setFieldErrors({});
                          setError("");
                        }}
                      >
                        {recovery ? "改回输入同步密码" : "忘记同步密码？改用恢复密钥解锁"}
                      </button>
                    </div>
                    <div className="dw-sync-input-wrap">
                      <input
                        id="dw-sync-pass"
                        required
                        type={showPass ? "text" : "password"}
                        className={`has-eye${fieldErrors.pass ? " is-invalid" : ""}`}
                        autoComplete="new-password"
                        value={pass}
                        placeholder={
                          recovery
                            ? "粘贴首次创建空间时保存的恢复密钥"
                            : "输入第一台电脑设置的同步密码"
                        }
                        onChange={(e) => {
                          setPass(e.target.value);
                          setError("");
                          setFieldErrors((p) => ({ ...p, pass: "" }));
                        }}
                      />
                      <button
                        type="button"
                        className="dw-sync-eye"
                        aria-label={showPass ? "隐藏凭据" : "显示凭据"}
                        aria-pressed={showPass}
                        onClick={() => setShowPass((v) => !v)}
                      >
                        <EyeIcon visible={showPass} />
                      </button>
                    </div>
                    <div className="dw-sync-field-hint">
                      {recovery
                        ? "恢复密钥是首次建空间时系统生成的随机主密钥，可直接解开云端加密数据。"
                        : "解锁成功后，本机系统凭据库会自动记住加密密钥，后续自动同步无需重复输入。"}
                    </div>
                    {fieldErrors.pass && <div className="dw-sync-field-err">{fieldErrors.pass}</div>}
                  </div>

                  <details className="dw-sync-details" open={Boolean(base)}>
                    <summary>高级选项：两台电脑曾通过离线备份同步过？（可选）</summary>
                    <div className="dw-sync-details-body">
                      <span>
                        若两台电脑源自同一份离线备份且各自离线修改过，可选择当时共用的{" "}
                        <code>.dayweave-backup</code> 文件作为比较基准，帮助精准判断删除与修改。
                      </span>
                      <div className="dw-sync-actions">
                        {base ? (
                          <>
                            <span className="dw-sync-badge is-accent">{base.fileName}</span>
                            <button type="button" className="dw-btn-ghost" onClick={() => setBase(null)}>
                              移除
                            </button>
                          </>
                        ) : (
                          <button type="button" className="dw-btn-ghost" onClick={() => void handleChooseBase()}>
                            选择原始备份文件…
                          </button>
                        )}
                      </div>
                    </div>
                  </details>
                </>
              )}
            </fieldset>
          )}

          {step === 3 && preview && (
            <>
              <div className="dw-sync-field-hint">
                {services[cfg.provider]} · {formatLocation(cfg)}
              </div>

              {preview.newSpace ? (
                <>
                  <div className="dw-sync-banner is-accent">
                    <div className="dw-sync-banner-text">
                      <strong>将首次上传本机 {preview.local} 条记录</strong>
                      <span>上传前会在本机 backups 目录自动留存加密快照，成功后开启自动同步。</span>
                    </div>
                  </div>

                  <div className="dw-sync-key-panel">
                    <div className="dw-sync-key-head">
                      <span>请立即保存你的「恢复密钥」（仅此一次显示）</span>
                      <span className="dw-sync-badge is-amber">最高解锁权限</span>
                    </div>
                    <p>
                      它是云端数据的<strong>备用物理钥匙</strong>。若以后忘记同步密码，只有它能解锁云端数据与本机{" "}
                      <code>.dw-safe</code> 加密快照，请勿与他人分享。
                    </p>
                    <code className="dw-sync-key">{preview.recoveryKey}</code>
                    <div className="dw-sync-actions">
                      <button type="button" className="dw-btn-primary" disabled={busy} onClick={() => void handleCopyKey()}>
                        {copiedKey ? "已复制到剪贴板 ✓" : "一键复制恢复密钥"}
                      </button>
                      <button type="button" className="dw-btn-ghost" disabled={busy} onClick={() => void handleDownloadKey()}>
                        {savedKeyName ? "已保存文件 ✓" : "保存为 .txt 文件"}
                      </button>
                    </div>
                    {savedKeyName && (
                      <div className="dw-sync-field-hint">已保存到：{savedKeyName}</div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {preview.emptyLocal ? (
                    <div className="dw-sync-banner is-accent">
                      <div className="dw-sync-banner-text">
                        <strong>检测到这是一台全新设备（本机暂无个人数据）</strong>
                        <span>
                          云端共有 {cloudTotal} 条记录可直接下载。本机仅含 {localDefaultCount} 个系统初始默认标签，接入时会自动与云端保持一致。
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="dw-sync-counts">
                      <span>
                        <b>{preview.same}</b>
                        相同
                      </span>
                      <span>
                        <b>{preview.local}</b>
                        仅本机
                      </span>
                      <span>
                        <b>{preview.remote}</b>
                        仅云端
                      </span>
                      <span className={preview.different > 0 ? "is-warn" : undefined}>
                        <b>{preview.different}</b>
                        有差异
                      </span>
                    </div>
                  )}

                  <div className="dw-sync-mode-list" role="radiogroup" aria-label="首次合并策略">
                    {(Object.keys(modes) as Mode[]).map((k) => {
                      const recommended = (k === "merge" && !preview.emptyLocal) || (k === "remote" && preview.emptyLocal);
                      const desc =
                        k === "merge"
                          ? `按原始编号去重并保留单侧新增，${preview.conflicts} 项冲突待确认。预计移除本机 ${preview.deleted} 条、云端 ${preview.cloudDeleted} 条。`
                          : k === "remote" && preview.emptyLocal
                            ? `直接将云端全部 ${cloudTotal} 条记录下载到这台新设备（仅替换本地未使用的初始默认标签）。`
                            : k === "local" && preview.emptyLocal
                              ? `不推荐：本机暂无个人数据，选择此项会清空云端及其他设备上的 ${cloudTotal} 条记录。`
                              : modes[k].desc;
                      return (
                        <label key={k} className={`dw-sync-option${mode === k ? " is-selected" : ""}`}>
                          <input
                            type="radio"
                            name="mode"
                            value={k}
                            checked={mode === k}
                            onChange={() => {
                              setMode(k);
                              setConfirmed(false);
                            }}
                          />
                          <div>
                            <div className="dw-sync-option-title">
                              {modes[k].label}
                              {recommended && <span className="dw-sync-badge is-accent">推荐</span>}
                            </div>
                            <div className="dw-sync-option-desc">{desc}</div>
                          </div>
                        </label>
                      );
                    })}
                  </div>

                  {mode === "merge" && !base && !preview.emptyLocal && (
                    <p>未选择原始备份：无法判断是否曾在另一台设备永久删除时，会保守保留单侧记录。</p>
                  )}

                  {mode === "remote" && preview.emptyLocal ? (
                    <p>将直接从云端下载全部 {cloudTotal} 条记录到本机，不会修改云端或其他设备的数据。</p>
                  ) : mode !== "merge" ? (
                    <div className="dw-sync-banner is-rose" role="alert">
                      <div className="dw-sync-banner-text">
                        <span>
                          {mode === "local"
                            ? preview.emptyLocal
                              ? `警告：本机暂无个人数据，选择「以本机为准」会清空云端及其他设备上的 ${cloudTotal} 条记录！`
                              : "将用本机记录替换云端内容，其他设备也会收到此次覆盖。"
                            : "将用云端记录替换本机内容，本机独有的修改将被移除。"}
                        </span>
                      </div>
                    </div>
                  ) : null}

                  {preview.details?.length > 0 && (
                    <details className="dw-sync-details">
                      <summary>查看合并明细（{preview.details.length}）</summary>
                      <div className="dw-sync-details-body">
                        {preview.details.map((d, i) => (
                          <div key={i} className="dw-sync-detail-row">
                            <span>
                              {labels[d.type] ?? d.type} · {d.title}
                            </span>
                            <span
                              className={`dw-sync-badge ${
                                d.state === "待确认"
                                  ? "is-amber"
                                  : d.state === "移除"
                                    ? "is-rose"
                                    : "is-neutral"
                              }`}
                            >
                              {d.state}
                            </span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  {preview.devices?.length > 0 && (
                    <details className="dw-sync-details">
                      <summary>查看已有设备和最近变更（{preview.devices.length}）</summary>
                      <div className="dw-sync-details-body">
                        {preview.devices.map((d, i) => (
                          <div key={i} className="dw-sync-detail-row">
                            <span>{d.name}</span>
                            <span>{time(d.at)}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </>
              )}

              <p>
                安全保障：连接前会在本机 <code>backups</code> 目录创建加密快照，成功后开启自动同步。云端保留加密历史版本。
              </p>

              {confirmNeeded && (
                <label className="dw-sync-check">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  <span>
                    {preview.newSpace
                      ? "我已单独保存恢复密钥"
                      : preview.emptyLocal && mode === "local"
                        ? "我已知晓：将用空数据覆盖云端及其他设备"
                        : "已核对差异，确认执行以上变更"}
                  </span>
                </label>
              )}
            </>
          )}

          {error && (
            <div className="dw-sync-banner is-rose" role="alert">
              <div className="dw-sync-banner-text">
                <span>{error}</span>
              </div>
            </div>
          )}
          {blocked && <p role="alert">请先结束当前计时并保存编辑。</p>}
        </div>

        <footer>
          <span className="dw-sync-footer-hint">
            {step === 3 && confirmNeeded && !confirmed ? "请先勾选上方确认项" : ""}
          </span>
          <div className="dw-sync-footer-actions">
            <button
              type="button"
              className="dw-btn-ghost"
              disabled={busy}
              onClick={() => {
                setError("");
                setFieldErrors({});
                if (step === 3) {
                  setPreview(undefined);
                  setStep(2);
                } else if (step === 2) {
                  setStep(1);
                } else {
                  close();
                }
              }}
            >
              {step === 1 ? "取消" : "上一步"}
            </button>
            <button
              type="submit"
              className="dw-btn-primary"
              disabled={busy || blocked || (step === 3 && confirmNeeded && !confirmed)}
            >
              {busy
                ? step === 1
                  ? "正在检查连接…"
                  : step === 2
                    ? "正在处理…"
                    : "正在连接…"
                : step === 1
                  ? "下一步：检查连接"
                  : step === 2
                    ? probedNewSpace
                      ? "下一步：生成恢复密钥"
                      : "预览同步"
                    : preview?.newSpace
                      ? "确认创建并开启同步"
                      : safeNewDeviceDownload
                        ? "确认并下载云端数据"
                        : "确认并连接"}
            </button>
          </div>
        </footer>
      </form>
    </SyncDialog>
  );
}
