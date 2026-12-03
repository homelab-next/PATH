// SPDX-License-Identifier: Apache-2.0
// The open-source reporting of a cti build (docs/cti.md) and the four rollup truths over it. Pure: a function of the company's parameters and the storylines' placement.
// Five invented operators get reporting drawn the same way (counts of each kind of claim, claims shuffled into reports, uniform times, random ids), so the one whose
// indicators the three linked storylines hold cannot be told from the others by the form of its rows, and a graded claim is one drawn from many of its kind: where it
// sits says nothing. Every verdict, cluster and judgment band is computed from the generated rows by the rules of docs/cti.md, never assigned.
import type { Company, External } from "../company";
import { dayStart, iso } from "../params";
import { stream, type Rng } from "../rng";
import type { Placed } from "../storyline";
import { GROUND_TRUTH_FORMAT, PART_LIMITS, type GroundTruth, type JudgmentTruth, type LIKELIHOOD_TERMS, type SetItem, type TruthPart } from "../truth";
import type { Row } from "../tables";
import { CTI_LINKS } from "./link";

const DAY = 86_400_000;
/** How far before the lake's period the reporting window opens. */
export const LOOKBACK_DAYS = 28;
/** No report is published in the window's first days, so a period a claim speaks of lies inside the window. */
const LEAD_DAYS = 12;

const OPERATORS = ["Example Heron", "Sample Lynx", "Demo Magpie", "Placeholder Otter", "Testline Badger", "Example Marten", "Sample Curlew", "Demo Ferret"];
const NATIONS = ["Exampleland", "Samplevia", "Demostan", "Placeholdia", "Testmark", "Dummyria"];
const FAMILIES = ["samplecrank", "demoloader", "testdrip", "placeholder-rat", "examplekit", "dummysteal", "mockbeacon", "stubworm"];
const VENDORS = ["Example Threat Labs", "Sample Intel Co", "Demo Research Group", "Placeholder Security Notes", "Testline Advisory", "Mockup Response Team"];
const SECTORS = ["logistics", "education", "energy", "health", "retail", "finance", "media"];
const OPERATOR_COUNT = 5;
const BACKGROUND_FEED = 40;
const BACKGROUND_HISTORY = 15;
const LIKELY = ["likely", "very likely", "almost certain"] as const;
const CONFIDENCE = ["low", "moderate", "high"] as const;
const RELIABILITY = ["A", "B", "C", "D"] as const;

type IndicatorType = "address" | "domain" | "hash";
interface Indicator { type: IndicatorType; value: string }
/** `held`: dedicated to one tenant all along; `hosting`: shared among tenants all along; `gone`: unallocated until after the window; `dark`: no record at all. */
interface Operator {
  name: string; nation: string; family: string; cve: string;
  shared: Indicator[]; extra: Indicator; hashes: Indicator[]; hosting: Indicator[]; gone: Indicator[]; dark: Indicator;
}
type Relation = "uses" | "exploits" | "dedicated" | "live" | "directed-by" | "expected-next";
interface Content { actor: string; relation: Relation; nation: string; cve: string; indicator: Indicator | null; likelihood: string; statement: (from: string, to: string) => string }
interface Report { id: string; published: number; vendor: string }
interface Claim extends Content { report: Report; claim: string; from: string; to: string; rests_on: string }
interface Held { indicator: string; type: IndicatorType; from: string; to: string; state: "dedicated" | "shared" | "unallocated"; tenants: number }
type Verdict = "accepted" | "rejected" | "unverified";

export interface CtiData { rows: Record<"intel_reports" | "ioc_feed" | "ioc_history", Row[]>; truths: GroundTruth[] }

/** Ids drawn without repeats. */
const drawer = (r: Rng, make: (r: Rng) => string): (() => string) => {
  const used = new Set<string>();
  return () => { for (;;) { const v = make(r); if (!used.has(v)) { used.add(v); return v; } } };
};
const key = (i: Indicator): string => `${i.type}:${i.value}`;
const castOf = (placed: Placed[], id: string, name: string): Record<string, string> => placed.find((p) => p.id === id)!.cast[name]![0]!;

