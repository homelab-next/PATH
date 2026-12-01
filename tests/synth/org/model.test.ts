// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 1: the org model, a pure function of the company.
import { expect, test } from "bun:test";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { stackWorld } from "../../../src/synth/stack/world";
import { ENTITLEMENTS, MANAGER_CHAIN_MAX, ORG_APPS, orgOf, OT_UNIT, ROLE_MATRIX, TEAMS_PER_UNIT, UNITS } from "../../../src/synth/org/model";

const SIZES: SynthParams[] = [
  { ...TINY_PARAMS, layout: "stack", org: true },
  { ...TINY_PARAMS, users: 8, hosts: 8, layout: "stack", org: true },
  { ...TINY_PARAMS, users: 200, hosts: 60, layout: "stack", org: true },
];

test("three units, two teams each, a head who is a person", () => {
  expect([...UNITS]).toEqual(["unit-a", "unit-b", "unit-c"]);
  expect(TEAMS_PER_UNIT).toBe(2);
  for (const p of SIZES) {
    const c = makeCompany(p);
    const o = orgOf(c);
    expect(o.units.map((u) => u.id)).toEqual([...UNITS]);
    for (const u of o.units) {
      expect(u.teams.length).toBe(2);
      expect(new Set(u.teams.map((t) => t.id)).size).toBe(2);
      for (const t of u.teams) expect(t.id).toMatch(new RegExp(`^team-${u.id}-[12]$`));
      const head = c.users.find((x) => x.account === u.head)!;
      expect(head).toBeDefined();
      expect(head.role).not.toBe("service");
      expect(o.members.find((m) => m.account === u.head)!.unit).toBe(u.id);
    }
  }
});

test("every user is one member of one unit; service accounts are not people", () => {
  for (const p of SIZES) {
    const c = makeCompany(p);
    const o = orgOf(c);
    const people = c.users.filter((u) => u.role !== "service").map((u) => u.account).sort();
    expect(o.members.map((m) => m.account).sort()).toEqual(people);
    for (const m of o.members) {
      expect([...UNITS]).toContain(m.unit as never);
      expect(o.units.find((u) => u.id === m.unit)!.teams.map((t) => t.id)).toContain(m.team);
    }
  }
});

test("manager chains are acyclic, stay in the unit, end at the head and are at most 4 deep", () => {
  expect(MANAGER_CHAIN_MAX).toBe(4);
  for (const p of SIZES) {
    const o = orgOf(makeCompany(p));
    const by = new Map(o.members.map((m) => [m.account, m]));
    expect(o.members.length).toBeGreaterThan(0);
    for (const m of o.members) {
      const seen = new Set<string>([m.account]);
      let at = m, hops = 0;
      while (at.manager !== null) {
        const next = by.get(at.manager)!;
        expect(next).toBeDefined();
        expect(next.unit).toBe(m.unit);
        expect(seen.has(next.account)).toBe(false);
        seen.add(next.account);
        at = next;
        hops++;
      }
      expect(hops).toBeLessThanOrEqual(MANAGER_CHAIN_MAX);
      expect(at.account).toBe(o.units.find((u) => u.id === m.unit)!.head);
    }
  }
});

test("every host and application is in exactly one unit; unit-c's OT hosts are asset rows and nothing else", () => {
  for (const p of SIZES) {
    const c = makeCompany(p);
    const o = orgOf(c);
    const hostRows = o.assets.filter((a) => a.app === null);
    const names = hostRows.map((a) => a.host);
    expect(new Set(names).size).toBe(names.length);
    const world = stackWorld(c);
    const real = world.hosts.map((h) => h.name);
    for (const n of real) expect(names).toContain(n);
    for (const n of names) if (!real.includes(n)) expect(n).toMatch(/^ot-\d{2}$/);
    const apps = o.assets.filter((a) => a.app !== null);
    expect(apps.map((a) => a.app).sort()).toEqual([...ORG_APPS].sort());
    for (const a of apps) expect(names).toContain(a.host);
    for (const a of o.assets) {
      expect([...UNITS]).toContain(a.unit as never);
      expect(a.owner_team).toMatch(new RegExp(`^team-${a.unit}-[12]$`));
      expect(o.members.find((m) => m.account === a.owner_account)!.unit).toBe(a.unit);
    }
    // a host's rows and the apps it serves are in one unit
    for (const a of apps) expect(hostRows.find((h) => h.host === a.host)!.unit).toBe(a.unit);
    const ot = o.assets.filter((a) => a.kind === "ot");
    expect(ot.length).toBeGreaterThan(0);
    for (const a of ot) expect(a.unit).toBe(OT_UNIT);
    const invented = ot.filter((a) => /^ot-\d{2}$/.test(a.host));
    expect(invented.length).toBeGreaterThan(0);
    const everywhere = new Set([...c.hosts.map((h) => h.name), ...world.agents.map((a) => a.name)]);
    for (const a of invented) expect(everywhere.has(a.host)).toBe(false);
    for (const a of o.assets.filter((x) => x.unit !== OT_UNIT)) expect(a.kind).not.toBe("ot");
  }
});

test("a workstation is in its owner's unit", () => {
  const c = makeCompany(SIZES[2]!);
  const o = orgOf(c);
  for (const h of c.hosts.filter((x) => x.role === "workstation")) {
    const m = o.members.find((x) => x.account === h.owner)!;
    expect(o.assets.find((a) => a.host === h.name && a.app === null)!.unit).toBe(m.unit);
  }
});

test("the model is deterministic, never changes the company, and moves with the seed", () => {
  const p = SIZES[2]!;
  const c = makeCompany(p);
  const before = JSON.stringify(c);
  const a = JSON.stringify(orgOf(c));
  expect(JSON.stringify(c)).toBe(before);
  expect(JSON.stringify(orgOf(makeCompany(p)))).toBe(a);
  expect(JSON.stringify(orgOf(makeCompany({ ...p, seed: 16 })))).not.toBe(a);
});

test("the role matrix is total: every member's role has entitlements, all from the list", () => {
  expect(ENTITLEMENTS.length).toBeGreaterThanOrEqual(10);
  expect(new Set(ENTITLEMENTS).size).toBe(ENTITLEMENTS.length);
  const c = makeCompany(SIZES[2]!);
  for (const m of orgOf(c).members) {
    const e = ROLE_MATRIX[m.role];
    expect(e).toBeDefined();
    expect(e!.length).toBeGreaterThan(0);
    for (const x of e!) expect(ENTITLEMENTS).toContain(x);
  }
  for (const [role, e] of Object.entries(ROLE_MATRIX)) { expect(role.length).toBeGreaterThan(0); expect(e.length).toBeGreaterThan(0); }
});
