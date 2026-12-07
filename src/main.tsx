import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { FloatingApp } from "./components/FloatingApp";
import "./assets/fonts/fonts.css";
import "./styles/tokens.css";
import "./styles/controls.css";
import "./styles/shell.css";
import "./styles/workbench.css";
import "./styles/overlays.css";
import "./styles/modules.css";
import "./styles/insights.css";
import "./styles/floating.css";

function detectFloatingWindow(): boolean {
  if (
    (typeof window !== "undefined" &&
      (window as unknown as { __DAYWEAVE_FLOATING_WINDOW__?: boolean }).__DAYWEAVE_FLOATING_WINDOW__) ||
    new URLSearchParams(window.location.search).get("window") === "floating"
  ) {
    return true;
  }
  try {
    if ("__TAURI_INTERNALS__" in window) {
      return getCurrentWindow().label === "floating";
    }
  } catch {
    // Fallback to main workbench in non-desktop environments
  }
  return false;
}

const isFloatingWindow = detectFloatingWindow();

window.addEventListener(
  "contextmenu",
  (event) => {
    event.preventDefault();
  },
  true,
);

if (isFloatingWindow) {
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.classList.add("dw-floating-doc");
  document.body.classList.add("dw-floating-doc");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isFloatingWindow ? <FloatingApp /> : <App />}</StrictMode>,
);
