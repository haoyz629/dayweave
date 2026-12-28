import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { FloatingApp } from "./components/FloatingApp";
import { PomodoroWindowApp } from "./components/PomodoroWindowApp";
import { isMacOS } from "./utils/platform";
import "./assets/fonts/fonts.css";
import "./styles/tokens.css";
import "./styles/controls.css";
import "./styles/shell.css";
import "./styles/workbench.css";
import "./styles/overlays.css";
import "./styles/modules.css";
import "./styles/notes.css";
import "./styles/insights.css";
import "./styles/focus-history.css";
import "./styles/floating.css";
import "./styles/pomodoro-window.css";
import "./styles/capture-notes.css";
import "./styles/trash.css";

type WindowKind = "main" | "floating" | "pomodoro";

class WindowErrorBoundary extends Component<
  { windowKind: WindowKind; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[dayweave:${this.props.windowKind}] uncaught render error`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const isSubWindow = this.props.windowKind !== "main";
    return (
      <div
        role="alert"
        style={{
          boxSizing: "border-box",
          width: "100%",
          height: "100%",
          padding: isSubWindow ? "12px" : "24px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: 320,
            padding: "14px 16px",
            borderRadius: "var(--w-radius-lg, 12px)",
            background: "var(--w-surface-float, var(--w-card, #1c1c1e))",
            border: "1px solid var(--w-card-border, rgba(128,128,128,0.28))",
            color: "var(--w-text, #f5f5f7)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            boxShadow: "0 10px 24px rgba(0, 0, 0, 0.24)",
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600 }}>界面遇到异常，已自动拦截</div>
          <div
            style={{
              fontSize: 12,
              color: "var(--w-text-2, #a1a1aa)",
              wordBreak: "break-word",
              lineHeight: 1.5,
            }}
          >
            {this.state.error.message || "渲染异常"}
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              style={{
                padding: "5px 10px",
                borderRadius: "var(--w-radius-sm, 6px)",
                border: "1px solid var(--w-border, rgba(128,128,128,0.3))",
                background: "transparent",
                color: "var(--w-text, #f5f5f7)",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              重试渲染
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: "5px 10px",
                borderRadius: "var(--w-radius-sm, 6px)",
                border: "none",
                background: "var(--w-btn-primary-bg, var(--w-accent, #286df2))",
                color: "var(--w-btn-primary-on, var(--w-accent-on, #ffffff))",
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              重新加载
            </button>
          </div>
        </div>
      </div>
    );
  }
}

function detectWindowKind(): WindowKind {
  if (typeof window !== "undefined") {
    const winObj = window as unknown as {
      __DAYWEAVE_FLOATING_WINDOW__?: boolean;
      __DAYWEAVE_POMODORO_WINDOW__?: boolean;
    };
    const param = new URLSearchParams(window.location.search).get("window");
    if (winObj.__DAYWEAVE_POMODORO_WINDOW__ || param === "pomodoro") return "pomodoro";
    if (winObj.__DAYWEAVE_FLOATING_WINDOW__ || param === "floating") return "floating";
  }
  try {
    if ("__TAURI_INTERNALS__" in window) {
      const label = getCurrentWindow().label;
      if (label === "pomodoro") return "pomodoro";
      if (label === "floating") return "floating";
    }
  } catch {
    // Fallback to main workbench in non-desktop environments
  }
  return "main";
}

const windowKind = detectWindowKind();

window.addEventListener(
  "contextmenu",
  (event) => {
    event.preventDefault();
  },
  true,
);

// On macOS WebKit/WKWebView, track pointer vs keyboard input modality so auto-focused
// confirmation dialog Cancel buttons never show a focus ring when opened by mouse/trackpad,
// while preserving native Chromium `:focus-visible` behavior unchanged on Windows.
if (isMacOS()) {
  const setFocusModality = (modality: "pointer" | "keyboard") => {
    if (document.documentElement.dataset.focusModality !== modality) {
      document.documentElement.dataset.focusModality = modality;
    }
  };
  setFocusModality("pointer");
  window.addEventListener("pointerdown", () => setFocusModality("pointer"), true);
  window.addEventListener("mousedown", () => setFocusModality("pointer"), true);
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        event.key === "Tab" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        setFocusModality("keyboard");
      }
    },
    true,
  );
}

if (windowKind === "floating" || windowKind === "pomodoro") {
  if (windowKind === "floating") {
    document.documentElement.removeAttribute("data-theme");
  }
  document.documentElement.classList.add("dw-floating-doc");
  document.body.classList.add("dw-floating-doc");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WindowErrorBoundary windowKind={windowKind}>
      {windowKind === "pomodoro" ? (
        <PomodoroWindowApp />
      ) : windowKind === "floating" ? (
        <FloatingApp />
      ) : (
        <App />
      )}
    </WindowErrorBoundary>
  </StrictMode>,
);
