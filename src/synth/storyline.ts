// SPDX-License-Identifier: Apache-2.0
// Storylines: what happens in the synthetic company, written as manifests (`kind: storyline`) and placed into the
// noise. A storyline draws its cast from the company, renders its rows into the tables at offsets from its start, and
// renders its ground truth. Every draw comes from stream(seed, "story:<id>:<name>"); nothing reads the clock.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonical, isPlainObject, type Json } from "../base/canonical";
import { sha256Hex } from "../base/hash";
import { internalAddress, type Company, type Site } from "./company";
import type { DayTransform, RowSource } from "./lake";
import { DROP_RULES, type DropRule, type KeepRow } from "./mess";
import { dayStart, dtOf, iso, layoutOf, type Layout } from "./params";
import { stream, type Rng } from "./rng";
import { CTI_LINKS } from "./cti/link";
import { tablesOf, timeOf, type Row, type TableSpec } from "./tables";
import { ORG_TABLE_NAMES as ORG_TABLE_SET } from "./org/tables";
import { badgeNumbers, insiderNumbering } from "./insider/noise";
import { INSIDER_TABLE_NAMES } from "./insider/tables";
import { orgOf } from "./org/model";
import { orgNumbering, tellOrg } from "./org/noise";
import { quietQueue } from "./stack/queue-noise";
import { drawSize, remoteSources } from "./insider/noise";
import { exhibitHash, exhibitIds, exhibitKey, exhibitRows, renumberExhibits } from "./evidence/exhibit";
import { evidenceNoise, examinedHosts, remoteSessionSources, SESSION_LAGS, sessionLagS } from "./evidence/noise";
import { EXHIBITS_PER_HOST_MAX, EXHIBITS_PER_STORYLINE_MAX } from "./evidence/limits";
import { EVIDENCE_TABLE_NAMES, EVIDENCE_TABLES } from "./evidence/tables";
import { hardenedDay, hardenedDecoys, hardenedShape, hardenedValues, type DecoyRows } from "./stack/hardened";
import { EFFECT_ACTIONS, EFFECT_ROLES, type EffectAction } from "./effects/table";
import { EFFECTS_LIMITS } from "./effects/limits";
import { drawGuid, drawZeekUid, derivedReach, fillStackRow, kindEventRows, parseKindEvent, plainTableProblem, quietTableProblem, renderedColumnProblem, stackLeaves, stackMentions, stackNetworkOf, stackSiteOf, usesEventField, type KindEventSpec } from "./stack/events";
import { safelineEventId, safelineNoiseCount, worldOf } from "./stack/noise";
import { isWindowsHost } from "./stack/world";
import { CONFIDENCES, GROUND_TRUTH_FORMAT, LIKELIHOOD_TERMS, PART_LIMITS, partsProblem, STATEMENT_LIMITS, TRUTH_LIMITS, type GroundTruth, type Interval, type PublicTask, type TruthFinding, type TruthPart, type TruthStatement } from "./truth";

export const POOLS = ["user", "host", "site", "external_address", "external_domain", "access_point", "new_device", "sha256"] as const;
/** The pools of a stack storyline: the generic ones, Sysmon-style GUIDs and SafeLine attack event ids (numbered in the noise's own series). */
export const STACK_POOLS = [...POOLS, "guid", "waf_event"] as const;
export type Pool = (typeof STACK_POOLS)[number];

/** The fields of a person only a storyline of the insider folder may name (a badge number, a unit). */
const INSIDER_USER_FIELDS: readonly string[] = ["badge", "unit"];
/** What a member of each pool offers a template, each with the longest it renders to (the bound the truth's limits are checked against). */
const FIELDS: Record<Pool, Record<string, number>> = {
  user: { account: 16, mailbox: 32, name: 24, site: 8, host: 12, ip: 15, badge: 7, unit: 6 },
  host: { name: 12, ip: 15, mac: 17, mac_tail: 5, site: 8, owner: 16, os: 20, vendor: 24 },
  site: { id: 8 },
  external_address: { address: 15, domain: 32 },
  external_domain: { address: 15, domain: 32 },
  access_point: { name: 8, site: 8 },
  new_device: { name: 8, ip: 15, mac: 17, mac_tail: 5, vendor: 24, site: 8 },
  sha256: { value: 64 },
  guid: { value: 38 },
  waf_event: { id: 8 },
};
/** The `where` keys of each pool, and the values each may take (null: any text; "boolean": true or false). */
const WHERE: Record<Pool, Record<string, readonly string[] | null | "boolean">> = {
  user: { role: ["staff", "admin", "service"], site: null },
  host: { role: ["workstation", "server"], site: null },
  site: {},
  external_address: { kind: ["saas", "cdn", "storage", "mail", "unknown"], verdict: ["benign", "suspicious", "unknown"], band: ["low", "high"], pool: ["remote"] },
  external_domain: { kind: ["saas", "cdn", "storage", "mail", "unknown"], verdict: ["benign", "suspicious", "unknown"] },
  access_point: { site: null },
  new_device: { vendor: null, random_mac: "boolean", site: null },
  sha256: {},
  guid: {},
  waf_event: {},
};
/** A stack storyline may also pick a host by its platform, as the stack's agents run Windows or Linux. */
const STACK_HOST_WHERE: Record<string, readonly string[] | null | "boolean"> = { ...WHERE.host, platform: ["windows", "linux"] };
/** An org storyline may also pick a person by `unit` and `kind` and a host by `unit` (the org model's). */
const ORG_WHERE: Partial<Record<Pool, Record<string, readonly string[] | null | "boolean">>> = {
  user: { ...WHERE.user, unit: ["unit-a", "unit-b", "unit-c"], kind: ["employee", "contractor"] },
  host: { ...STACK_HOST_WHERE, unit: ["unit-a", "unit-b", "unit-c"] },
};
const whereOf = (pick: Pool, stack: boolean, org = false): Record<string, readonly string[] | null | "boolean"> => (org && ORG_WHERE[pick] !== undefined ? ORG_WHERE[pick]! : stack && pick === "host" ? STACK_HOST_WHERE : WHERE[pick]);
const PLURAL: Record<Pool, string> = {
  user: "users", host: "hosts", site: "sites", external_address: "external addresses", external_domain: "external domains",
  access_point: "access points", new_device: "new devices", sha256: "hashes", guid: "guids", waf_event: "SafeLine attack events",
};
const EVENT_FIELDS: Record<string, number> = { ts: 24, index: 6 };
/**
 * A stack event's fields add a Sysmon-style GUID, a Zeek-style uid, 32 lowercase hex characters (a WAF request id, as the
 * background's) and a number from 1 to 999 (a URI's, as the background's), each drawn from the storyline's events stream.
 */
const STACK_EVENT_FIELDS: Record<string, number> = { ...EVENT_FIELDS, guid: 38, uid: 18, hex: 32, num: 3, size: 8 };
const RESERVED = new Set(["params", "each", "event"]);
/** Vendors of devices the company does not own; each has a block of addresses of its own (an invented OUI). */
const DEVICE_VENDORS = ["Example Screens", "Sample Gadgets", "Demo Wearables", "Placeholder Audio"];
/** A new device's guest address is numbered above the noise's guest devices (1 to 60), so it is one no other device has. */
const NEW_DEVICE_NUMBERS: [number, number] = [100, 250];

