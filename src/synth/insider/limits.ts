// SPDX-License-Identifier: Apache-2.0
// How many rows the insider tables hold at most (a pure function of the parameters) and the caps on them (slice 23, ruling R13). The counts are UPPER
// BOUNDS the background's real rows never pass; a build over a cap is refused before anything is made.
import type { SynthParams } from "../params";

/** Each table's cap per build. */
export const INSIDER_LIMITS = { badge_events: 40000, file_access: 60000, data_inventory: 200, exercise_registry: 12 } as const;
/** The four tables together hold at most this many rows (less than the sum of their caps). */
export const INSIDER_TOTAL_MAX = 100_000;
/** The exercises the background registers: a few more on a long period. The storylines' own registered exercises (at most STORY_EXERCISES) come on top. */
export const BACKGROUND_EXERCISES = (days: number): number => (days >= 45 ? 8 : 6);
/** Room the registry keeps for the storylines' exercises (a registered window and its twin, with variants). */
export const STORY_EXERCISES = 4;
/** The inventory's rows: three shares a unit, the company's three (documents, a public portal, the backups), and one row for each of the six applications. Constant: an inventory is what the company has. */
export const INVENTORY_ROWS = 18;
/** A person-day holds at most this many badge events: a site in and out, a lunch out and in, and two swipes for each zone visit. */
export const ZONE_VISITS_MAX = (volume: number): number => Math.max(1, Math.round(2 * volume));
export const BADGE_PER_DAY_MAX = (volume: number): number => 4 + 2 * ZONE_VISITS_MAX(volume);
/** The facilities badges (cleaning and maintenance), and the events each makes a day at most. */
export const FACILITIES_BADGES = 2;
export const FACILITIES_PER_DAY_MAX = 6;
/** A person's file actions on a working day: 0 to twice this many (at least one). */
export const FILE_ACTIONS_PER_DAY = (volume: number): number => Math.max(1, Math.round(5 * volume));
/** The bursts the background makes: a nightly backup of at most BACKUP_MAX files, and month-end report runs (at most MONTH_END_ROWS a day, on at most three days a month). */
export const BACKUP_MAX = 40;
export const MONTH_END_ROWS = 180;
/** Batches of uploads and writes by a unit's people (at most BATCH_ROWS a day) and the exercises' own activity (at most EXERCISE_ROWS each). */
export const BATCH_ROWS = 60;
export const EXERCISE_ROWS = 40;

export interface InsiderCounts { badge_events: number; file_access: number; data_inventory: number; exercise_registry: number }

/** Working days in a period of `days` days, at most (a week has five). */
const workdays = (days: number): number => Math.ceil((days * 5) / 7) + 1;

/** The most rows each insider table holds. */
export function insiderCounts(p: SynthParams): InsiderCounts {
  const wd = workdays(p.days);
  const badge = p.users * BADGE_PER_DAY_MAX(p.volume) * wd + FACILITIES_BADGES * FACILITIES_PER_DAY_MAX * p.days;
  const monthEndDays = 3 * (Math.floor(p.days / 28) + 2);
  const file = p.users * 2 * FILE_ACTIONS_PER_DAY(p.volume) * wd + BACKUP_MAX * p.days + MONTH_END_ROWS * monthEndDays + BATCH_ROWS * p.days + EXERCISE_ROWS * BACKGROUND_EXERCISES(p.days);
  return { badge_events: badge, file_access: file, data_inventory: INVENTORY_ROWS, exercise_registry: BACKGROUND_EXERCISES(p.days) + STORY_EXERCISES };
}

/** The refusal sentence for counts over a cap (a table's, then the four together), or null. */
export function insiderCapProblem(c: InsiderCounts): string | null {
  for (const k of Object.keys(INSIDER_LIMITS) as (keyof typeof INSIDER_LIMITS)[]) {
    if (c[k] > INSIDER_LIMITS[k]) return `the insider build would hold ${c[k]} ${k}, over the limit of ${INSIDER_LIMITS[k]}; take fewer days or users, or less volume`;
  }
  const total = c.badge_events + c.file_access + c.data_inventory + c.exercise_registry;
  if (total > INSIDER_TOTAL_MAX) return `the insider build would hold ${total} rows in its four tables, over the total limit of ${INSIDER_TOTAL_MAX}; take fewer days or users, or less volume`;
  return null;
}

/** The refusal for parameters whose insider tables would pass a cap, or null (also null for a build without insider). */
export function insiderRefusal(p: SynthParams): string | null {
  return p.insider === true ? insiderCapProblem(insiderCounts(p)) : null;
}
