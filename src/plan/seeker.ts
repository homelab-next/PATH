// SPDX-License-Identifier: Apache-2.0
import type { EmptyMeans, Marking } from "../types";
import type { Registry } from "../catalogue/registry";
import { enumerate, goalKey } from "./search";
import type { Goal } from "./search";

export interface Hop {
  pivot: string; title: string; source: string; from: string; to: string; free: boolean; weight: number;
  needs_window: boolean; empty_means: EmptyMeans; confirmed: boolean; marking: Marking; unit: string;
  /** The inventory the pivot asks, if any. */
  inventory: string | null;
}
export interface Route { hops: Hop[]; weight: number }
export interface SeekLimits { max_weight: number | null; allow_unconfirmed: boolean; max_hops: number }
export const DEFAULT_LIMITS: SeekLimits = { max_weight: null, allow_unconfirmed: false, max_hops: 4 };

export interface Seeker {
  routes(have: string[], want: string, limits: SeekLimits, blocked?: ReadonlySet<string>): Route[];
}

const MAX_ROUTES = 5;
const MAX_STEPS = 20000;

/**
 * Cheapest first: each pivot is an edge between observable types. Simple paths over pivots (no pivot used twice) are
 * enumerated depth-first up to max_hops, so a route may pass through a type it already holds (address, domain, address,
 * asset, account); a route has at least one hop and ends at the first arrival at `want`, so asking for a type already
 * held asks for new values of it. Routes are sorted by weight, hops, then pivot ids. The walk is `enumerate` with one type goal.
 */
export function cheapestSeeker(registry: Registry): Seeker {
  return {
    routes(have, want, limits, blocked = new Set()) {
      const goal: Goal = { kind: "type", type: want };
      const { routes } = enumerate(registry, have, [goal], { ...limits, max_routes: MAX_ROUTES, max_steps: MAX_STEPS }, blocked);
      return routes.get(goalKey(goal)) ?? [];
    },
  };
}

export const SEEKERS: Record<string, (registry: Registry) => Seeker> = { cheapest: cheapestSeeker };