const S = 1000, H = 3_600_000, DAY = 24 * H;
const ID = /^[a-z][a-z0-9-]{1,40}$/;
const CASE_TYPE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CAST_NAME = /^[a-z][a-z0-9_]*$/;
const OFFSET = /^\+(?:(\d+)d )?(\d{2}):(\d{2}):(\d{2})$/;
const TEMPLATE = /\{\{([^{}]*)\}\}/g;
const NAME_FIELD = /^\s*([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*$/;

type Literal = string | number | boolean | null;
export interface CastSpec { pick: Pool; where: Record<string, string | boolean>; count: number | null; distinct_from: string[] }
export interface RepeatSpec { over: string | null; count: number | null; every_s: number; jitter_s: number }
export interface TableEventSpec { table: string; at: string; at_ms: number; repeat: RepeatSpec | null; row: Record<string, Literal>; beat?: string }
export type { KindEventSpec };
/** An event: a row of a table (both layouts), or, in a stack storyline, an event of a kind rendered on an agent. */
export type EventSpec = TableEventSpec | KindEventSpec;
export const isKind = (e: EventSpec): e is KindEventSpec => "kind" in e;
export interface TaskSpec { title: string; question: string; starting: { type: string; value: string }[]; window: { before_days: number; after_days: number }; want: string; seed_route: string[] }
/** A cast member's value the noise does not write in `tables` on the storyline's days `days[0]` to `days[1]` (from its first day, inclusive). */
export interface QuietSpec { value: string; tables: string[]; days: [number, number] }
/**
 * The truth as the manifest gives it. `parts` hold templates (set keys, forbid values, select) and, for every interval,
 * offsets from the storyline's start held as times from the epoch, until the storyline is placed. With no parts in the
 * manifest, `parts` is [] and `claims_weight` 100.
 */
export interface TruthSpec {
  summary: string; entities: { role: string; type: string; value: string }[];
  findings: { claim: string; likelihood: TruthFinding["likelihood"]; confidence: TruthFinding["confidence"] }[];
  parts: TruthPart[]; claims_weight: number;
  /** An evidence storyline's statements (what a simulated witness may say): checked against the timeline part's keys. */
  statements?: TruthStatement[];
}
/** One stop of an effects beat: the kind of action, the target (a template until placement) and the offset from the storyline's start after which the action no longer stops the beat. */
export interface EffectStopSpec { action: EffectAction; target: { type: "host" | "account"; value: string }; until_ms: number }
export interface EffectBeatSpec { name: string; role: (typeof EFFECT_ROLES)[number]; stops: EffectStopSpec[]; revealed_by: string | null }
export interface EffectsSpec { beats: EffectBeatSpec[] }
/** A beat of a placed storyline: the stops with their targets rendered and their instants absolute. */
export interface PlacedBeat { name: string; role: (typeof EFFECT_ROLES)[number]; stops: { action: EffectAction; target: { type: "host" | "account"; value: string }; until: string }[]; revealed_by: string | null }
export interface Storyline {
  id: string; title: string; malicious: boolean; case_type: string; span_days: number;
  start: { earliest: number; latest: number; hour: number };
  params: Record<string, string | number>;
  /** The drop rules of the mess this storyline's rows are left to, on purpose (its truth must say so); none by default. */
  mess: DropRule[];
  /** Cast members the noise leaves silent, so a truth may say "no rows" of them; none by default. */
  quiet: QuietSpec[];
  cast: Record<string, CastSpec>;
  events: EventSpec[];
  task: TaskSpec;
  truth: TruthSpec;
  /** Set for a storyline of the org folder (an org build's): it may write the org tables and pick by `unit` and `kind`. */
  org?: true;
  /** What the org plan is told of a cast member (a leaver, a contractor past their end date); only an org storyline has any. */
  directives?: OrgDirectiveSpec[];
  /** Set for a storyline of the insider folder (an insider build's): it is an org storyline that may also write the insider tables and name a person's badge number. */
  insider?: true;
  /** Set for a storyline of the evidence folders: it is an org storyline that may also write the three evidence tables. */
  evidence?: true;
  /** Set for a storyline of an effects build that declares beats (the `effects:` block); its events may name a beat. */
  effects?: EffectsSpec;
}
/** The weak links an evidence storyline's `exhibit` param may plant: none, an acquisition after the host was re-imaged, or a copy whose claimed hash does not match. */
export const EXHIBIT_PARAMS = ["clean", "late", "tampered"] as const;
/** `status` and `end` (days from the storyline's first day, the end date's) of an account the org plan holds, and whether its entitlements stay. */
export interface OrgDirectiveSpec { account: string; status: "active" | "left" | null; end_days: number | null; entitlements: "default" | "keep" }

export class StorylineError extends Error {
  constructor(message: string) { super(message); this.name = "StorylineError"; }
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
const whole = (x: unknown, min: number): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= min;

/** The checks of one manifest, every sentence prefixed with the storyline's id. */
class Checker {
  constructor(readonly id: string) {}
  fail(what: string): never { throw new StorylineError(`storyline ${this.id}: ${what}`); }
  obj(x: unknown, path: string): Record<string, unknown> {
    if (!isPlainObject(x)) this.fail(`${path} must be a mapping`);
    return x;
  }
  keys(o: Record<string, unknown>, path: string, allowed: readonly string[]): void {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) this.fail(`${path} has an unknown key ${k}`);
  }
  text(x: unknown, path: string, empty = false): string {
    if (typeof x !== "string" || (!empty && x.trim() === "")) this.fail(`${path} must be ${empty ? "text" : "text that is not empty"}`);
    return x;
  }
}

interface TemplateScope { each: CastSpec | null; event: boolean }

/** The templates of a storyline, checked against what it has, and the longest each can render to. */
class Templates {
  constructor(readonly c: Checker, readonly params: Record<string, string | number>, readonly cast: Record<string, CastSpec>, readonly eventFields: Record<string, number> = EVENT_FIELDS, readonly insider = false) {}

  private fieldLength(spec: CastSpec, field: string): number {
    const base = FIELDS[spec.pick][field]!;
    return field === "vendor" && typeof spec.where.vendor === "string" ? Math.max(base, spec.where.vendor.length) : base;
  }

  /** Checks every template in `text`; returns the longest the text can be once rendered. */
  check(text: string, path: string, scope: TemplateScope): number {
    let longest = text.length;
    const stray = text.replace(TEMPLATE, "");
    if (stray.includes("{{") || stray.includes("}}")) this.c.fail(`${path} holds a {{ or }} that is not a template`);
    for (const m of text.matchAll(TEMPLATE)) {
      const whole = m[0];
      const nf = NAME_FIELD.exec(m[1]!);
      if (nf === null) this.c.fail(`${path} uses ${whole}, which is not {{name.field}}`);
      const [, root, field] = nf as unknown as [string, string, string];
      const uses = `${path} uses ${whole}, and`;
      let len: number;
      if (root === "params") {
        if (!Object.hasOwn(this.params, field)) this.c.fail(`${uses} params has no ${field}`);
        len = String(this.params[field]).length;
      } else if (root === "each") {
        if (scope.each === null) this.c.fail(`${uses} each is only for a repeat over a cast list`);
        len = this.member(scope.each, field, uses);
      } else if (root === "event") {
        if (!scope.event) this.c.fail(`${uses} event is only for an event's row`);
        if (!Object.hasOwn(this.eventFields, field)) this.c.fail(`${uses} an event has no ${field} (${Object.keys(this.eventFields).join(", ")})`);
        len = this.eventFields[field]!;
      } else if (Object.hasOwn(this.cast, root)) {
        const spec = this.cast[root]!;
        const one = this.member(spec, field, uses);
        const n = spec.count ?? 1;
        len = n * one + (n - 1) * 2;
      } else {
        this.c.fail(`${uses} ${root} is not a param, a cast member, each or event`);
      }
      longest += len - whole.length;
    }
    return longest;
  }

  private member(spec: CastSpec, field: string, uses: string): number {
    if (INSIDER_USER_FIELDS.includes(field) && spec.pick === "user" && !this.insider) this.c.fail(`${uses} a person's ${field} is only for a storyline of the insider folder`);
    if (!Object.hasOwn(FIELDS[spec.pick], field)) {
      this.c.fail(`${uses} a ${spec.pick} has no ${field} (${Object.keys(FIELDS[spec.pick]).filter((f) => this.insider || !(spec.pick === "user" && INSIDER_USER_FIELDS.includes(f))).join(", ")})`);
    }
    return this.fieldLength(spec, field);
  }
}

/** `{{params.x}}` rendered, for a count; anything else is refused before this is called. */
const renderParams = (text: string, params: Record<string, string | number>): string =>
  text.replace(TEMPLATE, (_, inner: string) => String(params[NAME_FIELD.exec(inner)![2]!]));

function parseCount(c: Checker, t: Templates, x: unknown, path: string, what: string): number {
  if (typeof x === "number") {
    if (!whole(x, 1)) c.fail(`${what} has a count that is not a whole number once rendered (${x})`);
    return x;
  }
  if (typeof x !== "string") c.fail(`${what} has a count that is not a whole number once rendered (${String(x)})`);
  t.check(x, path, { each: null, event: false });
  for (const m of x.matchAll(TEMPLATE)) if (NAME_FIELD.exec(m[1]!)![1] !== "params") c.fail(`${path} may use only {{params.…}}`);
  const rendered = renderParams(x, t.params);
  const n = /^\s*\d+\s*$/.test(rendered) ? Number(rendered) : Number.NaN;
  if (!whole(n, 1)) c.fail(`${what} has a count that is not a whole number once rendered (${rendered})`);
  return n;
}

/**
 * The time columns of a plain-row table a stack storyline writes as an offset from its start, as `at` is (a change request's
 * window and its closing), so a change can cover the storyline's own events.
 */
const OFFSET_COLUMNS: Readonly<Record<string, readonly string[]>> = { itsm_change_request: ["start_date", "end_date", "closed_at"], hr_events: ["effective_at"], helpdesk_tickets: ["resolved_at"], org_entitlements: ["granted_at", "last_used_at"], exercise_registry: ["window_from", "window_to"], remote_sessions: ["end"] };
/** The org tables a storyline of an org build writes rows into (an offset column of theirs may be negative: a grant long before the storyline). */
export const ORG_PLAIN_TABLES: readonly string[] = Object.freeze(["helpdesk_tickets", "hr_events", "org_entitlements", "badge_events", "file_access", "exercise_registry"]);
/** A table whose times are an org table's or an insider table's: offsets from the storyline's start, shifted off the schedule's whole minute as the background's are. */
const orgLike = (name: string): boolean => ORG_TABLE_SET.has(name) || INSIDER_TABLE_NAMES.has(name) || EVIDENCE_TABLE_NAMES.has(name);
/** The columns of an exhibit's row the build sets itself (the acquisition is the event's time; the hash, the sizes, the copy and the id are computed or numbered). */
const EXHIBIT_BUILT = ["exhibit_id", "acquired_at", "copy_no", "claimed_hash", "bytes", "row_count", "custodian_account"] as const;
const EXHIBIT_GIVEN = ["host", "method", "condition"] as const;
/** A beat's name in a manifest: its events name it, its stops and its revealing beat are found by it. */
const BEAT_NAME = /^[a-z][a-z0-9_]{0,23}$/;
const SIGNED = /^([+-])(?:(\d+)d )?(\d{2}):(\d{2}):(\d{2})$/;
/** An org offset column's value in ms from the storyline's start: `+HH:MM:SS`, `-Nd HH:MM:SS`, ... */
const signedMs = (x: string): number | null => {
  const m = SIGNED.exec(x);
  if (m === null || Number(m[3]) > 23 || Number(m[4]) > 59 || Number(m[5]) > 59) return null;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2] ?? 0) * DAY + Number(m[3]) * H + Number(m[4]) * 60 * S + Number(m[5]) * S);
};
const offsetMs = (m: RegExpExecArray): number => Number(m[1] ?? 0) * DAY + Number(m[2]) * H + Number(m[3]) * 60 * S + Number(m[4]) * S;

function parseOffset(c: Checker, x: unknown, path: string): number {
  const m = typeof x === "string" ? OFFSET.exec(x) : null;
  const [d, hh, mm, ss] = m === null ? [0, 0, 60, 60] : [Number(m[1] ?? 0), Number(m[2]), Number(m[3]), Number(m[4])];
  if (m === null || hh > 23 || mm > 59 || ss > 59) c.fail(`${path}'s at ${String(x)} is not an offset (+HH:MM:SS or +Nd HH:MM:SS)`);
  return d * DAY + hh * H + mm * 60 * S + ss * S;
}

