// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { internalAddress, makeCompany, type Company } from "../../src/synth/company";
import { checkParams, DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../src/synth/params";

// The patterns the synthetic catalogue's types are to use (Task 7 writes them): account, host and MAC.
const ACCOUNT = /^[a-z]\.[a-z]{2,20}$/;
const HOST = /^(?:ws-\d{4}|srv-[a-z]{2,6}\d{2})$/;
const MAC = /^02(?::[0-9a-f]{2}){5}$/;
const DOC = ["192.0.2.", "198.51.100.", "203.0.113."];
const VENDORS = ["Example Devices", "Sample Networks", "Demo Displays", "Placeholder Systems", "Testline Printers"];

const params = (over: Partial<SynthParams>): SynthParams => { const p = checkParams({ ...TINY_PARAMS, ...over }); if (typeof p === "string") throw new Error(p); return p; };
const exampleDomain = (d: string) => /^(?:[a-z0-9-]+\.)+example$/.test(d) || /^(?:[a-z0-9-]+\.)+example\.(?:com|net|org)$/.test(d);

function allAddresses(c: Company): string[] { return c.hosts.map((h) => h.ip); }

test("makeCompany is the same for the same parameters, and every name in it is invented", () => {
  const a = makeCompany(DEFAULT_PARAMS), b = makeCompany({ ...DEFAULT_PARAMS });
  expect(a).toEqual(b);
  expect(makeCompany({ ...DEFAULT_PARAMS, seed: 16 })).not.toEqual(a);
  expect(a.domain).toBe("corp.example");
  expect(exampleDomain(a.domain)).toBe(true);
  expect(a.externals.length).toBe(120);
  for (const e of a.externals) {
    expect(exampleDomain(e.domain)).toBe(true);
    expect(DOC.some((r) => e.address.startsWith(r))).toBe(true);
    expect(Number(e.address.split(".")[3])).toBeGreaterThanOrEqual(1);
    expect(Number(e.address.split(".")[3])).toBeLessThanOrEqual(254);
  }
  for (const r of DOC) expect(a.externals.filter((e) => e.address.startsWith(r)).length).toBe(40);
  expect(new Set(a.externals.map((e) => e.address)).size).toBe(120);
  expect(new Set(a.externals.map((e) => e.domain)).size).toBe(120);
  for (const ip of allAddresses(a)) {
    expect(ip.startsWith("10" + ".")).toBe(true);
    const parts = ip.split(".").map(Number);
    expect(parts.length).toBe(4);
    for (const x of parts) expect(Number.isInteger(x) && x >= 0 && x <= 255).toBe(true);
  }
  for (const u of a.users) expect(u.mailbox).toBe(`${u.account}@corp.example`);
  expect(a.vendors).toEqual(VENDORS);
  for (const h of a.hosts) expect(VENDORS).toContain(h.vendor);
  expect(a.sites.map((s) => s.id)).toEqual(["site-a", "site-b", "site-c"]);
  expect(a.sites[1]!.access_points).toEqual(["ap-b-01", "ap-b-02", "ap-b-03"]);
});

test("internalAddress is built from the site, the network and the number", () => {
  const c = makeCompany(TINY_PARAMS);
  const s = c.sites[1]!;
  expect(internalAddress(s, "corp", 7)).toBe([10, 2, s.corp_net, 7].join("."));
  expect(internalAddress(s, "guest", 9)).toBe([10, 2, s.guest_net, 9].join("."));
  expect(internalAddress(s, "corp", 7)).not.toBe(internalAddress(c.sites[0]!, "corp", 7));
});

test("accounts, host names and MACs are unique and match the catalogue's type patterns", () => {
  const c = makeCompany(DEFAULT_PARAMS);
  expect(c.users.length).toBe(DEFAULT_PARAMS.users + 4);
  expect(c.hosts.length).toBe(DEFAULT_PARAMS.hosts);
  for (const u of c.users) expect(u.account).toMatch(ACCOUNT);
  for (const h of c.hosts) { expect(h.name).toMatch(HOST); expect(h.mac).toMatch(MAC); }
  expect(new Set(c.users.map((u) => u.account)).size).toBe(c.users.length);
  expect(new Set(c.hosts.map((h) => h.name)).size).toBe(c.hosts.length);
  expect(new Set(c.hosts.map((h) => h.mac)).size).toBe(c.hosts.length);
  expect(new Set(c.hosts.map((h) => h.ip)).size).toBe(c.hosts.length);
  expect(c.users.filter((u) => u.role === "service").map((u) => u.account)).toEqual(["s.backup", "s.deploy", "s.scanner", "s.mailer"]);
  const people = c.users.filter((u) => u.role !== "service");
  expect(c.users.filter((u) => u.role === "admin").length).toBe(Math.ceil(people.length / 20));
  const servers = c.hosts.filter((h) => h.role === "server");
  expect(servers.length).toBe(DEFAULT_PARAMS.hosts / 10);
  expect(servers.map((h) => h.name)).toContain("srv-db01");
  expect(servers.map((h) => h.name)).toContain("srv-file01");
  expect(servers.slice(0, 3).map((h) => h.name)).toEqual(["srv-db01", "srv-bak01", "srv-app01"]);
  const ws = c.hosts.filter((h) => h.role === "workstation");
  ws.forEach((h, i) => expect(h.owner).toBe(people[i % people.length]!.account));
  for (const u of people) expect(u.host).toBe(ws.find((h) => h.owner === u.account)?.name ?? null);
  const accounts = new Set(c.users.map((u) => u.account));
  for (const h of c.hosts) expect(accounts.has(h.owner)).toBe(true);
  const siteIds = new Set(c.sites.map((s) => s.id));
  for (const u of c.users) { expect(siteIds.has(u.site)).toBe(true); for (const g of u.groups) expect(c.groups).toContain(g); }
  for (const h of c.hosts) expect(siteIds.has(h.site)).toBe(true);
  for (const s of c.sites) { expect(s.access_points.length).toBe(3); for (const ap of s.access_points) expect(ap).toMatch(/^ap-[a-h]-\d{2}$/); }
});

test("the company always has at least three servers, the first three srv-db01, srv-bak01 and srv-app01, so every storyline has its server", () => {
  const tiny = makeCompany(params({ users: 12, hosts: 16, sites: 2 }));
  const servers = tiny.hosts.filter((h) => h.role === "server");
  expect(servers.map((h) => h.name)).toEqual(["srv-db01", "srv-bak01", "srv-app01"]);
  expect(servers.find((h) => h.name === "srv-bak01")!.owner).toBe("s.backup");
  expect(tiny.hosts.filter((h) => h.role === "workstation").length).toBe(13);
});

test("the edges build: 8 users and 8 hosts on 2 sites; 2000 users and 3000 hosts on 8 sites", () => {
  const small = makeCompany(params({ users: 8, hosts: 8, sites: 2 }));
  expect(small.users.length).toBe(12);
  expect(small.hosts.length).toBe(8);
  expect(small.hosts.filter((h) => h.role === "server").map((h) => h.name)).toEqual(["srv-db01", "srv-bak01", "srv-app01"]);
  expect(small.sites.length).toBe(2);
  const big = makeCompany(params({ users: 2000, hosts: 3000, sites: 8 }));
  expect(big.users.length).toBe(2004);
  expect(new Set(big.users.map((u) => u.account)).size).toBe(2004);
  expect(new Set(big.hosts.map((h) => h.name)).size).toBe(3000);
  expect(new Set(big.hosts.map((h) => h.ip)).size).toBe(3000);
  expect(new Set(big.hosts.map((h) => h.mac)).size).toBe(3000);
  for (const u of big.users) expect(u.account).toMatch(ACCOUNT);
  for (const h of big.hosts) expect(h.name).toMatch(HOST);
  expect(big.sites.map((s) => s.id)).toEqual(["site-a", "site-b", "site-c", "site-d", "site-e", "site-f", "site-g", "site-h"]);
  for (const ip of allAddresses(big)) expect(ip.split(".").map(Number).every((x) => x >= 0 && x <= 255)).toBe(true);
  // the dense end: 3000 hosts on 2 sites still get addresses of their own
  const dense = makeCompany(params({ users: 2000, hosts: 3000, sites: 2 }));
  expect(new Set(dense.hosts.map((h) => h.ip)).size).toBe(3000);
  for (const ip of allAddresses(dense)) expect(ip.split(".").map(Number).every((x) => x >= 0 && x <= 255)).toBe(true);
});
