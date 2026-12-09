import { FormEvent, type KeyboardEvent, type MutableRefObject, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CopySeparator } from "../copy-separator";
import { HolidayCalendarSettings } from "../holiday-calendar-status";
import { Logo } from "../logo";
import {
  getAutostartEnabled,
  openProjectHomepage,
  resetFloatingPosition,
  sendTestNotification,
  setAutostartEnabled,
  setFloatingEdgeSnap,
  setFloatingLaunchOnStart,
  setFloatingLayer,
  setFloatingTheme,
  setFloatingView,
  setFloatingVisible,
} from "../tauri";
import { getTagColorLabel, TAG_COLOR_CSS } from "../types/dayweave";
import type {
  AppSettings,
  FloatingLayer,
  FloatingState,
  FloatingTheme,
  FloatingView,
  ResolvedTheme,
  Tag,
  TagColor,
  Task,
  ThemeMode,
} from "../types/dayweave";
import type { useAppUpdate } from "../app-update";
import { AppUpdateSettings } from "./AppUpdateSettings";
import { McpSettingsCard } from "./McpSettingsCard";
import { useSaveAttempt } from "../utils/useSaveAttempt";
import type { SettingsSection, SettingsViewSnapshot } from "../utils/workspaceViewState";
import { FluentSelect } from "./FluentSelect";
import { FloatingShortcutSetting } from "./FloatingShortcutSetting";
import { ThemeModeIcon } from "./ThemeModeIcon";

interface SettingsNavItem {
  id: SettingsSection;
  label: string;
  icon: ReactNode;
}

const SETTINGS_SECTIONS: readonly SettingsNavItem[] = [
  {
    id: "appearance",
    label: "外观与日历",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v2M12 19.5v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2.5 12h2M19.5 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
      </svg>
    ),
  },
  {
    id: "schedule",
    label: "日程与标签",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2.5 12.5V3h9.5l8.59 8.59a2 2 0 0 1 0 2.82z" />
        <circle cx="7.5" cy="7.5" r="1.25" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    id: "floating",
    label: "桌面浮窗",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2.5" />
        <rect x="12" y="11" width="6" height="6" rx="1.2" />
      </svg>
    ),
  },
  {
    id: "notifications",
    label: "提醒与系统",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </svg>
    ),
  },
  {
    id: "mcp",
    label: "本地 MCP",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 22v-5" />
        <path d="M9 8V3" />
        <path d="M15 8V3" />
        <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z" />
      </svg>
    ),
  },
  {
    id: "about",
    label: "关于与更新",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 16v-4" />
        <circle cx="12" cy="8.2" r="0.95" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
];

function resolveSettingsSection(section?: SettingsSection): SettingsSection {
  return SETTINGS_SECTIONS.some((item) => item.id === section) ? section! : "appearance";
}

