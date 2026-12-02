// SPDX-License-Identifier: Apache-2.0
// Hardening phase 2a (the value class): what a `hardened: true` stack build adds so that no value a storyline writes is only the storyline's.
//   1. Decoys: BENIGN background analogues of each older stack storyline, rendered by the storyline's own event machinery (the same event kinds, the same
//      field shapes, the same cast), but on other days and never as the storyline's chain. A benign twin (it-admin, backup-job, smart-tv, travel-ssh) recurs:
//      its whole run, change request and all, happens again on other days (a routine that recurs). A hostile storyline's events each recur singly, a few at a time,
//      at other times (a research or monitoring host that looks up a mining pool and is blocked, an authorised exercise tool, a package that writes to a temporary
//      folder): the pieces the sweep compares, never the chain a case asks for (that relation stays the storyline's own, an INTENDED_SIGNAL).
//   2. Values: the fixed literals of a storyline (tool names, paths, ports, domains of its commands) are drawn per build from a pool, from the storyline's own
//      stream `stack:hardened:value:<id>`, and the same text is applied to its truth, so its answer is the same answer in other words.
// Every draw comes from `stack:hardened:*` streams, so a default build (which never reads them) keeps its bytes. Decoy rows are labelled in the queue's origin map
// as a line of the background (`hardened.<id>`): a benign twin's as benign-tp (an approved change request covers them), a hostile storyline's pieces as fp.
import type { Company } from "../company";
import { dayStart, iso } from "../params";
import { stream, type Rng } from "../rng";
import { closeAttacks, eventRows, isKind, NO_SHIFT, stackShift, type Member, type Storyline } from "../storyline";
import type { Row } from "../tables";
import { drawGuid } from "./events";
import { safelineEventId, safelineNoiseCount } from "./noise";

const S = 1000, MIN = 60 * S, H = 3_600_000, DAY = 24 * H;

export interface DecoyRows { rows: Map<string, Row[]>; disposition: "fp" | "benign-tp" }

/** How each older stack storyline's decoys recur: its whole run (a routine that recurs) or each event singly; `times` occurrences of each. `swap` names cast members of an outside address that a decoy takes from the company's other outside addresses of the same kind (another scanner). */
const DECOYS: Readonly<Record<string, { mode: "replay" | "solo"; times: number; swap?: string[] }>> = {
  "backup-job": { mode: "replay", times: 3 },
  "it-admin": { mode: "replay", times: 3 },
  "smart-tv": { mode: "replay", times: 5 },
  "travel-ssh": { mode: "replay", times: 3 },
  "crypto-miner": { mode: "solo", times: 3 },
  "firewall-beacon": { mode: "solo", times: 3 },
  "insider-exfil": { mode: "solo", times: 3 },
  "password-spray": { mode: "solo", times: 3 },
  "phish-chain": { mode: "solo", times: 3 },
  "ssh-key": { mode: "solo", times: 3 },
  "waf-burst": { mode: "replay", times: 3, swap: ["scanner"] },
};
export const HARDENED_STORYLINES: readonly string[] = Object.freeze(Object.keys(DECOYS));

/** Why each hardened line's alerts fire (the cause a background queue item of a decoy states): neutral, every value invented. */
export function hardenedCause(line: string): string | null {
  const id = line.startsWith("hardened.") ? line.slice("hardened.".length) : null;
  if (id === null) return null;
  const base = id.replace(/\.v\d+$/, "");
  return CAUSES[base] ?? null;
}
const CAUSES: Readonly<Record<string, string>> = {
  "backup-job": "A server's scheduled backup ran as on other nights and sent a large upload to its storage service, as the night's approved change request allows.",
  "it-admin": "The administrator's routine deployment ran again in a change window an approved change request covers: encoded command lines to the deployment host.",
  "smart-tv": "A lounge display's streaming client kept polling its vendor's service on its usual schedule: routine appliance traffic.",
  "travel-ssh": "An engineer on approved travel signed in with the account's key from a hotel address, as the approved travel change allows.",
  "crypto-miner": "A research host looked up a mining pool and a package build wrote a helper under /tmp: routine security-research and build work that trips the rules.",
  "firewall-beacon": "A vendor updater unpacked itself under the temporary folder and called home: a routine update that trips the temporary-folder rule.",
  "insider-exfil": "A member of staff's routine share and file work tripped the rules on group changes and large uploads.",
  "password-spray": "A monitoring job's expired credentials and a helper started from /tmp tripped the many-failures and /tmp rules: routine operations work.",
  "phish-chain": "An office macro's report script and an authorised exercise tool tripped the Sysmon rules: routine document automation and a security exercise.",
  "ssh-key": "The deployment key signed in from the build service and a backup uploaded to storage, as approved changes allow.",
  "waf-burst": "A vulnerability scanner of the security team probed the web front and tripped the WAF's rules: an authorised scan.",
};

