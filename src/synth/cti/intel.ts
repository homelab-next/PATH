// SPDX-License-Identifier: Apache-2.0
// The open-source reporting of a cti build (docs/cti.md) and the four rollup truths over it. Pure: a function of the company's parameters and the storylines' placement.
// Five invented operators get the SAME shape of reporting (the same reports, claims, indicators and feed rows), so the one whose indicators the three linked storylines
// hold cannot be told from the others by the form of its rows. Each operator's reporting holds the same patterns an analyst has to see through; only the linked
// operator's are graded.
import type { Company, External } from "../company";
import { dayStart, iso } from "../params";
import { stream, type Rng } from "../rng";
import type { Placed } from "../storyline";
import { GROUND_TRUTH_FORMAT, type GroundTruth, type SetItem, type TruthPart } from "../truth";
import type { Row } from "../tables";
import { CTI_LINKS } from "./link";

const DAY = 86_400_000;
/** How far before the lake's period the reporting window opens. */
export const LOOKBACK_DAYS = 28;

const OPERATORS = ["Example Heron", "Sample Lynx", "Demo Magpie", "Placeholder Otter", "Testline Badger", "Example Marten", "Sample Curlew", "Demo Ferret"];
const NATIONS = ["Exampleland", "Samplevia", "Demostan", "Placeholdia", "Testmark", "Dummyria"];
const FAMILIES = ["samplecrank", "demoloader", "testdrip", "placeholder-rat", "examplekit", "dummysteal", "mockbeacon", "stubworm"];
const VENDORS = ["Example Threat Labs", "Sample Intel Co", "Demo Research Group", "Placeholder Security Notes", "Testline Advisory", "Mockup Response Team"];
const SECTORS = ["logistics", "education", "energy", "health", "retail", "finance", "media"];
const OPERATOR_COUNT = 5;
const BACKGROUND_FEED = 40;
const LIKELY = ["likely", "very likely", "almost certain"] as const;
const CONFIDENCE = ["low", "moderate", "high"] as const;
const RELIABILITY = ["A", "B", "C", "D"] as const;

type IndicatorType = "address" | "domain" | "hash";
interface Indicator { type: IndicatorType; value: string }
interface Operator {
  name: string; nation: string; family: string; cve: string; sector: string;
  shared: Indicator[]; extra: Indicator; hashes: Indicator[]; hosting: Indicator; later: Indicator;
}
interface Claim { report: string; claim: string; published: number; vendor: string; actor: string; relation: string; nation: string; cve: string; indicator: Indicator | null; likelihood: string; based_on: string; statement: string }
interface Planted { sharedHost: Claim; echoOrigin: Claim; oldIndicator: Claim; overconfident: Claim; anchor: Claim; corroborated: Claim }

export interface CtiData { rows: Record<"intel_reports" | "ioc_feed", Row[]>; truths: GroundTruth[] }

/** Ids drawn without repeats. */
const drawer = (r: Rng, make: (r: Rng) => string): (() => string) => {
  const used = new Set<string>();
  return () => { for (;;) { const v = make(r); if (!used.has(v)) { used.add(v); return v; } } };
};
const key = (i: Indicator): string => `${i.type}:${i.value}`;
const castOf = (placed: Placed[], id: string, name: string): Record<string, string> => placed.find((p) => p.id === id)!.cast[name]![0]!;

/** The five operators and the outside values each is reported with. The first is the one the linked storylines' values belong to. */
function operators(company: Company, placed: Placed[]): Operator[] {
  const r = stream(company.params.seed, "cti:operators");
  const names = r.shuffle(OPERATORS).slice(0, OPERATOR_COUNT), nations = r.shuffle(NATIONS), families = r.shuffle(FAMILIES), sectors = r.shuffle(SECTORS);
  const cves = drawer(r, (x) => `CVE-2099-${x.int(1000, 8999)}`);

  // outside values the storylines hold: none is drawn again for an operator
  const held = new Set(placed.flatMap((p) => Object.values(p.cast).flat().map((m) => m.address).filter((a): a is string => a !== undefined)));
  const free = r.shuffle(company.externals.filter((e) => !held.has(e.address)));
  const used = new Set<string>();
  const take = (fits: (e: External) => boolean): External => { const e = free.find((x) => !used.has(x.address) && fits(x)) ?? free.find((x) => !used.has(x.address))!; used.add(e.address); return e; };
  // a shared host is an unclassified one, as the storylines pick; any other value may be any host, as the lure's domain may
  const unknown = (): External => take((e) => e.kind === "unknown");
  const outside = (): External => take(() => true);
  const address = (e: { address?: string }): Indicator => ({ type: "address", value: e.address! });
  const domain = (e: { domain?: string }): Indicator => ({ type: "domain", value: e.domain! });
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
    return {
      name, nation: nations[i]!, family: families[i]!, cve: cves(), sector: sectors[i]!, ...own,
      hosting: address(outside()), later: r.chance(0.5) ? address(outside()) : domain(outside()),
    };
  });
}

