import { type ReactNode, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Logo } from "../logo";
import { SyncIndicator } from "./CloudSync";
import { isDesktopRuntime } from "../tauri";
import type { AppModule, CalendarView } from "../types/dayweave";
import { isMacOS } from "../utils/platform";
import { tip } from "./TooltipHost";

interface TitleBarProps {
  activeModule: AppModule;
  calendarView: CalendarView;
  canGoBack: boolean;
  canGoForward: boolean;
  onStepHistory: (step: -1 | 1) => void;
  quickCapture: ReactNode;
  onSwitchCalendarView: (view: CalendarView) => void;
  onError: (message: string) => void;
  onOpenSyncSettings?: () => void;
  pomodoroWidget?: ReactNode;
}

export function TitleBar({
  activeModule,
  calendarView,
  canGoBack,
  canGoForward,
  onStepHistory,
  quickCapture,
  onSwitchCalendarView,
  onError,
  onOpenSyncSettings,
  pomodoroWidget,
}: TitleBarProps) {
  const mac = isMacOS();
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const refresh = async () => {
      const [maxVal, fsVal] = await Promise.all([
        appWindow.isMaximized().catch(() => false),
        mac ? appWindow.isFullscreen().catch(() => false) : Promise.resolve(false),
      ]);
      if (!disposed) {
        setMaximized(maxVal);
        setFullscreen(fsVal);
      }
    };
    void refresh().catch(() => {});
    void appWindow
      .onResized(() => {
        void refresh().catch(() => {});
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [mac]);

  async function runWindowAction(action: "minimize" | "toggleMaximize" | "close" | "startDragging") {
    if (!isDesktopRuntime()) return;
    try {
      const appWindow = getCurrentWindow();
      await appWindow[action]();
      if (action === "toggleMaximize") {
        setMaximized(await appWindow.isMaximized());
      }
    } catch (error) {
      onError(`窗口操作失败：${String(error)}`);
    }
  }

  return (
    <header
      className={`dw-titlebar${mac ? " is-mac" : ""}${fullscreen ? " is-fullscreen" : ""}`}
      aria-label="应用标题栏"
      onMouseDown={(e) => {
        if (
          e.button !== 0 ||
          (e.target as HTMLElement).closest("button, input, form, [role='group'], .dw-tb-pomo-wrap")
        ) {
          return;
        }
        e.preventDefault();
        void runWindowAction(e.detail === 2 ? "toggleMaximize" : "startDragging");
      }}
    >
      {/* Left: Brand */}
      <div className="dw-brand">
        <div className="dw-brand-logo">
          <Logo />
        </div>
        <span className="dw-brand-name">今序 · Dayweave</span>
        <div className="dw-history-nav" role="group" aria-label="浏览历史">
          <button
            type="button"
            aria-label="后退"
            disabled={!canGoBack}
            onClick={() => onStepHistory(-1)}
            {...tip("后退", { side: "bottom" })}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m12 4-8 8 8 8M4 12h16" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="前进"
            disabled={!canGoForward}
            onClick={() => onStepHistory(1)}
            {...tip("前进", { side: "bottom" })}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m12 4 8 8-8 8M20 12H4" />
            </svg>
          </button>
        </div>
      </div>

      {quickCapture}

      {/* Right: Mini Pomodoro + [日 | 周 | 月] Switcher + Windows Caption Controls */}
      <div className="dw-titlebar-right">
        <SyncIndicator onOpenSettings={onOpenSyncSettings} />
        {pomodoroWidget}
        {activeModule === "workbench" && (
          <div className="dw-view-switch" role="group" aria-label="日历视图切换">
            <span
              className={`dw-view-thumb${calendarView === "week" ? " is-week" : calendarView === "month" ? " is-month" : ""}`}
              aria-hidden="true"
            />
            <button
              type="button"
              aria-pressed={calendarView === "day"}
              onClick={() => onSwitchCalendarView("day")}
              className={`dw-view-btn${calendarView === "day" ? " is-active" : ""}`}
            >
              日
            </button>
            <button
              type="button"
              aria-pressed={calendarView === "week"}
              onClick={() => onSwitchCalendarView("week")}
              className={`dw-view-btn${calendarView === "week" ? " is-active" : ""}`}
            >
              周
            </button>
            <button
              type="button"
              aria-pressed={calendarView === "month"}
              onClick={() => onSwitchCalendarView("month")}
              className={`dw-view-btn${calendarView === "month" ? " is-active" : ""}`}
            >
              月
            </button>
          </div>
        )}

        {!mac && (
          <div className="dw-win-controls" role="group" aria-label="窗口控制">
            <button
              type="button"
              className="dw-win-btn"
              aria-label="最小化"
              onClick={() => void runWindowAction("minimize")}
              {...tip("最小化", { side: "bottom" })}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M0.5 5h9" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </button>
            <button
              type="button"
              className="dw-win-btn"
              aria-label={maximized ? "还原窗口" : "最大化"}
              onClick={() => void runWindowAction("toggleMaximize")}
              {...tip(maximized ? "还原窗口" : "最大化", { side: "bottom" })}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                {maximized ? (
                  <path d="M2.5 0.5h7v7M0.5 2.5h7v7h-7z" stroke="currentColor" strokeWidth="1.1" />
                ) : (
                  <rect x="0.8" y="0.8" width="8.4" height="8.4" stroke="currentColor" strokeWidth="1.1" />
                )}
              </svg>
            </button>
            <button
              type="button"
              className="dw-win-btn is-close"
              aria-label="关闭窗口"
              onClick={() => void runWindowAction("close")}
              {...tip("关闭窗口", { side: "bottom" })}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path d="m1 1 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
