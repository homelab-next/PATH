// SPDX-License-Identifier: Apache-2.0
// Which stack storylines a cti build links, and by which cast member: each names ONE outside host, and all three are given the same one (the first to draw it).
export const CTI_LINKS: Readonly<Record<string, string>> = Object.freeze({ "crypto-miner": "pool", "password-spray": "attacker", "phish-chain": "c2" });
export const CTI_MEMBERS: readonly string[] = Object.freeze(Object.keys(CTI_LINKS));
