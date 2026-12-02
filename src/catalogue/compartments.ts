// SPDX-License-Identifier: Apache-2.0
// Compartment labels (slice 23): a fixed list of ids that a source, and later a loop, case, card or product, may carry. They are LABELS only: recorded,
// and (where a later layer says so) propagated; nothing in this package refuses a read because of one. Who may see what is a server-side layer's
// to decide, request by request, against the caller's identity.

/** The compartments that exist: the insider inquiries' people, a lawyer's privileged work, and the exercise registry, and (slice 24) the exhibit sources: remote sessions, host artifacts and the exhibit register. */
export const COMPARTMENTS = ["insider", "privileged-legal", "exercise", "exhibit"] as const;
export type Compartment = (typeof COMPARTMENTS)[number];
/** At most this many compartments on any one item. */
export const MAX_COMPARTMENTS = 4;

/** The refusal sentence for a list that is not a set of at most MAX_COMPARTMENTS known ids, or null. */
export function compartmentProblem(x: unknown): string | null {
  if (!Array.isArray(x) || x.length === 0) return `compartment must be a list of one to ${MAX_COMPARTMENTS} ids from ${COMPARTMENTS.join(", ")}`;
  if (x.length > MAX_COMPARTMENTS) return `compartment holds more than ${MAX_COMPARTMENTS} ids`;
  for (const id of x) if (!(COMPARTMENTS as readonly unknown[]).includes(id)) return `compartment ${JSON.stringify(id)} is not one of ${COMPARTMENTS.join(", ")}`;
  if (new Set(x).size !== x.length) return "compartment names an id twice (each once)";
  return null;
}

/** A list of compartments sorted and without repeats (the form every item stores them in). */
export const sortedCompartments = (xs: readonly Compartment[]): Compartment[] => [...new Set(xs)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
