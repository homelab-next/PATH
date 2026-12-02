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
import { candidates, closeAttacks, Drawn, drawCast, eventRows, isKind, stackShift, type EventSpec, type KindEventSpec, type Member, type Storyline } from "../storyline";
import type { Row } from "../tables";
import { drawGuid } from "./events";
import { safelineEventId, safelineNoiseCount } from "./noise";

const S = 1000, MIN = 60 * S, H = 3_600_000, DAY = 24 * H;

export interface DecoyRows { rows: Map<string, Row[]>; disposition: "fp" | "benign-tp" }

/** How each older stack storyline's decoys recur: its whole run (a routine that recurs) or each event on its own day. `swap` names cast members of an outside address that every occurrence takes from the company's other outside addresses of the same kind (another scanner). */
const DECOYS: Readonly<Record<string, { mode: "replay" | "solo"; swap?: string[] }>> = {
  "backup-job": { mode: "replay" },
  "it-admin": { mode: "replay" },
  "smart-tv": { mode: "replay" },
  "travel-ssh": { mode: "replay" },
  "crypto-miner": { mode: "solo" },
  "firewall-beacon": { mode: "solo" },
  "insider-exfil": { mode: "solo" },
  "password-spray": { mode: "solo" },
  "phish-chain": { mode: "solo" },
  "ssh-key": { mode: "solo" },
  "waf-burst": { mode: "replay", swap: ["scanner"] },
};
export const HARDENED_STORYLINES: readonly string[] = Object.freeze(Object.keys(DECOYS));
/** The decoys of the effects storylines (slice 25; placed only in an `effects` build, so not in HARDENED_STORYLINES): each recurs as its older twin does, a hostile one's events singly on other days. */
const EFFECT_DECOYS: Readonly<Record<string, { mode: "replay" | "solo"; swap?: string[] }>> = {
  "contain-takes": { mode: "solo" },
  "did-not-take": { mode: "solo" },
  "contain-collateral": { mode: "solo" },
};
export const EFFECTS_STORYLINES: readonly string[] = Object.freeze(Object.keys(EFFECT_DECOYS));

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
  "contain-takes": "A research host looked up a mining pool and a package build wrote a helper under /tmp: routine security-research and build work that trips the rules.",
  "did-not-take": "An engineer's account signed in to a colleague's workstation for a shared task and at its own console: routine sign-ins that trip the logon rules.",
  "contain-collateral": "A server's nightly backup ran as on other nights, and a maintenance account opened sessions to it from an outside address, as approved changes allow.",
};

const clone = (m: Record<string, Member[]>): Record<string, Member[]> => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.map((x) => ({ ...x }))]));

// ---- shape (phase 2b): the cadence, count, size and duration of a repeating event are drawn per build (and per decoy occurrence) from natural ranges

const logU = (r: Rng, lo: number, hi: number): number => Math.exp(Math.log(lo) + r.next() * (Math.log(hi) - Math.log(lo)));
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const words = (n: number): string => (n < 20 ? ONES[n]! : n < 100 ? `${TENS[Math.floor(n / 10)]}${n % 10 === 0 ? "" : `-${ONES[n % 10]}`}` : String(n));
/** An interval as words: whole minutes as words, anything else in seconds. */
const spell = (sec: number): string => (sec % 60 === 0 ? (sec === 60 ? "one minute" : `${words(sec / 60)} minutes`) : `${sec} seconds`);
const every = (sec: number): string => (sec === 60 ? "every minute" : `every ${spell(sec)}`);
const lasting = (sec: number): string => (sec < 10_800 ? `${Math.round(sec / 60)} minutes` : `${Math.round(sec / 3600)} hours`);
const bytesText = (b: number): string => (b >= 1e10 ? `${Math.round(b / 1e9)} GB` : `${Math.round(b / 1e6)} MB`);

interface Draw { count: number; every: number; jitter: number }
/** Storylines whose series run one after another. */
const PUSH = new Set(["waf-burst"]);
const SIZE_FIELDS = ["bytes_out", "bytes_in", "pkts_out", "pkts_in", "duration_s"];
const seriesKey = (e: EventSpec): string | null => {
  const rp = e.repeat;
  if (rp === null || rp.every_s <= 0) return null;
  if (rp.over !== null) return `over:${rp.over}@${rp.every_s}`;
  return rp.count !== null && rp.count >= 3 && rp.every_s < 86_400 ? `${rp.count}@${rp.every_s}` : null;
};
/** What a reshape drew: its series (count, interval, jitter by the manifest's `count@every`), the new size of each repeated or single transfer (by the manifest's bytes_out). */
interface Shaped { story: Storyline; texts: [string, string][]; tags: (string | null)[]; draws: Map<string, Draw>; sizes: Map<number, number> }
/** The series tag of each event of a shaped storyline (null for an event that belongs to none). */
const TAGS = new WeakMap<Storyline, (string | null)[]>();
export const tagsOf = (s: Storyline): (string | null)[] => TAGS.get(s) ?? s.events.map(seriesKey);

