// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { checkWindow, overlaps } from "../../src/plan/window";

const win = { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" };

// from the workbench's runner test "a malformed window, or one whose from is after its to, is refused and writes nothing"
test("a malformed window, or one whose from is after its to, is refused", () => {
  const bad: unknown[] = [
    { from: "last tuesday", to: "now" }, { from: "2026-01-01T00:00:00Z", to: null }, { from: "2026-01-01T00:00:00.000+01:00", to: null },
    { from: "2026-02-30T00:00:00.000Z", to: null }, { from: 1767225600000, to: null }, { from: null }, null,
    { from: "2026-02-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" },
  ];
  for (const window of bad) expect(typeof checkWindow(window), JSON.stringify(window)).toBe("string");
  expect(checkWindow(null)).toBe("the window must have a from and a to (each a timestamp or null)");
  expect(checkWindow({ from: "last tuesday", to: null })).toBe("the window's from must be null or a UTC timestamp like 2026-11-20T00:00:00.000Z");
  expect(checkWindow({ from: null, to: "now" })).toBe("the window's to must be null or a UTC timestamp like 2026-11-20T00:00:00.000Z");
  expect(checkWindow({ from: win.to, to: win.from })).toBe("the window's from is later than its to");
  // an instant window and open ends are fine
  expect(checkWindow({ from: win.from, to: win.from })).toEqual({ from: win.from, to: win.from });
  expect(checkWindow({ from: null, to: null })).toEqual({ from: null, to: null });
  expect(checkWindow(win)).toEqual(win);
});

// from the workbench's runner test "a quality note overlapping the window is attached to the card"
test("a quality note overlaps a window that shares any of its range; an open end overlaps everything", () => {
  const note = { from: "2026-01-10", to: "2026-01-12" };
  expect(overlaps(note, win)).toBe(true);
  expect(overlaps(note, { from: "2026-03-01T00:00:00.000Z", to: "2026-04-01T00:00:00.000Z" })).toBe(false);
  expect(overlaps(note, { from: null, to: null })).toBe(true);
  expect(overlaps({ from: null, to: null }, win)).toBe(true);
  expect(overlaps({ from: "not a date", to: "nor this" }, win)).toBe(true);
});