const clone = (m: Record<string, Member[]>): Record<string, Member[]> => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.map((x) => ({ ...x }))]));

/**
 * The cast of one occurrence: the storyline's own members, but a fresh guid for each guid of the cast (a process guid is one process's), a SafeLine attack event
 * number of its own above the background's and the storyline's (on the day the event falls), and another outside address of the same kind for a swapped member.
 */
function occurrenceCast(s: Storyline, cast: Record<string, Member[]>, r: Rng, company: Company, startMs: number, occ: number, swap: readonly string[]): Record<string, Member[]> {
  const c = clone(cast);
  for (const [name, spec] of Object.entries(s.cast)) {
    if (spec.pick === "guid") c[name] = c[name]!.map(() => ({ value: drawGuid(r) }));
    else if (spec.pick === "waf_event") {
      const first = s.events.find((e) => !isKind(e) && e.table === "safeline_attack_events")!;
      const day = Math.floor((startMs + first.at_ms - dayStart(company.params, 0)) / DAY);
      c[name] = c[name]!.map((_, i) => ({ id: String(safelineEventId(day, safelineNoiseCount(company) + 20 + occ * 4 + i)) }));
    } else if (spec.pick === "external_address" && swap.includes(name)) {
      const have = new Set(c[name]!.map((m) => m.address));
      const open = company.externals.filter((e) => !have.has(e.address) && Object.entries(spec.where).every(([k, v]) => (e as unknown as Record<string, unknown>)[k] === v));
      if (open.length > 0) { const e = r.pick(open); c[name] = [{ address: e.address, domain: e.domain }]; }
    }
  }
  return c;
}

/** A change's pending number made one of the occurrence's own, so no decoy change shares a number with the storyline's or another occurrence's. */
function retag(row: Row, table: string, occ: number): Row {
  if (table !== "itsm_change_request" || typeof row.number !== "string" || !row.number.includes("?")) return row;
  return { ...row, number: `${row.number}h${occ}` };
}

/**
 * The decoy rows of one placed storyline, or null when it has none (a build too short to hold them clear of the storyline). The storyline's own days and the day
 * either side stay clear of every occurrence.
 */