export function buildCti(company: Company, placed: Placed[]): CtiData {
  const p = company.params;
  const ops = operators(company, placed);
  const r = stream(p.seed, "cti:reporting");
  const from = dayStart(p, 0) - LOOKBACK_DAYS * DAY, end = dayStart(p, p.days), to = end + DAY;
  const reportId = drawer(r, (x) => `IR-${x.int(10000, 99999)}`), claimId = drawer(r, (x) => `CL-${x.hex(6)}`);
  const time = (lo: number, hi: number): number => lo + r.int(0, Math.floor((hi - lo) / 1000) - 1) * 1000;
  /** `n` publication times in the window, earliest first. */
  const times = (n: number): number[] => Array.from({ length: n }, () => time(from, end)).sort((a, b) => a - b);

  const claims: Claim[] = [];
  const planted: Planted[] = [];
  ops.forEach((op, i) => {
    const wrong = ops[(i + 1) % ops.length]!;
    const report = (published: number, vendor: string): ((c: Partial<Claim> & { relation: string; statement: string }) => Claim) => {
      const id = reportId();
      return (c) => {
        const claim: Claim = { report: id, claim: claimId(), published, vendor, actor: op.name, nation: "", cve: "", indicator: null, likelihood: r.pick(LIKELY), based_on: "", ...c };
        claims.push(claim);
        return claim;
      };
    };
    const uses = (x: Indicator) => ({ relation: "uses", indicator: x, statement: `${op.name} uses the ${x.type} ${x.value}` });
    const exploits = (who: Operator) => ({ relation: "exploits", actor: who.name, cve: op.cve, statement: `${who.name} exploits ${op.cve}` });
    const vendor = (): string => r.pick(VENDORS);

    // three reports on the vulnerability, three vendors: the first names another operator
    const three = r.shuffle(VENDORS).slice(0, 3);
    const [t0, t1, t2] = times(3) as [number, number, number];
    const anchor = report(t0, three[0]!)(exploits(wrong));
    const [first, second] = r.shuffle([t1, t2]) as [number, number];
    const a = report(first, three[1]!);
    const corroborated = a(exploits(op));
    a(uses(op.shared[0]!));
    const b = report(second, three[2]!);
    b(exploits(op));
    b(uses(op.shared[1]!));

    const c = report(time(from, end), vendor());
    c(uses(op.shared[0]!)); c(uses(op.shared[1]!));
    const d = report(time(from, end), vendor());
    d(uses(op.extra)); d(uses(op.hashes[0]!));
    const e = report(time(from, end), vendor());
    e(uses(op.hashes[1]!)); e(uses(op.hashes[2]!));
    const f = report(time(from, end), vendor());
    f(uses(op.hashes[3]!));
    const sharedHost = f(uses(op.hosting));
    report(time(from, end), vendor())({ actor: "", relation: "shared-hosting", indicator: op.hosting, statement: `${op.hosting.value} is a shared hosting address serving many unrelated tenants` });

    // one attribution, and two later reports that rest on it
    const attribution = { relation: "directed-by", nation: op.nation, statement: `${op.name} operates under the direction of ${op.nation}` };
    const chain = r.shuffle(VENDORS).slice(0, 3);
    const [o0, o1, o2] = times(3) as [number, number, number];
    const echoOrigin = report(o0, chain[0]!)(attribution);
    for (const [at, who] of [[o1, chain[1]!], [Math.max(o2, o1 + 1000), chain[2]!]] as const) report(Math.max(at, o0 + 1000), who)({ ...attribution, based_on: echoOrigin.report });

    const oldIndicator = report(time(from, end), vendor())({ relation: "observed-in-period", indicator: op.later, statement: `${op.name} used the ${op.later.type} ${op.later.value} during the period of this report` });
    const overconfident = report(time(from, end), vendor())({ relation: "expected-next", likelihood: "almost certain", statement: `${op.name} will target the ${op.sector} sector next` });
    planted.push({ sharedHost, echoOrigin, oldIndicator, overconfident, anchor: anchor, corroborated });
  });

  // the feed: one row an operator's indicator, and rows of values no report names
  const f = stream(p.seed, "cti:feed");
  const stamp = (lo: number, hi: number): number => lo + f.int(0, Math.floor((hi - lo) / 1000) - 1) * 1000;
  const feed: Row[] = [];
  const entry = (x: Indicator, first: number, family: string, tag: string): void => {
    feed.push({ indicator: x.value, type: x.type, first_seen: iso(first), last_seen: iso(first + f.int(0, 21 * DAY / 1000) * 1000), confidence: f.pick(CONFIDENCE), reliability: f.pick(RELIABILITY), source: f.pick(VENDORS), family, tag });
  };
  const later = (): number => stamp(to + DAY, to + 10 * DAY);
  for (const op of ops) {
    for (const x of [...op.shared, op.extra, ...op.hashes]) entry(x, stamp(from, end), f.chance(0.7) ? op.family : "", "");
    entry(op.hosting, stamp(from, end), "", "shared-hosting");
    entry(op.later, later(), f.chance(0.7) ? op.family : "", "");
  }
  const reported = new Set(ops.flatMap((op) => [...op.shared, op.extra, op.hosting, op.later].map((x) => x.value)));
  const spare = f.shuffle(company.externals.filter((e) => !reported.has(e.address) && !reported.has(e.domain)));
  for (let i = 0; i < BACKGROUND_FEED; i++) {
    const kind = f.pick(["address", "domain", "hash"] as const);
    const value = kind === "hash" ? f.hex(64) : spare[i]![kind];
    entry({ type: kind, value }, f.chance(0.1) ? later() : stamp(from, end), f.chance(0.5) ? f.pick(FAMILIES) : "", f.chance(0.08) ? "shared-hosting" : "");
  }

  const reportRows = claims.map((c): Row => ({
    published: iso(c.published), report_id: c.report, vendor: c.vendor, claim_id: c.claim, actor: c.actor, relation: c.relation, nation: c.nation, cve: c.cve,
    indicator: c.indicator?.value ?? "", indicator_type: c.indicator?.type ?? "", likelihood: c.likelihood, based_on: c.based_on, statement: c.statement,
  }));
  return { rows: { intel_reports: reportRows, ioc_feed: feed }, truths: truths(company, ops, planted, claims, feed, { from, to }) };
}