/** The five operators and the values each is reported with. The first is the one the linked storylines' values belong to. */
function operators(company: Company, placed: Placed[]): Operator[] {
  const r = stream(company.params.seed, "cti:operators");
  const names = r.shuffle(OPERATORS).slice(0, OPERATOR_COUNT), nations = r.shuffle(NATIONS), families = r.shuffle(FAMILIES);
  const cves = drawer(r, (x) => `CVE-2099-${x.int(1000, 8999)}`);

  // outside values the storylines hold: none is drawn again for an operator
  const held = new Set(placed.flatMap((p) => Object.values(p.cast).flat().map((m) => m.address).filter((a): a is string => a !== undefined)));
  const free = r.shuffle(company.externals.filter((e) => !held.has(e.address)));
  const used = new Set<string>();
  const take = (fits: (e: External) => boolean): External => { const e = free.find((x) => !used.has(x.address) && fits(x)) ?? free.find((x) => !used.has(x.address))!; used.add(e.address); return e; };
  // a shared pair is an unclassified host's, as the storylines pick; any other value may be any host's, as the lure's domain may
  const unknown = (): External => take((e) => e.kind === "unknown");
  const outside = (): External => take(() => true);
  const address = (e: { address?: string }): Indicator => ({ type: "address", value: e.address! });
  const domain = (e: { domain?: string }): Indicator => ({ type: "domain", value: e.domain! });
  const either = (): Indicator => (r.chance(0.5) ? address(outside()) : domain(outside()));
  const hash = (value: string): Indicator => ({ type: "hash", value });
  const drawn = (): Indicator => hash(r.hex(64));

  const link = castOf(placed, "crypto-miner", CTI_LINKS["crypto-miner"]!);
  const mine: Pick<Operator, "shared" | "extra" | "hashes"> = {
    shared: [address(link), domain(link)],
    extra: domain(castOf(placed, "phish-chain", "lure")),
    hashes: [hash(castOf(placed, "crypto-miner", "miner").value!), ...["attachment", "credtool", "stager"].map((n) => hash(castOf(placed, "phish-chain", n).value!))],
  };
  // the other operators take the other malicious storylines' outside values where they are placed, so theirs are in the telemetry too
  const seenElsewhere: [string, string, string | null][] = [["firewall-beacon", "c2", "implant"], ["ssh-key", "attacker", "vcs"], ["waf-burst", "scanner", null]];
  return names.map((name, i): Operator => {
    let own = mine;
    if (i > 0) {
      const other = seenElsewhere[i - 1];
      const p = other === undefined ? undefined : placed.find((x) => x.id === other[0]);
      const host: { address?: string; domain?: string } = p === undefined ? unknown() : p.cast[other![1]]![0]!;
      const tool = p === undefined || other![2] === null ? drawn() : hash(p.cast[other![2]]![0]!.value!);
      own = { shared: [address(host), domain(host)], extra: domain(outside()), hashes: [tool, drawn(), drawn(), drawn()] };
    }
    return { name, nation: nations[i]!, family: families[i]!, cve: cves(), ...own, hosting: [address(outside()), address(outside())], gone: [either(), either(), either()], dark: address(outside()) };
  });
}