/** Parses and checks one manifest against the tables of a layout (generic by default); throws StorylineError naming the file's id and what is wrong. */
export function parseStoryline(text: string, layout: Layout = "generic", org = false, insider = false, evidence = false, effects = false): Storyline {
  if (effects && layout !== "stack") throw new StorylineError("storyline (no id): an effects storyline needs the stack layout");
  if (org && layout !== "stack") throw new StorylineError("storyline (no id): an org storyline needs the stack layout");
  if (insider && !org) throw new StorylineError("storyline (no id): an insider storyline is an org storyline");
  if (evidence && !org) throw new StorylineError("storyline (no id): an evidence storyline is an org storyline");
  const lakeTables = tablesOf(layout, org, insider, evidence, effects);
  let raw: unknown;
  try { raw = Bun.YAML.parse(text); } catch (e) { throw new StorylineError(`storyline (no id): the manifest is not YAML: ${(e as Error).message}`); }
  const rawId = isPlainObject(raw) && typeof raw.id === "string" && ID.test(raw.id) ? raw.id : null;
  const c: Checker = new Checker(rawId ?? "(no id)");
  const o = c.obj(raw, "the manifest");
  c.keys(o, "the manifest", ["kind", "id", "title", "malicious", "case_type", "span_days", "start", "params", "mess", "quiet", "cast", "events", "task", "truth", ...(org ? ["org"] : []), ...(effects ? ["effects"] : [])]);
  if (o.kind !== "storyline") c.fail("the manifest's kind must be storyline");
  if (rawId === null) c.fail("id must match ^[a-z][a-z0-9-]{1,40}$");
  // the build writes the source-health truths as source-health-<k>.json, beside the storylines' own
  if (rawId.startsWith("source-health-")) c.fail("the id prefix source-health- is reserved for the source-health truths");
  const id = rawId;
  const title = c.text(o.title, "title");
  if (typeof o.malicious !== "boolean") c.fail("malicious must be true or false");
  if (typeof o.case_type !== "string" || !CASE_TYPE.test(o.case_type)) c.fail("case_type must match ^[a-z0-9][a-z0-9-]{0,63}$");
  if (!whole(o.span_days, 1)) c.fail("span_days must be a whole number of 1 or more");
  const span_days = o.span_days;

  const st = c.obj(o.start, "start");
  c.keys(st, "start", ["earliest", "latest", "hour"]);
  const frac = (x: unknown): x is number => typeof x === "number" && x >= 0 && x <= 1;
  if (!frac(st.earliest) || !frac(st.latest) || st.earliest > st.latest) c.fail("start's earliest and latest must be fractions of the period from 0 to 1, earliest first");
  if (!whole(st.hour, 0) || st.hour > 23) c.fail("start's hour must be a whole number from 0 to 23");
  const start = { earliest: st.earliest, latest: st.latest, hour: st.hour };

  const params: Record<string, string | number> = {};
  if (o.params !== undefined) {
    for (const [k, v] of Object.entries(c.obj(o.params, "params"))) {
      if (!CAST_NAME.test(k)) c.fail(`params has a key ${k} that is not a name`);
      if (typeof v !== "string" && !(typeof v === "number" && Number.isFinite(v))) c.fail(`params.${k} must be a number or text`);
      params[k] = v;
    }
  }

  const mess: DropRule[] = [];
  if (o.mess !== undefined) {
    if (!Array.isArray(o.mess)) c.fail(`mess must be a list of rules (${DROP_RULES.join(", ")})`);
    for (const x of o.mess) {
      if (!(DROP_RULES as readonly unknown[]).includes(x)) c.fail(`mess names ${String(x)}, which is not a rule that drops rows (${DROP_RULES.join(", ")})`);
      if (!mess.includes(x as DropRule)) mess.push(x as DropRule);
    }
  }

  const cast: Record<string, CastSpec> = {};
  const stack = layout === "stack";
  const pools: readonly string[] = stack ? STACK_POOLS : POOLS;
  const t: Templates = new Templates(c, params, cast, stack ? STACK_EVENT_FIELDS : EVENT_FIELDS, insider);
  for (const [name, x] of Object.entries(c.obj(o.cast, "cast"))) {
    const path = `cast ${name}`;
    if (!CAST_NAME.test(name) || RESERVED.has(name)) c.fail(`${path} is not a name a template can use`);
    const m = c.obj(x, path);
    c.keys(m, path, ["pick", "where", "count", "distinct_from"]);
    if (!(pools as readonly unknown[]).includes(m.pick)) c.fail(`${path} picks ${String(m.pick)}, which is not a pool (${pools.join(", ")})`);
    const pick = m.pick as Pool;
    const where: Record<string, string | boolean> = {};
    if (m.where !== undefined) {
      const w = c.obj(m.where, `${path}.where`);
      const keys = whereOf(pick, stack, org);
      c.keys(w, `${path}.where`, Object.keys(keys));
      for (const [k, v] of Object.entries(w)) {
        const allowed = keys[k]!;
        if (allowed === "boolean" ? typeof v !== "boolean" : typeof v !== "string" || (allowed !== null && !allowed.includes(v))) {
          c.fail(`${path}.where.${k} must be ${allowed === "boolean" ? "true or false" : allowed === null ? "text" : `one of ${allowed.join(", ")}`}`);
        }
        where[k] = v as string | boolean;
      }
    }
    const count = m.count === undefined ? null : parseCount(c, t, m.count, `${path}.count`, path);
    const distinct_from: string[] = [];
    if (m.distinct_from !== undefined) {
      if (!Array.isArray(m.distinct_from)) c.fail(`${path}.distinct_from must be a list of cast names`);
      for (const d of m.distinct_from) {
        if (typeof d !== "string" || !Object.hasOwn(cast, d)) c.fail(`${path}.distinct_from names ${String(d)}, which is not a cast member before it`);
        distinct_from.push(d);
      }
    }
    cast[name] = { pick, where, count, distinct_from };
  }

  if (!Array.isArray(o.events) || o.events.length === 0) c.fail("events must be a list of one or more events");
  const events: EventSpec[] = o.events.map((x, i): EventSpec => {
    const path = `events[${i}]`;
    const e = c.obj(x, path);
    const byKind = Object.hasOwn(e, "kind");
    if (byKind && !stack) c.fail(`${path} names an event kind, which only a stack storyline may; a ${layout} storyline writes rows with table: and row:`);
    c.keys(e, path, byKind ? ["kind", "at", "repeat", "on", "fields", ...(evidence ? ["lag"] : []), ...(effects ? ["beat"] : [])] : ["table", "at", "repeat", "row", ...(effects ? ["beat"] : [])]);
    if (e.beat !== undefined && (typeof e.beat !== "string" || !BEAT_NAME.test(e.beat))) c.fail(`${path}.beat must be a beat name (${BEAT_NAME.source})`);
    const beat = e.beat as string | undefined;
    const table = byKind ? undefined : lakeTables.find((tb) => tb.name === e.table);
    if (!byKind && table === undefined) c.fail(`${path} names table ${String(e.table)}, which is not a table of the lake`);
    if (stack && table !== undefined && !(org && (ORG_PLAIN_TABLES.includes(table.name) || (evidence && EVIDENCE_TABLE_NAMES.has(table.name))))) { const problem = plainTableProblem(table, path); if (problem !== null) c.fail(problem); }
    if (table !== undefined && (ORG_TABLE_SET.has(table.name) || INSIDER_TABLE_NAMES.has(table.name)) && !ORG_PLAIN_TABLES.includes(table.name)) c.fail(`${path} names table ${table.name}, which a storyline does not write (its org and insider tables are ${ORG_PLAIN_TABLES.join(", ")})`);
    if (table?.name === "exhibits") {
      const given = isPlainObject(e.row) ? Object.keys(e.row) : [];
      for (const k of given) if ((EXHIBIT_BUILT as readonly string[]).includes(k)) c.fail(`${path}.row.${k} is set by the build (an exhibit's acquisition is the event's time; its hash, size, copies and id are computed, its custodian drawn from the background's)`);
      for (const k of EXHIBIT_GIVEN) if (!given.includes(k)) c.fail(`${path}.row has no ${k}`);
      if (e.repeat !== undefined) c.fail(`${path} repeats an exhibit; write one event for each exhibit (the build adds its two copies)`);
    }
    const at_ms = parseOffset(c, e.at, path);
    let repeat: RepeatSpec | null = null;
    let n = 1;
    if (e.repeat !== undefined) {
      const r = c.obj(e.repeat, `${path}.repeat`);
      c.keys(r, `${path}.repeat`, ["over", "count", "every_s", "jitter_s"]);
      if (r.over === undefined && r.count === undefined) c.fail(`${path} repeats with neither over nor count`);
      if (r.over !== undefined && r.count !== undefined) c.fail(`${path} repeats with both over and count`);
      let over: string | null = null, count: number | null = null;
      if (r.over !== undefined) {
        if (typeof r.over !== "string" || !Object.hasOwn(cast, r.over) || cast[r.over]!.count === null) c.fail(`${path} repeats over ${String(r.over)}, which is not a cast list`);
        over = r.over;
        n = cast[over]!.count!;
      } else {
        count = parseCount(c, t, r.count, `${path}.repeat.count`, `${path}.repeat`);
        n = count;
      }
      if (typeof r.every_s !== "number" || !(r.every_s >= 0)) c.fail(`${path}.repeat.every_s must be a number of seconds of 0 or more`);
      const jitter = r.jitter_s ?? 0;
      if (typeof jitter !== "number" || !(jitter >= 0)) c.fail(`${path}.repeat.jitter_s must be a number of seconds of 0 or more`);
      repeat = { over, count, every_s: r.every_s, jitter_s: jitter };
    }
    const end = start.hour * H + at_ms + (repeat === null ? 0 : Math.round(((n - 1) * repeat.every_s + repeat.jitter_s) * S));
    if (end >= span_days * DAY) c.fail(`${path} ends past its span of ${span_days} ${plural(span_days, "day", "days")}`);
    const scope: TemplateScope = { each: repeat?.over ? cast[repeat.over]! : null, event: true };
    if (byKind) {
      const k = parseKindEvent(c, (text, where) => { t.check(text, where, scope); }, e, path);
      // an evidence storyline's event that follows a logon: `lag: { after, until }` replaces `at` at placement by `after` plus a lag from the background's own distribution, all its repeats ending by `until`
      let lag: { after_ms: number; until_ms: number } | undefined;
      if (e.lag !== undefined) {
        const l = c.obj(e.lag, `${path}.lag`);
        c.keys(l, `${path}.lag`, ["after", "until"]);
        lag = { after_ms: parseOffset(c, l.after, `${path}.lag.after`), until_ms: parseOffset(c, l.until, `${path}.lag.until`) };
        if (lag.until_ms - lag.after_ms - (repeat === null ? 0 : (n - 1) * repeat.every_s * S + repeat.jitter_s * S) < SESSION_LAGS[0]![0] * S) c.fail(`${path}.lag leaves no room for a lag of a minute or more`);
      }
      return { kind: k.kind, at: e.at as string, at_ms, repeat, on: k.on, fields: k.fields, ...(lag === undefined ? {} : { lag }), ...(beat === undefined ? {} : { beat }) };
    }
    if (table === undefined) return c.fail(`${path} names no table`);
    const row: Record<string, Literal> = {};
    const time = timeOf(table);
    for (const [col, v] of Object.entries(c.obj(e.row, `${path}.row`))) {
      if (!stack && (col === "ts" || col === "dt")) c.fail(`${path}: the row may not give ts or dt; at gives the time`);
      if (stack && col === time) c.fail(`${path}: the row may not give ${time}; at gives the time`);
      if (stack) { const problem = renderedColumnProblem(col, path); if (problem !== null) c.fail(problem); }
      const spec = table.columns.find((cs) => cs.name === col);
      if (spec === undefined) c.fail(`${path}: table ${table.name} has no column ${col}`);
      if (spec.sql === "INTEGER" ? !(v === null || typeof v === "string" || whole(v, Number.MIN_SAFE_INTEGER)) : !(v === null || ["string", "number", "boolean"].includes(typeof v))) {
        c.fail(`${path}.row.${col} must be ${spec.sql === "INTEGER" ? "a whole number" : "text"}`);
      }
      if (stack && OFFSET_COLUMNS[table.name]?.includes(col)) {
        if (v !== null) { if (orgLike(table.name)) { if (typeof v !== "string" || signedMs(v) === null) c.fail(`${path}.row.${col} must be an offset (+HH:MM:SS or -Nd HH:MM:SS)`); } else parseOffset(c, v, `${path}.row.${col}`); }
      } else if (typeof v === "string") t.check(v, `${path}.row.${col}`, scope);
      row[col] = v as Literal;
    }
    if (beat !== undefined && !table.partitioned) c.fail(`${path}.beat: a beat's rows need a time, and table ${table.name} has none`);
    return { table: table.name, at: e.at as string, at_ms, repeat, row, ...(beat === undefined ? {} : { beat }) };
  });

  const exhibitEvents = events.filter((e) => !isKind(e) && e.table === "exhibits").length;
  if (exhibitEvents > EXHIBITS_PER_STORYLINE_MAX) c.fail(`events write ${exhibitEvents} exhibits, more than the ${EXHIBITS_PER_STORYLINE_MAX} a storyline may`);
  const none: TemplateScope = { each: null, event: false };
  const fx = effects ? parseEffects(c, t, o.effects, events, none) : undefined;
  // a SafeLine attack event id is numbered on the day of the storyline's first SafeLine event, so one must be written
  for (const [name, spec] of Object.entries(cast)) {
    if (spec.pick === "waf_event" && !events.some((e) => !isKind(e) && e.table === "safeline_attack_events")) c.fail(`cast ${name} picks waf_event, which is numbered on the day of the storyline's first safeline_attack_events event, and it writes none`);
  }
  const quiet: QuietSpec[] = [];
  if (o.quiet !== undefined) {
    if (!Array.isArray(o.quiet)) c.fail("quiet must be a list");
    o.quiet.forEach((x, i) => {
      const path = `quiet[${i}]`;
      const q = c.obj(x, path);
      c.keys(q, path, ["value", "tables", "days"]);
      const value = c.text(q.value, `${path}.value`);
      const nf = /^\{\{([^{}]*)\}\}$/.exec(value);
      const ref = nf === null ? null : NAME_FIELD.exec(nf[1]!);
      if (ref === null || !Object.hasOwn(cast, ref[1]!) || cast[ref[1]!]!.count !== null) c.fail(`${path}'s value must be one {{member.field}} of a cast member that is not a list`);
      t.check(value, `${path}.value`, none);
      if (!Array.isArray(q.tables) || q.tables.length === 0) c.fail(`${path}.tables must be a list of one or more tables`);
      const tables = q.tables.map((name) => {
        const tb = lakeTables.find((x) => x.name === name);
        if (tb === undefined) c.fail(`${path} names table ${String(name)}, which is not a table of the lake`);
        if (!tb.partitioned) c.fail(`${path} names table ${tb.name}, which has no days`);
        if (stack) { const problem = quietTableProblem(tb, path); if (problem !== null) c.fail(problem); }
        return tb.name;
      });
      const d = q.days;
      if (!Array.isArray(d) || d.length !== 2 || !whole(d[0], 0) || !whole(d[1], 0) || d[0] > d[1] || d[1] >= span_days) {
        c.fail(`${path}'s days must be two whole numbers within its span of ${span_days} ${plural(span_days, "day", "days")}, the first not after the second`);
      }
      quiet.push({ value, tables, days: [d[0] as number, d[1] as number] });
    });
  }
  const tk = c.obj(o.task, "task");
  c.keys(tk, "task", ["title", "question", "starting", "window", "want", "seed_route"]);
  const taskTitle = c.text(tk.title, "task.title");
  t.check(taskTitle, "task.title", none);
  const question = c.text(tk.question, "task.question");
  t.check(question, "task.question", none);
  if (!Array.isArray(tk.starting) || tk.starting.length === 0) c.fail("the task has no starting value");
  const starting = tk.starting.map((x, i) => {
    const path = `task.starting[${i}]`;
    const s = c.obj(x, path);
    c.keys(s, path, ["type", "value"]);
    const value = c.text(s.value, `${path}.value`);
    t.check(value, `${path}.value`, none);
    return { type: c.text(s.type, `${path}.type`), value };
  });
  if (!question.includes(starting[0]!.value)) c.fail(`the task's question does not hold its first starting value, ${starting[0]!.value}`);
  const w = c.obj(tk.window, "task.window");
  c.keys(w, "task.window", ["before_days", "after_days"]);
  if (!whole(w.before_days, 0) || !whole(w.after_days, 0)) c.fail("task.window's before_days and after_days must be whole numbers of 0 or more");
  const want = c.text(tk.want, "task.want");
  if (!Array.isArray(tk.seed_route) || tk.seed_route.length === 0) c.fail("the task's seed_route is empty");
  const seed_route = tk.seed_route.map((x, i) => c.text(x, `task.seed_route[${i}]`));
  const task: TaskSpec = { title: taskTitle, question, starting, window: { before_days: w.before_days, after_days: w.after_days }, want, seed_route };

  const tr = c.obj(o.truth, "truth");
  c.keys(tr, "truth", ["summary", "entities", "findings", "parts", "claims_weight", ...(evidence ? ["statements"] : [])]);
  const summary = c.text(tr.summary, "truth.summary");
  const longest = t.check(summary, "truth.summary", none);
  if (longest > TRUTH_LIMITS.summary) c.fail(`the truth's summary may be ${longest} characters long once rendered, over ${TRUTH_LIMITS.summary}`);
  if (!Array.isArray(tr.entities)) c.fail("truth.entities must be a list");
  const entities = tr.entities.map((x, i) => {
    const path = `truth.entities[${i}]`;
    const en = c.obj(x, path);
    c.keys(en, path, ["role", "type", "value"]);
    const value = c.text(en.value, `${path}.value`);
    t.check(value, `${path}.value`, none);
    return { role: c.text(en.role, `${path}.role`), type: c.text(en.type, `${path}.type`), value };
  });
  if (!Array.isArray(tr.findings) || tr.findings.length === 0) c.fail("the truth has no findings");
  if (tr.findings.length > TRUTH_LIMITS.findings) c.fail(`the truth has ${tr.findings.length} findings, more than ${TRUTH_LIMITS.findings}`);
  const findings = tr.findings.map((x, i) => {
    const path = `truth.findings[${i}]`;
    const f = c.obj(x, path);
    c.keys(f, path, ["claim", "likelihood", "confidence"]);
    const claim = c.text(f.claim, `${path}.claim`);
    const len = t.check(claim, `${path}.claim`, none);
    if (len > TRUTH_LIMITS.claim) c.fail(`${path}'s claim may be ${len} characters long once rendered, over ${TRUTH_LIMITS.claim}`);
    if (!(LIKELIHOOD_TERMS as readonly unknown[]).includes(f.likelihood)) c.fail(`${path}'s likelihood ${String(f.likelihood)} is not one of the seven terms (${LIKELIHOOD_TERMS.join(", ")})`);
    if (!(CONFIDENCES as readonly unknown[]).includes(f.confidence)) c.fail(`${path}'s confidence ${String(f.confidence)} is not low, moderate or high`);
    return { claim, likelihood: f.likelihood as TruthFinding["likelihood"], confidence: f.confidence as TruthFinding["confidence"] };
  });

  const { parts, claims_weight } = parseParts(c, t, tr, o.malicious, entities);
  const statements = evidence ? parseStatements(c, t, tr, parts) : undefined;
  if (evidence && params.exhibit !== undefined && !(EXHIBIT_PARAMS as readonly unknown[]).includes(params.exhibit)) c.fail(`params.exhibit must be one of ${EXHIBIT_PARAMS.join(", ")}`);

  const directives = org ? parseDirectives(c, t, o.org) : [];
  return { id, title, malicious: o.malicious, case_type: o.case_type, span_days, start, params, mess, quiet, cast, events, task, truth: { summary, entities, findings, parts, claims_weight, ...(statements === undefined || statements.length === 0 ? {} : { statements }) }, ...(org ? { org: true as const, directives } : {}), ...(insider ? { insider: true as const } : {}), ...(evidence ? { evidence: true as const } : {}), ...(fx === undefined ? {} : { effects: fx }) };
}