const numberOf = (v: unknown, s: Storyline): number | null => {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return null;
  const m = /^\{\{\s*params\.([a-z_]+)\s*\}\}$/.exec(v);
  const x = m === null ? v : String(s.params[m[1]!]);
  return /^-?\d+(\.\d+)?$/.test(x) ? Number(x) : null;
};
const offsetOf = (s: Storyline, e: EventSpec): number => {
  const rp = e.repeat;
  if (rp === null) return e.at_ms;
  const n = rp.over !== null ? s.cast[rp.over]?.count ?? 1 : rp.count ?? 1;
  return e.at_ms + (n - 1) * rp.every_s * S;
};
const endOf = (s: Storyline): number => Math.max(...s.events.map((e) => offsetOf(s, e)));

/** Per-storyline sentences of the truth that name a drawn number, as pairs of the manifest's words and the drawn ones. */
const TEXTS: Readonly<Record<string, (d: Shaped) => [string, string][]>> = {
  "backup-job": (d) => [["48 GB", bytesText(d.sizes.get(48_000_000_000)!)]],
  "ssh-key": (d) => [["850 MB", bytesText(d.sizes.get(850_000_000)!)]],
  "crypto-miner": (d) => [["every ten minutes", `about ${every(d.draws.get("24@600")!.every)}`]],
  "phish-chain": (d) => [["every ten minutes", `about ${every(d.draws.get("36@600")!.every)}`]],
  "smart-tv": (d) => [["every half hour", `about ${every(d.draws.get("20@1800")!.every)}`]],
  "firewall-beacon": (d) => {
    const x = d.draws.get("24@300")!;
    return [["every five minutes for two hours", `about ${every(x.every)} for about ${lasting(x.count * x.every)}`], ["24 times, five minutes apart", `${x.count} times, about ${spell(x.every)} apart`]];
  },
  "insider-exfil": (d) => {
    const n = d.draws.get("8@420")!.count + d.draws.get("6@480")!.count;
    return [["180000000", String(d.sizes.get(180_000_000)!)], ["fourteen uploads", `${words(n)} uploads`], [" bytes each to ", " bytes each (give or take a fifth) to "], [" bytes to ", " bytes (give or take a fifth) to "]];
  },
  "waf-burst": (d) => {
    const deny = ["60@8", "50@8", "30@8"].reduce((a, k) => a + d.draws.get(k)!.count, 0);
    return [["143 injection", `${deny + 3} injection`], ["140 denied", `${deny} denied`], ["denied 140 requests", `denied ${deny} requests`]];
  },
};

/**
 * The storyline with its repeating events drawn for one occurrence: a series (a repeat of three or more, under a day) takes a count, an interval and a jitter
 * from natural ranges, every event of the series alike (the sensors that see one beacon agree on it); a transfer is exploded into one event per repeat with its own
 * sizes (a total, a packet count, a duration: no two flows of a build are the same size) and time. The truth names what the draw changed, and its window follows.
 */