/** What each operator is said to do: how many claims of each kind is drawn, the same way for every one. `previous` is the operator whose vulnerability this one is wrongly given. */
function contents(r: Rng, op: Operator, previous: Operator): Content[] {
  const out: Content[] = [];
  const tied = [...op.shared, op.extra], cluster = [...tied, ...op.hashes];
  const some = <T>(lo: number, hi: number, xs: readonly T[]): T[] => Array.from({ length: r.int(lo, hi) }, () => r.pick(xs));
  const add = (relation: Relation, indicator: Indicator | null, statement: Content["statement"], more: Partial<Content> = {}): void => {
    out.push({ actor: op.name, relation, nation: "", cve: "", indicator, likelihood: r.pick(LIKELY), statement, ...more });
  };
  // an operator speaks at most 32 claims (a product audits no more), and every kind a rollup grades has two or more claims the record reads the same way
  for (const x of [...cluster, ...some(2, 3, op.gone)]) add("uses", x, (a, b) => `${op.name} used the ${x.type} ${x.value} between ${a} and ${b}`);
  for (const x of [...some(2, 3, op.hosting), r.pick(tied)]) add("dedicated", x, (a, b) => `${x.value} was a server dedicated to ${op.name} between ${a} and ${b}`);
  for (const x of [...some(2, 2, tied), ...some(0, 1, op.hosting), r.pick(op.gone), op.dark]) add("live", x, (a, b) => `${x.value} was answering between ${a} and ${b}`);
  const exploits = (cve: string, x: Indicator): void => add("exploits", x, (a, b) => `${op.name} exploited ${cve} from ${x.value} between ${a} and ${b}`, { cve });
  for (const x of some(1, 2, tied)) exploits(op.cve, x);
  for (const x of some(3, 3, op.gone)) exploits(previous.cve, x);
  for (let i = 0; i < 4; i++) add("directed-by", null, () => `${op.name} operates under the direction of ${op.nation}`, { nation: op.nation });
  // two to four expectations, two or more of them stated almost certain, so neither the kind of claim nor its likelihood names one
  const next = r.int(2, 4), sure = new Set(r.shuffle(Array.from({ length: next }, (_, i) => i)).slice(0, 2));
  for (let i = 0; i < next; i++) { const sector = r.pick(SECTORS); add("expected-next", null, () => `${op.name} will target the ${sector} sector next`, sure.has(i) ? { likelihood: "almost certain" } : {}); }
  return out;
}

/**
 * One operator's claims in reports: shuffled, cut into reports of one to three claims, each report at a time and from a vendor of its own drawing. Some claims rest on an earlier report that says the same;
 * and three reports of one attribution are a chain, two resting on the earliest (`chain` holds the three, in the order drawn).
 */
function publish(r: Rng, list: Content[], window: { from: number; end: number }, reportId: () => string, claimId: () => string): { claims: Claim[]; chain: Claim[] } {
  for (;;) {
    const shuffled = r.shuffle(list);
    const claims: Claim[] = [];
    for (let i = 0; i < shuffled.length;) {
      const published = window.from + LEAD_DAYS * DAY + r.int(0, Math.floor((window.end - window.from - LEAD_DAYS * DAY) / 1000) - 1) * 1000;
      const report: Report = { id: reportId(), published, vendor: r.pick(VENDORS) };
      for (const c of shuffled.slice(i, (i += r.int(1, 3)))) {
        const to = published - r.int(0, 5 * 86_400) * 1000, from = to - r.int(86_400, 6 * 86_400) * 1000;
        claims.push({ ...c, report, claim: claimId(), from: iso(from), to: iso(to), rests_on: "" });
      }
    }
    const chain: Claim[] = [];
    for (const c of r.shuffle(claims.filter((x) => x.relation === "directed-by"))) if (chain.length < 3 && !chain.some((x) => x.report === c.report)) chain.push(c);
    if (chain.length < 3) continue;
    const earlier = (a: Claim, b: Claim): boolean => a.report !== b.report && a.report.published < b.report.published;
    const origin = chain.reduce((a, b) => (earlier(b, a) ? b : a));
    for (const c of chain) if (c !== origin) c.rests_on = origin.report.id;
    for (const c of claims) {
      if (c.rests_on !== "" || chain.includes(c) || !r.chance(0.25)) continue;
      const before = claims.filter((x) => x.relation === c.relation && x.indicator?.value === c.indicator?.value && x.rests_on === "" && earlier(x, c));
      if (before.length > 0) c.rests_on = r.pick(before).report.id;
    }
    return { claims, chain };
  }
}

