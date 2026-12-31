import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isDesktopRuntime } from "../tauri";
import "../styles/cloud-sync.css";

export const services = { webdav: "WebDAV", github: "GitHub", gitee: "Gitee", s3: "S3" } as const;
export type Provider = keyof typeof services;
export interface Config {
  provider: Provider;
  endpoint: string;
  user: string;
  prefix: string;
  region: string;
  bucket: string;
  virtualHost: boolean;
  repo: string;
  branch: string;
  deviceName: string;
}
type RecordData = {
  title?: string;
  name?: string;
  task_title_snapshot?: string;
  note?: string;
  content?: string;
  deleted_at?: string | null;
  schedule?: { mode?: string; date?: string; start_min?: number; duration?: number };
  occurrence?: { occurrence?: { title?: string } };
  [key: string]: unknown;
};
type Choice = { id: string; name: string; at: string; value: RecordData | null };
type Conflict = { key: string; fields: string[]; base: RecordData | null; versions: Choice[] };
export interface Status {
  config?: Config;
  auto: boolean;
  restored: boolean;
  busy: boolean;
  rev: number;
  lastOk?: string;
  pending: number;
  error?: string;
  conflicts: Conflict[];
}
interface Context {
  status: Status;
  refresh: () => Promise<void>;
  open: (key?: string) => void;
}
const empty: Status = { auto: false, restored: false, busy: false, rev: 0, pending: 0, conflicts: [] };
export const CloudContext = createContext<Context>({ status: empty, refresh: async () => {}, open: () => {} });
export function control(action: string) {
  return invoke<void>("sync_control", { action });
}
export const time = (date: string) =>
  new Date(date).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const clock = (min: number) =>
  String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");

export function EyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  ) : (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function SyncDialog({
  title,
  subtitle,
  size = "md",
  busy,
  close,
  children,
}: {
  title: string;
  subtitle?: string;
  size?: "sm" | "md" | "lg";
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={`dw-sync-dialog${size !== "md" ? ` is-${size}` : ""}`}
      aria-busy={busy}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
      }}
    >
      <header>
        <div className="dw-sync-dialog-head-text">
          <span className="dw-sync-dialog-title">{title}</span>
          {subtitle && <span className="dw-sync-dialog-sub">{subtitle}</span>}
        </div>
        <button type="button" className="dw-sync-dialog-close" aria-label="关闭" disabled={busy} onClick={close}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function CloudProvider({ children, editing }: { children: ReactNode; editing: boolean }) {
  const [status, setStatus] = useState(empty);
  const [active, setActive] = useState<string | null>(null);
  const [notice, setNotice] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!isDesktopRuntime()) return;
    const id = ++generation.current;
    try {
      const next = await invoke<Status>("sync_status");
      if (id === generation.current && next?.conflicts) setStatus(next);
    } catch (e) {
      if (id === generation.current) setStatus((s) => ({ ...s, error: String(e) }));
    }
  }, []);
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    const events = [
      listen("sync-updated", () => void refresh()),
      listen<[string, string]>("sync-open", (ev) => {
        void refresh();
        const [task, block] = ev.payload;
        setActive(block.startsWith("ro:") ? "recurring_occurrences:" + block : "tasks:" + task);
      }),
    ];
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => {
      window.clearInterval(timer);
      events.forEach((p) => void p.then((stop) => stop()).catch(() => {}));
    };
  }, [refresh]);
  const connected = Boolean(status.config);
  useEffect(() => {
    if (!connected) return;
    let last: boolean | undefined;
    const check = () => {
      const busy =
        editing ||
        !!document.activeElement?.closest(
          '.dw-notes-view input, .dw-notes-view textarea, [contenteditable="true"]',
        );
      if (busy !== last) {
        last = busy;
        void control(busy ? "editing" : "idle").catch(() => {});
      }
    };
    const focus = () => queueMicrotask(check);
    check();
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", focus);
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", focus);
    };
  }, [editing, connected]);
  const signature = status.conflicts.map((c) => c.versions.map((v) => v.id).join(",") + c.key).join("|");
  useEffect(() => {
    if (!signature) {
      setNotice(false);
      setActive(null);
      return;
    }
    setNotice(true);
    const timer = window.setTimeout(() => setNotice(false), 7000);
    return () => window.clearTimeout(timer);
  }, [signature]);
  const open = (key?: string) => {
    setNotice(false);
    setActive(key ?? "");
  };
  const conflict =
    active === null
      ? undefined
      : (status.conflicts.find((c) => c.key === active) ??
        status.conflicts.find(
          (c) =>
            c.key.startsWith("recurring_rules:") &&
            active.startsWith("recurring_occurrences:ro:" + c.key.slice("recurring_rules:".length) + ":"),
        ) ??
        status.conflicts[0]);
  return (
    <CloudContext.Provider value={{ status, refresh, open }}>
      {children}
      {notice && status.conflicts.length > 0 && !conflict && (
        <div className="dw-sync-toast" role="status">
          有 {status.conflicts.length} 项同步修改待确认
          <button type="button" onClick={() => open()}>
            查看详情
          </button>
          <button type="button" aria-label="关闭同步提示" onClick={() => setNotice(false)}>
            ×
          </button>
        </div>
      )}
      {conflict && (
        <ConflictDialog
          key={conflict.key + conflict.versions.map((v) => v.id).join()}
          conflict={conflict}
          close={() => setActive(null)}
        />
      )}
    </CloudContext.Provider>
  );
}