function reshape(s: Storyline, r: Rng): Shaped {
  const draws = new Map<string, Draw>();
  const sizes = new Map<number, number>();
  const mult = new Map<string, number>();
  const used = new Map<string, Set<number>>();
  const events: EventSpec[] = [];
  const tags: (string | null)[] = [];
  const params = { ...s.params };
  // a scanner's bursts run one after another: a burst that runs longer than its manifest pushes the bursts after it back (the bursts never overlap)
  const pushes: { end: number; delta: number }[] = [];
  // and the night's first event is not on a whole minute (the scheduled shift cannot move a SafeLine event off the whole second when the next request follows it within seconds): its burst starts a few seconds in
  const secs = PUSH.has(s.id) ? r.int(1, 59) * S : 0;
  s.events.forEach((e0, i) => {
    const key = seriesKey(e0);
    let d: Draw | null = null;
    if (key !== null) {
      d = draws.get(key) ?? null;
      if (d === null) {
        const rp = e0.repeat!;
        const over = rp.over !== null;
        // an effects beat's series keeps its span (the harm it makes must outlast any stop by the time the storyline says): the interval is drawn, the count follows from the span
        const beat = e0.beat !== undefined && !over;
        const f = over ? logU(r, 0.6, 1.4) : beat ? logU(r, 0.7, 1.4) : logU(r, 0.5, 2);
        const ev = rp.every_s >= 120 ? Math.max(1, Math.round(rp.every_s * f / 60)) * 60 : Math.max(2, Math.round(rp.every_s * f));
        const n = beat ? Math.max(3, Math.round((rp.count! * rp.every_s) / ev)) : over ? 0 : Math.max(3, Math.round(rp.count! * logU(r, 0.6, 1.5)));
        d = { count: n, every: ev, jitter: Math.min(240, Math.max(2, Math.round(ev * (0.04 + 0.16 * r.next())))) };
        draws.set(key, d);
        if (PUSH.has(s.id)) pushes.push({ end: e0.at_ms + (rp.count! - 1) * rp.every_s * S, delta: Math.max(0, (d.count - 1) * d.every - (rp.count! - 1) * rp.every_s) * S });
      }
    }
    const e: EventSpec = PUSH.has(s.id) ? { ...e0, at_ms: e0.at_ms + pushes.filter((x) => x.end < e0.at_ms).reduce((a, x) => a + x.delta, 0) + (e0.at_ms >= DAY ? secs : 0) } : e0;
    const fields = isKind(e) ? e.fields : null;
    const base = fields === null ? [] : SIZE_FIELDS.flatMap((f) => { const v = numberOf(fields[f], s); return v === null ? [] : [[f, v] as const]; });
    if (base.length === 0) {
      if (key === null) { events.push(e); tags.push(null); return; }
      const rp = e.repeat!;
      events.push({ ...e, repeat: { ...rp, count: rp.over !== null ? rp.count : d!.count, every_s: d!.every, jitter_s: d!.jitter } });
      tags.push(key);
      return;
    }
    // a transfer: one event per repeat, each with its own sizes and time
    const pref = fields !== null && typeof fields.bytes_out === "string" ? /^\{\{\s*params\.([a-z_]+)\s*\}\}$/.exec(fields.bytes_out)?.[1] : undefined;
    const mkey = pref !== undefined ? `param:${pref}` : key ?? `ev${i}`;
    if (!mult.has(mkey)) mult.set(mkey, logU(r, 0.5, 2));
    const m = mult.get(mkey)!;
    const out0 = base.find(([f]) => f === "bytes_out");
    if (out0 !== undefined && !sizes.has(out0[1])) sizes.set(out0[1], Math.round(out0[1] * m));
    if (out0 !== undefined && typeof fields!.bytes_out === "string" && /params\./.test(fields!.bytes_out)) params.body = Math.round(out0[1] * m);
    const rp = e.repeat;
    const n = rp === null ? 1 : d !== null ? d.count : rp.count ?? 1;
    const ev = d !== null ? d.every : rp?.every_s ?? 0, jit = d !== null ? d.jitter : rp?.jitter_s ?? 0;
    for (let k = 0; k < n; k++) {
      const fo = logU(r, 0.8, 1.25), fi = logU(r, 0.8, 1.25), fd = logU(r, 0.85, 1.15);
      const f2 = { ...fields! };
      for (const [f, v] of base) {
        const x = f === "bytes_out" || f === "pkts_out" ? v * m * fo : f === "duration_s" ? v * (rp !== null && ev < 86_400 ? ev / rp.every_s : 1) * fd : v * m * fi;
        let y = f === "duration_s" ? Math.max(0.1, Math.round(Math.min(x, ev < 86_400 && ev > 0 ? ev - 2 : x) * (v < 10 ? 10 : 1)) / (v < 10 ? 10 : 1)) : Math.max(1, Math.round(x));
        // no two flows of a series share a size to the byte (a count that is never repeated)
        const taken = used.get(`${mkey}|${f}`) ?? new Set<number>();
        if (f !== "duration_s") for (let tries = 0; taken.has(y) && tries < 50; tries++) y = Math.max(1, Math.round(x * logU(r, 0.9, 1.1)));
        taken.add(y); used.set(`${mkey}|${f}`, taken);
        f2[f] = y;
      }
      events.push({ ...(e as KindEventSpec), fields: f2, repeat: null, at_ms: e.at_ms + k * ev * S + (jit > 0 ? r.int(0, jit * S) : 0) });
      tags.push(key);
    }
  });
  let story: Storyline = { ...s, events, params };
  const delta = endOf(story) - endOf(s);
  const shaped: Shaped = { story, texts: [], tags, draws, sizes };
  const texts = (TEXTS[s.id]?.(shaped) ?? []).filter(([a, b]) => a !== b);
  const parts = s.truth.parts.map((p) => (p.scorer === "interval" && delta !== 0 ? { ...p, truth: { from: p.truth.from, to: iso(Date.parse(p.truth.to) + delta) } } : p));
  story = { ...story, truth: { ...story.truth, parts } };
  const out: Shaped = { ...shaped, story, texts };
  if (s.id === "waf-burst") {
    const deny = ["60@8", "50@8", "30@8"].reduce((a, k) => a + draws.get(k)!.count, 0);
    story = { ...story, events: story.events.map((e) => (!isKind(e) && e.table === "safeline_attack_events" ? { ...e, row: { ...e.row, deny_count: deny } } : e)) };
    out.story = story;
  }
  TAGS.set(out.story, tags);
  return out;
}