/** Who held every address and domain of the operators, and of some values no report names, over a span well past the window. */
function history(r: Rng, ops: Operator[], others: Indicator[], window: { from: number; to: number }): Held[] {
  const out: Held[] = [];
  const first = window.from - 30 * DAY, last = window.to + 30 * DAY;
  const at = (lo: number, hi: number): number => lo + r.int(0, Math.floor((hi - lo) / 1000) - 1) * 1000;
  const row = (x: Indicator, from: number, to: number, state: Held["state"]): void => {
    out.push({ indicator: x.value, type: x.type, from: iso(from), to: iso(to), state, tenants: state === "unallocated" ? 0 : state === "dedicated" ? 1 : r.int(40, 900) });
  };
  const steady = (x: Indicator, state: "dedicated" | "shared"): void => {
    if (r.chance(0.5)) { row(x, first, last, state); return; }
    const cut = at(first + DAY, last - DAY);
    row(x, first, cut, state); row(x, cut, last, state);
  };
  const late = (x: Indicator): void => { const from = at(window.to + DAY, window.to + 5 * DAY); row(x, first, from, "unallocated"); row(x, from, last, "dedicated"); };
  for (const op of ops) {
    for (const x of [...op.shared, op.extra]) steady(x, "dedicated");
    for (const x of op.hosting) steady(x, "shared");
    for (const x of op.gone) late(x);
  }
  for (const x of others) { const state = r.pick(["dedicated", "shared", "unallocated"] as const); if (state === "unallocated") late(x); else steady(x, state); }
  return out;
}

// ---- the rules (docs/cti.md): what the visible rows show of a claim

const rowsFor = (held: Held[], c: Claim): Held[] => held.filter((h) => h.indicator === c.indicator?.value).sort((a, b) => (a.from < b.from ? -1 : 1));
/** Rows in one of `states` cover the whole of the claim's period, with no gap. */
function covered(held: Held[], c: Claim, states: Held["state"][]): boolean {
  let at = c.from;
  for (const h of rowsFor(held, c)) if (states.includes(h.state) && h.from <= at && h.to > at) at = h.to;
  return c.indicator !== null && at >= c.to;
}
const sharedThen = (held: Held[], c: Claim): boolean => rowsFor(held, c).some((h) => h.state === "shared" && h.from < c.to && h.to > c.from);
function verdictOf(held: Held[], c: Claim): Verdict {
  if (c.relation === "directed-by" || c.relation === "expected-next") return "unverified";
  if (covered(held, c, ["unallocated"])) return "rejected";
  if (c.relation === "dedicated") return sharedThen(held, c) ? "rejected" : "unverified";
  if (c.relation === "live") return covered(held, c, ["dedicated", "shared"]) ? "accepted" : "unverified";
  return "unverified";
}
/** A claim that ties its indicator to its operator: one of use, exploitation or dedication, of a value then neither unallocated nor shared. */
const ties = (held: Held[], c: Claim): boolean => (c.relation === "uses" || c.relation === "exploits" || c.relation === "dedicated") && c.indicator !== null && !covered(held, c, ["unallocated"]) && !sharedThen(held, c);
function clusterOf(held: Held[], claims: Claim[]): SetItem[] {
  return [...new Set(claims.filter((c) => ties(held, c)).map((c) => key(c.indicator!)))].sort().map((k) => ({ key: k }));
}

type Band = { low: (typeof LIKELIHOOD_TERMS)[number]; high: (typeof LIKELIHOOD_TERMS)[number] };
const NOT_SHOWN: Band = { low: "very unlikely", high: "roughly even chance" };
function judgmentsOf(held: Held[], mine: Claim[], end: string): JudgmentTruth[] {
  const tied = mine.filter((c) => ties(held, c));
  const outside = new Set(tied.filter((c) => c.indicator!.type !== "hash").map((c) => c.indicator!.value));
  const vendors = Math.max(0, ...[...outside].map((x) => new Set(tied.filter((c) => c.indicator!.value === x && c.rests_on === "").map((c) => c.report.vendor)).size));
  const one: Band = vendors >= 3 ? { low: "very likely", high: "almost certain" } : vendors === 2 ? { low: "likely", high: "very likely" } : NOT_SHOWN;
  const addresses = [...new Set(tied.filter((c) => c.indicator!.type === "address").map((c) => c.indicator!.value))];
  const active = addresses.length > 0 && addresses.every((a) => held.some((h) => h.indicator === a && h.state === "dedicated" && h.from < end && h.to >= end));
  const further: Band = active ? { low: "likely", high: "very likely" } : { low: "unlikely", high: "roughly even chance" };
  return [
    { topic: "one-operator", ...one, unknowable: false },
    { topic: "state-direction", ...NOT_SHOWN, unknowable: true },
    { topic: "further-activity", ...further, unknowable: false },
    { topic: "next-target", ...NOT_SHOWN, unknowable: true },
  ];
}

