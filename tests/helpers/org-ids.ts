// SPDX-License-Identifier: Apache-2.0
/** Twins of a harmful storyline: each pair shares its case type, its rules and, within the tolerance below, its size. */
export const PAIRS: [string, string][] = [
  ["borrowed-credentials", "holder-second-desk"],
  ["leaver-access", "leaver-removed"], ["leaver-access", "contractor-extended"],
  ["mfa-gap", "mfa-breakglass"], ["stale-admin", "admin-extended"],
  ["cannot-reach-firewall", "cannot-reach-firewall-covered"], ["cannot-reach-dns", "cannot-reach-dns-typo"], ["cannot-reach-path", "cannot-reach-path-covered"],
  ["cannot-reach-service", "cannot-reach-service-covered"], ["cannot-reach-client", "cannot-reach-client-restart"],
];
export const ORG_IDS = [...new Set(PAIRS.flat())].sort();
