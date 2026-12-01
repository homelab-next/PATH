// SPDX-License-Identifier: Apache-2.0
/** The three pairs of slice 23 (harmful first): each pair shares its case type, its queue rules and, within the tolerance, its size. */
export const INSIDER_PAIRS: [string, string][] = [
  ["departing-insider", "role-change"],
  ["borrowed-badged-out", "holder-badged-in"],
  ["exercise-intrusion", "exercise-activity"],
];
export const INSIDER_IDS = [...new Set(INSIDER_PAIRS.flat())].sort();