interface SettingsViewProps {
  settings: AppSettings;
  resolvedTheme: ResolvedTheme;
  floatingState: FloatingState;
  savingSettings: boolean;
  appUpdate: ReturnType<typeof useAppUpdate>;
  hasUnsavedWork: boolean;
  tags: Tag[];
  tasks: Task[];
  initialSnapshot?: SettingsViewSnapshot;
  snapshotGetterRef?: MutableRefObject<(() => SettingsViewSnapshot) | null>;
  onUpdateSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  onFloatingStateChange: (next: FloatingState) => void;
  onCreateTag: (name: string, color: TagColor) => Promise<boolean>;
  onDeleteTag: (tagId: string) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function SettingsView({
  settings,
  resolvedTheme,
  floatingState,
  savingSettings,
  appUpdate,
  hasUnsavedWork,
  tags,
  tasks,
  initialSnapshot,
  snapshotGetterRef,
  onUpdateSetting,
  onFloatingStateChange,
  onCreateTag,
  onDeleteTag,
  onNotify,
}: SettingsViewProps) {
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const navButtonRefs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});
  const [activeSection, setActiveSection] = useState<SettingsSection>(() =>
    resolveSettingsSection(initialSnapshot?.section),
  );
  const activeSectionRef = useRef<SettingsSection>(activeSection);
  activeSectionRef.current = activeSection;
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState<TagColor>("blue");
  const [autostart, setAutostart] = useState(false);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const [deleteTagTarget, setDeleteTagTarget] = useState<{ tag: Tag; count: number } | null>(null);
  const [deleteTagFailed, setDeleteTagFailed] = useState(false);
  const createTagAttempt = useSaveAttempt();
  const deleteTagAttempt = useSaveAttempt();

  useEffect(() => {
    if (!snapshotGetterRef) return;
    snapshotGetterRef.current = () => ({
      section: activeSectionRef.current,
      scrollTop: scrollBodyRef.current?.scrollTop ?? 0,
    });
    return () => {
      snapshotGetterRef.current = null;
    };
  }, [snapshotGetterRef]);

  function selectSection(section: SettingsSection) {
    if (section === activeSection) return;
    setActiveSection(section);
    if (scrollBodyRef.current) {
      scrollBodyRef.current.scrollTop = 0;
    }
  }

  function handleNavKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const idx = SETTINGS_SECTIONS.findIndex((item) => item.id === activeSection);
    if (idx < 0) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowDown") {
      nextIdx = (idx + 1) % SETTINGS_SECTIONS.length;
    } else if (e.key === "ArrowUp") {
      nextIdx = (idx - 1 + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = SETTINGS_SECTIONS.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const nextSection = SETTINGS_SECTIONS[nextIdx].id;
    selectSection(nextSection);
    navButtonRefs.current[nextSection]?.focus();
  }

  const hasUpdateAttention =
    appUpdate.value?.phase === "available" || appUpdate.value?.phase === "ready";

  useLayoutEffect(() => {
    if (!initialSnapshot || initialSnapshot.scrollTop <= 0 || !scrollBodyRef.current) return;
    scrollBodyRef.current.scrollTop = initialSnapshot.scrollTop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void getAutostartEnabled()
      .then(setAutostart)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!deleteTagTarget) return;
    const dlg = deleteDialogRef.current;
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
  }, [deleteTagTarget]);

  async function handleAddTag(e: FormEvent) {
    e.preventDefault();
    if (createTagAttempt.pending.current) return;
    const clean = newTagName.trim().replace(/^#/, "");
    if (!clean) return;
    const created = await createTagAttempt.save(() => onCreateTag(clean, newTagColor));
    if (created) {
      setNewTagName("");
    }
  }

  async function handleToggleAutostart() {
    const next = !autostart;
    try {
      const actual = await setAutostartEnabled(next);
      setAutostart(actual);
      onNotify(actual ? "已开启开机自启" : "已关闭开机自启");
    } catch (error) {
      onNotify(`开机启动设置失败：${String(error)}`, true);
    }
  }

  async function handleTestNotification() {
    try {
      await sendTestNotification();
      onNotify("测试通知已发送");
    } catch (error) {
      onNotify(`发送测试通知失败：${String(error)}`, true);
    }
  }

  return (
    <main className="dw-module dw-settings-module" aria-label="偏好设置">
      <div className="dw-module-header">
        <div>
          <h2 className="dw-module-title">偏好设置</h2>
          <p className="dw-module-desc">设置与标签修改后自动保存</p>
        </div>
      </div>

      <div className="dw-settings-layout">
        <nav className="dw-settings-nav win-scroll" aria-label="设置分类">
          <div
            className="dw-settings-nav-list"
            role="tablist"
            aria-orientation="vertical"
            aria-label="设置分类"
            onKeyDown={handleNavKeyDown}
          >
            {SETTINGS_SECTIONS.map((item) => {
              const isActive = activeSection === item.id;
              const showAttentionDot = item.id === "about" && hasUpdateAttention;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    navButtonRefs.current[item.id] = el;
                  }}
                  id={`dw-settings-tab-${item.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`dw-settings-panel-${item.id}`}
                  data-settings-section={item.id}
                  onClick={() => selectSection(item.id)}
                  className={`dw-settings-nav-item${isActive ? " is-active" : ""}`}
                >
                  {isActive && <span className="dw-settings-nav-pill" aria-hidden="true" />}
                  <span className="dw-settings-nav-icon">{item.icon}</span>
                  <span className="dw-settings-nav-label">{item.label}</span>
                  {showAttentionDot && (
                    <span className="dw-settings-nav-dot" aria-label="有可用更新" />
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        <div
          ref={scrollBodyRef}
          className="dw-module-body dw-settings-content win-scroll"
          role="tabpanel"
          id={`dw-settings-panel-${activeSection}`}
          aria-labelledby={`dw-settings-tab-${activeSection}`}
        >
          <div className="dw-settings-stack" key={activeSection}>
            {activeSection === "appearance" && (
              <>
                {/* 1. Appearance & Calendar Display */}
                <div className="dw-settings-card">
                  <div className="dw-settings-card-title">外观与显示</div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">主应用外观</div>
                      <div className="dw-settings-row-sub">
                        {settings.themeMode === "system"
                          ? `跟随 Windows 系统浅色与暗色外观（当前：${resolvedTheme === "dark" ? "暗色" : "浅色"}）`
                          : settings.themeMode === "dark"
                            ? "固定使用柔和黑灰暗色外观，夜间排程舒适护眼"
                            : "固定使用浅色天蓝云母外观"}
                      </div>
                    </div>
                    <div className="dw-theme-seg" role="group" aria-label="主应用外观">
                      <span
                        className="dw-theme-seg-thumb"
                        aria-hidden="true"
                        style={{
                          transform: `translateX(${
                            settings.themeMode === "system" ? "0%" : settings.themeMode === "light" ? "100%" : "200%"
                          })`,
                        }}
                      />
                      {(
                        [
                          { value: "system", label: "跟随系统" },
                          { value: "light", label: "浅色" },
                          { value: "dark", label: "暗色" },
                        ] as const satisfies readonly { value: ThemeMode; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={settings.themeMode === opt.value}
                          disabled={savingSettings}
                          onClick={() => {
                            if (settings.themeMode !== opt.value) {
                              onUpdateSetting("themeMode", opt.value);
                            }
                          }}
                          className={`dw-theme-seg-btn${settings.themeMode === opt.value ? " is-active" : ""}`}
                        >
                          <ThemeModeIcon mode={opt.value} size={13} />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">显示农历与二十四节气</div>
                      <div className="dw-settings-row-sub">在日视图标题、月视图左栏与日期格中展示农历和节气</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.showLunar}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("showLunar", !settings.showLunar)}
                      className={`sw-track${settings.showLunar ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>
                </div>

                {/* 2. Official Holiday Calendar */}
                <div className="dw-settings-card">
                  <div className="dw-settings-card-title">法定节假日数据</div>
                  <HolidayCalendarSettings compact onResult={(msg, err) => onNotify(msg, err)} />
                </div>
              </>
            )}

            {activeSection === "schedule" && (
              <>
                {/* 3. Task Tag Management */}
                <div className="dw-settings-card">
                  <div>
                    <div className="dw-settings-card-title">任务标签</div>
                    <div className="dw-settings-row-sub">
                      每个任务可绑定 1 个标签，时间块与月历卡片颜色自动同步
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {tags.map((tg) => {
                      const count = tasks.filter((t) => t.tagId === tg.id).length;
                      return (
                        <div key={tg.id} className="dw-tag-mgmt-row">
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <span
                              style={{
                                width: 10,
                                height: 10,
                                borderRadius: 999,
                                background: TAG_COLOR_CSS[tg.color] ?? TAG_COLOR_CSS.blue,
                                flexShrink: 0,
                              }}
                              aria-hidden="true"
                            />
                            <span style={{ fontWeight: 500 }}>#{tg.name}</span>
                            <span style={{ fontSize: 12, color: "var(--w-text-3)" }} className="tabular-nums">
                              {getTagColorLabel(tg.color, resolvedTheme)} · {count} 项任务
                            </span>
                          </div>
                          <button
                            type="button"
                            className="dw-btn-text-danger"
                            disabled={deleteTagAttempt.saving}
                            onClick={() => {
                              if (deleteTagAttempt.pending.current) return;
                              setDeleteTagFailed(false);
                              setDeleteTagTarget({ tag: tg, count });
                            }}
                          >
                            删除
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <form
                    onSubmit={handleAddTag}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      paddingTop: 10,
                      borderTop: "1px solid var(--w-border)",
                    }}
                  >
                    <input
                      type="text"
                      className="dw-input"
                      style={{ flex: 1, height: 32, padding: "0 10px" }}
                      value={newTagName}
                      disabled={createTagAttempt.saving}
                      onChange={(e) => setNewTagName(e.target.value)}
                      placeholder="新标签名（如：副业）"
                    />
                    <FluentSelect<TagColor>
                      ariaLabel="选择标签颜色"
                      style={{ width: 118 }}
                      value={newTagColor}
                      disabled={createTagAttempt.saving}
                      onChange={setNewTagColor}
                      options={(["blue", "indigo", "emerald", "amber", "rose"] as const).map((color) => ({
                        value: color,
                        label: getTagColorLabel(color, resolvedTheme, true),
                        dotColor: TAG_COLOR_CSS[color],
                      }))}
                    />
                    <button type="submit" className="dw-btn-primary" disabled={createTagAttempt.saving}>
                      + 新增标签
                    </button>
                  </form>
                </div>

                {/* 4. Timeline Interaction */}
                <div className="dw-settings-card">
                  <div className="dw-settings-card-title">时间轴操作</div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">拖动时间间隔</div>
                      <div className="dw-settings-row-sub">拖动或调整时长时的步进（按住 Alt 可 5 分钟微调）</div>
                    </div>
                    <FluentSelect<15 | 30>
                      ariaLabel="拖动时间间隔"
                      style={{ width: 148 }}
                      value={settings.snapStep}
                      disabled={savingSettings}
                      onChange={(v) => onUpdateSetting("snapStep", v)}
                      options={[
                        { value: 15, label: "15 分钟（推荐）" },
                        { value: 30, label: "30 分钟" },
                      ]}
                    />
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">新建任务默认预计耗时</div>
                      <div className="dw-settings-row-sub">选择「全天」时，快速创建与弹窗新建默认归入全天安排；双击时间轴空白处默认按 1 小时创建</div>
                    </div>
                    <FluentSelect<number>
                      ariaLabel="新建任务默认预计耗时"
                      style={{ width: 148 }}
                      value={settings.defaultDuration}
                      disabled={savingSettings}
                      onChange={(v) => onUpdateSetting("defaultDuration", v)}
                      options={[
                        { value: 0, label: "全天（推荐）" },
                        { value: 30, label: "30 分钟" },
                        { value: 45, label: "45 分钟" },
                        { value: 60, label: "1 小时" },
                        { value: 90, label: "1.5 小时" },
                        { value: 120, label: "2 小时" },
                      ]}
                    />
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">空白处拖动新建</div>
                      <div className="dw-settings-row-sub">在时间轴空白处上下拖动即可新建；关闭后仍可双击空白处新建</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.enableDragCreate}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("enableDragCreate", !settings.enableDragCreate)}
                      className={`sw-track${settings.enableDragCreate ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">弹窗关闭自动暂存草稿</div>
                      <div className="dw-settings-row-sub">新建弹窗未提交关闭时，自动存入草稿箱</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.autoDraft}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("autoDraft", !settings.autoDraft)}
                      className={`sw-track${settings.autoDraft ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>
                </div>
              </>
            )}

            {activeSection === "floating" && (
              /* 5. Desktop Floating Widget & Month Calendar */
              <div className="dw-settings-card">
                <div className="dw-settings-card-title">桌面浮窗与月历</div>

                <div className="dw-settings-row">
                  <div>
                    <div className="dw-settings-row-title">显示桌面浮窗</div>
                    <div className="dw-settings-row-sub">
                      在桌面以轻透玻璃形态常驻今日轻单、桌面月历或悬浮胶囊
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {floatingState.visible && (
                      <button
                        type="button"
                        className="dw-btn-ghost"
                        onClick={async () => {
                          try {
                            const next = await resetFloatingPosition();
                            onFloatingStateChange(next);
                            onNotify("已将桌面浮窗回正到主屏右上安全区");
                          } catch (err) {
                            onNotify(`重置位置失败：${String(err)}`, true);
                          }
                        }}
                      >
                        重置位置
                      </button>
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={floatingState.visible}
                      onClick={async () => {
                        try {
                          const next = await setFloatingVisible(!floatingState.visible);
                          onFloatingStateChange(next);
                          onNotify(next.visible ? "已开启桌面浮窗" : "已隐藏桌面浮窗");
                        } catch (err) {
                          onNotify(`切换桌面浮窗失败：${String(err)}`, true);
                        }
                      }}
                      className={`sw-track${floatingState.visible ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>
                </div>

                {floatingState.visible && (
                  <>
                    <div className="dw-settings-row">
                      <div>
                        <div className="dw-settings-row-title">启动今序时自动显示桌面浮窗</div>
                        <div className="dw-settings-row-sub">配合开机启动，登录后直接呈现桌面轻单或月历</div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={floatingState.launchOnStart}
                        onClick={async () => {
                          try {
                            const next = await setFloatingLaunchOnStart(!floatingState.launchOnStart);
                            onFloatingStateChange(next);
                            onNotify(next.launchOnStart ? "已开启启动时自动显示桌面浮窗" : "已关闭启动时自动显示桌面浮窗");
                          } catch (err) {
                            onNotify(`保存设置失败：${String(err)}`, true);
                          }
                        }}
                        className={`sw-track${floatingState.launchOnStart ? " on" : ""}`}
                      >
                        <div className="sw-thumb" />
                      </button>
                    </div>

                    <div className="dw-settings-row">
                      <div>
                        <div className="dw-settings-row-title">浮窗视图形态</div>
                        <div className="dw-settings-row-sub">也可在浮窗顶部或系统托盘菜单随时切换</div>
                      </div>
                      <FluentSelect<FloatingView>
                        ariaLabel="浮窗视图形态"
                        style={{ width: 176 }}
                        value={floatingState.view}
                        onChange={async (v) => {
                          try {
                            const next = await setFloatingView(v);
                            onFloatingStateChange(next);
                          } catch (err) {
                            onNotify(`切换形态失败：${String(err)}`, true);
                          }
                        }}
                        options={[
                          { value: "today", label: "今日轻单" },
                          { value: "month-compact", label: "紧凑月历" },
                          { value: "month-board", label: "桌面大月历" },
                          { value: "capsule", label: "悬浮胶囊" },
                        ]}
                      />
                    </div>

                    <div className="dw-settings-row">
                      <div>
                        <div className="dw-settings-row-title">浮窗外观模式</div>
                        <div className="dw-settings-row-sub">独立设置桌面浮窗玻璃外观，或自动跟随主应用深浅模式</div>
                      </div>
                      <FluentSelect<FloatingTheme>
                        ariaLabel="浮窗外观模式"
                        style={{ width: 176 }}
                        value={floatingState.theme}
                        onChange={async (v) => {
                          try {
                            const next = await setFloatingTheme(v);
                            onFloatingStateChange(next);
                            onNotify(
                              v === "follow_main"
                                ? "桌面浮窗已设为跟随主应用外观"
                                : v === "dark"
                                  ? "桌面浮窗已切换为暗色模式"
                                  : "桌面浮窗已切换为浅色模式",
                            );
                          } catch (err) {
                            onNotify(`切换浮窗外观模式失败：${String(err)}`, true);
                          }
                        }}
                        options={[
                          { value: "follow_main", label: "跟随主应用" },
                          { value: "light", label: "浅色模式" },
                          { value: "dark", label: "暗色模式" },
                        ]}
                      />
                    </div>

                    <div className="dw-settings-row">
                      <div>
                        <div className="dw-settings-row-title">显示层级</div>
                        <div className="dw-settings-row-sub">置顶悬浮压在窗口上方；贴靠桌面留在壁纸层且 Win+D 保留</div>
                      </div>
                      <FluentSelect<FloatingLayer>
                        ariaLabel="显示层级"
                        style={{ width: 176 }}
                        value={floatingState.layer}
                        onChange={async (v) => {
                          try {
                            const next = await setFloatingLayer(v);
                            onFloatingStateChange(next);
                            onNotify(v === "desktop" ? "浮窗已切换为贴靠桌面层" : "浮窗已切换为置顶悬浮");
                          } catch (err) {
                            onNotify(`切换层级失败：${String(err)}`, true);
                          }
                        }}
                        options={[
                          { value: "top", label: "置顶悬浮" },
                          { value: "desktop", label: "贴靠桌面" },
                        ]}
                      />
                    </div>

                    <div className="dw-settings-row">
                      <div>
                        <div className="dw-settings-row-title">边缘吸附与自动收起</div>
                        <div className="dw-settings-row-sub">
                          拖至屏幕左、右或顶部外边缘自动吸附；置顶悬浮与贴靠桌面均支持自动收起为细条，鼠标靠边平滑展开
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={floatingState.edgeSnap}
                        onClick={async () => {
                          try {
                            const next = await setFloatingEdgeSnap(!floatingState.edgeSnap);
                            onFloatingStateChange(next);
                            onNotify(next.edgeSnap ? "已开启悬浮框边缘吸附与自动收起" : "已关闭悬浮框边缘吸附与自动收起");
                          } catch (err) {
                            onNotify(`保存边缘吸附设置失败：${String(err)}`, true);
                          }
                        }}
                        className={`sw-track${floatingState.edgeSnap ? " on" : ""}`}
                      >
                        <div className="sw-thumb" />
                      </button>
                    </div>

                    <FloatingShortcutSetting shortcut={floatingState.shortcut} onChange={onFloatingStateChange} onNotify={onNotify} />
                  </>
                )}
              </div>
            )}

            {activeSection === "notifications" && (
              /* 6. Desktop Reminders & System */
              <div className="dw-settings-card">
                <div className="dw-settings-card-title">提醒与系统</div>

                <div className="dw-settings-row">
                  <div>
                    <div className="dw-settings-row-title">任务桌面通知</div>
                    <div className="dw-settings-row-sub">
                      关闭后不再弹出任务开始前、结束前及稍后提醒的 Windows 通知
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.reminderEnabled}
                    disabled={savingSettings}
                    onClick={() => onUpdateSetting("reminderEnabled", !settings.reminderEnabled)}
                    className={`sw-track${settings.reminderEnabled ? " on" : ""}`}
                  >
                    <div className="sw-thumb" />
                  </button>
                </div>

                <div className="dw-settings-row" style={settings.reminderEnabled ? undefined : { opacity: 0.56 }}>
                  <div>
                    <div className="dw-settings-row-title">日程提前提醒</div>
                    <div className="dw-settings-row-sub">
                      {settings.reminderEnabled
                        ? "已安排时间的普通任务、子任务和重复事项，都会在开始前和结束前触发 Windows 通知"
                        : "已关闭任务桌面通知，重新开启后将恢复此提前时长"}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <FluentSelect<number>
                      ariaLabel="日程提前提醒"
                      style={{ width: 156 }}
                      value={settings.taskLeadMinutes}
                      disabled={savingSettings || !settings.reminderEnabled}
                      onChange={(v) => onUpdateSetting("taskLeadMinutes", v)}
                      options={[
                        { value: 5, label: "提前 5 分钟（推荐）" },
                        { value: 10, label: "提前 10 分钟" },
                        { value: 15, label: "提前 15 分钟" },
                        { value: 30, label: "提前 30 分钟" },
                        { value: 60, label: "提前 60 分钟" },
                        ...([5, 10, 15, 30, 60].includes(settings.taskLeadMinutes)
                          ? []
                          : [{ value: settings.taskLeadMinutes, label: `提前 ${settings.taskLeadMinutes} 分钟` }]),
                      ]}
                    />
                    <button
                      type="button"
                      className="dw-btn-ghost"
                      disabled={!settings.reminderEnabled}
                      onClick={() => void handleTestNotification()}
                    >
                      测试通知
                    </button>
                  </div>
                </div>

                <div className="dw-settings-row">
                  <div>
                    <div className="dw-settings-row-title">开机启动</div>
                    <div className="dw-settings-row-sub">登录 Windows 后自动在后台运行</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autostart}
                    onClick={() => void handleToggleAutostart()}
                    className={`sw-track${autostart ? " on" : ""}`}
                  >
                    <div className="sw-thumb" />
                  </button>
                </div>

                <div className="dw-settings-row">
                  <div>
                    <div className="dw-settings-row-title">关闭窗口时最小化到托盘</div>
                    <div className="dw-settings-row-sub">点击右上角关闭后驻留系统托盘以保持定时提醒</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.closeToTray}
                    disabled={savingSettings}
                    onClick={() => onUpdateSetting("closeToTray", !settings.closeToTray)}
                    className={`sw-track${settings.closeToTray ? " on" : ""}`}
                  >
                    <div className="sw-thumb" />
                  </button>
                </div>
              </div>
            )}

            {activeSection === "mcp" && (
              /* 7. Local MCP Server */
              <McpSettingsCard onNotify={onNotify} />
            )}

            {activeSection === "about" && (
              /* 8. About & App Updates */
              <div className="dw-settings-card dw-about-card">
                <div className="dw-about-hero">
                  <div className="dw-about-brand">
                    <div className="dw-about-logo">
                      <Logo />
                    </div>
                    <div className="dw-about-identity">
                      <div className="dw-about-name-row">
                        <h3 className="dw-about-name">
                          今序<CopySeparator /><span lang="en">Dayweave</span>
                        </h3>
                        <span className="dw-about-version font-mono tabular-nums">
                          {appUpdate.info?.version
                            ? appUpdate.info.version.startsWith("v")
                              ? appUpdate.info.version
                              : `v${appUpdate.info.version}`
                            : "—"}
                        </span>
                      </div>
                      <div className="dw-about-meta">
                        <span>让今天，井然有序</span>
                        <CopySeparator />
                        <span>
                          本机数据 <code className="dw-about-db font-mono">dayweave.sqlite3</code>
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="dw-btn-ghost dw-about-github-btn"
                    onClick={() => {
                      void openProjectHomepage().catch(() => onNotify("无法打开 GitHub 项目主页，请稍后重试", true));
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.36 1.12 2.94.86.09-.67.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05a9.3 9.3 0 0 1 5 0c1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2z" />
                    </svg>
                    <span>在 GitHub 查看</span>
                    <svg className="dw-about-ext" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M7 17L17 7" />
                      <path d="M9 7h8v8" />
                    </svg>
                  </button>
                </div>

                <AppUpdateSettings
                  update={appUpdate}
                  autoCheck={settings.autoCheckAppUpdates}
                  disabled={savingSettings}
                  hasUnsavedWork={hasUnsavedWork}
                  onUpdateSetting={onUpdateSetting}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {deleteTagTarget && (
        <dialog
          ref={deleteDialogRef}
          className="dw-modal"
          aria-labelledby="dw-delete-tag-title"
          aria-describedby="dw-delete-tag-desc"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation();
          }}
          onCancel={(e) => {
            if (deleteTagAttempt.pending.current) e.preventDefault();
          }}
          onClose={() => {
            if (deleteTagAttempt.pending.current) return;
            setDeleteTagTarget(null);
            setDeleteTagFailed(false);
          }}
        >
          <div className="dw-modal-header">
            <span className="dw-modal-title" id="dw-delete-tag-title">
              删除标签？
            </span>
          </div>
          <div className="dw-modal-form">
            <p id="dw-delete-tag-desc" style={{ margin: 0, overflowWrap: "anywhere" }}>
              {deleteTagTarget.count > 0
                ? `将删除标签「#${deleteTagTarget.tag.name}」，关联的 ${deleteTagTarget.count} 项任务及对应草稿、重复规则将变为无标签。此操作无法撤销。`
                : `将删除标签「#${deleteTagTarget.tag.name}」，对应草稿和重复规则中的该标签也会一并清除。此操作无法撤销。`}
            </p>
            {deleteTagFailed && (
              <p role="alert" style={{ margin: 0, color: "var(--w-rose-text)" }}>
                删除未完成，请重试或取消。
              </p>
            )}
            <div className="dw-modal-footer">
              <button
                type="button"
                className="dw-btn-ghost"
                autoFocus
                disabled={deleteTagAttempt.saving}
                onClick={() => {
                  deleteDialogRef.current?.close();
                  setDeleteTagTarget(null);
                  setDeleteTagFailed(false);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="dw-btn-danger-outline"
                disabled={deleteTagAttempt.saving}
                onClick={async () => {
                  if (!deleteTagTarget || deleteTagAttempt.pending.current) return;
                  setDeleteTagFailed(false);
                  if (await deleteTagAttempt.save(() => onDeleteTag(deleteTagTarget.tag.id))) {
                    deleteDialogRef.current?.close();
                    setDeleteTagTarget(null);
                    setDeleteTagFailed(false);
                  } else {
                    setDeleteTagFailed(true);
                  }
                }}
              >
                确认删除
              </button>
            </div>
          </div>
        </dialog>
      )}
    </main>
  );
}