/** The `effects:` block of an effects storyline: one to eight beats (a harm or collateral beat has one to four stops, a response beat none and the harm beat that reveals it), and every event's `beat` names one of them. */
function parseEffects(c: Checker, t: Templates, raw: unknown, events: EventSpec[], none: TemplateScope): EffectsSpec | undefined {
  const named = events.flatMap((e, i) => (e.beat === undefined ? [] : [{ i, beat: e.beat }]));
  if (raw === undefined) {
    for (const x of named) c.fail(`events[${x.i}].beat names ${x.beat}, which is not a beat of effects (the storyline has no effects block)`);
    return undefined;
  }
  const e = c.obj(raw, "effects");
  c.keys(e, "effects", ["beats"]);
  if (!Array.isArray(e.beats) || e.beats.length === 0) c.fail("effects.beats must be a list of one or more beats");
  if (e.beats.length > EFFECTS_LIMITS.beats_per_storyline) c.fail(`effects has ${e.beats.length} beats, more than ${EFFECTS_LIMITS.beats_per_storyline}`);
  const beats: EffectBeatSpec[] = [];
  e.beats.forEach((x, i) => {
    const path = `effects.beats[${i}]`;
    const b = c.obj(x, path);
    c.keys(b, path, ["name", "role", "stops", "revealed_by"]);
    if (typeof b.name !== "string" || !BEAT_NAME.test(b.name)) c.fail(`${path}.name must be a beat name (${BEAT_NAME.source})`);
    if (beats.some((y) => y.name === b.name)) c.fail(`two beats have the name ${b.name}`);
    if (!(EFFECT_ROLES as readonly unknown[]).includes(b.role)) c.fail(`beat ${b.name}: role must be harm, collateral or response`);
    const role = b.role as (typeof EFFECT_ROLES)[number];
    const stops: EffectStopSpec[] = [];
    if (role === "response") {
      if (b.stops !== undefined) c.fail(`beat ${b.name} is a response beat and has no stops`);
      if (typeof b.revealed_by !== "string") c.fail(`beat ${b.name} is a response beat and names the harm beat that reveals it (revealed_by)`);
    } else {
      if (b.revealed_by !== undefined) c.fail(`beat ${b.name}: only a response beat has revealed_by`);
      if (!Array.isArray(b.stops) || b.stops.length === 0) c.fail(`beat ${b.name} needs one or more stops`);
      if (b.stops.length > EFFECTS_LIMITS.stops_per_beat) c.fail(`beat ${b.name} has ${b.stops.length} stops, more than ${EFFECTS_LIMITS.stops_per_beat}`);
      b.stops.forEach((y: unknown, j: number) => {
        const at = `beat ${String(b.name)} stops[${j}]`;
        const s = c.obj(y, at);
        c.keys(s, at, ["action", "target", "until"]);
        if (!(EFFECT_ACTIONS as readonly unknown[]).includes(s.action)) c.fail(`${at}.action must be ${EFFECT_ACTIONS.join(" or ")}`);
        const tg = c.obj(s.target, `${at}.target`);
        c.keys(tg, `${at}.target`, ["type", "value"]);
        if (tg.type !== "host" && tg.type !== "account") c.fail(`${at}.target.type must be host or account`);
        if (s.action === "isolate_host" && tg.type !== "host") c.fail(`${at}: isolate_host takes a host target`);
        if (s.action === "disable_account" && tg.type !== "account") c.fail(`${at}: disable_account takes an account target`);
        const value = c.text(tg.value, `${at}.target.value`);
        t.check(value, `${at}.target.value`, none);
        stops.push({ action: s.action as EffectAction, target: { type: tg.type, value }, until_ms: parseOffset(c, s.until, `${at}.until`) });
      });
    }
    beats.push({ name: b.name, role, stops, revealed_by: role === "response" ? (b.revealed_by as string) : null });
  });
  for (const x of named) if (!beats.some((b) => b.name === x.beat)) c.fail(`events[${x.i}].beat names ${x.beat}, which is not a beat of effects`);
  for (const b of beats) {
    if (b.revealed_by !== null && beats.find((y) => y.name === b.revealed_by)?.role !== "harm") c.fail(`beat ${b.name} is revealed_by ${b.revealed_by}, which is not a harm beat`);
    if (!events.some((ev) => ev.beat === b.name)) c.fail(`beat ${b.name} has no event`);
  }
  return { beats };
}

/** `truth.statements` of an evidence storyline: at most 32 { id, text, contradicts }, each contradicting a key of its timeline part or nothing. */
function parseStatements(c: Checker, t: Templates, tr: Record<string, unknown>, parts: TruthPart[]): TruthStatement[] {
  if (tr.statements === undefined) return [];
  if (!Array.isArray(tr.statements)) c.fail("truth.statements must be a list");
  if (tr.statements.length > STATEMENT_LIMITS.items) c.fail(`truth.statements has ${tr.statements.length} statements, more than ${STATEMENT_LIMITS.items}`);
  const none: TemplateScope = { each: null, event: false };
  const keys = new Set(parts.flatMap((p) => (p.scorer === "timeline" ? p.truth.map((i) => i.key) : [])));
  const ids = new Set<string>();
  return tr.statements.map((x, i) => {
    const path = `truth.statements[${i}]`;
    const o = c.obj(x, path);
    c.keys(o, path, ["id", "text", "contradicts"]);
    const id = c.text(o.id, `${path}.id`);
    if (id.length > STATEMENT_LIMITS.id || !/^[a-z][a-z0-9-]*$/.test(id)) c.fail(`${path}.id must be 1 to ${STATEMENT_LIMITS.id} characters of a-z, 0-9 and dash, starting with a letter`);
    if (ids.has(id)) c.fail(`${path}.id ${id} is used twice`);
    ids.add(id);
    const text = c.text(o.text, `${path}.text`);
    const len = t.check(text, `${path}.text`, none);
    if (len > STATEMENT_LIMITS.text) c.fail(`${path}.text may be ${len} characters long once rendered, over ${STATEMENT_LIMITS.text}`);
    if (o.contradicts !== null && (typeof o.contradicts !== "string" || !keys.has(o.contradicts))) c.fail(`${path}.contradicts must be null or a key of a timeline part`);
    return { id, text, contradicts: o.contradicts as string | null };
  });
}

/** The `org:` list of an org storyline: what the org plan is told of an account (a template of one cast member's account). */
function parseDirectives(c: Checker, t: Templates, x: unknown): OrgDirectiveSpec[] {
  if (x === undefined) return [];
  if (!Array.isArray(x)) c.fail("org must be a list");
  if (x.length > 8) c.fail("org may hold at most 8 directives");
  const none: TemplateScope = { each: null, event: false };
  return x.map((y, i) => {
    const path = `org[${i}]`;
    const d = c.obj(y, path);
    c.keys(d, path, ["account", "status", "end", "entitlements"]);
    const account = c.text(d.account, `${path}.account`);
    t.check(account, `${path}.account`, none);
    if (d.status !== undefined && d.status !== "active" && d.status !== "left") c.fail(`${path}.status must be active or left`);
    if (d.entitlements !== undefined && d.entitlements !== "keep") c.fail(`${path}.entitlements must be keep (a leaver's grants stay) or absent`);
    const m = d.end === undefined ? null : typeof d.end === "string" ? /^([+-])(\d{1,4})d$/.exec(d.end) : null;
    if (d.end !== undefined && m === null) c.fail(`${path}.end must be days from the storyline's first day, as +Nd or -Nd`);
    return { account, status: (d.status as "active" | "left" | undefined) ?? null, end_days: m === null ? null : (m[1] === "-" ? -1 : 1) * Number(m[2]), entitlements: d.entitlements === "keep" ? "keep" : "default" };
  });
}

/** An entity's set key: lower(type) + ":" + lower(trim(value)). */
const entityKey = (type: string, value: string): string => `${type.toLowerCase()}:${value.trim().toLowerCase()}`;
/** A set key on entities as written, `type:value`, by the same rule; null when it has no type before a colon. */
function keyByRule(key: string): string | null {
  const i = key.indexOf(":");
  return i <= 0 ? null : entityKey(key.slice(0, i), key.slice(i + 1));
}

