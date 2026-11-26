// SPDX-License-Identifier: Apache-2.0
import { isPlainObject } from "../base/canonical";
import { isUtcTimestamp } from "../connectors/shared";
import type { TimeWindow } from "../types";

/** True when a quality note's range overlaps the window. An open end overlaps everything; an unreadable date is treated as overlapping. */
export function overlaps(note: { from: string | null; to: string | null }, w: TimeWindow): boolean {
  const before = (a: string | null, b: string | null): boolean => {
    if (a === null || b === null) return true;
    const x = Date.parse(a), y = Date.parse(b);
    return Number.isNaN(x) || Number.isNaN(y) || x < y;
  };
  return before(w.from, note.to) && before(note.from, w.to);
}

export function checkWindow(w: unknown): TimeWindow | string {
  if (!isPlainObject(w) || !Object.hasOwn(w, "from") || !Object.hasOwn(w, "to")) return "the window must have a from and a to (each a timestamp or null)";
  const { from, to } = w as { from: unknown; to: unknown };
  for (const [end, v] of [["from", from], ["to", to]] as const) {
    if (v !== null && !isUtcTimestamp(v)) return `the window's ${end} must be null or a UTC timestamp like 2026-11-20T00:00:00.000Z`;
  }
  if (typeof from === "string" && typeof to === "string" && Date.parse(from) > Date.parse(to)) return "the window's from is later than its to";
  return { from: from as string | null, to: to as string | null };
}