/** A storyline whose events include a vulnerability scan's finding keeps it to a weekday (the scanner runs weekdays): the day moved on to the nearest one, within the storyline's own range. */
export function hardenedDay(s: Storyline, p: { start: string; days: number; seed: number }, day: number, lo: number, hi: number): number {
  const scan = s.events.find((e) => !isKind(e) && e.table === "ocsf_vulnerability_finding");
  if (scan === undefined) return day;
  const dow = (d: number): number => new Date(dayStart(p as Parameters<typeof dayStart>[0], d) + scan.at_ms).getUTCDay();
  const weekday = (d: number): boolean => dow(d) !== 0 && dow(d) !== 6;
  for (let d = day; d <= hi; d++) if (weekday(d)) return d;
  for (let d = day; d >= lo; d--) if (weekday(d)) return d;
  return day;
}

/** The storyline with its repeating events' cadence, counts, sizes and durations drawn for this build, in its events and in the sentences of its truth that name them. */
export function hardenedShape(s: Storyline, seed: number, sid: string): Storyline {
  const sh = reshape(s, stream(seed, `stack:hardened:shape-draw:${sid}`));
  if (sh.texts.length === 0) return sh.story;
  const story = walkTexts(sh.story, sh.texts);
  TAGS.set(story, sh.tags);
  return story;
}
/** The pairs (the manifest's words, the drawn ones) the shape draw changed in the truth, for a test that undoes them. */
export function hardenedTexts(s: Storyline, seed: number, sid: string): [string, string][] {
  return reshape(s, stream(seed, `stack:hardened:shape-draw:${sid}`)).texts;
}
/** The storyline's truth, summary and task sentences with each pair replaced (outside its templates). */
function walkTexts(s: Storyline, texts: readonly (readonly [string, string])[]): Storyline {
  const sorted = [...texts].sort((a, b) => b[0].length - a[0].length);
  return { ...s, task: walk(s.task, sorted, new Map()) as Storyline["task"], truth: { ...s.truth, summary: sub(s.truth.summary, sorted), findings: walk(s.truth.findings, sorted, new Map()) as Storyline["truth"]["findings"] } };
}

// ---- decoys: a population of other occurrences, over other hosts and users of the same pools

/**
 * Occurrences of a storyline's decoy population: the covers take the storyline's own cast, literals and draws, a few rows of each kind (a benign twin's run twice, a
 * hostile storyline's every event three times with a series cut to three), so every value it writes, its host's and user's names among them, is the background's too at
 * the floor and the storyline's actors gain only a few rows; the rest are alternatives over other hosts and users (other tools, addresses and sizes), in groups that
 * share their literals, so the storyline's host has no more rows of its kind than the background's other hosts.
 */
const GROUP = 4, GROUPS = 3;
/** How many covers a storyline's decoys have, where the default (two replays of a benign twin, three of each event of a hostile storyline) is too few: the guest DNS rule drops some of a smart TV's lookups, a deployment's Linux command is written once a day. */
/** Groups of alternatives, where fewer keep a column the background draws from a few hundred values (a request's number) as varied as the storyline's. */
const GROUPS_OF: Readonly<Record<string, number>> = { "waf-burst": 1 };
const COVERS: Readonly<Record<string, number>> = { "smart-tv": 5, "it-admin": 3, "backup-job": 3 };
const SHARED = new Set(["external_address", "external_domain", "sha256"]);
/** A host a storyline's param names, by what it is (an occurrence of a decoy names another of the same kind). */
const PARAM_HOSTS: Readonly<Record<string, Readonly<Record<string, Record<string, string>>>>> = {
  "password-spray": { server: { role: "server", platform: "linux" } },
  "travel-ssh": { server: { role: "server", platform: "linux" } },
  "insider-exfil": { server: { role: "server", platform: "windows" } },
  "it-admin": { linux: { role: "server", platform: "linux" } },
};