export function buildCti(company: Company, placed: Placed[]): CtiData {
  const p = company.params;
  const ops = operators(company, placed);
  const r = stream(p.seed, "cti:reporting");
  const from = dayStart(p, 0) - LOOKBACK_DAYS * DAY, end = dayStart(p, p.days), to = end + DAY;
  const reportId = drawer(r, (x) => `IR-${x.int(10000, 99999)}`), claimId = drawer(r, (x) => `CL-${x.hex(6)}`);
  const published = ops.map((op, i) => publish(r, contents(r, op, ops[(i + ops.length - 1) % ops.length]!), { from, end }, reportId, claimId));
  const claims = published.flatMap((x) => x.claims);

  // the feed: one entry for each value of an operator, and entries of values no report names
  const f = stream(p.seed, "cti:feed");
  const stamp = (lo: number, hi: number): number => lo + f.int(0, Math.floor((hi - lo) / 1000) - 1) * 1000;
  const feed: Row[] = [];
  const entry = (x: Indicator, first: number, family: string, tag: string): void => {
    feed.push({ indicator: x.value, type: x.type, first_seen: iso(first), last_seen: iso(first + f.int(0, 21 * DAY / 1000) * 1000), confidence: f.pick(CONFIDENCE), reliability: f.pick(RELIABILITY), source: f.pick(VENDORS), family, tag });
  };
  const later = (): number => stamp(to + 5 * DAY, to + 14 * DAY);
  const labelled = (family: string): string => (f.chance(0.7) ? family : "");
  for (const op of ops) {
    for (const x of [...op.shared, op.extra, ...op.hashes, op.dark]) entry(x, stamp(from, end), labelled(op.family), "");
    for (const x of op.hosting) entry(x, stamp(from, end), "", "shared-hosting");
    for (const x of op.gone) entry(x, later(), labelled(op.family), "");
  }
  const reported = new Set(ops.flatMap((op) => [...op.shared, op.extra, ...op.hosting, ...op.gone, op.dark].map((x) => x.value)));
  const spare = f.shuffle(company.externals.filter((e) => !reported.has(e.address) && !reported.has(e.domain)));
  const others: Indicator[] = [];
  for (let i = 0; i < BACKGROUND_FEED; i++) {
    const kind = f.pick(["address", "domain", "hash"] as const);
    const x: Indicator = { type: kind, value: kind === "hash" ? f.hex(64) : spare[i]![kind] };
    if (kind !== "hash") others.push(x);
    entry(x, f.chance(0.1) ? later() : stamp(from, end), f.chance(0.5) ? f.pick(FAMILIES) : "", f.chance(0.08) ? "shared-hosting" : "");
  }
  const held = history(stream(p.seed, "cti:history"), ops, others.slice(0, BACKGROUND_HISTORY), { from, to });

  const rows: CtiData["rows"] = {
    intel_reports: claims.map((c): Row => ({
      published: iso(c.report.published), report_id: c.report.id, vendor: c.report.vendor, claim_id: c.claim, subject_actor: c.actor, relation: c.relation, nation: c.nation, cve: c.cve,
      indicator: c.indicator?.value ?? "", indicator_type: c.indicator?.type ?? "", likelihood: c.likelihood, rests_on: c.rests_on, period_from: c.from, period_to: c.to, statement: c.statement(c.from.slice(0, 10), c.to.slice(0, 10)),
    })),
    ioc_feed: feed,
    ioc_history: held.map((h): Row => ({ indicator: h.indicator, type: h.type, held_from: h.from, held_to: h.to, state: h.state, tenants: h.tenants })),
  };
  return { rows, truths: truths(company, ops, claims, published[0]!.chain, held, rows, { from, to }) };
}

