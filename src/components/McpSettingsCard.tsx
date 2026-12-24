import { FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getMcpStatus, regenerateMcpToken, setMcpEnabled, setMcpPort } from "../tauri";
import type { McpStatus } from "../types/dayweave";

interface McpSettingsCardProps {
  headingId?: string;
  onStatusChange?: (status: McpStatus | null) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

function maskToken(token: string): string {
  if (!token) return "未生成";
  if (token.length <= 10) return "••••••••";
  return `${token.slice(0, 3)}••••••••••••••••••••${token.slice(-4)}`;
}

function buildClientConfigJson(endpointUrl: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        dayweave: {
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) {
    throw new Error("系统剪贴板不可用");
  }
}

export function McpSettingsCard({ headingId, onStatusChange, onNotify }: McpSettingsCardProps) {
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [portInput, setPortInput] = useState("38471");
  const [showToken, setShowToken] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const resetDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  useEffect(() => {
    let active = true;
    void getMcpStatus()
      .then((next) => {
        if (!active || !next) return;
        setStatus(next);
        setPortInput(String(next.port));
      })
      .catch((error) => {
        if (!active) return;
        onNotify(`读取本地 MCP 服务状态失败：${String(error)}`, true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [onNotify]);

  useLayoutEffect(() => {
    const dlg = resetDialogRef.current;
    if (confirmResetOpen && dlg && !dlg.open) {
      dlg.showModal();
    }
  }, [confirmResetOpen]);

  async function handleToggleEnabled() {
    if (!status || busy) return;
    setBusy(true);
    try {
      const next = await setMcpEnabled(!status.enabled);
      setStatus(next);
      setPortInput(String(next.port));
      if (next.enabled) {
        if (next.running) {
          onNotify(`本地 MCP 服务已启动（端口 ${next.port}）`);
        } else if (next.lastError) {
          onNotify(next.lastError, true);
        }
      } else {
        onNotify("本地 MCP 服务已关闭");
      }
    } catch (error) {
      onNotify(`切换本地 MCP 服务失败：${String(error)}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePort(e: FormEvent) {
    e.preventDefault();
    if (!status || busy) return;
    const parsed = Number(portInput.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      onNotify("端口必须为 1024 至 65535 之间的整数", true);
      return;
    }
    setBusy(true);
    try {
      const next = await setMcpPort(parsed);
      setStatus(next);
      setPortInput(String(next.port));
      if (next.lastError) {
        onNotify(next.lastError, true);
      } else if (next.running) {
        onNotify(`本地 MCP 端口已更新为 ${next.port} 并重新监听`);
      } else {
        onNotify(`本地 MCP 端口已保存为 ${next.port}`);
      }
    } catch (error) {
      onNotify(`修改端口失败：${String(error)}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerateToken() {
    if (!status || busy) return;
    setBusy(true);
    try {
      const next = await regenerateMcpToken();
      setStatus(next);
      setConfirmResetOpen(false);
      resetDialogRef.current?.close();
      onNotify("已重新生成访问令牌，旧客户端配置已失效");
    } catch (error) {
      onNotify(`重置令牌失败：${String(error)}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy(text: string, successMsg: string) {
    try {
      await copyToClipboard(text);
      onNotify(successMsg);
    } catch (error) {
      onNotify(`复制失败：${String(error)}`, true);
    }
  }

  const parsedPort = Number(portInput.trim());
  const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
  const portDirty = Boolean(status && portValid && parsedPort !== status.port);
  const tone: "running" | "error" | "off" = !status || !status.enabled
    ? "off"
    : status.running
      ? "running"
      : "error";

  const statusLabel = loading
    ? "读取中…"
    : tone === "running"
      ? `运行中 · 127.0.0.1:${status!.port}`
      : tone === "error"
        ? "启动失败"
        : "未开启";

  const previewConfig = status
    ? buildClientConfigJson(status.endpointUrl, showToken ? status.token : maskToken(status.token))
    : "";
  const liveConfig = status ? buildClientConfigJson(status.endpointUrl, status.token) : "";

  return (
    <div className="dw-settings-card">
      <div className="dw-mcp-card-head">
        <div id={headingId} className="dw-settings-card-title">本地 MCP 服务</div>
        <span className={`dw-mcp-status-pill is-${tone} font-mono tabular-nums`} role="status">
          <span className="dw-mcp-status-dot" aria-hidden="true" />
          <span>{statusLabel}</span>
        </span>
      </div>

      <div className="dw-settings-row">
        <div>
          <div className="dw-settings-row-title">启用本地 MCP 服务（Streamable HTTP）</div>
          <div className="dw-settings-row-sub">
            随今序启停，仅监听本机回环地址，让 Claude Code、Codex、Cursor 等本地 Agent 读写任务与笔记（需 Bearer Token）
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="启用本地 MCP 服务"
          aria-checked={Boolean(status?.enabled)}
          disabled={loading || busy || !status}
          onClick={() => void handleToggleEnabled()}
          className={`sw-track${status?.enabled ? " on" : ""}`}
        >
          <div className="sw-thumb" />
        </button>
      </div>

      {status?.lastError && (
        <div className="dw-mcp-error-banner" role="alert">
          {status.lastError}
        </div>
      )}

      {status && status.enabled && (
        <div className="dw-mcp-panel">
          <div className="dw-mcp-field-row">
            <div className="dw-mcp-field-meta">
              <div className="dw-settings-row-title">接口地址与监听端口</div>
              <div className="dw-settings-row-sub">
                端点地址 <code className="dw-mcp-inline-code font-mono">{status.endpointUrl}</code>
              </div>
            </div>
            <form className="dw-mcp-controls" onSubmit={(e) => void handleSavePort(e)}>
              <input
                type="number"
                min={1024}
                max={65535}
                step={1}
                aria-label="本地 MCP 端口"
                className="dw-input dw-mcp-port-input font-mono tabular-nums"
                value={portInput}
                disabled={busy}
                onChange={(e) => setPortInput(e.target.value)}
              />
              <button
                type="submit"
                className="dw-btn-ghost"
                disabled={busy || !portValid || (!portDirty && status.running)}
              >
                {status.running || portDirty ? "应用端口" : "重试监听"}
              </button>
              <button
                type="button"
                className="dw-btn-ghost"
                disabled={busy}
                onClick={() => void handleCopy(status.endpointUrl, "已复制本地 MCP 接口地址")}
              >
                复制地址
              </button>
            </form>
          </div>

          <div className="dw-mcp-field-row">
            <div className="dw-mcp-field-meta">
              <div className="dw-settings-row-title">访问令牌（Bearer Token）</div>
              <div className="dw-settings-row-sub">
                所有请求必须携带 <code className="dw-mcp-inline-code font-mono">Authorization: Bearer …</code>
              </div>
            </div>
            <div className="dw-mcp-token-box">
              <input
                type="text"
                readOnly
                aria-label="MCP 访问令牌"
                className="dw-input dw-mcp-token-input font-mono"
                value={showToken ? status.token : maskToken(status.token)}
              />
              <button
                type="button"
                className="dw-btn-ghost"
                disabled={busy || !status.token}
                onClick={() => setShowToken((v) => !v)}
              >
                {showToken ? "隐藏" : "显示"}
              </button>
              <button
                type="button"
                className="dw-btn-ghost"
                disabled={busy || !status.token}
                onClick={() => void handleCopy(status.token, "已复制访问令牌")}
              >
                复制
              </button>
              <button
                type="button"
                className="dw-btn-text-danger dw-btn-md"
                disabled={busy}
                onClick={() => setConfirmResetOpen(true)}
              >
                重置
              </button>
            </div>
          </div>

          <div className="dw-mcp-config-block">
            <div className="dw-mcp-config-head">
              <div>
                <div className="dw-settings-row-title">客户端接入配置</div>
                <div className="dw-settings-row-sub">
                  点击右侧按钮会自动复制包含完整访问令牌的 JSON 配置，可直接粘贴至本地 Agent
                </div>
              </div>
              <button
                type="button"
                className="dw-btn-primary"
                disabled={busy || !status.token}
                onClick={() => void handleCopy(liveConfig, "已复制完整 MCP 客户端配置（含访问令牌）")}
              >
                复制接入配置
              </button>
            </div>
            <pre className="dw-mcp-snippet font-mono">{previewConfig}</pre>
          </div>
        </div>
      )}

      {confirmResetOpen && (
        <dialog
          ref={resetDialogRef}
          className="dw-modal"
          aria-labelledby="dw-mcp-reset-title"
          aria-describedby="dw-mcp-reset-desc"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation();
          }}
          onCancel={(e) => {
            if (busy) e.preventDefault();
          }}
          onClose={() => {
            if (busy) return;
            setConfirmResetOpen(false);
          }}
        >
          <div className="dw-modal-header">
            <span className="dw-modal-title" id="dw-mcp-reset-title">
              重置本地 MCP 访问令牌？
            </span>
          </div>
          <div className="dw-modal-form">
            <p id="dw-mcp-reset-desc" style={{ margin: 0, overflowWrap: "anywhere" }}>
              重置后将立即生成新的随机访问令牌，已配置旧令牌的本地 AI Agent 会立刻失去访问权限，需要重新复制配置。
            </p>
            <div className="dw-modal-footer">
              <button
                type="button"
                className="dw-btn-ghost"
                autoFocus
                disabled={busy}
                onClick={() => {
                  resetDialogRef.current?.close();
                  setConfirmResetOpen(false);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="dw-btn-danger-outline"
                disabled={busy}
                onClick={() => void handleRegenerateToken()}
              >
                确认重置
              </button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