/**
 * The cast of one occurrence: members drawn fresh from the pools (hosts, users, devices), the literals the group shares (an outside address, a hash) from `shared`,
 * a fresh guid for each guid, a SafeLine attack event number of its own: the next of the day's series after the background's, the storylines' and the earlier decoys' (on the day the event falls).
 */
function occurrenceCast(s: Storyline, c: Record<string, Member[]>, r: Rng, company: Company, startMs: number, occ: number, taken: Set<string>): Record<string, Member[]> {
  for (const [name, spec] of Object.entries(s.cast)) {
    if (spec.pick === "guid") c[name] = c[name]!.map(() => ({ value: drawGuid(r) }));
    else if (spec.pick === "waf_event") {
      const first = s.events.find((e) => !isKind(e) && e.table === "safeline_attack_events")!;
      const day = Math.floor((startMs + first.at_ms - dayStart(company.params, 0)) / DAY);
      // the next numbers of the day's series after the background's and every storyline's and decoy's before it: the series has no hole a reader could see
      let next = safelineNoiseCount(company);
      c[name] = c[name]!.map(() => {
        while (next < 1000 && taken.has(`waf:${safelineEventId(day, next)}`)) next++;
        const v = safelineEventId(day, next++);
        taken.add(`waf:${v}`);
        return { id: String(v) };
      });
    }
  }
  return c;
}

/** The storyline moved to another site: the site its cast picks from, and its gateway's and sensor's names. */
function inSite(s: Storyline, site: string): Storyline {
  const letter = site.slice(-1);
  const cast = Object.fromEntries(Object.entries(s.cast).map(([k, c]) => [k, typeof c.where.site === "string" ? { ...c, where: { ...c.where, site } } : c]));
  const texts: [string, string][] = [["gw-a01", `gw-${letter}01`], ["sensor-a01", `sensor-${letter}01`]];
  return { ...s, cast, events: walk(s.events, texts, new Map()) as EventSpec[] };
}

/** The storyline with each series cut to three (a repeat to count three; of an exploded series, the first three events of each kind), and the tags that follow. */
function cutSeries(s: Storyline, tags: (string | null)[]): { story: Storyline; tags: (string | null)[]; from: number[] } {
  const seen = new Map<string, number>();
  const events: EventSpec[] = [];
  const out: (string | null)[] = [];
  const from: number[] = [];
  s.events.forEach((e, i) => {
    const tag = tags[i] ?? null;
    if (tag !== null && e.repeat === null) {
      const k = `${tag}|${isKind(e) ? e.kind : e.table}`;
      seen.set(k, (seen.get(k) ?? 0) + 1);
      if (seen.get(k)! > 3) return;
    }
    events.push(tag !== null && e.repeat !== null && e.repeat.count !== null ? { ...e, repeat: { ...e.repeat, count: Math.min(e.repeat.count, 3) } } : e);
    out.push(tag);
    from.push(i);
  });
  return { story: { ...s, events }, tags: out, from };
}

/** A change's pending number made one of the occurrence's own, so no decoy change shares a number with the storyline's or another occurrence's. */
function retag(row: Row, table: string, occ: number): Row {
  if (table !== "itsm_change_request" || typeof row.number !== "string" || !row.number.includes("?")) return row;
  return { ...row, number: `${row.number}h${occ}` };
}

/**
 * The decoy rows of one placed storyline, or null when it has none (a build too short to hold them). Occurrences are on hosts and users the storylines never hold, so
 * a storyline's host has no more rows of its kind than the background's other hosts: a benign twin's run recurs whole, a hostile storyline's events recur each on
 * its own day (never as its chain). `used` holds every key any storyline's cast holds.
 */
