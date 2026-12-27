export interface NavigatorLike {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
}

export function isMacOS(nav?: NavigatorLike): boolean {
  const source =
    nav ??
    (typeof navigator !== "undefined"
      ? (navigator as NavigatorLike)
      : undefined);
  if (!source) return false;
  const uaPlatform = source.userAgentData?.platform ?? "";
  if (uaPlatform) return /mac/i.test(uaPlatform);
  const platform = source.platform ?? "";
  if (platform) return /mac/i.test(platform);
  const userAgent = source.userAgent ?? "";
  return /Macintosh|Mac OS X/i.test(userAgent);
}

export function getOsDisplayName(mac = isMacOS()): string {
  return mac ? "macOS" : "Windows";
}

export function formatPrimaryShortcut(key: string, mac = isMacOS()): string {
  return mac ? `⌘${key}` : `Ctrl+${key}`;
}

export function formatRedoShortcut(mac = isMacOS()): string {
  return mac ? "⌘⇧Z" : "Ctrl+Y";
}

export function formatShortcutKeycap(
  token: string,
  mac = isMacOS(),
  options?: { localPrimary?: boolean; hasAlt?: boolean },
): string {
  if (!mac) return token;
  const localPrimary = options?.localPrimary ?? false;
  const hasAlt = options?.hasAlt ?? false;
  switch (token) {
    case "Ctrl":
      return localPrimary && !hasAlt ? "⌘" : "⌃";
    case "Alt":
      return "⌥";
    case "Shift":
      return "⇧";
    case "Win":
      return "⌘";
    default:
      return token;
  }
}

export function formatShortcutDisplay(
  chord: string,
  mac = isMacOS(),
  options?: { localPrimary?: boolean },
): string {
  if (!chord || !mac) return chord;
  const parts = chord.split("+").filter(Boolean);
  const hasAlt = parts.includes("Alt");
  return parts
    .map((part) => formatShortcutKeycap(part, true, { localPrimary: options?.localPrimary, hasAlt }))
    .join("+");
}

export interface FloatingSurfaceAlphas {
  base: number;
  hover: number;
}

/**
 * Calibrates the CSS veil opacity layered over the native desktop backdrop.
 * Windows formulas remain unchanged for Win11 SWCA Acrylic; macOS desktop uses
 * lighter curves because `NSVisualEffectMaterial::HUDWindow` at `alphaValue = 1.0`
 * already provides native frosted tinting (~48% light / ~40% dark) over the blur.
 */
export function computeFloatingSurfaceAlphas(
  opacity: number,
  isDark: boolean,
  desktop: boolean,
  mac = isMacOS(),
): FloatingSurfaceAlphas {
  const clamped = Math.max(0, Math.min(75, Number.isFinite(opacity) ? opacity : 0));
  if (desktop && mac) {
    const base = isDark
      ? 0.04 + (clamped / 75) * 0.54
      : (clamped / 75) * 0.56;
    const hover = isDark
      ? Math.min(0.70, base + 0.12)
      : Math.min(0.68, base + 0.14);
    return { base, hover };
  }
  const base = isDark
    ? desktop
      ? 0.34 + (clamped / 75) * 0.34
      : Math.min(0.96, 0.78 + (clamped / 75) * 0.16)
    : desktop
      ? 0.10 + (clamped / 100) * 0.26
      : Math.max(0.32, clamped / 100 + 0.16);
  const hover = isDark
    ? desktop
      ? Math.min(0.78, base + 0.12)
      : Math.min(0.98, base + 0.06)
    : desktop
      ? Math.min(0.40, base + 0.14)
      : Math.min(0.78, base + 0.16);
  return { base, hover };
}
