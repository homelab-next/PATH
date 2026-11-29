// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { internalAddress, makeCompany } from "../../../src/synth/company";
import { DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { stackWorld } from "../../../src/synth/stack/world";

const WINDOWS_SERVER = /^srv-(dc|file|print)\d{2}$/;

for (const [label, p] of [["TINY", TINY_PARAMS], ["DEFAULT", DEFAULT_PARAMS]] as [string, SynthParams][]) {
  test(`${label}: the infrastructure has its fixed names and numbers`, () => {
    const c = makeCompany(p);
    const w = stackWorld(c);
    const letters = c.sites.map((s) => String.fromCharCode(97 + s.index));
    expect(w.gateways.map((g) => g.name)).toEqual(letters.map((l) => `gw-${l}01`));
    c.sites.forEach((s, i) => {
      expect(w.gateways[i]!.ip).toBe(internalAddress(s, "corp", 1));
      expect(w.gateways[i]!.site).toBe(s.id);
      expect(w.sensors[i]!.name).toBe(`sensor-${letters[i]}01`);
      expect(w.sensors[i]!.ip).toBe(internalAddress(s, "corp", 3));
      expect(w.sensors[i]!.site).toBe(s.id);
    });
    const a = c.sites[0]!;
    expect(w.manager.name).toBe("sec-mgr01");
    expect(w.manager.id).toBe("000");
    expect(w.manager.ip).toBe(internalAddress(a, "corp", 2));
    expect([w.dmz.waf.name, w.dmz.web.name, w.dmz.honeypot.name]).toEqual(["dmz-waf01", "dmz-web01", "dmz-hp01"]);
    expect([w.dmz.waf.ip, w.dmz.web.ip, w.dmz.honeypot.ip]).toEqual([1, 2, 3].map((n) => internalAddress(a, "dmz", n)));
    // Company hosts start at number 11, so no infrastructure address is a company host's.
    const hostIps = new Set(c.hosts.map((h) => h.ip));
    for (const ip of [...w.gateways.map((g) => g.ip), w.manager.ip, ...w.sensors.map((s) => s.ip), w.dmz.waf.ip, w.dmz.web.ip, w.dmz.honeypot.ip]) expect(hostIps.has(ip)).toBe(false);
    expect(w.apps).toEqual(["www.corp.example", "portal.corp.example", "shop.corp.example"]);
  });

  test(`${label}: agents are every company host and the infrastructure but the gateways, ids in name order, padded`, () => {
    const c = makeCompany(p);
    const w = stackWorld(c);
    const infra = ["sec-mgr01", ...w.sensors.map((s) => s.name), "dmz-waf01", "dmz-web01", "dmz-hp01"];
    const names = [...w.hosts.map((h) => h.name), ...infra];
    expect(new Set(w.agents.map((x) => x.name))).toEqual(new Set(names));
    expect(w.agents.length).toBe(names.length);
    expect(w.agents.some((x) => x.name.startsWith("gw-"))).toBe(false);
    expect(w.agents[0]!.name).toBe("sec-mgr01");
    expect(w.agents[0]!.id).toBe("000");
    const rest = w.agents.slice(1);
    const sorted = [...rest.map((x) => x.name)].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    expect(rest.map((x) => x.name)).toEqual(sorted);
    const width = Math.max(3, String(rest.length).length);
    rest.forEach((x, i) => expect(x.id).toBe(String(i + 1).padStart(width, "0")));
    for (const h of c.hosts) {
      const ag = w.agents.find((x) => x.name === h.name)!;
      expect(ag.ip).toBe(h.ip);
      expect(ag.mac).toBe(h.mac);
      expect(ag.site).toBe(h.site);
    }
    expect(new Set(w.agents.map((x) => x.mac)).size).toBe(w.agents.length);
    expect(new Set(w.agents.map((x) => x.ip)).size).toBe(w.agents.length);
  });

  test(`${label}: Windows is every workstation and the dc, file and print servers; Linux the rest`, () => {
    const c = makeCompany(p);
    const w = stackWorld(c);
    for (const ag of w.agents) {
      const h = w.hosts.find((x) => x.name === ag.name);
      const windows = h !== undefined && (h.role === "workstation" || WINDOWS_SERVER.test(h.name));
      expect(ag.platform).toBe(windows ? "windows" : "linux");
    }
    expect(w.agents.some((x) => x.platform === "windows")).toBe(true);
    expect(w.agents.some((x) => x.platform === "linux")).toBe(true);
  });

  test(`${label}: the last site's sensor never connected; every other agent is active`, () => {
    const c = makeCompany(p);
    const w = stackWorld(c);
    const last = w.sensors[w.sensors.length - 1]!;
    for (const ag of w.agents) expect(ag.status).toBe(ag.name === last.name ? "never_connected" : "active");
    expect(last.status).toBe("never_connected");
  });

  test(`${label}: uids follow the company's users; edge addresses are free of the externals`, () => {
    const c = makeCompany(p);
    const w = stackWorld(c);
    c.users.forEach((u, i) => expect(w.uid.get(u.account)).toBe(1000 + i));
    expect(w.uid.size).toBe(c.users.length);
    const ext = new Set(c.externals.map((e) => e.address));
    const free = [250, 251, 252, 253, 254].map((n) => `203.0.113.${n}`).filter((a) => !ext.has(a));
    expect(w.edge).toEqual(free.slice(0, 2));
    for (const e of w.edge) expect(ext.has(e)).toBe(false);
  });

  test(`${label}: the stack has a Windows server: the company's, or (ruling C5) a stack-only file server at site-a's corp number 4`, () => {
    const c = makeCompany(p);
    const w = stackWorld(c);
    const own = c.hosts.filter((h) => h.role === "server" && WINDOWS_SERVER.test(h.name));
    expect(w.hosts.slice(0, c.hosts.length)).toEqual(c.hosts);
    if (own.length > 0) {
      expect(w.hosts).toEqual(c.hosts);
    } else {
      const extra = w.hosts.slice(c.hosts.length);
      expect(extra.map((h) => [h.name, h.ip, h.site, h.role, h.owner, h.wireless])).toEqual([["srv-file01", internalAddress(c.sites[0]!, "corp", 4), c.sites[0]!.id, "server", "s.deploy", false]]);
      const ag = w.agents.find((x) => x.name === "srv-file01")!;
      expect([ag.platform, ag.group, ag.status, ag.mac]).toEqual(["windows", "windows-servers", "active", extra[0]!.mac]);
    }
    expect(w.agents.some((x) => x.platform === "windows" && x.role === "server")).toBe(true);
    expect(w.agents.some((x) => x.name === "srv-file01" && x.platform === "windows")).toBe(true);
  });

  test(`${label}: stackWorld is pure: the company is unchanged and two worlds are equal`, () => {
    const c = makeCompany(p);
    const before = structuredClone(c);
    const w1 = stackWorld(c);
    expect(c).toEqual(before);
    expect(makeCompany(p)).toEqual(before);
    expect(stackWorld(c)).toEqual(w1);
  });
}
