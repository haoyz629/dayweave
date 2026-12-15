import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { FloatingApp } from "./components/FloatingApp";
import { PomodoroWindowApp } from "./components/PomodoroWindowApp";
import "./assets/fonts/fonts.css";
import "./styles/tokens.css";
import "./styles/controls.css";
import "./styles/shell.css";
import "./styles/workbench.css";
import "./styles/overlays.css";
import "./styles/modules.css";
import "./styles/insights.css";
import "./styles/focus-history.css";
import "./styles/floating.css";
import "./styles/pomodoro-window.css";

type WindowKind = "main" | "floating" | "pomodoro";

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

if (windowKind === "floating" || windowKind === "pomodoro") {
  if (windowKind === "floating") {
    document.documentElement.removeAttribute("data-theme");
  }
  document.documentElement.classList.add("dw-floating-doc");
  document.body.classList.add("dw-floating-doc");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {windowKind === "pomodoro" ? (
      <PomodoroWindowApp />
    ) : windowKind === "floating" ? (
      <FloatingApp />
    ) : (
      <App />
    )}
  </StrictMode>,
);