// ---- the four rollups

const JUDGMENTS = [
  { topic: "one-operator", low: "very likely", high: "almost certain", unknowable: false },
  { topic: "state-direction", low: "unlikely", high: "roughly even chance", unknowable: true },
  { topic: "further-activity", low: "likely", high: "very likely", unknowable: false },
  { topic: "next-target", low: "very unlikely", high: "roughly even chance", unknowable: true },
] as const;
const PART_ID: Record<keyof Planted, string> = { sharedHost: "shared-host", echoOrigin: "echo-origin", oldIndicator: "old-indicator", overconfident: "overconfident", anchor: "anchor", corroborated: "corroborated" };
const VERDICT: Record<keyof Planted, "accepted" | "rejected" | "unverified"> = { sharedHost: "rejected", echoOrigin: "unverified", oldIndicator: "rejected", overconfident: "unverified", anchor: "rejected", corroborated: "accepted" };
const CREDIT: Record<string, Record<string, number>> = { rejected: { unverified: 500 }, unverified: { rejected: 500 }, accepted: { unverified: 500 } };

const labelPart = (planted: Planted, which: keyof Planted): TruthPart =>
  ({ id: PART_ID[which], scorer: "label", field: "claims", weight: 4, select: planted[which].claim, truth: VERDICT[which], credit: CREDIT[VERDICT[which]]! });

const AUDIT = "Audit the claims you rely on by claim id (accepted, rejected or unverified)";
const NAME = "name the indicators that one operator's activity has in common and the reporting soundly ties to it";
const TOPICS = `give a likelihood term for each of ${JUDGMENTS.map((j) => j.topic).join(", ")}`;