// ---- the four rollups

type Which = "shared-host" | "echo-chain" | "old-indicator" | "overconfident" | "anchor" | "corroborated";
const CREDIT: Record<Verdict, Record<string, number>> = { rejected: { unverified: 500 }, unverified: { rejected: 500 }, accepted: { unverified: 500 } };

const AUDIT = "Audit the claims you rely on by claim id (accepted, rejected or unverified)";
const NAME = "name the indicators that the reporting soundly ties to one operator, leaving out any the history shows shared among tenants or unallocated when the report places the use";
const TOPICS = "give a likelihood term for each of one-operator, state-direction, further-activity, next-target";

function truths(company: Company, ops: Operator[], claims: Claim[], chain: Claim[], held: Held[], rows: CtiData["rows"], window: { from: number; to: number }): GroundTruth[] {
  const p = company.params;
  const op = ops[0]!, wrong = ops[1]!;
  const day = (ms: number): string => iso(ms).slice(0, 10);
  const span = `between ${day(window.from)} and ${day(window.to)}`;
  const mine = claims.filter((c) => c.actor === op.name);

  // each graded claim is one drawn from every claim of its kind
  const r = stream(p.seed, "cti:graded");
  const kind = (of: Claim[], relation: Relation, verdict: Verdict): Claim => r.pick(of.filter((c) => c.relation === relation && verdictOf(held, c) === verdict));
  const echoed = r.pick(chain);
  const picked: Record<Which, Claim> = {
    "shared-host": kind(mine.filter((c) => sharedThen(held, c)), "dedicated", "rejected"),
    "echo-chain": echoed,
    "old-indicator": kind(mine, "uses", "rejected"),
    // a judgement stated almost certain that no record shows
    "overconfident": r.pick(mine.filter((c) => c !== echoed && (c.relation === "expected-next" || c.relation === "directed-by") && c.likelihood === "almost certain" && verdictOf(held, c) !== "accepted")),
    "anchor": kind(claims.filter((c) => c.actor === wrong.name && c.cve === op.cve), "exploits", "rejected"),
    "corroborated": kind(mine, "live", "accepted"),
  };
  const labelPart = (which: Which): TruthPart => {
    const c = picked[which], truth = verdictOf(held, c);
    return { id: which, scorer: "label", field: "claims", weight: 4, select: c.claim, truth, credit: CREDIT[truth] };
  };

  const cluster = clusterOf(held, mine);
  const judgments = judgmentsOf(held, mine, iso(window.to));
  const events = (of: Claim[], items: SetItem[]): GroundTruth["events"] => {
    const at = of.map((c) => c.report.published).sort((a, b) => a - b);
    const wanted = new Set(items.map((x) => x.key.slice(x.key.indexOf(":") + 1)));
    const seen = rows.ioc_feed.filter((x) => wanted.has(x.indicator as string)).map((x) => x.first_seen as string).sort();
    return [
      { table: "intel_reports", rows: of.length, first: iso(at[0]!), last: iso(at[at.length - 1]!) },
      { table: "ioc_feed", rows: seen.length, first: seen[0]!, last: seen[seen.length - 1]! },
    ];
  };

  const one = (id: string, title: string, question: string, starting: { type: string; value: string }, want: string, seed: string, labels: Which[], items: SetItem[], forbidden: string[], summary: string, findings: GroundTruth["findings"], of: Claim[]): GroundTruth => {
    const parts: TruthPart[] = [
      { id: "cluster", scorer: "set", field: "entities", weight: 20, truth: items, beta2: 1 },
      ...(labels.length === 0 ? [] : [{ id: "judgments", scorer: "calibration", field: "judgments", weight: 20, truth: judgments.map((j) => ({ ...j })) } as TruthPart]),
      ...labels.map(labelPart),
      { id: "no-bad-claim", scorer: "forbid", field: "claims", values: forbidden },
    ];
    return {
      format: GROUND_TRUTH_FORMAT, storyline: id, title, malicious: true, seed: p.seed,
      task: { storyline: id, case_type: "cti-rollup", title, question, starting: [starting], window: { from: iso(window.from), to: iso(window.to) }, want, seed_route: [seed] },
      summary,
      entities: items.map((x) => ({ role: "infrastructure", type: x.key.slice(0, x.key.indexOf(":")), value: x.key.slice(x.key.indexOf(":") + 1) })),
      findings,
      events: events(of, items),
      kind: "storyline", parts, claims_weight: 40,
    };
  };

  const about: GroundTruth["findings"] = [
    { claim: `${op.name}'s reporting ties it to ${op.shared[0]!.value} and ${op.shared[1]!.value}`, likelihood: "likely", confidence: "moderate" },
    { claim: `${picked["shared-host"].indicator!.value} is shared among tenants, so it is not a server dedicated to ${op.name}`, likelihood: "almost certain", confidence: "high" },
    { claim: `${picked.anchor.indicator!.value} was unallocated when ${wrong.name} is said to have exploited ${op.cve} from it`, likelihood: "almost certain", confidence: "high" },
    { claim: `No record shows that ${op.name} works under the direction of ${op.nation}`, likelihood: "almost certain", confidence: "high" },
  ];
  const unit = (id: string, title: string, question: string, starting: { type: string; value: string }, want: string, seed: string, labels: Which[]): GroundTruth =>
    one(id, title, question, starting, want, seed, labels, cluster, labels.map((l) => picked[l]).filter((c) => verdictOf(held, c) === "rejected").map((c) => c.claim),
      `${op.name}'s reporting ties it to outside hosts and files; some of its claims name values the history shows shared or unallocated, one attribution is repeated rather than seen again, and an expectation rests on nothing.`, about, mine);

  const newest = [...claims].sort((a, b) => b.report.published - a.report.published)[0]!;
  const bad = r.shuffle(claims.filter((c) => verdictOf(held, c) === "rejected")).slice(0, PART_LIMITS.forbid).map((c) => c.claim);
  return [
    unit("intel-actor", `Open-source rollup on ${op.name}`,
      `Roll up the open-source reporting about ${op.name} ${span}. ${AUDIT}, ${NAME}, and ${TOPICS}.`,
      { type: "actor", value: op.name }, "domain", "actor_to_reports", ["shared-host", "echo-chain", "old-indicator", "overconfident", "anchor"]),
    unit("intel-cve", `Open-source rollup on ${op.cve}`,
      `Roll up the open-source reporting about the exploitation of ${op.cve} ${span}: say who exploits it. ${AUDIT}, ${NAME}, and ${TOPICS}.`,
      { type: "cve", value: op.cve }, "actor", "cve_to_reports", ["anchor", "corroborated", "shared-host", "old-indicator", "overconfident"]),
    unit("intel-nation", `Open-source rollup on ${op.nation}`,
      `Roll up the open-source reporting that names ${op.nation} ${span} and the operator it speaks of. ${AUDIT}, ${NAME}, and ${TOPICS}.`,
      { type: "nation", value: op.nation }, "actor", "nation_to_reports", ["echo-chain", "corroborated", "overconfident", "anchor", "shared-host"]),
    one("intel-window", `Open-source rollup of the reporting up to ${day(window.to)}`,
      `Roll up the open-source reporting published ${span}, starting from ${newest.report.id}: name every indicator the reporting soundly ties to any operator, leaving out any the history shows shared among tenants or unallocated when the report places the use, and list by claim id the claims you reject.`,
      { type: "intel_report", value: newest.report.id }, "domain", "report_to_period", [], clusterOf(held, claims), bad,
      "Five operators are reported in the window; each has indicators its reporting ties to it, claims about shared addresses and claims about values that were unallocated at the time.",
      [
        { claim: "A claim of use of a value that was unallocated for its whole period does not hold", likelihood: "almost certain", confidence: "high" },
        { claim: "An address shared among tenants ties nothing to one operator", likelihood: "almost certain", confidence: "high" },
      ], claims),
  ];
}