export function SyncIndicator({
  item,
  rule,
  onOpenSettings,
}: {
  item?: string;
  rule?: string;
  onOpenSettings?: () => void;
}) {
  const { status, open } = useContext(CloudContext);
  if (status.conflicts.length > 0) {
    const match = item
      ? status.conflicts.find(
          (c) =>
            c.key === "tasks:" + item ||
            c.key === "recurring_occurrences:" + item ||
            (rule && c.key === "recurring_rules:" + rule),
        )
      : null;
    if (item && !match) return null;
    const label = item ? "查看此任务的同步冲突" : status.conflicts.length + " 项同步修改待确认";
    return (
      <button
        type="button"
        className={"dw-sync-flag" + (item ? " is-event" : "")}
        title={label}
        aria-label={label}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          open(match?.key);
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M12 3 2 21h20L12 3Zm0 6v5m0 2v2" strokeLinejoin="round" />
        </svg>
        {item ? null : status.conflicts.length}
      </button>
    );
  }
  if (item || !status.config) return null;
  if (status.busy) {
    return (
      <button
        type="button"
        className="dw-sync-status-pill is-busy"
        title="正在与云端同步"
        aria-label="正在与云端同步"
        onClick={() => onOpenSettings?.()}
      >
        <span className="dw-sync-spinner" aria-hidden="true" />
        同步中
      </button>
    );
  }
  if (status.restored) {
    return (
      <button
        type="button"
        className="dw-sync-status-pill is-amber"
        title="本机已从备份恢复，点击前往设置重新连接云同步"
        aria-label="云同步待重新合并"
        onClick={() => onOpenSettings?.()}
      >
        <span className="dw-sync-dot" aria-hidden="true" />
        待重新合并
      </button>
    );
  }
  if (status.error) {
    return (
      <button
        type="button"
        className="dw-sync-status-pill is-error"
        title={"云同步异常：" + status.error}
        aria-label="云同步连接异常"
        onClick={() => onOpenSettings?.()}
      >
        <span className="dw-sync-dot" aria-hidden="true" />
        同步异常
      </button>
    );
  }
  return null;
}

export const labels: Record<string, string> = {
  tasks: "任务",
  notes: "便签",
  drafts: "草稿",
  tags: "标签",
  note_groups: "分组",
  recurring_rules: "重复规则",
  recurring_occurrences: "单次记录",
  pomodoro_sessions: "专注记录",
  schedule: "时间安排",
  title: "标题",
  name: "名称",
  content: "正文",
  note: "备注",
  completion: "完成状态",
  priority: "优先级",
  record: "整条记录",
  tag_link: "名称或层级需要调整",
  tag_id: "标签",
  group_id: "分组",
  occurrence: "单次变更",
  pinned: "置顶",
};

