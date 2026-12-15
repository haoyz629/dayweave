import test from "node:test";
import assert from "node:assert/strict";
import {
  computeActiveSettingsSection,
  computeSectionTargetScrollTop,
  resolveSettingsSection,
  SETTINGS_SECTION_ORDER,
} from "./settingsScrollSpy.ts";

const sampleSections = [
  { id: "appearance", top: 18, bottom: 208 },
  { id: "holidays", top: 228, bottom: 352 },
  { id: "tags", top: 372, bottom: 626 },
  { id: "timeline", top: 646, bottom: 930 },
  { id: "floating", top: 950, bottom: 1394 },
  { id: "pomodoro", top: 1414, bottom: 1810 },
  { id: "notifications", top: 1830, bottom: 2024 },
  { id: "system", top: 2044, bottom: 2218 },
  { id: "mcp", top: 2238, bottom: 2492 },
  { id: "data", top: 2512, bottom: 2626 },
  { id: "about", top: 2646, bottom: 2880 },
];

test("resolveSettingsSection validates all 11 nodes and maps legacy schedule alias", () => {
  assert.equal(SETTINGS_SECTION_ORDER.length, 11);
  for (const id of SETTINGS_SECTION_ORDER) {
    assert.equal(resolveSettingsSection(id), id);
  }
  assert.equal(resolveSettingsSection("schedule"), "tags");
  assert.equal(resolveSettingsSection("unknown"), "appearance");
  assert.equal(resolveSettingsSection(undefined), "appearance");
});

test("computeSectionTargetScrollTop aligns section top cleanly and detects bottom clamping", () => {
  const mid = computeSectionTargetScrollTop({
    containerScrollTop: 0,
    containerTop: 100,
    sectionTop: 746,
    alignOffset: 16,
    scrollHeight: 2394,
    clientHeight: 600,
  });
  assert.deepEqual(mid, { targetTop: 630, clamped: false });

  const tail = computeSectionTargetScrollTop({
    containerScrollTop: 0,
    containerTop: 100,
    sectionTop: 2196,
    alignOffset: 16,
    scrollHeight: 2394,
    clientHeight: 600,
  });
  assert.deepEqual(tail, { targetTop: 1794, clamped: true });

  const top = computeSectionTargetScrollTop({
    containerScrollTop: 500,
    containerTop: 100,
    sectionTop: -384,
    alignOffset: 16,
    scrollHeight: 2394,
    clientHeight: 600,
  });
  assert.deepEqual(top, { targetTop: 0, clamped: false });

  const clampedNegative = computeSectionTargetScrollTop({
    containerScrollTop: 500,
    containerTop: 100,
    sectionTop: -400,
    alignOffset: 16,
    scrollHeight: 2394,
    clientHeight: 600,
  });
  assert.deepEqual(clampedNegative, { targetTop: 0, clamped: false });
});

test("computeActiveSettingsSection advances monotonically across full scroll range", () => {
  const clientHeight = 600;
  const scrollHeight = 2944;
  const alignOffset = 16;

  assert.equal(
    computeActiveSettingsSection({ sections: sampleSections, scrollTop: 0, clientHeight, scrollHeight, alignOffset }),
    "appearance",
  );

  let prevIdx = 0;
  const seen = new Set();
  const maxScroll = scrollHeight - clientHeight;
  const offsets = [];
  for (let y = 0; y < maxScroll; y += 20) offsets.push(y);
  offsets.push(maxScroll);
  for (const y of offsets) {
    const active = computeActiveSettingsSection({
      sections: sampleSections,
      scrollTop: y,
      clientHeight,
      scrollHeight,
      alignOffset,
    });
    const idx = SETTINGS_SECTION_ORDER.indexOf(active);
    assert.ok(idx >= prevIdx, `expected monotonic index at scrollTop=${y}: ${prevIdx} -> ${idx}`);
    prevIdx = idx;
    seen.add(active);
  }

  assert.equal(
    computeActiveSettingsSection({
      sections: sampleSections,
      scrollTop: scrollHeight - clientHeight,
      clientHeight,
      scrollHeight,
      alignOffset,
    }),
    "about",
  );
  for (const id of ["appearance", "holidays", "tags", "timeline", "floating", "pomodoro", "notifications", "system", "about"]) {
    assert.ok(seen.has(id), `expected scroll-spy to visit section ${id}`);
  }
});