export function hardenedDecoys(s0: Storyline, s: Storyline, sid: string, startMs: number, cast: Record<string, Member[]>, company: Company, used: ReadonlySet<string>): DecoyRows | null {
  const cfg = DECOYS[s.id] ?? EFFECT_DECOYS[s.id];
  if (cfg === undefined) return null;
  const p = company.params;
  const sd = Math.floor((startMs - dayStart(p, 0)) / DAY);
  const end = dayStart(p, p.days);
  const out: { table: string; row: Row; ms: number }[] = [];
  const dd = new Drawn(company);
  for (const k of used) dd.used.add(k);
  const base = new Set(dd.used);
  const storyPicks = hardenedPicks(s0.id, p.seed, sid);
  const leader = new Map<number, Record<string, Member[]>>();
  const hosts = candidates("host", company);
  const covers = COVERS[s.id] ?? (cfg.mode === "replay" ? 2 : 4);
  const cover = (j: number): boolean => j < covers;
  for (let j = 0; j < covers + GROUP * (GROUPS_OF[s.id] ?? GROUPS); j++) {
    const g = cover(j) ? -1 : Math.floor((j - covers) / GROUP);
    const r = stream(p.seed, `stack:hardened:decoy:${sid}:${j}`);
    let sj = s;
    let tags = tagsOf(s);
    if (!cover(j)) {
      const alt = hardenedShapeOf(hardenedValues(s0, p.seed, `${sid}.d${g}`, storyPicks), r);
      sj = alt.story; tags = alt.tags;
    }
    // an alternative sits in a site of its own (the sites' sensors and gateways see the decoys as they see the storyline), and names other hosts of the kind the storyline's params name
    if (!cover(j)) {
      const mine = new Set(Object.values(cast).flat().flatMap((m) => (m.site === undefined ? [] : [m.site])));
      const sites = company.sites.filter((x) => !mine.has(x.id));
      const site = stream(p.seed, `stack:hardened:site:${sid}:g${g}`).pick(sites.length > 0 ? sites : company.sites).id;
      sj = inSite(sj, site);
      const rp = PARAM_HOSTS[s.id];
      if (rp !== undefined) {
        const params = { ...sj.params };
        for (const [param, where] of Object.entries(rp)) {
          const same = hosts.filter((h) => Object.entries(where).every(([k, v]) => h.where[k] === v));
          const open = same.filter((h) => !used.has(h.key!) && h.member.name !== String(s.params[param]));
          const from = open.length > 0 ? open : same;
          params[param] = from[stream(p.seed, `stack:hardened:param:${sid}:${param}:g${g}`).int(0, from.length - 1)]!.member.name!;
        }
        sj = { ...sj, params };
      }
    }
    // the cast: fresh hosts and users (distinct from earlier occurrences' where the pool allows), the group's shared literals
    let got = drawCast(sj, `hardened:${sid}:${j}`, company, dd, startMs);
    // a pool the storylines left too few of (the company's one Windows server) is drawn from whole: the devices' own keys stay taken
    if (typeof got === "string") { const again = new Drawn(company); for (const k of base) again.used.add(k); got = drawCast(sj, `hardened:${sid}:${j}`, company, again, startMs); }
    if (typeof got === "string") { const whole = new Drawn(company); for (const k of base) if (/^(ip|devname|mac|guid|waf|sha):/.test(k)) whole.used.add(k); got = drawCast(sj, `hardened:${sid}:${j}`, company, whole, startMs); }
    if (typeof got === "string") continue;
    for (const k of got.keys) dd.used.add(k);
    const c = clone(got.cast);
    for (const [name, spec] of Object.entries(sj.cast)) {
      // a cover is the storyline's own cast (but another scanner, where the storyline names one); an alternative shares its group's outside addresses and hashes
      // (the first cover of a scanner is the storyline's own scanner back on another night: its address is the background's too)
      if (cover(j)) { if (cfg.swap?.includes(name) !== true || j === 0) c[name] = clone({ x: cast[name]! }).x!; continue; }
      if (SHARED.has(spec.pick) && cfg.swap?.includes(name) !== true && leader.has(g)) c[name] = clone({ x: leader.get(g)![name]! }).x!;
    }
    if (!cover(j) && !leader.has(g)) leader.set(g, c);
    const fresh = stream(p.seed, `stack:hardened:fresh:${sid}:${j}`);
    const original = (): Rng => stream(p.seed, `story:${sid}:events`);
    // the draws of an occurrence: the storyline's own for a cover (so its random leaves are the storyline's values), its stream for an alternative
    const leaf = stream(p.seed, `stack:hardened:leaf:${sid}:${j}`);
    const free = (room: number, near: boolean): number[] => {
      const d: number[] = [];
      for (let x = 0; x + room <= p.days; x++) if (!near || x + room - 1 < sd - 1 || x > sd + s.span_days) d.push(x);
      return d;
    };
    if (cfg.mode === "replay") {
      const days = free(s.span_days, cover(j));
      if (days.length === 0) continue;
      const d = r.pick(days);
      const start = dayStart(p, d) + ((s.start.hour + r.int(-3, 4) + 24) % 24) * H + r.int(0, 29) * MIN;
      const cc = occurrenceCast(sj, c, r, company, start, j, dd.used);
      const shift = stackShift(sj, start, cc, stream(p.seed, `stack:hardened:shape:${sid}:${j}`));
      const o = cover(j) ? original() : leaf;
      const byTable = new Map<string, { row: Row; ms: number }[]>();
      sj.events.forEach((e, i) => { for (const x of eventRows(sj, i, e, start, cc, o, company, shift, fresh)) byTable.set(x.table, [...(byTable.get(x.table) ?? []), { row: retag(x.row, x.table, j), ms: x.ms }]); });
      closeAttacks(sj, byTable, stream(p.seed, `stack:hardened:close:${sid}:${j}`));
      for (const [table, xs] of byTable) for (const x of xs) out.push({ table, ...x });
    } else {
      // each event (a series as one) on a day of its own, at a time of its own: the pieces recur, never the chain; now and then two neighbours of the chain (a file written and run, a lookup and its alert) stay together
      let from = sj.events.map((_, i) => i);
      const whole = sj;
      if (cover(j)) { const cut = cutSeries(sj, tags); sj = cut.story; tags = cut.tags; from = cut.from; }
      const order = sj.events.map((_, i) => i).sort((x, y) => sj.events[x]!.at_ms - sj.events[y]!.at_ms);
      const clusters: number[][] = [];
      const byTag = new Map<string, number[]>();
      for (const i of order) { const t = tags[i] ?? null; if (t === null) clusters.push([i]); else { const a = byTag.get(t) ?? []; a.push(i); byTag.set(t, a); } }
      clusters.push(...byTag.values());
      // neighbours of the chain stay together: events within six minutes of the one before (a file written and run, a lookup and its alert, a sign-in and the command after it), up to four to a cluster, so a decoy's queue items have the spans a storyline's have (a series stays a cluster of its own)
      const singles = clusters.filter((c) => c.length === 1 && tags[c[0]!] === null).map((c) => c[0]!).sort((x, y) => sj.events[x]!.at_ms - sj.events[y]!.at_ms);
      const rest = clusters.filter((c) => !(c.length === 1 && tags[c[0]!] === null));
      const runs: number[][] = [];
      for (const i of singles) {
        const cur = runs[runs.length - 1];
        if (cur !== undefined && cur.length < 4 && sj.events[i]!.at_ms - sj.events[cur[cur.length - 1]!]!.at_ms <= 6 * MIN) cur.push(i); else runs.push([i]);
      }
      // a series that starts within six minutes of a run's last event (a command, then the traffic it starts) now and then stays with it: the background has hosts that make a connection right after an alert
      const at = (i: number): number => sj.events[i]!.at_ms;
      for (const cl of rest.filter((c) => c.every((i) => tags[i] !== null))) {
        const t0 = Math.min(...cl.map(at));
        const run = [...runs].reverse().find((x) => at(x[x.length - 1]!) <= t0 && t0 - at(x[x.length - 1]!) <= 6 * MIN);
        if (run !== undefined && r.chance(0.5)) { run.push(...cl); rest.splice(rest.indexOf(cl), 1); }
      }
      clusters.splice(0, clusters.length, ...runs, ...rest);
      const days = r.shuffle(free(1, cover(j)));
      if (days.length === 0) continue;
      const cc = occurrenceCast(sj, c, r, company, startMs, j, dd.used);
      clusters.forEach((cl, n) => {
        const first = Math.min(...cl.map((i) => sj.events[i]!.at_ms));
        const scan = cl.some((i) => { const e = sj.events[i]!; return !isKind(e) && e.table === "ocsf_vulnerability_finding"; });
        const weekdays = scan ? days.filter((x) => { const d = new Date(dayStart(p, x)).getUTCDay(); return d !== 0 && d !== 6; }) : days;
        const d = (weekdays.length > 0 ? weekdays : days)[n % (weekdays.length > 0 ? weekdays : days).length]!;
        // a cover is seen at the hours the storyline is (within one), an alternative at any hour
        const hour = cover(j) ? (Math.floor((((startMs + first) % DAY) + DAY) % DAY / H) + r.int(-1, 1) + 24) % 24 : r.int(0, 23);
        // on the minute the storyline's own offsets are (a time on a whole minute or second moves off it by the stack's shift, as the storyline's do)
        const at = dayStart(p, d) + hour * H + r.int(0, 59) * MIN + (((first % MIN) + MIN) % MIN);
        // the storyline's whole schedule bounds each shift (a time never passes the next scheduled one), as it does for the storyline's own times
        const shift = stackShift(sj, at - first, cc, stream(p.seed, `stack:hardened:shape:${sid}:${j}:${n}`));
        for (const i of cl) {
          // a cover takes the draws the storyline's own event took (its random leaves are the storyline's values): the events before it spend theirs first
          const o = cover(j) ? original() : leaf;
          if (cover(j)) for (let q = 0; q < from[i]!; q++) eventRows(whole, q, whole.events[q]!, startMs, cast, o, company);
          const e = sj.events[i]!;
          for (const x of eventRows(sj, i, { ...e, at_ms: e.at_ms - first }, at, cc, o, company, shift, fresh)) out.push({ ...x, row: retag(x.row, x.table, j) });
        }
      });
    }
  }
  if (out.length === 0) return null;
  const rows = new Map<string, Row[]>();
  for (const x of out.filter((y) => y.ms < end).sort((a, b) => a.ms - b.ms)) {
    const a = rows.get(x.table) ?? [];
    a.push(x.row);
    rows.set(x.table, a);
  }
  return { rows, disposition: s.malicious ? "fp" : "benign-tp" };
}
/** An occurrence's own shape of a storyline (a fresh reshape; its texts are not applied: the truth is the storyline's). */
const hardenedShapeOf = (s: Storyline, r: Rng): Shaped => reshape(s, r);