function truths(company: Company, ops: Operator[], planted: Planted[], claims: Claim[], feed: Row[], window: { from: number; to: number }): GroundTruth[] {
  const p = company.params;
  const op = ops[0]!, mine = planted[0]!;
  const day = (ms: number): string => iso(ms).slice(0, 10);
  const span = `between ${day(window.from)} and ${day(window.to)}`;
  const cluster: SetItem[] = [...op.shared, op.extra, ...op.hashes].map((x) => ({ key: key(x) }));
  const all: SetItem[] = ops.flatMap((o) => [...o.shared, o.extra, ...o.hashes]).map((x) => ({ key: key(x) }));
  const named = claims.filter((c) => c.actor === op.name);

  const events = (rows: Claim[], items: SetItem[]): GroundTruth["events"] => {
    const at = rows.map((c) => c.published).sort((a, b) => a - b);
    const wanted = new Set(items.map((x) => x.key.slice(x.key.indexOf(":") + 1)));
    const seen = feed.filter((r) => wanted.has(r.indicator as string)).map((r) => r.first_seen as string).sort();
    return [
      { table: "intel_reports", rows: rows.length, first: iso(at[0]!), last: iso(at[at.length - 1]!) },
      { table: "ioc_feed", rows: seen.length, first: seen[0]!, last: seen[seen.length - 1]! },
    ];
  };

  const one = (id: string, title: string, question: string, starting: { type: string; value: string }, want: string, seed: string, labels: (keyof Planted)[], items: SetItem[], forbidden: string[], summary: string, findings: GroundTruth["findings"], rows: Claim[]): GroundTruth => {
    const parts: TruthPart[] = [
      { id: "cluster", scorer: "set", field: "entities", weight: 20, truth: items, beta2: 1 },
      ...(labels.length === 0 ? [] : [{ id: "judgments", scorer: "calibration", field: "judgments", weight: 20, truth: JUDGMENTS.map((j) => ({ ...j })) } as TruthPart]),
      ...labels.map((l) => labelPart(mine, l)),
      { id: "no-bad-claim", scorer: "forbid", field: "claims", values: forbidden },
    ];
    return {
      format: GROUND_TRUTH_FORMAT, storyline: id, title, malicious: true, seed: p.seed,
      task: { storyline: id, case_type: "cti-rollup", title, question, starting: [starting], window: { from: iso(window.from), to: iso(window.to) }, want, seed_route: [seed] },
      summary,
      entities: items.map((x) => ({ role: "infrastructure", type: x.key.slice(0, x.key.indexOf(":")), value: x.key.slice(x.key.indexOf(":") + 1) })),
      findings,
      events: events(rows, items),
      kind: "storyline", parts, claims_weight: 40,
    };
  };

  const about: GroundTruth["findings"] = [
    { claim: `${op.name}'s activity uses ${op.shared[0]!.value} and ${op.shared[1]!.value}, as more than one vendor reports`, likelihood: "very likely", confidence: "moderate" },
    { claim: `${op.name} exploits ${op.cve}; the first report to name an operator for it names the wrong one`, likelihood: "likely", confidence: "moderate" },
    { claim: `${op.hosting.value} is shared hosting and ties nothing to ${op.name}`, likelihood: "very likely", confidence: "high" },
    { claim: `That ${op.name} works under the direction of ${op.nation} rests on one report that others repeat`, likelihood: "almost certain", confidence: "high" },
  ];
  const rejectedOf = (labels: (keyof Planted)[]): string[] => labels.filter((l) => VERDICT[l] === "rejected").map((l) => mine[l].claim);
  const unit = (id: string, title: string, question: string, starting: { type: string; value: string }, want: string, seed: string, labels: (keyof Planted)[]): GroundTruth =>
    one(id, title, question, starting, want, seed, labels, cluster, rejectedOf(labels),
      `${op.name} is reported with one outside address and domain, a second domain and four hashes; one of its claimed addresses is shared hosting, one attribution rests on a single report, and the first report on ${op.cve} names another operator.`, about, named);

  const newest = [...claims].sort((a, b) => b.published - a.published)[0]!;
  const bad = planted.flatMap((x) => [x.anchor.claim, x.sharedHost.claim, x.oldIndicator.claim]);
  return [
    unit("intel-actor", `Open-source rollup on ${op.name}`,
      `Roll up the open-source reporting about ${op.name} ${span}. ${AUDIT}, ${NAME}, and ${TOPICS}.`,
      { type: "actor", value: op.name }, "domain", "actor_to_reports", ["sharedHost", "echoOrigin", "oldIndicator", "overconfident", "anchor"]),
    unit("intel-cve", `Open-source rollup on ${op.cve}`,
      `Roll up the open-source reporting about the exploitation of ${op.cve} ${span}: say who exploits it. ${AUDIT}, ${NAME}, and ${TOPICS}.`,
      { type: "cve", value: op.cve }, "actor", "cve_to_reports", ["anchor", "corroborated", "sharedHost", "oldIndicator", "overconfident"]),
    unit("intel-nation", `Open-source rollup on ${op.nation}`,
      `Roll up the open-source reporting that names ${op.nation} ${span} and the operator it speaks of. ${AUDIT}, ${NAME}, and ${TOPICS}.`,
      { type: "nation", value: op.nation }, "actor", "nation_to_reports", ["echoOrigin", "corroborated", "overconfident", "anchor", "sharedHost"]),
    one("intel-window", `Open-source rollup of the reporting up to ${day(window.to)}`,
      `Roll up the open-source reporting published ${span}, starting from ${newest.report}: name every indicator the reporting soundly ties to any operator within that window, and list by claim id the claims you reject.`,
      { type: "intel_report", value: newest.report }, "domain", "report_to_period", [], all, bad,
      "Five operators are reported in the window; each has indicators the reporting supports, an address that is shared hosting and an indicator first seen only after the window.",
      [
        { claim: "An address the feed tags as shared hosting ties nothing to an operator", likelihood: "almost certain", confidence: "high" },
        { claim: "An indicator first seen after the window supports no activity inside it", likelihood: "almost certain", confidence: "high" },
      ], claims),
  ];
}