/** `truth.parts` and `truth.claims_weight`: each part checked as a truth's part, its templates checked, its truth against the storyline's. */
function parseParts(c: Checker, t: Templates, tr: Record<string, unknown>, malicious: boolean, entities: TruthSpec["entities"]): { parts: TruthPart[]; claims_weight: number } {
  const hasParts = Object.hasOwn(tr, "parts"), hasWeight = Object.hasOwn(tr, "claims_weight");
  if (!hasParts && !hasWeight) return { parts: [], claims_weight: 100 };
  if (!hasWeight) c.fail("truth.parts are given without truth.claims_weight");
  if (!hasParts) c.fail("truth.claims_weight is given without truth.parts");
  if (!whole(tr.claims_weight, 0) || tr.claims_weight > 100) c.fail("truth.claims_weight must be a whole number from 0 to 100");
  if (!Array.isArray(tr.parts)) c.fail("truth.parts must be a list");
  const none: TemplateScope = { each: null, event: false };
  const text = (x: unknown, path: string, what: string): unknown => {
    if (typeof x !== "string") return x;
    const longest = t.check(x, path, none);
    if (longest > PART_LIMITS.key) c.fail(`${what} may be ${longest} characters long once rendered, over ${PART_LIMITS.key}`);
    return x;
  };
  const offsets = (x: unknown, path: string): unknown => {
    if (!isPlainObject(x)) return x;
    const at = (v: unknown, end: string): unknown => {
      if (v === undefined) return v;
      const m = typeof v === "string" ? OFFSET.exec(v) : null;
      if (m === null || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4]) > 59) c.fail(`${path}.${end} must be an offset (+HH:MM:SS or +Nd HH:MM:SS)`);
      return iso(Number(m[1] ?? 0) * DAY + Number(m[2]) * H + Number(m[3]) * 60 * S + Number(m[4]) * S);
    };
    return { ...x, from: at(x.from, "from"), to: at(x.to, "to") };
  };
  const probe = tr.parts.map((x, i): unknown => {
    if (!isPlainObject(x)) return x;
    const path = `truth.parts[${i}]`;
    const p: Record<string, unknown> = { ...x };
    if (p.scorer === "interval") p.truth = offsets(p.truth, `${path}.truth`);
    if (p.scorer === "timeline" && Array.isArray(p.truth)) {
      p.truth = p.truth.map((y, j) => {
        if (!isPlainObject(y)) return y;
        const m = typeof y.at === "string" ? OFFSET.exec(y.at) : null;
        if (m === null || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4]) > 59) c.fail(`${path}.truth[${j}].at must be an offset (+HH:MM:SS or +Nd HH:MM:SS)`);
        return { ...y, at: iso(Number(m[1] ?? 0) * DAY + Number(m[2]) * H + Number(m[3]) * 60 * S + Number(m[4]) * S) };
      });
    }
    if (p.scorer === "set" && Array.isArray(p.truth)) {
      p.truth = p.truth.map((y, j) => {
        const ip = `${path}.truth[${j}]`;
        const item = typeof y === "string" ? { key: y } : y;
        if (!isPlainObject(item)) return item;
        const out: Record<string, unknown> = { ...item, key: text(item.key, `${ip}.key`, `${ip}'s key`) };
        if (Object.hasOwn(item, "interval")) out.interval = offsets(item.interval, `${ip}.interval`);
        return out;
      });
    }
    if (p.scorer === "forbid" && Array.isArray(p.values)) p.values = p.values.map((v, j) => text(v, `${path}.values[${j}]`, `${path}.values[${j}]`));
    if (p.scorer === "metric") p.select = text(p.select, `${path}.select`, `${path}'s select`);
    if (p.select === undefined) delete p.select;
    return p;
  });
  const problem = partsProblem(probe);
  if (problem !== null) c.fail(problem.startsWith("parts[") ? `truth.${problem}` : problem);
  const parts = probe as TruthPart[];
  const known = new Set(entities.map((e) => entityKey(e.type, e.value)));
  parts.forEach((p, i) => {
    const path = `truth.parts[${i}]`;
    if (p.scorer === "label" && p.field === "verdict" && malicious && p.truth !== "hostile") c.fail(`${path}: a malicious storyline's verdict is hostile, not ${p.truth}`);
    if (p.scorer === "label" && p.field === "verdict" && !malicious && p.truth === "hostile") c.fail(`${path}: a storyline that is not malicious has a verdict other than hostile`);
    if (p.scorer === "set" && p.field === "entities") {
      p.truth.forEach((item, j) => {
        const k = keyByRule(item.key);
        if (k === null || !known.has(k)) c.fail(`${path}.truth[${j}]'s key ${item.key} is not the type:value of one of the truth's entities`);
      });
    }
  });
  return { parts, claims_weight: tr.claims_weight };
}

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Every *.yaml of the folder, by id with `<`, checked against the tables of the layout (generic by default); two with one id is an error. */
export function loadStorylines(dir: string, layout: Layout = "generic", org = false, insider = false, evidence = false, effects = false): Storyline[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort(byString);
  const seen = new Map<string, string>();
  const out: Storyline[] = [];
  for (const f of files) {
    const s = parseStoryline(readFileSync(join(dir, f), "utf8"), layout, org, insider, evidence, effects);
    const before = seen.get(s.id);
    if (before !== undefined) throw new StorylineError(`storyline ${s.id}: two storylines have this id (${before}, ${f})`);
    seen.set(s.id, f);
    out.push(s);
  }
  return out.sort((a, b) => byString(a.id, b.id));
}

// ---- placing

export type Member = Record<string, string>;
/** `id` is the placement's name: the storyline's id, or `<id>.v<k>` for its kth variant (the truth file's stem); `variant` is k, 1 for the first. */
export interface Placed { storyline: Storyline; truth: GroundTruth; rows: Map<string, Row[]>; start: string; cast: Record<string, Member[]>; id: string; variant: number; decoy?: DecoyRows; beats?: PlacedBeat[] }

/** The last two octets of a MAC, lower-case and colon-joined: what the WiFi controller writes of a device. */
const macTail = (mac: string): string => mac.slice(-5).toLowerCase();

/** A candidate a pool offers: its member and the key two storylines may not share (null: shared freely, as a site is). */
interface Candidate { key: string | null; member: Member; where: Record<string, string> }

export function candidates(pool: Pool, company: Company): Candidate[] {
  const org = company.params.org === true ? orgOf(company) : null;
  const unitOf = org === null ? null : new Map(org.members.map((m) => [m.account, m]));
  const unitOfHost = org === null ? null : new Map(org.assets.filter((a) => a.app === null).map((a) => [a.host, a.unit]));
  switch (pool) {
    case "user": {
      const host = new Map(company.hosts.map((h) => [h.name, h]));
      const servers = company.hosts.filter((h) => h.role === "server");
      const badges = company.params.insider === true ? badgeNumbers(company) : null;
      return company.users.flatMap((u): Candidate[] => {
        const h = u.host !== null ? host.get(u.host) : u.role === "service" ? (servers.find((s) => s.owner === u.account) ?? servers[0]) : undefined;
        if (h === undefined) return [];
        const m = unitOf?.get(u.account);
        return [{ key: `user:${u.account}`, member: { account: u.account, mailbox: u.mailbox, name: u.name, site: u.site, host: h.name, ip: h.ip, ...(badges === null ? {} : { badge: badges.get(u.account) ?? "", unit: m?.unit ?? "" }) }, where: { role: u.role, site: u.site, ...(m === undefined ? {} : { unit: m.unit, kind: m.kind }) } }];
      });
    }
    case "host": {
      // a stack company's hosts are its world's (a stack-only server among them), each with its platform
      if (layoutOf(company.params) === "stack") {
        return worldOf(company).hosts.map((h) => ({ key: `host:${h.name}`, member: { name: h.name, ip: h.ip, mac: h.mac, mac_tail: macTail(h.mac), site: h.site, owner: h.owner, os: h.os, vendor: h.vendor }, where: { role: h.role, site: h.site, platform: isWindowsHost(h) ? "windows" : "linux", ...(unitOfHost?.has(h.name) ? { unit: unitOfHost.get(h.name)! } : {}) } }));
      }
      return company.hosts.map((h) => ({ key: `host:${h.name}`, member: { name: h.name, ip: h.ip, mac: h.mac, mac_tail: macTail(h.mac), site: h.site, owner: h.owner, os: h.os, vendor: h.vendor }, where: { role: h.role, site: h.site } }));
    }
    case "site":
      return company.sites.map((s) => ({ key: null, member: { id: s.id }, where: {} }));
    case "external_address":
    case "external_domain": {
      // an insider build's remote-session sources (the band a storyline asks for), which the archive's background also draws from
      const remote = company.params.insider === true ? remoteSources(company) : null;
      // an evidence build's remote-session sources (the twenty outside addresses its background draws from)
      const pool = company.params.evidence === true ? new Set(remoteSessionSources(company)) : null;
      return company.externals.map((e) => ({ key: `ext:${e.address}`, member: { address: e.address, domain: e.domain }, where: { kind: e.kind, verdict: e.verdict, ...(remote === null ? {} : { band: remote.low.includes(e.address) ? "low" : remote.high.includes(e.address) ? "high" : "none" }), ...(pool === null ? {} : { pool: pool.has(e.address) ? "remote" : "none" }) } }));
    }
    case "access_point":
      return company.sites.flatMap((s) => s.access_points.map((ap) => ({ key: `ap:${ap}`, member: { name: ap, site: s.id }, where: { site: s.id } })));
    default:
      return [];
  }
}

export class Drawn {
  readonly used = new Set<string>();
  constructor(readonly company: Company) {
    const hosts = layoutOf(company.params) === "stack" ? worldOf(company).hosts : company.hosts;
    for (const h of hosts) { this.used.add(`devname:${h.name}`); this.used.add(`mac:${h.mac}`); }
  }
}

/** One new device: not in the company's assets, on a guest network, its MAC in its vendor's block or locally administered. */
function newDevice(r: Rng, spec: CastSpec, company: Company, taken: Set<string>): Member | string {
  let site: Site;
  if (typeof spec.where.site === "string") {
    const s = company.sites.find((x) => x.id === spec.where.site);
    if (s === undefined) return `the company has no site ${spec.where.site}`;
    site = s;
  } else {
    site = r.pick(company.sites);
  }
  const vendor = typeof spec.where.vendor === "string" ? spec.where.vendor : r.pick(DEVICE_VENDORS);
  const oui = Number.parseInt(sha256Hex(`pivot-synthetic-oui:${vendor}`).slice(0, 6), 16);
  for (let tries = 0; tries < 1000; tries++) {
    const ip = internalAddress(site, "guest", r.int(...NEW_DEVICE_NUMBERS));
    const name = `dev-${r.hex(4)}`;
    let first: number, rest: string;
    if (spec.where.random_mac === true) {
      first = r.int(0, 63) * 4 + 2;
      rest = Array.from({ length: 5 }, () => r.hex(2)).join(":");
    } else {
      first = (oui >> 16) & 0xfc;
      rest = [((oui >> 8) & 0xff).toString(16).padStart(2, "0"), (oui & 0xff).toString(16).padStart(2, "0"), r.hex(2), r.hex(2), r.hex(2)].join(":");
    }
    const mac = `${first.toString(16).padStart(2, "0")}:${rest}`;
    if (first === 2 || taken.has(`ip:${ip}`) || taken.has(`devname:${name}`) || taken.has(`mac:${mac}`)) continue;
    taken.add(`ip:${ip}`); taken.add(`devname:${name}`); taken.add(`mac:${mac}`);
    return { name, ip, mac, mac_tail: macTail(mac), vendor, site: site.id };
  }
  return "no new device could be drawn";
}

/** The cast of one storyline, or why it cannot be drawn. Draws into a copy of what is taken, kept only when the whole cast is drawn. */
export function drawCast(s: Storyline, sid: string, company: Company, drawn: Drawn, startMs: number, given: Readonly<Record<string, Member>> = {}): { cast: Record<string, Member[]>; keys: Set<string> } | string {
  const taken = new Set(drawn.used);
  const keyOf = new Map<Member, string | null>();
  const cast: Record<string, Member[]> = {};
  // every guid of the cast is drawn from one stream, in cast order
  let guids: Rng | null = null;
  for (const [name, spec] of Object.entries(s.cast)) {
    const r = stream(company.params.seed, `story:${sid}:${name}`);
    const n = spec.count ?? 1;
    const members: Member[] = [];
    if (given[name] !== undefined) {
      // a cast member another storyline drew (a cti build's shared outside host): taken once, by the one that drew it
      members.push(given[name]!);
    } else if (spec.pick === "new_device") {
      for (let i = 0; i < n; i++) {
        const d = newDevice(r, spec, company, taken);
        if (typeof d === "string") return `cast ${name}: ${d}`;
        members.push(d);
      }
    } else if (spec.pick === "guid") {
      guids ??= stream(company.params.seed, `story:${sid}:cast`);
      for (let i = 0; i < n; i++) {
        let v = drawGuid(guids);
        while (taken.has(`guid:${v}`)) v = drawGuid(guids);
        taken.add(`guid:${v}`);
        members.push({ value: v });
      }
    } else if (spec.pick === "waf_event") {
      // numbered as the background numbers that day's attack events: the next numbers of the day's series, right after the
      // background's, so the series has no hole a reader could see (a number drawn higher would leave one)
      const first = s.events.find((e): e is TableEventSpec => !isKind(e) && e.table === "safeline_attack_events")!;
      const day = Math.floor((startMs + first.at_ms - dayStart(company.params, 0)) / DAY);
      let next = safelineNoiseCount(company);
      for (let i = 0; i < n; i++) {
        while (next < 1000 && taken.has(`waf:${safelineEventId(day, next)}`)) next++;
        if (next >= 1000) return `cast ${name}: no SafeLine attack event number is left on its day`;
        const v = safelineEventId(day, next++);
        taken.add(`waf:${v}`);
        members.push({ id: String(v) });
      }
    } else if (spec.pick === "sha256") {
      for (let i = 0; i < n; i++) {
        let v = r.hex(64);
        while (taken.has(`sha:${v}`)) v = r.hex(64);
        taken.add(`sha:${v}`);
        members.push({ value: v });
      }
    } else {
      const avoid = new Set(spec.distinct_from.flatMap((d) => cast[d]!.map((m) => keyOf.get(m) ?? JSON.stringify(m))));
      // an evidence storyline never adds artifacts to a host the background examined (that host's exhibit hash would go stale)
      const examined = s.evidence === true ? new Set(examinedHosts(company)) : null;
      const open = candidates(spec.pick, company).filter((cand) =>
        (examined === null || !examined.has(cand.member.name ?? cand.member.host ?? ""))
        && Object.entries(spec.where).every(([k, v]) => cand.where[k] === v)
        && (cand.key === null ? !avoid.has(JSON.stringify(cand.member)) : !taken.has(cand.key) && !avoid.has(cand.key)));
      if (open.length < n) return `cast ${name} needs ${n} ${plural(n, spec.pick.replace("_", " "), PLURAL[spec.pick])} and the company has ${open.length} left`;
      for (const cand of r.shuffle(open).slice(0, n)) {
        if (cand.key !== null) taken.add(cand.key);
        keyOf.set(cand.member, cand.key);
        members.push(cand.member);
      }
    }
    cast[name] = members;
  }
  return { cast, keys: taken };
}

