import assert from "node:assert/strict";
import test from "node:test";
import {
  computeFloatingSurfaceAlphas,
  formatPrimaryShortcut,
  formatRedoShortcut,
  formatShortcutDisplay,
  formatShortcutKeycap,
  getOsDisplayName,
  isMacOS,
} from "./platform.ts";

test("isMacOS detects macOS browsers and defaults false on Windows or Node", () => {
  assert.equal(isMacOS({ platform: "MacIntel" }), true);
  assert.equal(isMacOS({ userAgentData: { platform: "macOS" }, platform: "Win32" }), true);
  assert.equal(isMacOS({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }), true);
  assert.equal(isMacOS({ platform: "Win32", userAgent: "Windows NT 10.0" }), false);
  assert.equal(isMacOS({ platform: "Linux x86_64", userAgent: "Node.js/22" }), false);
  assert.equal(getOsDisplayName(true), "macOS");
  assert.equal(getOsDisplayName(false), "Windows");
});

test("shortcut formatting adapts modifier labels for macOS while keeping Windows unchanged", () => {
  assert.equal(formatPrimaryShortcut("S", false), "Ctrl+S");
  assert.equal(formatPrimaryShortcut("S", true), "⌘S");
  assert.equal(formatRedoShortcut(false), "Ctrl+Y");
  assert.equal(formatRedoShortcut(true), "⌘⇧Z");

  assert.equal(formatShortcutDisplay("Ctrl+Alt+D", false), "Ctrl+Alt+D");
  assert.equal(formatShortcutDisplay("Ctrl+Alt+D", true), "⌃+⌥+D");
  assert.equal(formatShortcutDisplay("Win+Shift+K", true), "⌘+⇧+K");

  assert.equal(formatShortcutDisplay("Ctrl+N", true, { localPrimary: true }), "⌘+N");
  assert.equal(formatShortcutDisplay("Ctrl+Shift+N", true, { localPrimary: true }), "⌘+⇧+N");
  assert.equal(formatShortcutDisplay("Ctrl+Alt+N", true, { localPrimary: true }), "⌃+⌥+N");
  assert.equal(formatShortcutKeycap("Alt", true), "⌥");
  assert.equal(formatShortcutKeycap("Alt", false), "Alt");
});

import { isReservedShortcutChord, localShortcutForPlatform, matchesNewTaskShortcut, normalizeNewTaskShortcut, validateNewTaskShortcut } from "./newTaskShortcut.ts";

test("local shortcuts compare, probe and match physical keys on each OS", () => {
  const cmdN = { key: "n", code: "KeyN", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false };
  assert.equal(localShortcutForPlatform("Ctrl+Shift+N", true), "Shift+Win+N");
  assert.equal(validateNewTaskShortcut("Ctrl+N", "Cmd+N", true).ok, false);
  assert.equal(validateNewTaskShortcut("Ctrl+N", "Ctrl+N", true).ok, true);
  assert.equal(validateNewTaskShortcut("Ctrl+Q", "", true).ok, false);
  assert.equal(normalizeNewTaskShortcut("Ctrl+Q", true), "Ctrl+N");
  assert.equal(normalizeNewTaskShortcut("Ctrl+Q", false), "Ctrl+Q");
  assert.equal(validateNewTaskShortcut("Ctrl+C", "", true).ok, false);
  assert.equal(matchesNewTaskShortcut(cmdN, "Ctrl+N", true), true);
  assert.equal(matchesNewTaskShortcut(cmdN, "Ctrl+N", false), false);
  assert.equal(matchesNewTaskShortcut({ ...cmdN, ctrlKey: true }, "Ctrl+N", true), false);
  const ctrlAltD = { ...cmdN, key: "d", metaKey: false, ctrlKey: true, altKey: true };
  assert.equal(matchesNewTaskShortcut(ctrlAltD, "Ctrl+Alt+D", true), true);
  assert.equal(validateNewTaskShortcut("Ctrl+Alt+D", "Ctrl+Alt+D", true).ok, false);
});

test("macOS reserved global chords are blocked only on macOS", () => {
  assert.equal(isReservedShortcutChord("Win+Q", true), true);
  assert.equal(isReservedShortcutChord("Cmd+C", true), true);
  assert.equal(isReservedShortcutChord("Shift+Cmd+Z", true), true);
  assert.equal(isReservedShortcutChord("Win+H", true), true);
  assert.equal(isReservedShortcutChord("Win+Tab", true), true);
  assert.equal(isReservedShortcutChord("Win+Q", false), false);
  assert.equal(isReservedShortcutChord("Ctrl+Alt+D", true), false);
  assert.equal(isReservedShortcutChord("Win+Shift+D", true), false);
});

test("floating surface alpha calibration keeps Windows unchanged and lightens macOS desktop veil", () => {
  // Windows desktop (exact legacy Acrylic curve preserved)
  const winLightDefault = computeFloatingSurfaceAlphas(16, false, true, false);
  assert.equal(winLightDefault.base.toFixed(2), "0.14");
  assert.equal(winLightDefault.hover.toFixed(2), "0.28");

  const winDarkDefault = computeFloatingSurfaceAlphas(16, true, true, false);
  assert.equal(winDarkDefault.base.toFixed(2), (0.34 + (16 / 75) * 0.34).toFixed(2));
  assert.equal(winDarkDefault.hover.toFixed(2), Math.min(0.78, winDarkDefault.base + 0.12).toFixed(2));

  // macOS desktop starts airy at 0% and scales smoothly up to 75%
  const macLightZero = computeFloatingSurfaceAlphas(0, false, true, true);
  const macLightDefault = computeFloatingSurfaceAlphas(16, false, true, true);
  const macLightMax = computeFloatingSurfaceAlphas(75, false, true, true);
  assert.equal(macLightZero.base, 0);
  assert.ok(macLightDefault.base > macLightZero.base && macLightDefault.base < 0.16);
  assert.ok(macLightMax.base > 0.5 && macLightMax.base <= 0.6);
  assert.ok(macLightDefault.hover > macLightDefault.base);

  const macDarkZero = computeFloatingSurfaceAlphas(0, true, true, true);
  const macDarkDefault = computeFloatingSurfaceAlphas(16, true, true, true);
  const macDarkMax = computeFloatingSurfaceAlphas(75, true, true, true);
  assert.ok(macDarkZero.base <= 0.05);
  assert.ok(macDarkDefault.base < winDarkDefault.base);
  assert.ok(macDarkMax.base > macDarkDefault.base && macDarkMax.base <= 0.6);
  assert.ok(macDarkDefault.hover > macDarkDefault.base);

  // Web preview (non-desktop) uses identical opaque fallback regardless of OS
  assert.deepEqual(
    computeFloatingSurfaceAlphas(16, true, false, true),
    computeFloatingSurfaceAlphas(16, true, false, false),
  );
  assert.deepEqual(
    computeFloatingSurfaceAlphas(16, false, false, true),
    computeFloatingSurfaceAlphas(16, false, false, false),
  );
});