export function hardenedDecoys(s: Storyline, sid: string, startMs: number, cast: Record<string, Member[]>, company: Company): DecoyRows | null {
  const cfg = DECOYS[s.id];
  if (cfg === undefined) return null;
  const p = company.params;
  const r = stream(p.seed, `stack:hardened:decoy:${sid}`);
  const sd = Math.floor((startMs - dayStart(p, 0)) / DAY);
  const room = cfg.mode === "replay" ? s.span_days : 1;
  const free: number[] = [];
  for (let d = 0; d + room <= p.days; d++) if (d + room - 1 < sd - 1 || d > sd + s.span_days) free.push(d);
  if (free.length === 0) return null;
  const out: { table: string; row: Row; ms: number }[] = [];
  const days = r.shuffle(free);
  // every decoy takes the draws of its storyline's own event stream (a fresh copy of it, advanced past the events before), so a random leaf (a port, a group's
  // identifier, a length) is the value the storyline wrote; only the id fields of the event (guid, uid, hex, num, size) come from the decoy's own stream
  const original = (): Rng => stream(p.seed, `story:${sid}:events`);
  const fresh = stream(p.seed, `stack:hardened:fresh:${sid}`);
  if (cfg.mode === "replay") {
    // whole runs on other days, a day or more apart from each other where the period allows
    const taken: number[] = [];
    for (const d of days) {
      if (taken.length >= cfg.times) break;
      if (taken.every((t) => Math.abs(t - d) >= room)) taken.push(d);
    }
    while (taken.length < cfg.times) taken.push(days[taken.length % days.length]!);
    taken.sort((a, b) => a - b).forEach((d, occ) => {
      const start = dayStart(p, d) + (s.start.hour + r.int(-1, 1)) * H + r.int(0, 29) * MIN;
      const c = occurrenceCast(s, cast, r, company, start, occ, cfg.swap ?? []);
      const shift = stackShift(s, start, c, stream(p.seed, `stack:hardened:shape:${sid}:${occ}`));
      const o = original();
      const byTable = new Map<string, { row: Row; ms: number }[]>();
      s.events.forEach((e, i) => { for (const x of eventRows(s, i, e, start, c, o, company, shift, fresh)) byTable.set(x.table, [...(byTable.get(x.table) ?? []), { row: retag(x.row, x.table, occ), ms: x.ms }]); });
      closeAttacks(s, byTable, stream(p.seed, `stack:hardened:close:${sid}:${occ}`));
      for (const [table, xs] of byTable) for (const x of xs) out.push({ table, ...x });
    });
  } else {
    let occ = 0;
    s.events.forEach((e, i) => {
      for (let k = 0; k < cfg.times; k++) {
        const d = days[(i + k) % days.length]!;
        let start = dayStart(p, d) + r.int(6, 20) * H + r.int(0, 59) * MIN + r.int(0, 59) * S + r.int(0, 999);
        if (!isKind(e)) start = Math.floor(start / MIN) * MIN;
        const solo = { ...e, at_ms: 0, repeat: e.repeat === null ? null : { ...e.repeat, count: e.repeat.count === null ? null : Math.min(e.repeat.count, 3) } };
        const c = occurrenceCast(s, cast, r, company, start, occ, cfg.swap ?? []);
        const o = original();
        for (let j = 0; j < i; j++) eventRows(s, j, s.events[j]!, startMs, cast, o, company);
        for (const x of eventRows(s, i, solo, start, c, o, company, NO_SHIFT, fresh)) out.push({ ...x, row: retag(x.row, x.table, occ) });
        occ++;
      }
    });
  }
  const end = dayStart(p, p.days);
  const rows = new Map<string, Row[]>();
  for (const x of out.filter((y) => y.ms < end).sort((a, b) => a.ms - b.ms)) {
    const a = rows.get(x.table) ?? [];
    a.push(x.row);
    rows.set(x.table, a);
  }
  return { rows, disposition: s.malicious ? "fp" : "benign-tp" };
}

// ---- values: the fixed literals of a storyline, drawn per build from a pool of names a background tool, path or domain of the same kind would have

