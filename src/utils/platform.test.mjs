import assert from "node:assert/strict";
import test from "node:test";
import {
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

import { isReservedShortcutChord } from "./newTaskShortcut.ts";

test("macOS reserved global chords are blocked only on macOS", () => {
  assert.equal(isReservedShortcutChord("Win+Q", true), true);
  assert.equal(isReservedShortcutChord("Win+H", true), true);
  assert.equal(isReservedShortcutChord("Win+Tab", true), true);
  assert.equal(isReservedShortcutChord("Win+Q", false), false);
  assert.equal(isReservedShortcutChord("Ctrl+Alt+D", true), false);
  assert.equal(isReservedShortcutChord("Win+Shift+D", true), false);
});