function recordTitle(v: RecordData | null) {
  if (!v) return "已永久删除";
  const title = v.title || v.name || v.task_title_snapshot || v.occurrence?.occurrence?.title || "未命名";
  return (v.deleted_at ? "已移入回收站 · " : "") + title;
}

function scheduleBadge(v: RecordData | null) {
  const s = v?.schedule;
  if (s?.mode === "timeline" && typeof s.start_min === "number") {
    return `${s.date ?? ""} ${clock(s.start_min)} – ${clock(s.start_min + (s.duration ?? 0))}`.trim();
  }
  return "";
}

function description(v: RecordData | null) {
  if (!v) return "已永久删除";
  const title = recordTitle(v);
  const sched = scheduleBadge(v);
  return sched ? `${title} · ${sched}` : title;
}

function ConflictDialog({ conflict: c, close }: { conflict: Conflict; close: () => void }) {
  const { status, refresh, open } = useContext(CloudContext);
  const [id, setId] = useState("");
  const [custom, setCustom] = useState(false);
  const [keepBoth, setKeepBoth] = useState(false);
  const [start, setStart] = useState("");
  const [duration, setDuration] = useState("60");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choice = c.versions.find((v) => v.id === id);
  const note = c.key.startsWith("notes:");
  const timed = c.key.startsWith("tasks:") && choice?.value?.schedule?.mode === "timeline";
  const deleted = c.versions.some((v) => !v.value);
  const type = c.key.split(":")[0];
  const idx = Math.max(0, status.conflicts.indexOf(c));
  const fieldNames = c.fields.map((k) => labels[k] || (k.startsWith("children.") ? "子任务" : k)).join("、");

  async function resolve() {
    if (!choice || busy) return;
    setBusy(true);
    try {
      const [h, m] = start.split(":").map(Number);
      await invoke("sync_resolve", {
        key: c.key,
        choice: id,
        versions: c.versions.map((v) => v.id),
        custom:
          type === "tags" && choice.value
            ? { name: body }
            : keepBoth
              ? { keepBoth: true }
              : !custom
                ? null
                : note
                  ? { content: body }
                  : { start: h * 60 + m, duration: Number(duration) },
      });
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function selectVersion(v: Choice) {
    if (busy || (deleted && !!v.value && !note && type !== "tasks")) return;
    setId(v.id);
    setCustom(false);
    setKeepBoth(false);
    setError("");
    setStart(clock(v.value?.schedule?.start_min ?? 0));
    setDuration(String(v.value?.schedule?.duration ?? 60));
    setBody(v.value?.content ?? v.value?.name ?? "");
  }

  return (
    <SyncDialog
      title={`处理同步冲突（${idx + 1} / ${status.conflicts.length}）`}
      subtitle={`${labels[type] ?? "记录"} · ${fieldNames}存在不同版本，请选择要保留的一版`}
      size="lg"
      busy={busy}
      close={close}
    >
      <div className="dw-sync-body">
        {(c.base || status.conflicts.length > 1) && (
          <div className="dw-sync-banner is-accent">
            <div className="dw-sync-banner-text">
              <strong>{c.base ? recordTitle(c.base) : `${labels[type] ?? "记录"}冲突`}</strong>
              {c.base && (
                <span>
                  {c.fields.includes("tag_link") ? "调整前" : "共同版本"}：{description(c.base)}
                </span>
              )}
            </div>
            {status.conflicts.length > 1 && (
              <button
                type="button"
                className="dw-btn-ghost"
                disabled={busy}
                onClick={() => open(status.conflicts[(idx + 1) % status.conflicts.length].key)}
              >
                下一项
              </button>
            )}
          </div>
        )}

        {c.fields.includes("tag_link") && (
          <div className="dw-sync-banner is-amber">
            <div className="dw-sync-banner-text">
              <span>为保留标签和关联任务，已临时调整重名标签或失效的层级。请选择下方方案，也可以修改名称。</span>
            </div>
          </div>
        )}
        {c.fields.includes("schedule") && c.base?.schedule?.mode === "timeline" && (
          <p>确认前沿用共同版本的时间。到提醒时间只提示你确认安排，两个新时间都不会单独提醒。</p>
        )}
        {deleted && <p>原记录已永久删除。选择仍存在的任务或便签会将内容另存为新记录。</p>}

        <div className="dw-sync-choices" role="radiogroup" aria-label="选择保留版本">
          {c.versions.map((v) => {
            const disabledChoice = busy || (deleted && !!v.value && !note && type !== "tasks");
            const sched = scheduleBadge(v.value);
            return (
              <div
                key={v.id}
                className={"dw-sync-choice" + (id === v.id ? " selected" : "")}
                onClick={() => selectVersion(v)}
              >
                <label className="dw-sync-choice-head" onClick={(e) => e.stopPropagation()}>
                  <span className="dw-sync-choice-head-left">
                    <input
                      type="radio"
                      name="version"
                      checked={id === v.id}
                      disabled={disabledChoice}
                      onChange={() => selectVersion(v)}
                    />
                    <span>{v.name}</span>
                  </span>
                  {v.at && <span>{time(v.at)}</span>}
                </label>
                <div className="dw-sync-choice-title">{recordTitle(v.value)}</div>
                {sched && <span className="dw-sync-diff-chip">{sched}</span>}
                {(v.value?.content || v.value?.note) && <pre>{v.value?.content || v.value?.note}</pre>}
              </div>
            );
          })}
        </div>

        {type === "tags" && choice?.value && (
          <div className="dw-sync-field">
            <label className="dw-sync-field-label" htmlFor="dw-sync-conflict-tag-name">
              标签名称
            </label>
            <input
              id="dw-sync-conflict-tag-name"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>
        )}
        {choice?.value && note && !deleted && !custom && (
          <label className="dw-sync-check">
            <input type="checkbox" checked={keepBoth} onChange={(e) => setKeepBoth(e.target.checked)} />
            <span>保留全部版本，未选中的便签另存为副本</span>
          </label>
        )}
        {choice?.value && (note || timed) && !keepBoth && (
          <label className="dw-sync-check">
            <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} />
            <span>{note ? "整理正文后保存" : "自定义开始时间和时长"}</span>
          </label>
        )}
        {custom &&
          (note ? (
            <textarea aria-label="整理后的正文" value={body} onChange={(e) => setBody(e.target.value)} rows={6} />
          ) : (
            <div className="dw-sync-fields">
              <div className="dw-sync-field">
                <label className="dw-sync-field-label" htmlFor="dw-sync-conflict-start">
                  开始时间
                </label>
                <input
                  id="dw-sync-conflict-start"
                  type="time"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </div>
              <div className="dw-sync-field">
                <label className="dw-sync-field-label" htmlFor="dw-sync-conflict-dur">
                  时长（分钟）
                </label>
                <input
                  id="dw-sync-conflict-dur"
                  type="number"
                  min={15}
                  max={1440}
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                />
              </div>
            </div>
          ))}

        {c.versions.some((v) => v.value) && (
          <details className="dw-sync-details">
            <summary>查看原始技术字段（JSON）</summary>
            <div className="dw-sync-details-body">
              {c.versions.map((v) =>
                v.value ? (
                  <div key={v.id}>
                    <div style={{ fontWeight: 600, color: "var(--w-text)", marginBottom: 4 }}>{v.name}</div>
                    <pre className="dw-sync-json-pre">{JSON.stringify(v.value, null, 2)}</pre>
                  </div>
                ) : null,
              )}
            </div>
          </details>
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
        <span className="dw-sync-footer-hint">
          {id ? "未冲突的修改已合并，确认结果会在下次同步发送到其他设备" : "请先点选上方要保留的版本"}
        </span>
        <div className="dw-sync-footer-actions">
          <button type="button" className="dw-btn-ghost" disabled={busy} onClick={close}>
            稍后处理
          </button>
          <button
            type="button"
            className="dw-btn-primary"
            disabled={busy || !id || (custom && !note && !start)}
            onClick={() => void resolve()}
          >
            确认并继续
          </button>
        </div>
      </footer>
    </SyncDialog>
  );
}
