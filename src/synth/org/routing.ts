// SPDX-License-Identifier: Apache-2.0
// The org truth's three files, as a pure function of what a build made (slice 22): `routing` (each queue item's unit, team, route and the handoff edges it should
// make), `populations` (the planted control failures a week and the access sets as the lake's rows give them), `variants` (each placement under its neutral key).
// Nothing here reads the lake: the queue's index and truths, the placements and the org plan are its inputs. Only the build writes the files; only a person's command reads them.
import { createHash } from "node:crypto";
import type { Company } from "../company";
import { dayStart, dtOf } from "../params";
import type { Placed } from "../storyline";
import { ROUTE_ALLOWED, type GroundTruth, type Route } from "../truth";
import type { QueueIndexItem } from "../stack/triage";
import { orgOf, ROLE_MATRIX } from "./model";
import { planOf } from "./noise";
import type { AccessItem, ControlItem, RoutingEdge, RoutingItem, VariantItem } from "./truth";
import { ORG_TRUTH_LIMITS } from "./truth";

const DAY = 86_400_000;

/**
 * The handoff edges a case of this disposition and route should make, as ledger structure: a request to the unit's owner for what is real, a request to the
 * team that tunes detections for a false alarm worth tuning, a spawned case for an incident or an inquiry, a child case for each further affected entity.
 * One function, pinned by a test; CASE maps these kinds onto its own handoff kinds in one table.
 */
export function expectedEdges(disposition: string, route: string, affected: number): RoutingEdge[] {
  if (!Number.isSafeInteger(affected) || affected < 1) throw new Error("affected must be a whole number of 1 or more");
  const allowed = (ROUTE_ALLOWED as Record<string, readonly string[] | undefined>)[disposition];
  if (allowed === undefined || !allowed.includes(route)) throw new Error(`route ${route} is not allowed for disposition ${disposition}`);
  const more: RoutingEdge[] = affected > 1 ? [{ kind: "child", to: "affected-entity", count: affected - 1 }] : [];
  switch (route as Route) {
    case "close": return [];
    case "detection-engineering": return [{ kind: "request", to: "detection-engineering" }];
    case "investigation": return [{ kind: "request", to: "unit-owner" }, ...more];
    case "incident-response": return [{ kind: "request", to: "unit-owner" }, { kind: "spawn", to: "incident" }, ...more];
    case "insider-inquiry": return [{ kind: "request", to: "unit-owner" }, { kind: "spawn", to: "insider-inquiry" }, ...more];
    case "merge": return [{ kind: "child", to: "canonical-case" }];
    case "hold": return [{ kind: "request", to: "requester" }];
  }
}

/** One record per queue item, in the queue's order. An item whose entity is no host of the unit register (an address outside) has no unit and no team. */
export function routingItems(company: Company, index: readonly QueueIndexItem[], truths: readonly GroundTruth[], placed: readonly Placed[]): RoutingItem[] {
  const unitOf = new Map(orgOf(company).assets.filter((a) => a.app === null).map((a) => [a.host, a]));
  const truthOf = new Map(truths.map((t) => [t.storyline, t]));
  const story = new Map(placed.map((pl) => [pl.id, pl]));
  return index.map((it): RoutingItem => {
    const route = (truthOf.get(it.item)!.parts!.find((p) => p.id === "route") as { truth: string }).truth;
    const own = it.storyline === null ? undefined : story.get(it.storyline);
    const affected = Math.max(1, own === undefined ? 0 : own.truth.entities.filter((e) => e.role === "affected").length);
    const asset = it.entity.type === "host" ? unitOf.get(it.entity.value) : undefined;
    return { item: it.item, ...(asset === undefined ? {} : { unit: asset.unit, owner_team: asset.owner_team }), route, edges: expectedEdges(it.disposition, route, affected) };
  });
}

const weeksOf = (days: number): number => Math.ceil(days / 7);

