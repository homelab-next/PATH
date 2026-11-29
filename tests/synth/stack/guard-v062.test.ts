// SPDX-License-Identifier: Apache-2.0
// The v0.6.2 stack lake, pinned before the queue (slice 18): the tables the queue leaves alone keep their bytes, and the
// archive keeps every row but its rule columns. Built with the test seam `{ queue: false }` (no queue lines, no top-up, no
// covering changes, no triage truths), so what is pinned is what v0.6.2 built. Two builds: TINY, and a 6-day, 40-host,
// 0.1-volume company. The literals were recorded on v0.6.2 (4f648f3).
import { beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../../src/base/canonical";
import { sha256Hex } from "../../../src/base/hash";
import { buildSynth } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../../src/synth/storyline";

/** The tables the queue never touches, digested whole (canonical rows in rowid order). */
const WHOLE = ["honeypot_events", "safeline_attack_events", "waf_requests", "ocsf_vulnerability_finding", "wazuh_agents"] as const;
/** The archive's rule columns: the content rules may move them on a storyline row, so the archive is pinned without them. */
const RULE_COLUMNS = ["rule_id", "rule_level", "rule_description", "rule_mitre_ids", "rule_mitre_tactics"];

const TINY: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const SIX: SynthParams = { ...TINY_PARAMS, layout: "stack", days: 6, hosts: 40, volume: 0.1 };

/** The build seam: a test-only option that leaves the queue out (v0.6.2's buildSynth ignores it). */
const OPTS: Parameters<typeof buildSynth>[2] & { queue?: false } = { queue: false };

interface Digests { tables: Record<string, string>; archive: string }
/** The archive with its rule columns, split by who wrote each row: the background, and each storyline's rows. */
interface ByOrigin { background: string; storylines: Record<string, string> }
/** A storyline row in the lake by what the mess never changes: its time, its agent's id and its decoder. */
const keyOf = (r: Record<string, Json>): string => `${String(r.event_timestamp)}|${String(r.agent_id)}|${String(r.decoder_name)}`;
function digests(params: SynthParams, origin?: (o: ByOrigin) => void, opts: Parameters<typeof buildSynth>[2] = OPTS): Digests {
  const dir = mkdtempSync(join(tmpdir(), "pivot-guard-v062-"));
  try {
    const b = buildSynth(join(dir, "synth"), params, opts);
    const db = new Database(b.lake, { readonly: true });
    try {
      const rows = (sql: string): Record<string, Json>[] => db.query(sql).all() as Record<string, Json>[];
      const tables: Record<string, string> = {};
      for (const t of WHOLE) tables[t] = sha256Hex(rows(`SELECT * FROM ${t} ORDER BY rowid`).map((r) => canonical(r)).join("\n"));
      const archive = rows("SELECT * FROM wazuh_events").map((r) => {
        const kept: Record<string, Json> = {};
        for (const [k, v] of Object.entries(r)) if (!RULE_COLUMNS.includes(k)) kept[k] = v;
        return canonical(kept);
      }).sort();
      if (origin !== undefined) {
        const owner = new Map<string, string>();
        for (const pl of placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), makeCompany(b.params)).placed) {
          for (const r of pl.rows.get("wazuh_events") ?? []) owner.set(keyOf(r as Record<string, Json>), pl.storyline.id);
        }
        const split = new Map<string, string[]>();
        for (const r of rows("SELECT * FROM wazuh_events")) {
          const who = owner.get(keyOf(r)) ?? "";
          split.set(who, [...(split.get(who) ?? []), canonical(r)]);
        }
        const digest = (xs: string[] | undefined): string => sha256Hex([...(xs ?? [])].sort().join("\n"));
        origin({ background: digest(split.get("")), storylines: Object.fromEntries([...new Set(owner.values())].sort().map((id) => [id, digest(split.get(id))])) });
      }
      return { tables, archive: sha256Hex(archive.join("\n")) };
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

let tiny: Digests;
let six: Digests;
let origins: ByOrigin;
let withQueue: Digests;
beforeAll(() => { tiny = digests(TINY, (o) => { origins = o; }); six = digests(SIX); withQueue = digests(TINY, undefined, {}); });

// TINY's wazuh_alerts at rule_level >= 8 on v0.6.2, by rule (every storyline placed): recorded for the report.
// 100104@8: 1, 100210@12: 2, 100211@10: 4, 100212@10: 3, 100310@10: 2, 100402@10: 1, 100610@9: 2 (storyline and background together).

test("TINY: the tables the queue leaves alone, and the archive without its rule columns, are v0.6.2's", () => {
  expect(tiny).toEqual(TINY_DIGESTS);
});

test("6 days, 40 hosts, volume 0.1: the same tables and the archive without its rule columns are v0.6.2's", () => {
  expect(six).toEqual(SIX_DIGESTS);
});

test("TINY: the archive's background rows, rule columns and all, are v0.6.2's; a storyline's rows move only by a content rule", () => {
  expect(origins.background).toBe(TINY_BY_ORIGIN.background);
  expect(Object.keys(origins.storylines)).toEqual(Object.keys(TINY_BY_ORIGIN.storylines));
  const moved = Object.keys(origins.storylines).filter((id) => origins.storylines[id] !== TINY_BY_ORIGIN.storylines[id]);
  expect(moved).toEqual(CONTENT_RULED);
});

test("TINY with the queue: the tables it leaves alone are still v0.6.2's; the archive grows", () => {
  expect(withQueue.tables).toEqual(TINY_DIGESTS.tables);
  expect(withQueue.archive).not.toBe(TINY_DIGESTS.archive);
});

/** The storylines a content rule re-rules (an encoded command line, an SSH success from outside, a large outbound transfer). */
const CONTENT_RULED = ["backup-job", "insider-exfil", "it-admin", "password-spray", "ssh-key", "travel-ssh"];
const TINY_BY_ORIGIN: ByOrigin = {
  background: "10536136a367d55e5dfe7f222cc5a9eb6efde3753c88a56d19f0ec18adde533b",
  storylines: {
    "backup-job": "9422e18a249930837e1a16be6c719337839ce132c93fd6986b4f8e31e90608f1",
    "crypto-miner": "a3c74a9e144075e0b09d7585b3ae66eff5b4adbf3e6bec336e6c4e960a2de1bc",
    "firewall-beacon": "9c64fd2c67e127772f574915b43cc05a4b7a532e4b81874f091b67abc2262b97",
    "insider-exfil": "33f859b3615e2317134391e89d28516a86bf7ccef531334ac77008dc91c46f00",
    "it-admin": "68b0fad40195a6e0647f93d84946583af1ea41d86a37828991711146d54fae98",
    "password-spray": "b87499a543cc48c3f294b9b21bcfbc08466083fcabe224619d206902326b0c96",
    "phish-chain": "199ec66562ae72ed1bb6b7e6157b638f26ff16288f2aab92b45cfa0c56f87de2",
    "smart-tv": "f71ee7d8bf2d36fecec2931460ff52a5ecd03bad1f09a5015bba1d0158070ffb",
    "ssh-key": "2b025d306ed414019cd4004e32df923caaa69051ea7d72017a358d375222c3e2",
    "travel-ssh": "56dfb279a7f4242975f65c4e3bc686a16a9166cf9bce5390fedcd4e11f7c5af9",
    "waf-burst": "473c2def5c9faa39f6bda35302109bac1f5ab1128cc91349653e7f5fc677f8e7",
  },
};
const TINY_DIGESTS: Digests = {
  tables: {
    honeypot_events: "39062632b5a0e5bec0fd1986ec4b3429de3f230704966cf923c2fa949360b58f",
    ocsf_vulnerability_finding: "907b0e30f600cc88e6b50ee214ef8a824537ed69aad79456504956e46501c3f2",
    safeline_attack_events: "9bdf8a5ffdc73e84eae2fefe7527afac20b6a186f6a120e22e0d3c4e715f17bf",
    waf_requests: "cb2535d69384a426733ab34367f56f1c0632821dd12fc2c7f31672253588d290",
    wazuh_agents: "d7ba5effaac74753f8052ec7cf478ccdae6d087314efe75c8f9761f7cfb95aa1",
  },
  archive: "a4ef0bed474c12377b67699e8ef4f89ef96b3094b4f06411c045d6ec66b61a8d",
};
const SIX_DIGESTS: Digests = {
  tables: {
    honeypot_events: "1b27d63e7ae157f48eb420953e21df243066177358cf91c1778bf695a8d7e8b6",
    ocsf_vulnerability_finding: "fca8c38e68e6dfdff6201a7701b652a5ff2cbc7e6b6fcfc1ca2f4cb55fb15c08",
    safeline_attack_events: "d95be8829249fbdde3b77b30690a22ffc6ecffabf7033eb862e419a58c0afbd8",
    waf_requests: "8559c65e698bb69b3adc722fafad11cb15f1d070c192636cf221c16311534b69",
    wazuh_agents: "3afeb6dda1343059688595b7408f057b397da20c66bf693996418ef5645caac1",
  },
  archive: "c0b944f149b0a5a25e1a062b3b9a88f6fe888467f4a6a40a2fa9c8f7111d2174",
};