type Pick = string | number;
interface Entry { from: Pick; to: readonly Pick[] | ((drawn: ReadonlyMap<Pick, Pick>) => string) }
const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
const ADMIN_TOOLS = ["patch-check", "inventory-sync", "config-audit", "asset-probe"];
/** The pools by storyline: a literal of the manifest (a substring of any text, outside a template; a number where it is one) and what it may be in a build. The first is the manifest's own. */
const VALUE_POOLS: Readonly<Record<string, readonly Entry[]>> = {
  "backup-job": [
    { from: "/opt/example/bin/backupd", to: ["/opt/example/bin/backupd", "/opt/example/bin/vaultd", "/opt/example/bin/snapsyncd", "/opt/example/bin/arcpush"] },
    { from: "--nightly", to: ["--nightly", "--scheduled", "--cycle"] },
    { from: "/var/lib/example/backup", to: ["/var/lib/example/backup", "/var/lib/example/snapshots", "/srv/example/archive"] },
  ],
  "crypto-miner": [
    { from: "/tmp/.cache/kworkerx", to: ["/tmp/.cache/kworkerx", "/tmp/.cache/kswapd1x", "/tmp/.cache/ksoftirqx", "/tmp/.cache/kdevtmpfsx"] },
    { from: 3333, to: [3333, 4444, 5555, 7777] },
    { from: ":3333", to: (d) => `:${String(d.get(3333))}` },
    { from: "CVE-2099-0451", to: ["CVE-2099-0451", "CVE-2099-0522", "CVE-2098-1187"] },
  ],
  "firewall-beacon": [
    { from: "updsvc", to: ["updsvc", "syncsvc", "pushagent", "netupd"] },
    { from: 4443, to: [4443, 8443, 9443, 4444] },
  ],
  "it-admin": [
    { from: "patch-check", to: ADMIN_TOOLS },
    { from: "ZGVwbG95LmNvcnAuZXhhbXBsZS9hZ2VudHMvcGF0Y2gtY2hlY2s=", to: (d) => b64(`deploy.corp.example/agents/${String(d.get("patch-check"))}`) },
    { from: "scriptrun", to: ["scriptrun", "taskrunner", "jobhost"] },
  ],
  "password-spray": [
    { from: "sync-helper", to: ["sync-helper", "cache-warm", "index-prep"] },
    { from: "synthpw-1a2b", to: ["synthpw-1a2b", "synthpw-77c1", "synthpw-e09d"] },
  ],
  "phish-chain": [
    { from: "credsnatch", to: ["credsnatch", "hashgrab", "pwdlift"] },
    { from: "stager", to: ["stager", "loader", "dropper"] },
    { from: "upd.js", to: ["upd.js", "sync.js", "chk.js"] },
    { from: "invoice-0425", to: ["invoice-0425", "remit-1180", "po-7731"] },
    { from: "/invoice/view", to: ["/invoice/view", "/billing/view", "/docs/open"] },
  ],
  "smart-tv": [
    { from: "demodisplays", to: ["demodisplays", "samplescreens", "placeholderview", "exampleglass"] },
    { from: "tv-lounge", to: ["tv-lounge", "tv-atrium", "tv-canteen", "display-lobby"] },
  ],
  "ssh-key": [
    { from: "/opt/example/repos/app", to: ["/opt/example/repos/app", "/opt/example/repos/portal", "/opt/example/repos/api"] },
    { from: "/tmp/.r/app.tgz", to: ["/tmp/.r/app.tgz", "/tmp/.x/bundle.tgz", "/tmp/.s/src.tgz"] },
  ],
  "travel-ssh": [
    { from: "/opt/example/bin/service-status --all", to: ["/opt/example/bin/service-status --all", "/opt/example/bin/svc-report --all", "/opt/example/bin/health-dump --all"] },
  ],
  "insider-exfil": [
    { from: "fs-finance-read", to: ["fs-finance-read", "fs-hr-read", "fs-legal-read", "fs-ops-read"] },
  ],
  "waf-burst": [
    { from: "SampleScanner/3.0", to: ["SampleScanner/3.0", "ProbeKit/2.1", "ScanBot/5.4"] },
    { from: "/admin/console", to: ["/admin/console", "/manager/html", "/cgi-bin/status"] },
  ],
};

/** What a storyline's fixed literals are in a build (the manifest's own, or a pool's), by literal, from the stream `stack:hardened:value:<sid>`. */
export function hardenedPicks(id: string, seed: number, sid: string): Map<Pick, Pick> {
  const drawn = new Map<Pick, Pick>();
  const r = stream(seed, `stack:hardened:value:${sid}`);
  for (const e of VALUE_POOLS[id.replace(/\.v\d+$/, "")] ?? []) drawn.set(e.from, typeof e.to === "function" ? e.to(drawn) : r.pick(e.to));
  return drawn;
}

const TEMPLATE = /\{\{[^{}]*\}\}/g;
/** A text with each literal replaced outside its templates (the longest literal first). */
function sub(text: string, texts: readonly (readonly [string, string])[]): string {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(TEMPLATE)) {
    out += texts.reduce((t, [a, b]) => t.split(a).join(b), text.slice(at, m.index));
    out += m[0];
    at = m.index + m[0].length;
  }
  return out + texts.reduce((t, [a, b]) => t.split(a).join(b), text.slice(at));
}
function walk(x: unknown, texts: readonly (readonly [string, string])[], nums: ReadonlyMap<number, number>): unknown {
  if (typeof x === "string") return sub(x, texts);
  if (typeof x === "number") return nums.get(x) ?? x;
  if (Array.isArray(x)) return x.map((y) => walk(y, texts, nums));
  if (x !== null && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v, texts, nums)]));
  return x;
}

/** The storyline with its fixed literals drawn for this build, in its events, task and truth alike (so its answer is the same answer in other words). */
export function hardenedValues(s: Storyline, seed: number, sid: string): Storyline {
  const picks = hardenedPicks(s.id, seed, sid);
  if (picks.size === 0) return s;
  const texts = [...picks].map(([a, b]) => [String(a), String(b)] as const).filter(([a, b]) => a !== b).sort((x, y) => y[0].length - x[0].length);
  const nums = new Map([...picks].filter(([a, b]) => typeof a === "number" && typeof b === "number").map(([a, b]) => [a as number, b as number]));
  if (texts.length === 0) return s;
  return walk(s, texts, nums) as Storyline;
}
void iso;