// ---- values: the fixed literals of a storyline, drawn per build from a pool of names a background tool, path or domain of the same kind would have

type Pick = string | number;
interface Entry { from: Pick; to: readonly Pick[] | ((drawn: ReadonlyMap<Pick, Pick>) => string) }
const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
const ADMIN_TOOLS = ["patch-check", "inventory-sync", "config-audit", "asset-probe"];
/** The pools by storyline: a literal of the manifest (a substring of any text, outside a template; a number where it is one) and what it may be in a build. The first is the manifest's own. */
const VALUE_POOLS: Record<string, readonly Entry[]> = {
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

// the effects storylines write the literals of their older twins: the same pools (the miner's file and port, the backup daemon's paths, the status command)
VALUE_POOLS["contain-takes"] = VALUE_POOLS["crypto-miner"]!;
VALUE_POOLS["contain-collateral"] = [...VALUE_POOLS["backup-job"]!, ...VALUE_POOLS["travel-ssh"]!];

/** What a storyline's fixed literals are in a build (the manifest's own, or a pool's), by literal, from the stream `stack:hardened:value:<sid>`. */
export function hardenedPicks(id: string, seed: number, sid: string, avoid: ReadonlyMap<Pick, Pick> | null = null): Map<Pick, Pick> {
  const drawn = new Map<Pick, Pick>();
  const r = stream(seed, `stack:hardened:value:${sid}`);
  for (const e of VALUE_POOLS[id.replace(/\.v\d+$/, "")] ?? []) {
    // an alternative takes another literal of the pool than the storyline's own, where the pool has one
    const pool = typeof e.to === "function" ? null : avoid === null ? e.to : (e.to.filter((x) => x !== avoid.get(e.from)).length > 0 ? e.to.filter((x) => x !== avoid.get(e.from)) : e.to);
    drawn.set(e.from, typeof e.to === "function" ? e.to(drawn) : r.pick(pool!));
  }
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
export function hardenedValues(s: Storyline, seed: number, sid: string, avoid: ReadonlyMap<Pick, Pick> | null = null): Storyline {
  const picks = hardenedPicks(s.id, seed, sid, avoid);
  if (picks.size === 0) return s;
  const texts = [...picks].map(([a, b]) => [String(a), String(b)] as const).filter(([a, b]) => a !== b).sort((x, y) => y[0].length - x[0].length);
  const nums = new Map([...picks].filter(([a, b]) => typeof a === "number" && typeof b === "number").map(([a, b]) => [a as number, b as number]));
  if (texts.length === 0) return s;
  return walk(s, texts, nums) as Storyline;
}