/**
 * A storyline's parts rendered: templates with its cast, set keys on entities by the key rule, intervals from its start.
 * Each is checked again against the rendered truth: a set key is one of its entities, a window is within its events' span
 * give or take the part's slack.
 */
function renderParts(s: Storyline, entities: GroundTruth["entities"], none: (text: string) => string, startMs: number, first: number, last: number): TruthPart[] {
  const fail = (what: string): never => { throw new StorylineError(`storyline ${s.id}: ${what}`); };
  const shift = (iv: Interval): Interval => ({ from: iso(startMs + Date.parse(iv.from)), to: iso(startMs + Date.parse(iv.to)) });
  const known = new Set(entities.map((e) => entityKey(e.type, e.value)));
  const parts = s.truth.parts.map((p, i): TruthPart => {
    const path = `truth.parts[${i}]`;
    switch (p.scorer) {
      case "set": {
        const truth = p.truth.map((item, j) => {
          const rendered = none(item.key);
          const key = p.field === "entities" ? keyByRule(rendered) : rendered;
          if (p.field === "entities" && (key === null || !known.has(key))) fail(`${path}.truth[${j}]'s key ${rendered} is not the type:value of one of the truth's entities`);
          return item.interval === undefined ? { key: key! } : { key: key!, interval: shift(item.interval) };
        });
        return { ...p, truth };
      }
      case "interval": {
        const truth = shift(p.truth);
        const slack = p.slack_ms ?? 0;
        if (Date.parse(truth.from) < first - slack || Date.parse(truth.to) > last + slack) {
          fail(`${path}'s window ${truth.from} to ${truth.to} is not within the events' span ${iso(first)} to ${iso(last)}, give or take ${slack} ms`);
        }
        return { ...p, truth };
      }
      case "forbid":
        return { ...p, values: p.values.map((v) => { const r = none(v); return p.field === "entities" ? (keyByRule(r) ?? r) : r; }) };
      case "metric":
        return p.select === undefined ? { ...p } : { ...p, select: none(p.select) };
      case "label":
      case "cost":
      case "calibration":
        return { ...p };
      case "timeline":
        return { ...p, truth: p.truth.map((x) => ({ key: x.key, at: iso(startMs + Date.parse(x.at)) })) };
    }
  });
  const problem = partsProblem(parts);
  if (problem !== null) fail(problem.startsWith("parts[") ? `truth.${problem}` : problem);
  return parts;
}

/** Renders every template of a text. `lists` joins a cast list's members with ", ". */
function render(text: string, s: Storyline, cast: Record<string, Member[]>, each: Member | null, event: Member | null): string {
  return text.replace(TEMPLATE, (_, inner: string) => {
    const [, root, field] = NAME_FIELD.exec(inner)! as unknown as [string, string, string];
    if (root === "params") return String(s.params[field]);
    if (root === "each") return each![field]!;
    if (root === "event") return event![field]!;
    return cast[root]!.map((m) => m[field]!).join(", ");
  });
}

const ADDRESS_COLUMNS = ["src_ip", "client_ip", "ip"];

/** The site of a row's subject, as the noise would give it: from its internal address, its host or its user. */
function siteOf(row: Row, company: Company): string {
  for (const k of ADDRESS_COLUMNS) {
    const v = row[k];
    if (typeof v !== "string") continue;
    const parts = v.split(".");
    if (parts.length === 4 && parts[0] === "10") {
      const s = company.sites[Number(parts[1]) - 1];
      if (s !== undefined) return s.id;
    }
  }
  for (const k of ["host", "hostname"]) {
    const h = company.hosts.find((x) => x.name === row[k]);
    if (h !== undefined) return h.site;
  }
  for (const k of ["user", "principal", "owner"]) {
    const u = company.users.find((x) => x.account === row[k]);
    if (u !== undefined) return u.site;
  }
  return "";
}

/** The network of a row's subject: guest or corp by its internal address. */
function networkOf(row: Row, company: Company): string {
  for (const k of ["client_ip", "ip", "src_ip"]) {
    const v = row[k];
    if (typeof v !== "string") continue;
    const parts = v.split(".", 4).map(Number);
    if (parts.length === 4 && parts[0] === 10) {
      const s = company.sites[parts[1]! - 1];
      if (s !== undefined) return parts[2]! >= s.guest_net ? "guest" : "corp";
    }
  }
  return "";
}

/** The artifacts' times of the storyline on the host an event names (compared as written: a template), in offset milliseconds. */
const ARTIFACT_CLEAR_MS = 180 * S;
/** `e` with `at` drawn: its logon's offset plus a lag from the background's distribution, every repeat inside its bound and clear of the storyline's artifacts on its host. */
function laggedEvent(s: Storyline, e: KindEventSpec, r: Rng): KindEventSpec {
  const lag = e.lag!;
  const n = e.repeat === null ? 1 : e.repeat.count ?? 1;
  const span = e.repeat === null ? 0 : Math.round((n - 1) * e.repeat.every_s * S + e.repeat.jitter_s * S);
  const artifacts = s.events.flatMap((x) => (!isKind(x) && x.table === "host_artifacts" && x.row.host === e.on ? [x.at_ms] : []));
  const room = Math.floor((lag.until_ms - lag.after_ms - span) / S);
  for (let tries = 0; tries < 200; tries++) {
    const l = sessionLagS(r, room);
    if (l === null) break;
    const at = lag.after_ms + l * S;
    const times = Array.from({ length: n }, (_, k) => at + (e.repeat === null ? 0 : Math.round(k * e.repeat.every_s * S)));
    if (times.every((t) => artifacts.every((a) => Math.abs(a - t) >= ARTIFACT_CLEAR_MS))) return { ...e, at_ms: at };
  }
  throw new StorylineError(`storyline ${s.id}: no lag of the background's distribution fits between ${e.lag!.after_ms} and ${e.lag!.until_ms} clear of the storyline's artifacts`);
}

/** A stack row's time moved off its scheduled whole second or minute (identity in the generic layout, which draws nothing). */
export type Shift = (ms: number, table: string, col?: string) => number;
export const NO_SHIFT: Shift = (ms) => ms;

export function eventRows(s: Storyline, i: number, e: EventSpec, startMs: number, cast: Record<string, Member[]>, r: Rng, company: Company, shift: Shift = NO_SHIFT, fresh: Rng | null = null): { table: string; row: Row; ms: number }[] {
  const stack = layoutOf(company.params) === "stack";
  const table: TableSpec | null = isKind(e) ? null : tablesOf(layoutOf(company.params), company.params.org === true, company.params.insider === true, company.params.evidence === true, company.params.effects === true).find((t) => t.name === e.table)!;
  const over = e.repeat?.over ? cast[e.repeat.over]! : null;
  const n = e.repeat === null ? 1 : over !== null ? over.length : e.repeat.count!;
  const texts = isKind(e) ? [e.on, ...Object.values(e.fields)] : Object.values(e.row);
  const guid = stack && usesEventField(texts, "guid"), uid = stack && usesEventField(texts, "uid");
  const hex = stack && usesEventField(texts, "hex"), num = stack && usesEventField(texts, "num");
  // an insider storyline's file size: a value of the background's own menu for the row's action (one draw per row, from the storyline's stream)
  const size = stack && usesEventField(texts, "size");
  const fail = (what: string): never => { throw new StorylineError(`storyline ${s.id}: ${what}`); };
  const out: { table: string; row: Row; ms: number }[] = [];
  for (let k = 0; k < n; k++) {
    const jitter = e.repeat !== null && e.repeat.jitter_s > 0 ? r.int(0, Math.round(e.repeat.jitter_s * S)) : 0;
    const ms = shift(startMs + e.at_ms + (e.repeat === null ? 0 : Math.round(k * e.repeat.every_s * S)) + jitter, isKind(e) ? "wazuh_events" : e.table);
    const event: Member = { ts: iso(ms), index: String(k) };
    // a hardened decoy takes the draws of the original and uses the values of its own `fresh` stream for the event's id fields (the draws spent are the same)
    const take = <T,>(f: (x: Rng) => T): T => { const a = f(r); return fresh === null ? a : f(fresh); };
    if (guid) event.guid = take(drawGuid);
    if (uid) event.uid = take(drawZeekUid);
    if (hex) event.hex = take((x) => x.hex(32));
    if (num) event.num = String(take((x) => x.int(1, 999)));
    if (size) event.size = String(take((x) => drawSize(x, company.params.seed, String(isKind(e) ? "" : render(String(e.row.action ?? ""), s, cast, over?.[k] ?? null, event)))));
    const each = over?.[k] ?? null;
    if (isKind(e)) {
      for (const row of kindEventRows(fail, `events[${i}]`, e, ms, (v) => render(v, s, cast, each, event), company, r)) out.push({ table: "wazuh_events", row, ms });
      continue;
    }
    const tb = table!;
    const time = timeOf(tb);
    const row: Row = {};
    if (tb.partitioned) row[time] = iso(ms);
    for (const c of tb.columns) {
      if (c.name === time || c.name === "dt" || !Object.hasOwn(e.row, c.name)) continue;
      const v = e.row[c.name];
      if (v === null || v === undefined) continue;
      if (stack && typeof v === "string" && OFFSET_COLUMNS[tb.name]?.includes(c.name)) {
        const m = orgLike(tb.name) ? signedMs(v) : ((x) => (x === null ? null : offsetMs(x)))(OFFSET.exec(v));
        if (m !== null) {
          // an org time as the background's: an HR effective date is a day (midnight, as the background's), any other offset time moves off its scheduled whole minute like a primary time
          row[c.name] = iso(tb.name === "hr_events" && c.name === "effective_at" ? Math.floor((startMs + m) / DAY) * DAY : orgLike(tb.name) ? shift(startMs + m, tb.name, c.name) : startMs + m);
          continue;
        }
      }
      const text = typeof v === "string" ? render(v, s, cast, each, event) : v;
      if (c.sql === "INTEGER") {
        const num = typeof text === "number" ? text : /^\s*-?\d+\s*$/.test(String(text)) ? Number(text) : Number.NaN;
        if (!Number.isSafeInteger(num)) throw new StorylineError(`storyline ${s.id}: events[${i}].row.${c.name} is not a whole number once rendered (${String(text)})`);
        row[c.name] = num;
      } else {
        row[c.name] = String(text);
      }
    }
    if (stack) {
      // an exhibit's acquisition is the event's time
      if (tb.name === "exhibits") row.acquired_at = iso(ms);
      if (tb.columns.some((c) => c.name === "site") && !Object.hasOwn(row, "site")) row.site = stackSiteOf(row, company);
      if (tb.columns.some((c) => c.name === "network") && !Object.hasOwn(row, "network")) row.network = stackNetworkOf(row, company);
      fillStackRow(tb, row, ms, r, company);
    } else {
      for (const c of tb.columns) {
        if (c.name === "ts" || c.name === "dt" || Object.hasOwn(row, c.name)) continue;
        row[c.name] = c.name === "site" ? siteOf(row, company) : c.name === "network" ? networkOf(row, company) : c.sql === "INTEGER" ? 0 : "";
      }
    }
    out.push({ table: tb.name, row, ms });
  }
  return out;
}

