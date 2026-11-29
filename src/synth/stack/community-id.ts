// SPDX-License-Identifier: Apache-2.0
// The Community ID of a flow (version 1, seed 0): the id Zeek and Suricata both write, so one connection's rows in the two
// tools can be joined. Computed from the 5-tuple by the specification's algorithm; IPv4 and TCP or UDP only.

const PROTOCOLS: Record<string, number> = { tcp: 6, udp: 17 };

function ipv4(addr: string): number[] {
  const parts = Array.from(addr.split("."), (x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN));
  if (parts.length !== 4 || parts.some((x) => !(x >= 0 && x <= 255))) throw new Error(`communityId: ${addr} is not an IPv4 address`);
  return parts;
}

/** Byte-wise comparison of two endpoints: address first, then port. */
function less(a: number[], ap: number, b: number[], bp: number): boolean {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return ap < bp;
}

/** `1:` + base64(sha1(seed ‖ saddr ‖ daddr ‖ proto ‖ 0 ‖ sport ‖ dport)), the endpoints ordered so either direction gives the same id. */
export function communityId(proto: string, src: string, sport: number, dst: string, dport: number, seed = 0): string {
  const p = PROTOCOLS[proto.toLowerCase()];
  if (p === undefined) throw new Error(`communityId: protocol ${proto} is not one of ${Object.keys(PROTOCOLS).join(", ")}`);
  let s = ipv4(src), d = ipv4(dst), sp = sport, dp = dport;
  if (!less(s, sp, d, dp)) [s, d, sp, dp] = [d, s, dp, sp];
  const bytes = new Uint8Array([seed >> 8 & 255, seed & 255, ...s, ...d, p, 0, sp >> 8 & 255, sp & 255, dp >> 8 & 255, dp & 255]);
  return "1:" + new Bun.CryptoHasher("sha1").update(bytes).digest("base64");
}
