import { useEffect, useState } from "react";
import type { FloatingTheme, ResolvedTheme, ThemeMode } from "../types/dayweave";

export const THEME_BOOT_STORAGE_KEY = "dayweave.theme_boot";
export const THEME_CYCLE_ORDER: readonly ThemeMode[] = ["system", "light", "dark"];
export const THEME_MODE_LABELS: Record<ThemeMode, string> = {
  system: "跟随系统",
  light: "浅色模式",
  dark: "暗色模式",
};
export const FLOATING_THEME_CYCLE_ORDER: readonly FloatingTheme[] = ["follow_main", "light", "dark"];
export const FLOATING_THEME_LABELS: Record<FloatingTheme, string> = {
  follow_main: "跟随主应用",
  light: "浅色模式",
  dark: "暗色模式",
};

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  const index = THEME_CYCLE_ORDER.indexOf(mode);
  return THEME_CYCLE_ORDER[(index === -1 ? 0 : index + 1) % THEME_CYCLE_ORDER.length];
}

export function nextFloatingTheme(theme: FloatingTheme): FloatingTheme {
  const index = FLOATING_THEME_CYCLE_ORDER.indexOf(theme);
  return FLOATING_THEME_CYCLE_ORDER[(index === -1 ? 0 : index + 1) % FLOATING_THEME_CYCLE_ORDER.length];
}

export function normalizeThemeMode(raw: unknown): ThemeMode {
  if (raw === "dark") return "dark";
  if (raw === "system") return "system";
  return "light";
}

export function normalizeFloatingTheme(raw: unknown): FloatingTheme {
  if (raw === "dark") return "dark";
  if (raw === "follow_main") return "follow_main";
  return "light";
}

export function resolveThemeMode(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === "system") {
    return systemPrefersDark ? "dark" : "light";
  }
  return mode === "dark" ? "dark" : "light";
}

export function resolveFloatingTheme(
  floatingTheme: FloatingTheme,
  mainResolved: ResolvedTheme,
): ResolvedTheme {
  if (floatingTheme === "follow_main") {
    return mainResolved;
  }
  return floatingTheme === "dark" ? "dark" : "light";
}

export function readSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function useSystemPrefersDark(): boolean {
  const [prefersDark, setPrefersDark] = useState<boolean>(() => readSystemPrefersDark());

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setPrefersDark(mq.matches);
    sync();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, []);

  return prefersDark;
}

export function applyDocumentTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

export function readThemeBootCache(): ResolvedTheme | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(THEME_BOOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { mode?: unknown; resolved?: unknown };
    if (parsed.mode === "system") {
      return readSystemPrefersDark() ? "dark" : "light";
    }
    if (parsed.mode === "dark" || parsed.resolved === "dark") return "dark";
    if (parsed.mode === "light" || parsed.resolved === "light") return "light";
  } catch {
    // Ignore storage read errors in restricted contexts
  }
  return null;
}

export function writeThemeBootCache(mode: ThemeMode, resolved: ResolvedTheme): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_BOOT_STORAGE_KEY, JSON.stringify({ mode, resolved }));
  } catch {
    // Ignore storage write errors in private or restricted contexts
  }
}
