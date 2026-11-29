// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import type { ExplorePlan } from "../../src/plan/explore";
import { makeApi } from "../../src/web/api";
import { EXPLORE_CAPS } from "../../src/plan/explore";
import { MAX_EXPLORE_STARTS, Store, exploreStarts, startsLeftOut, withStartsChanged } from "../../src/web/store";

test("the store starts with no start type, nothing taken, sorted by hops and no explorer answer", () => {
  const s = new Store().state;
  expect(s.startTypes).toEqual([]);
  expect(s.taken).toEqual([]);
  expect(s.sort).toBe("hops");
  expect(s.explore).toBeNull();
  expect(s.exploreError).toBeNull();
  expect(s.chosen).toBeNull();
});

test("exploreStarts: typed values first, then the types with no value, each type-only start once", () => {
  const st = new Store();
  st.update({
    starts: [{ value: "192.0.2.10", type: "address" }, { value: "junk", type: null }, { value: "a.person@example.net", type: "email" }],
    startTypes: ["host", "address", "host", "account"],
  });
  expect(exploreStarts(st.state)).toEqual([
    { type: "address", value: "192.0.2.10" },
    { type: "email", value: "a.person@example.net" },
    { type: "host", value: null },
    { type: "account", value: null },
  ]);
  expect(exploreStarts(new Store().state)).toEqual([]);
});

test("withStartsChanged clears taken and the chosen route when starts, start types or goals change", () => {
  const st = new Store();
  st.update({ starts: [{ value: "192.0.2.10", type: "address" }], startTypes: ["email"], goals: [{ kind: "type", type: "account" }], taken: ["address_to_host"], chosen: "a>b" });
  const cleared = { taken: [], chosen: null };
  expect(withStartsChanged(st.state, { startTypes: ["email", "host"] })).toEqual({ startTypes: ["email", "host"], ...cleared });
  expect(withStartsChanged(st.state, { starts: [] })).toEqual({ starts: [], ...cleared });
  expect(withStartsChanged(st.state, { goals: [] })).toEqual({ goals: [], ...cleared });
  // the same content is no change; the sort and other fields keep what was taken
  expect(withStartsChanged(st.state, { startTypes: ["email"] })).toEqual({ startTypes: ["email"] });
  expect(withStartsChanged(st.state, { sort: "cost" })).toEqual({ sort: "cost" });
  expect(withStartsChanged(st.state, { selected: "host" })).toEqual({ selected: "host" });
  // pure: the state is not touched
  expect(st.state.taken).toEqual(["address_to_host"]);
});

test("api.explore posts the input to /v1/explore and answers the plan", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const answer = { ok: true, sort: "hops", routes: [], goals: [] } as unknown as ExplorePlan;
  const api = makeApi(async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify(answer), { status: 200 }); });
  const input = { starts: [{ type: "address", value: null }], goals: [{ kind: "type", type: "account" } as const], window: { from: null, to: null }, taken: [], sort: "cost" as const };
  expect(await api.explore(input)).toEqual(answer);
  expect(seen[0]!.url).toBe("/v1/explore");
  expect(seen[0]!.init.method).toBe("POST");
  expect(JSON.parse(String(seen[0]!.init.body))).toEqual(input);
  const bad = makeApi(async () => new Response(JSON.stringify({ ok: false, reasons: ["at most 50 starts"] }), { status: 400 }));
  await expect(bad.explore(input)).rejects.toThrow("at most 50 starts");
});

test("exploreStarts sends at most 50 starts, the typed values first; startsLeftOut counts the rest", () => {
  expect(MAX_EXPLORE_STARTS).toBe(EXPLORE_CAPS.starts);
  const st = new Store();
  const values = Array.from({ length: 48 }, (_, i) => ({ value: `192.0.2.${i + 1}`, type: "address" }));
  st.update({ starts: values, startTypes: ["email"] });
  expect(exploreStarts(st.state).length).toBe(49);
  expect(startsLeftOut(st.state)).toBe(0);
  st.update({ startTypes: ["email", "host", "account", "name"] });
  const sent = exploreStarts(st.state);
  expect(sent.length).toBe(50);
  expect(sent.slice(48)).toEqual([{ type: "email", value: null }, { type: "host", value: null }]);
  expect(startsLeftOut(st.state)).toBe(2);
  st.update({ starts: Array.from({ length: 60 }, (_, i) => ({ value: `198.51.100.${i + 1}`, type: "address" })), startTypes: [] });
  expect(exploreStarts(st.state).length).toBe(50);
  expect(startsLeftOut(st.state)).toBe(10);
});
