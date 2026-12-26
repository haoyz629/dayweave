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