/** The planted control failures of each week (a storyline that names a `control` in its params, its cast list `deviating` the entities), and the access sets of each week from the final rows. */
export function populationItems(company: Company, placed: readonly Placed[]): (ControlItem | AccessItem)[] {
  const p = company.params;
  const org = orgOf(company);
  const plan = planOf(company);
  const members = new Map(org.members.map((m) => [m.account, m]));
  const out: (ControlItem | AccessItem)[] = [];
  const weeks = weeksOf(p.days);
  const unitSize = new Map<string, number>();
  for (const m of org.members) unitSize.set(m.unit, (unitSize.get(m.unit) ?? 0) + 1);

  for (const pl of placed) {
    const control = pl.storyline.params.control;
    if (typeof control !== "string") continue;
    const accounts = (pl.cast.deviating ?? []).map((m) => m.account!).filter((a) => a !== undefined).sort();
    if (accounts.length === 0) continue;
    const first = Math.floor((Date.parse(pl.start) - dayStart(p, 0)) / DAY / 7) + 1;
    for (let w = Math.max(1, first); w <= weeks; w++) {
      out.push({ week: w, control, population: unitSize.get(members.get(accounts[0]!)!.unit) ?? 0, deviating: accounts.map((a) => `${control}|${a}`), waivable: Number(pl.storyline.params.waivable ?? 0) === 1 });
    }
  }

  const grants = [...plan.entitlements, ...placed.flatMap((pl) => pl.rows.get("org_entitlements") ?? [])];
  const covers = new Set<string>();
  for (const t of [...plan.covers.map((c) => c.row), ...placed.flatMap((pl) => pl.rows.get("helpdesk_tickets") ?? [])]) {
    const m = /^granted (.+)$/.exec(String(t.resolution ?? ""));
    if (m !== null) covers.add(`${String(t.requester)}|${m[1]}`);
  }
  const people = new Map(plan.people.map((r) => [String(r.account), r]));
  for (let w = 1; w <= weeks; w++) {
    const cut = Math.min(dayStart(p, 7 * w), dayStart(p, p.days));
    const grace = dtOf(cut - 2 * DAY);
    const held = grants.filter((g) => Date.parse(String(g.granted_at)) <= cut);
    const key = (g: (typeof grants)[number]): string => `${String(g.account)}|${String(g.entitlement)}`;
    const keys = (rows: typeof grants): string[] => [...new Set(rows.map(key))].sort();
    const leavers = held.filter((g) => { const r = people.get(String(g.account)); return r !== undefined && r.status === "left" && r.end_date !== null && String(r.end_date) < grace; });
    const excess = held.filter((g) => { const m = members.get(String(g.account)); return m !== undefined && !ROLE_MATRIX[m.role]!.includes(String(g.entitlement)) && !covers.has(key(g)); });
    const orphan = held.filter((g) => !people.has(String(g.account)));
    const dormant = held.filter((g) => Date.parse(String(g.last_used_at)) < cut - 90 * DAY);
    for (const [set, rows] of [["leaver-not-removed", leavers], ["excess", excess], ["orphan", orphan], ["dormant", dormant]] as const) out.push({ week: w, set, keys: keys(rows) });
  }
  const tooMany = out.find((x) => ("deviating" in x ? x.deviating.length : x.keys.length) > ORG_TRUTH_LIMITS.keys);
  if (tooMany !== undefined) {
    const n = "deviating" in tooMany ? tooMany.deviating.length : tooMany.keys.length;
    throw new Error(`a planted set of the org truth holds ${n} keys, over the limit of ${ORG_TRUTH_LIMITS.keys}; take fewer users or days`);
  }
  return out;
}

/** Each placement under a neutral key v-001 on, in the order of the SHA-256 of `<seed>:<id>:<k>`; empty for a build without `variants`. */
export function variantItems(company: Company, placed: readonly Placed[]): VariantItem[] {
  if (company.params.variants === undefined) return [];
  const hash = (pl: Placed): string => createHash("sha256").update(`${company.params.seed}:${pl.storyline.id}:${pl.variant}`).digest("hex");
  return [...placed].sort((a, b) => (hash(a) < hash(b) ? -1 : hash(a) > hash(b) ? 1 : 0)).map((pl, i) => {
    const t = pl.truth.task;
    return { key: `v-${String(i + 1).padStart(3, "0")}`, storyline: pl.id, malicious: pl.storyline.malicious, anchor: { type: t.starting[0]!.type, value: t.starting[0]!.value }, window: { from: String(t.window.from), to: String(t.window.to) } };
  });
}