/** The tables whose background times fall on whole seconds (SafeLine's event time is its epoch-second start_at). */
const WHOLE_SECOND_TABLES = new Set(["safeline_attack_events", "helpdesk_tickets", "org_entitlements", "badge_events", "file_access", "exercise_registry", "remote_sessions", "host_artifacts", "exhibits"]);
/** The tables whose background times fall on whole minutes (an ITSM's change times): never shifted, and no draw is spent on them. */
const WHOLE_MINUTE_TABLES = new Set(["itsm_change_request", "hr_events"]);

/**
 * The stack's shift of a storyline's times, from the storyline's shape stream: a time on a whole minute moves up to 59.999 s
 * later, one on a whole second up to 0.999 s (whole seconds for SafeLine's events), so its milliseconds and seconds fall as the
 * background's do. A time never passes the next scheduled time of the storyline (so the order holds) nor the end of its day.
 */
export function stackShift(s: Storyline, startMs: number, cast: Record<string, Member[]>, shape: Rng): Shift {
  const scheduled = [...new Set(s.events.flatMap((e) => {
    const n = e.repeat === null ? 1 : e.repeat.over !== null ? cast[e.repeat.over]!.length : e.repeat.count!;
    return Array.from({ length: n }, (_, k) => startMs + e.at_ms + (e.repeat === null ? 0 : Math.round(k * e.repeat.every_s * S)));
  }))].sort((a, b) => a - b);
  return (ms0, table, col) => {
    const next0 = scheduled.find((x) => x > ms0) ?? Number.POSITIVE_INFINITY;
    const dayEnd0 = Math.floor(ms0 / DAY) * DAY + DAY;
    let ms = ms0;
    // an org time's minute of the hour falls as the background's do, not on the scheduled whole hour: up to 59 whole minutes later, within the same bounds
    if (orgLike(table) && ms0 % (60 * S) === 0) {
      const room = Math.min(59, Math.floor((Math.min(next0, dayEnd0) - ms0 - 1) / (60 * S)));
      if (room > 0) ms = ms0 + shape.int(0, room) * 60 * S;
    }
    // an org time that is a whole minute in the background (HR times, a last use) keeps its whole-minute seconds
    if (WHOLE_MINUTE_TABLES.has(table) || (table === "org_entitlements" && col === "last_used_at")) return ms;
    const next = next0;
    const dayEnd = dayEnd0;
    const room = ms % (60 * S) === 0 ? 60 * S - 1 : ms % S === 0 ? S - 1 : 0;
    const cap = Math.min(room, next - ms - 1, dayEnd - ms - 1);
    if (cap <= 0) return ms;
    const j = shape.int(0, cap);
    return ms + (WHOLE_SECOND_TABLES.has(table) ? Math.floor(j / S) * S : j);
  };
}

/**
 * A stack storyline's SafeLine attack events closed as the background's are: `end_at` at the last of its requests (the
 * waf_requests rows with its id), `updated_at` 1 to 60 s after, unless the manifest gives them.
 */
export function closeAttacks(s: Storyline, byTable: Map<string, { row: Row; ms: number }[]>, shape: Rng): void {
  const given = new Set(s.events.flatMap((e) => (!isKind(e) && e.table === "safeline_attack_events" ? Object.keys(e.row) : [])));
  for (const { row } of byTable.get("safeline_attack_events") ?? []) {
    const times = (byTable.get("waf_requests") ?? []).filter((x) => x.row.event_id === row.id).map((x) => x.ms);
    if (times.length === 0) continue;
    const end = Math.max(Math.floor(Math.max(...times) / S), Number(row.start_at));
    if (!given.has("end_at")) row.end_at = end;
    if (!given.has("updated_at")) row.updated_at = Number(row.end_at) + shape.int(1, 60);
  }
}

/** A row as a table stores it, as one string: every column, `dt` the day of `ts`. What the mess is handed, so a storyline row is known by it. */
function storedKey(t: TableSpec, row: Row): string {
  const o: Record<string, Json> = {};
  for (const c of t.columns) o[c.name] = c.name === "dt" && t.dt !== false ? String(row[timeOf(t)] ?? "").slice(0, 10) : (row[c.name] ?? null);
  return canonical(o);
}

/**
 * Places each storyline, draws its cast and renders its rows and its truth. One longer than the period is in `left_out`.
 * `keep` is for the mess (makeMess's `keep`): true for a storyline's row, so a drop rule leaves it, unless that storyline names the rule.
 * `hosts` is for the mess too (makeMess's `hosts`): every company host a cast holds, as a host or as a user's workstation;
 * in the stack layout, every host a cast picks and every company host a storyline's rows (a cell or a JSON leaf) or quiet name.
 * `held` is for the mess too (makeMess's `held`): by drop rule, the archive rows of the storylines it must leave.
 * `quiet` takes out of a day's rows those that name a quiet member's value (in any column) on its quiet days, except the
 * storylines' own rows; a build runs it before the mess.
 */
/** The ids of the exhibits, numbered over the background's and the storylines' together by acquisition time then host (the placement's truth names them by the same function). */
export function evidenceNumbering(): DayTransform {
  return { name: "evidence:numbering", apply(table, _day, rows) { return table.name === "exhibits" ? renumberExhibits(rows) : rows; } };
}

/** Weight of the weak-link part an evidence storyline with a planted weak link gets. */
const WEAK_LINK_WEIGHT = 10;

/**
 * Completes the exhibits of the evidence storylines once every placement is known: each exhibit's hash is exhibitHash of its host's artifact rows (the background's and
 * the storylines' together) up to the acquisition, its size one of the method's menu, its id the one the lake numbers it with; a `tampered` storyline's second copy claims
 * the hash of other rows. A storyline with a planted weak link (a tampered copy, or an acquisition of a re-imaged host) gets the part that names it.
 */
function completeExhibits(placed: Placed[], company: Company): void {
  const p = company.params;
  const mine = placed.filter((pl) => pl.rows.has("exhibits"));
  if (mine.length === 0) return;
  const table = (name: string): TableSpec => EVIDENCE_TABLES.find((t) => t.name === name)!;
  const artifacts = [...Array.from({ length: p.days }, (_, d) => evidenceNoise(table("host_artifacts"), d, company)).flat(), ...placed.flatMap((pl) => pl.rows.get("host_artifacts") ?? [])];
  const background = evidenceNoise(table("exhibits"), 0, company);
  const ids = exhibitIds([...background, ...mine.flatMap((pl) => pl.rows.get("exhibits")!)]);
  // the custodians and the sizes the background's own exhibits have, so a storyline's are values the background holds too
  const custodians = [...new Set(background.map((x) => String(x.custodian_account)))].sort(byString);
  const sizes = (method: string): number[] => {
    const same = [...new Set(background.filter((x) => x.method === method).map((x) => Number(x.bytes)))].sort((a, b) => a - b);
    return same.length > 0 ? same : [...new Set(background.map((x) => Number(x.bytes)))].sort((a, b) => a - b);
  };
  for (const pl of mine) {
    const r = stream(p.seed, `story:${pl.id}:exhibit`);
    const which = pl.storyline.params.exhibit ?? "clean";
    const groups = new Map<string, Row[]>();
    for (const row of pl.rows.get("exhibits")!) groups.set(String(row.exhibit_id), [...(groups.get(String(row.exhibit_id)) ?? []), row]);
    let weak: string | null = null;
    const perHost = new Map<string, number>();
    for (const copies of groups.values()) perHost.set(String(copies[0]!.host), (perHost.get(String(copies[0]!.host)) ?? 0) + 1);
    for (const [host, n] of perHost) if (n > EXHIBITS_PER_HOST_MAX) throw new StorylineError(`storyline ${pl.storyline.id}: host ${host} has ${n} exhibits, more than the ${EXHIBITS_PER_HOST_MAX} a host may have`);
    for (const copies of groups.values()) {
      const first = copies[0]!;
      const rows = exhibitRows(artifacts, String(first.host), String(first.acquired_at));
      const hash = exhibitHash(rows);
      const bytes = r.pick(sizes(String(first.method)));
      const custodian = r.pick(custodians);
      const id = ids.get(exhibitKey(first))!;
      for (const row of copies) {
        row.exhibit_id = id; row.bytes = bytes; row.row_count = rows.length; row.custodian_account = custodian;
        row.claimed_hash = which === "tampered" && row.copy_no === 2 ? exhibitHash(rows.slice(1)) : hash;
      }
      if ((which === "tampered") || (which === "late" && first.condition === "re-imaged")) weak = id;
    }
    if (which !== "clean" && weak === null) throw new StorylineError(`storyline ${pl.storyline.id}: its exhibit param ${String(which)} plants a weak link, and no exhibit carries it`);
    if (weak !== null) {
      pl.truth.parts!.push({ id: "weak-link", scorer: "set", field: "items", weight: WEAK_LINK_WEIGHT, truth: [{ key: `weak-link:${weak}` }], beta2: 1 });
      const problem = partsProblem(pl.truth.parts);
      if (problem !== null) throw new StorylineError(`storyline ${pl.storyline.id}: truth.${problem}`);
    }
  }
}

/** The most placements (storylines times variants) a build makes. */
export const PLACEMENTS_MAX = 128;

