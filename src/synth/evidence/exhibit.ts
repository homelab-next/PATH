// SPDX-License-Identifier: Apache-2.0
// The hash of an exhibit (slice 24, ruling R4): what an examiner computes over the rows an image of a host holds, in code, so that a copy whose claimed hash differs
// from it is found. PURE: no clock, no environment, no randomness.
import { canonical, type Json } from "../../base/canonical";
import { sha256Hex } from "../../base/hash";
import type { Row } from "../tables";

const text = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The hash of a host's artifact rows: sha256 (lower-case hex) of the rows' canonical text (every row as JSON with its keys sorted, numbers and text as they are),
 * one per line joined with "\n", the rows ordered by ts, then by name, then by their canonical text (so no order of the input moves it). An empty list hashes the empty text.
 */
export function exhibitHash(rows: readonly Row[]): string {
  const lines = rows.map((r) => ({ ts: text(r.ts), name: text(r.name), line: canonical({ ...r } as Json) }));
  lines.sort((a, b) => byString(a.ts, b.ts) || byString(a.name, b.name) || byString(a.line, b.line));
  return sha256Hex(lines.map((x) => x.line).join("\n"));
}

/** The rows an image of `host` taken at `acquiredAt` holds: that host's artifact rows with a time up to and including the acquisition. A row with no readable time is not in the image. */
export function exhibitRows(artifacts: readonly Row[], host: string, acquiredAt: string): Row[] {
  const at = Date.parse(acquiredAt);
  if (!Number.isFinite(at)) return [];
  return artifacts.filter((r) => r.host === host && Date.parse(text(r.ts)) <= at);
}
