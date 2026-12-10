export const DEFAULT_NEW_TASK_SHORTCUT = "Ctrl+N";

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift"] as const;
export type LocalShortcutModifier = (typeof MODIFIER_ORDER)[number];

const RESERVED_CHORDS = new Set([
  "Ctrl+A",
  "Ctrl+C",
  "Ctrl+F",
  "Ctrl+L",
  "Ctrl+P",
  "Ctrl+R",
  "Ctrl+S",
  "Ctrl+T",
  "Ctrl+V",
  "Ctrl+W",
  "Ctrl+X",
  "Ctrl+Y",
  "Ctrl+Z",
  "Ctrl+Shift+I",
  "Ctrl+Shift+R",
  "Ctrl+Shift+T",
  "Ctrl+Shift+W",
  "Ctrl+Shift+Z",
  "Alt+F4",
]);

function isSupportedMainKey(key: string): boolean {
  return /^[A-Z0-9]$/.test(key) || /^F(?:[1-9]|1[01])$/.test(key);
}

export function canonicalizeLocalShortcut(raw: string): string | null {
  const parts = raw
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;

  const mods = new Set<LocalShortcutModifier>();
  let mainKey = "";
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "ctrl" || lower === "control") {
      mods.add("Ctrl");
    } else if (lower === "alt") {
      mods.add("Alt");
    } else if (lower === "shift") {
      mods.add("Shift");
    } else if (lower === "win" || lower === "meta" || lower === "cmd" || lower === "command") {
      return null;
    } else {
      const upper = part.toUpperCase();
      if (mainKey || !isSupportedMainKey(upper)) return null;
      mainKey = upper;
    }
  }

  // Require at least Ctrl or Alt so Shift+Letter never hijacks typing.
  if (!mainKey || (!mods.has("Ctrl") && !mods.has("Alt"))) return null;
  const ordered = MODIFIER_ORDER.filter((mod) => mods.has(mod));
  return [...ordered, mainKey].join("+");
}

export function validateNewTaskShortcut(
  raw: string,
  floatingShortcut = "",
): { ok: true; normalized: string } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, normalized: "" };
  }
  const normalized = canonicalizeLocalShortcut(trimmed);
  if (!normalized) {
    return { ok: false, reason: "请使用 Ctrl 或 Alt（可加 Shift）搭配字母、数字或 F1–F11。" };
  }
  if (RESERVED_CHORDS.has(normalized)) {
    return { ok: false, reason: "该组合键已用于编辑、保存或窗口操作，请换一组。" };
  }
  const normalizedFloating = floatingShortcut.trim()
    ? floatingShortcut
        .split("+")
        .map((p) => p.trim())
        .filter(Boolean)
        .join("+")
    : "";
  if (normalizedFloating && normalizedFloating.toLowerCase() === normalized.toLowerCase()) {
    return { ok: false, reason: "该快捷键已用于桌面浮窗全局呼出，请换一组。" };
  }
  return { ok: true, normalized };
}

export function normalizeNewTaskShortcut(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_NEW_TASK_SHORTCUT;
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const checked = validateNewTaskShortcut(trimmed);
  return checked.ok ? checked.normalized : DEFAULT_NEW_TASK_SHORTCUT;
}

export function resolveLocalShortcutMainKey(event: {
  key: string;
  code: string;
  location?: number;
}): string {
  if (event.location === 3) return ""; // Ignore Numpad keys
  if (/^[a-z0-9]$/i.test(event.key)) return event.key.toUpperCase();
  if (/^F(?:[1-9]|1[01])$/i.test(event.key)) return event.key.toUpperCase();
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
  if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  if (/^F(?:[1-9]|1[01])$/.test(event.code)) return event.code;
  return "";
}

export function eventToNewTaskShortcut(event: {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  key: string;
  code: string;
  location?: number;
}): string {
  if (event.metaKey) return "";
  const mainKey = resolveLocalShortcutMainKey(event);
  if (!mainKey) return "";
  const mods: LocalShortcutModifier[] = [];
  if (event.ctrlKey) mods.push("Ctrl");
  if (event.altKey) mods.push("Alt");
  if (event.shiftKey) mods.push("Shift");
  if (!mods.includes("Ctrl") && !mods.includes("Alt")) return "";
  return [...mods, mainKey].join("+");
}

export function matchesNewTaskShortcut(
  event: {
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
    key: string;
    code: string;
    location?: number;
  },
  shortcut: string,
): boolean {
  if (!shortcut) return false;
  const normalized = canonicalizeLocalShortcut(shortcut);
  if (!normalized) return false;
  // Support Cmd on macOS only for Ctrl-based chords if someone tests on macOS, while staying strict on Windows.
  const pressed = eventToNewTaskShortcut({
    ctrlKey: event.ctrlKey || (event.metaKey && !event.altKey),
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    metaKey: false,
    key: event.key,
    code: event.code,
    location: event.location,
  });
  return pressed === normalized;
}

export function isShortcutRecorderTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('[data-shortcut-recorder="true"]'));
}