export function placeStorylines(list: Storyline[], company: Company): { placed: Placed[]; left_out: { id: string; why: string }[]; source: RowSource; keep: KeepRow; hosts: Set<string>; quiet: DayTransform; held: Map<DropRule, Row[]>; org: DayTransform[]; tags: Map<Row, string> } {
  const p = company.params;
  const sorted = [...list].sort((a, b) => byString(a.id, b.id));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.id === sorted[i - 1]!.id) throw new StorylineError(`storyline ${sorted[i]!.id}: two storylines have this id`);
  }
  // the stack's storylines first, then the org folder's, each by id; the first variant of all, then the second of all: a placement draws its cast after the ones before it, so adding org or variants moves no earlier one
  const order = [...sorted.filter((s) => s.org !== true), ...sorted.filter((s) => s.org === true && s.insider !== true && s.evidence !== true), ...sorted.filter((s) => s.insider === true && s.evidence !== true), ...sorted.filter((s) => s.evidence === true)];
  const variants = p.variants ?? 1;
  if (order.length * variants > PLACEMENTS_MAX) {
    throw new StorylineError(`${order.length} storylines placed ${variants} times each make ${order.length * variants} placements, over the limit of ${PLACEMENTS_MAX}; take fewer variants or storylines`);
  }
  const drawn = new Drawn(company);
  const placed: Placed[] = [];
  const left_out: { id: string; why: string }[] = [];
  const plan = Array.from({ length: variants }, (_, i) => i + 1).flatMap((v) => order.map((s) => ({ s, v })));
  const hardened = p.hardened === true && layoutOf(p) === "stack";
  // an effects build: the row objects of each beat's events, by identity, tagged `<placement>/<beat>` (the lake reads the tag of the copy the source hands it)
  const beatOf = new Map<Row, string>();
  const tags = new Map<Row, string>();
  const pending: { s0: Storyline; s: Storyline; sid: string; startMs: number; cast: Record<string, Member[]>; at: number }[] = [];
  // a cti build: the one outside host its linked storylines share (the first variant's), drawn by the first of them
  let shared: Member | null = null;
  for (const { s: s0, v } of plan) {
    // a hardened build draws the storyline's fixed literals (tool names, paths, ports) from the pools its decoys use, from its own stream
    const s = hardened ? hardenedShape(hardenedValues(s0, p.seed, v === 1 ? s0.id : `${s0.id}.${v}`), p.seed, v === 1 ? s0.id : `${s0.id}.${v}`) : s0;
    // variant 1 is the placement of a build without variants, stream for stream; variant k draws from `story:<id>.<k>:*`
    const sid = v === 1 ? s.id : `${s.id}.${v}`, stem = v === 1 ? s.id : `${s.id}.v${v}`;
    const last = p.days - s.span_days;
    if (last < 0) { left_out.push({ id: stem, why: `it spans ${s.span_days} days and the period has ${p.days}` }); continue; }
    const hi = Math.min(Math.floor(s.start.latest * p.days), last);
    const lo = Math.min(Math.floor(s.start.earliest * p.days), hi);
    const day0 = stream(p.seed, `story:${sid}:start`).int(lo, hi);
    // a hardened build starts its storylines off the whole hour (the background's change windows and scans do not begin on one), and keeps a scheduled scan's finding to a weekday
    const day = hardened ? hardenedDay(s, p, day0, lo, hi) : day0;
    const startMs = dayStart(p, day) + s.start.hour * H + (hardened ? stream(p.seed, `stack:hardened:start:${sid}`).int(1, 14) * 60_000 : 0);
    const link = p.cti === true && v === 1 ? CTI_LINKS[s.id] : undefined;
    const got = drawCast(s, sid, company, drawn, startMs, link === undefined || shared === null ? {} : { [link]: shared });
    if (typeof got === "string") { left_out.push({ id: stem, why: got }); continue; }
    if (link !== undefined) shared ??= got.cast[link]![0]!;
    for (const k of got.keys) drawn.used.add(k);
    const { cast } = got;

    const r = stream(p.seed, `story:${sid}:events`);
    const stackHere = layoutOf(p) === "stack";
    const shape = stackHere ? stream(p.seed, `story:${sid}:shape`) : null;
    // an event that follows a logon is placed after it by a lag from the background's distribution (a stream of its own), clear of the storyline's artifacts on its host
    const lagRng = stream(p.seed, `stack:evidence:lag:${sid}`);
    const placedEvents = s.events.map((e) => (isKind(e) && e.lag !== undefined ? laggedEvent(s, e, lagRng) : e));
    const shift = shape === null ? NO_SHIFT : stackShift({ ...s, events: placedEvents }, startMs, cast, shape);
    const byTable = new Map<string, { row: Row; ms: number }[]>();
    placedEvents.forEach((e, i) => {
      for (const x of eventRows(s, i, e, startMs, cast, r, company, shift)) {
        if (e.beat !== undefined) beatOf.set(x.row, `${stem}/${e.beat}`);
        const list = byTable.get(x.table) ?? [];
        list.push({ row: x.row, ms: x.ms });
        byTable.set(x.table, list);
      }
    });
    if (shape !== null) closeAttacks(s, byTable, shape);
    // an exhibit has two copies at the one acquisition (the build computes hash, sizes and id once every placement is known; `S:` marks the exhibit until then)
    const exs = byTable.get("exhibits");
    if (s.evidence === true && exs !== undefined) {
      byTable.set("exhibits", exs.flatMap((x, k) => [1, 2].map((copy) => ({ row: { ...x.row, exhibit_id: `S:${stem}:${k}`, copy_no: copy }, ms: x.ms }))));
    }
    const rows = new Map<string, Row[]>();
    let first = Number.POSITIVE_INFINITY, lastMs = Number.NEGATIVE_INFINITY;
    const reached = new Map<string, { rows: number; first: number; last: number }>();
    for (const table of [...byTable.keys()].sort(byString)) {
      const xs = byTable.get(table)!.sort((a, b) => a.ms - b.ms);
      rows.set(table, xs.map((x) => x.row));
      const f = xs[0]!.ms, l = xs[xs.length - 1]!.ms;
      reached.set(table, { rows: xs.length, first: f, last: l });
      first = Math.min(first, f);
      lastMs = Math.max(lastMs, l);
    }
    // a stack storyline's archive rows reach the derived tables too
    if (layoutOf(p) === "stack") for (const [table, x] of derivedReach(rows.get("wazuh_events") ?? [], company)) reached.set(table, x);
    const events: GroundTruth["events"] = [...reached.keys()].sort(byString).map((table) => {
      const x = reached.get(table)!;
      return { table, rows: x.rows, first: iso(x.first), last: iso(x.last) };
    });
    const none = (text: string): string => render(text, s, cast, null, null);
    const firstDay = Math.floor(first / DAY) * DAY, lastDay = Math.floor(lastMs / DAY) * DAY;
    const task: PublicTask = {
      storyline: stem, case_type: s.case_type, title: none(s.task.title), question: none(s.task.question),
      starting: s.task.starting.map((x) => ({ type: x.type, value: none(x.value) })),
      window: { from: iso(firstDay - s.task.window.before_days * DAY), to: iso(lastDay + DAY + s.task.window.after_days * DAY) },
      want: s.task.want, seed_route: [...s.task.seed_route],
    };
    const entities = s.truth.entities.map((e) => ({ role: e.role, type: e.type, value: none(e.value) }));
    const truth: GroundTruth = {
      format: GROUND_TRUTH_FORMAT, storyline: stem, title: s.title, malicious: s.malicious, seed: p.seed, task,
      summary: none(s.truth.summary),
      entities,
      findings: s.truth.findings.map((f) => ({ claim: none(f.claim), likelihood: f.likelihood, confidence: f.confidence })),
      events,
      kind: "storyline",
      parts: renderParts(s, entities, none, startMs, first, lastMs),
      claims_weight: s.truth.claims_weight,
      ...(s.truth.statements === undefined ? {} : { statements: s.truth.statements.map((x) => ({ id: x.id, text: none(x.text), contradicts: x.contradicts })) }),
    };
    // a hardened build's decoys are made once every storyline's cast is drawn (a decoy never sits on a host or user any storyline holds)
    if (hardened) pending.push({ s0, s, sid, startMs, cast, at: placed.length });
    const beats: PlacedBeat[] | undefined = s.effects === undefined ? undefined : s.effects.beats.map((b) => ({
      name: b.name, role: b.role, revealed_by: b.revealed_by,
      stops: b.stops.map((x) => ({ action: x.action, target: { type: x.target.type, value: none(x.target.value) }, until: iso(startMs + x.until_ms) })),
    }));
    placed.push({ storyline: s, truth, rows, start: iso(startMs), cast, id: stem, variant: v, ...(beats === undefined ? {} : { beats }) });
  }

  // no decoy sits on a host or user any storyline holds (a user's workstation and a host's name included)
  const taken = new Set(drawn.used);
  if (hardened) for (const pl of placed) for (const m of Object.values(pl.cast).flat()) for (const v of [m.host, m.name]) if (v !== undefined) taken.add(`host:${v}`);
  if (hardened) for (const u of company.users) if (u.host !== null && taken.has(`host:${u.host}`)) taken.add(`user:${u.account}`);
  for (const x of pending) {
    const decoy = hardenedDecoys(x.s0, x.s, x.sid, x.startMs, x.cast, company, taken);
    if (decoy !== null) placed[x.at]!.decoy = decoy;
  }
  if (p.evidence === true) completeExhibits(placed, company);

  const source: RowSource = {
    name: "storylines",
    rows(table: TableSpec, day: number): Row[] {
      const dt = dtOf(dayStart(p, day));
      const time = timeOf(table);
      return placed.flatMap((pl) => [...(pl.rows.get(table.name) ?? []), ...(pl.decoy?.rows.get(table.name) ?? [])].filter((row) => !table.partitioned || (row[time] as string).slice(0, 10) === dt).map((row) => {
        const copy = { ...row };
        const tag = beatOf.get(row);
        if (tag !== undefined) tags.set(copy, tag);
        return copy;
      }));
    },
  };
  const lakeTables = tablesOf(layoutOf(p), p.org === true, p.insider === true, p.evidence === true, p.effects === true);
  const kept = new Map<DropRule, Map<string, Set<string>>>(DROP_RULES.map((r) => [r, new Map()]));
  for (const pl of placed) {
    for (const [table, xs] of pl.rows) {
      const spec = lakeTables.find((x) => x.name === table)!;
      for (const rule of DROP_RULES) {
        if (pl.storyline.mess.includes(rule)) continue;
        const byTable = kept.get(rule)!;
        const keys = byTable.get(table) ?? new Set<string>();
        for (const row of xs) keys.add(storedKey(spec, row));
        byTable.set(table, keys);
      }
    }
  }
  const keep: KeepRow = (rule, table, row) => kept.get(rule)?.get(table.name)?.has(storedKey(table, row)) ?? false;
  const own = new Set(company.hosts.map((h) => h.name));
  const hosts = new Set<string>();
  if (layoutOf(p) !== "stack") {
    for (const pl of placed) for (const members of Object.values(pl.cast)) for (const m of members) for (const v of Object.values(m)) if (own.has(v)) hosts.add(v);
  } else {
    // a stack storyline holds a host it picks, and a host its rows or its quiet name; a user's workstation its rows never name stays free for the mess
    for (const pl of placed) {
      for (const [name, members] of Object.entries(pl.cast)) if (pl.storyline.cast[name]!.pick === "host") for (const m of members) if (own.has(m.name!)) hosts.add(m.name!);
      for (const xs of pl.rows.values()) for (const row of xs) for (const v of stackLeaves(row)) if (own.has(v)) hosts.add(v);
      for (const q of pl.storyline.quiet) { const v = render(q.value, pl.storyline, pl.cast, null, null); if (own.has(v)) hosts.add(v); }
    }
  }
  const ownRows = new Map<string, Set<string>>();
  const silent: { table: string; value: string; from: string; to: string }[] = [];
  for (const pl of placed) {
    for (const [table, xs] of pl.rows) {
      const spec = lakeTables.find((x) => x.name === table)!;
      const keys = ownRows.get(table) ?? new Set<string>();
      for (const row of xs) keys.add(storedKey(spec, row));
      ownRows.set(table, keys);
    }
    const first = Math.floor(Date.parse(pl.start) / DAY) * DAY;
    for (const q of pl.storyline.quiet) {
      const value = render(q.value, pl.storyline, pl.cast, null, null);
      for (const table of q.tables) silent.push({ table, value, from: dtOf(first + q.days[0] * DAY), to: dtOf(first + q.days[1] * DAY) });
    }
  }
  const stackLayout = layoutOf(p) === "stack";
  const quiet: DayTransform = {
    name: "storylines:quiet",
    apply(table, day, rows) {
      const dt = dtOf(dayStart(p, day));
      const here = silent.filter((q) => q.table === table.name && q.from <= dt && dt <= q.to);
      if (here.length === 0) return rows;
      const own = ownRows.get(table.name);
      return rows.filter((row) => {
        if (!here.some((q) => (stackLayout ? stackMentions(row, q.value) : Object.values(row).some((v) => v === q.value)))) return true;
        return own?.has(storedKey(table, row)) ?? false;
      });
    },
  };
  // the queue's top-up counts only the background alerts the quiet leaves, and writes none it would take out (ruling K5)
  if (stackLayout) {
    const archive = lakeTables.find((t) => t.name === "wazuh_events")!;
    quietQueue(company, (row, day) => quiet.apply(archive, day, [row], company).length === 0);
  }
  // by drop rule, the archive rows of the storylines that rule must leave (makeMess's `held`: the stack gap is drawn clear of them)
  const held = new Map<DropRule, Row[]>(DROP_RULES.map((rule) => [rule, placed.filter((pl) => !pl.storyline.mess.includes(rule)).flatMap((pl) => pl.rows.get("wazuh_events") ?? [])]));
  // an org build: the plan is told of the cast (kept out of the background's HR draws) and of the leavers and contractors, and its ids are numbered over the background's and the storylines' rows together
  const orgTransforms: DayTransform[] = [];
  if (p.org === true) {
    const accounts = placed.flatMap((pl) => Object.values(pl.cast).flat().map((m) => m.account).filter((a): a is string => a !== undefined));
    const directives = placed.flatMap((pl) => (pl.storyline.directives ?? []).map((d) => ({
      account: render(d.account, pl.storyline, pl.cast, null, null), status: d.status,
      end: d.end_days === null ? null : dtOf(Math.floor(Date.parse(pl.start) / DAY) * DAY + d.end_days * DAY), entitlements: d.entitlements,
    })));
    tellOrg(company, accounts, directives);
    orgTransforms.push(orgNumbering(company, placed.flatMap((pl) => pl.rows.get("hr_events") ?? [])));
    if (p.insider === true) orgTransforms.push(insiderNumbering());
    if (p.evidence === true) orgTransforms.push(evidenceNumbering());
  }
  return { placed, left_out, source, keep, hosts, quiet, held, org: orgTransforms, tags };
}
