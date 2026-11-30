// SPDX-License-Identifier: Apache-2.0
// A seeded force-directed layout (Fruchterman-Reingold) and the satellite ring. Pure and browser-safe: no Math.random, no Date. The same
// nodes and edges, in any order, give the same positions, so a reload or a change of view never moves a node.

export const FORCE = { iterations: 300, width: 1000, height: 700, satellites: 12, orbit: 70, columns: 200, r: { type: 18, column: 5, source: 10 } } as const;

export interface ForceNode { key: string; kind: "type" | "column" | "source" }
export interface ForceEdge { from: string; to: string }

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** FNV-1a, 32 bits, over the UTF-16 code units. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: a function that gives numbers in [0, 1) from a 32-bit seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function forceLayout(nodes: readonly ForceNode[], edges: readonly ForceEdge[]): Record<string, [number, number]> {
  const keys = [...new Set(nodes.map((n) => n.key))].sort(byCode);
  const n = keys.length;
  const out: Record<string, [number, number]> = {};
  if (n === 0) return out;
  const { width, height, iterations } = FORCE;
  const index = new Map(keys.map((k, i) => [k, i]));
  const pairs = new Set<string>();
  const links: [number, number][] = [];
  for (const e of edges) {
    const a = index.get(e.from);
    const b = index.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const id = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (pairs.has(id)) continue;
    pairs.add(id);
    links.push([Math.min(a, b), Math.max(a, b)]);
  }
  links.sort((p, q) => p[0] - q[0] || p[1] - q[1]);

  const rand = mulberry32(fnv1a(keys.join("\n")));
  const radius = Math.min(width, height) / 3;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const angle = (2 * Math.PI * i) / n;
    x[i] = width / 2 + radius * Math.cos(angle) + (rand() * 2 - 1);
    y[i] = height / 2 + radius * Math.sin(angle) + (rand() * 2 - 1);
  }
  const k = Math.sqrt((width * height) / n);
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  for (let it = 0; it < iterations; it++) {
    const temp = (width / 10) * (1 - it / iterations);
    dx.fill(0); dy.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let ex = x[i]! - x[j]!;
        let ey = y[i]! - y[j]!;
        let d = Math.hypot(ex, ey);
        if (d < 0.01) { ex = (i % 2 === 0 ? 0.01 : -0.01); ey = 0.01; d = Math.hypot(ex, ey); }
        const f = (k * k) / d / d;
        dx[i] = dx[i]! + ex * f; dy[i] = dy[i]! + ey * f;
        dx[j] = dx[j]! - ex * f; dy[j] = dy[j]! - ey * f;
      }
    }
    for (const [a, b] of links) {
      const ex = x[a]! - x[b]!;
      const ey = y[a]! - y[b]!;
      const d = Math.max(Math.hypot(ex, ey), 0.01);
      const f = d / k;
      dx[a] = dx[a]! - ex * f; dy[a] = dy[a]! - ey * f;
      dx[b] = dx[b]! + ex * f; dy[b] = dy[b]! + ey * f;
    }
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(dx[i]!, dy[i]!);
      if (d > 0) {
        const step = Math.min(d, temp) / d;
        x[i] = Math.min(width, Math.max(0, x[i]! + dx[i]! * step));
        y[i] = Math.min(height, Math.max(0, y[i]! + dy[i]! * step));
      }
    }
  }
  keys.forEach((key, i) => { out[key] = [round2(x[i]!), round2(y[i]!)]; });
  return out;
}

/** The first FORCE.satellites keys (sorted) on a circle of radius `orbit` from angle -pi/2; with more, one more item `more:<n>` in the next slot. */
export function satellites(center: [number, number], columns: readonly string[]): { key: string; at: [number, number] }[] {
  const sorted = [...columns].sort(byCode);
  const shown = sorted.slice(0, FORCE.satellites);
  const keys = shown.map((k) => k);
  const rest = sorted.length - shown.length;
  if (rest > 0) keys.push(`more:${rest}`);
  return keys.map((key, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / keys.length;
    return { key, at: [round2(center[0] + FORCE.orbit * Math.cos(a)), round2(center[1] + FORCE.orbit * Math.sin(a))] as [number, number] };
  });
}
