// SPDX-License-Identifier: Apache-2.0
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyLog } from "../../src/run/verify";
import { startStandin } from "../helpers/http-standin";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const W = { from: "2026-11-16T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" };
const look = { pivot: "address_to_asset", value: "192.0.2.10", window: W };
const ok = { ...look, why: "is it ours" };
const RUNNER = "r".repeat(40);
const PLANNER = "p".repeat(40);
const as = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

/** Entry types in the log as the file holds them now (read from its bytes, so the writer's lock does not matter). */
function entries(s: Served): { type: string; payload: Record<string, unknown> }[] {
  const db = Database.deserialize(readFileSync(join(s.dataDir, "run-log.sqlite")), { readonly: true });
  try {
    return (db.query("SELECT type, payload FROM entries ORDER BY seq").all() as { type: string; payload: string }[]).map((r) => ({ type: r.type, payload: JSON.parse(r.payload) }));
  } finally {
    db.close();
  }
}
const setLocation = (root: string, location: string): void => {
  const file = join(root, "sources", "reputation.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace(/location: http:\/\/127\.0\.0\.1:\d+/, `location: ${location}`));
};

let s: Served;
beforeAll(() => { s = served({ run: true }); });
afterAll(async () => { await s.stop(); });

test("run answers with rows, the reading and observed, and the log verifies", async () => {
  const r = await s.post("/v1/run", ok);
  expect(r).toMatchObject({ ok: true, status: "done", outcome: "answered", columns: ["asset"], reading: expect.any(String), observed: expect.any(Object) });
  expect(r.rows).toBeGreaterThan(0);
  expect(await s.get("/v1/health")).toMatchObject({ run_enabled: true });
  const issued = entries(s).filter((e) => e.type === "query.issued");
  expect(issued.at(-1)!.payload).toMatchObject({ pivot: "address_to_asset", why: "is it ours", caller: "loopback", purpose: "result" });
  expect(entries(s)[0]).toMatchObject({ type: "log.opened", payload: { version: "0.14.0", manifests: expect.objectContaining({ "source:assets": expect.any(String) }) } });
  expect(verifyLog(join(s.dataDir, "run-log.sqlite"), { results: join(s.dataDir, "results") }).ok).toBe(true);
});
test("a run request that carries query text is refused as a bad shape", async () => {
  const before = entries(s).length;
  const res = await s.request("/v1/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...ok, text: "select 1" }) });
  expect(res.status).toBe(400);
  expect(((await res.json()) as { reasons: string[] }).reasons[0]).toContain("text");
  expect(entries(s)).toHaveLength(before);
});
test("a refused run is 200 with ok false and writes nothing", async () => {
  const before = entries(s).length;
  expect(await s.post("/v1/run", { ...ok, value: "not an address" })).toMatchObject({ ok: false, status: "refused", reasons: [expect.any(String)] });
  expect(await s.post("/v1/run", { ...ok, pivot: "address_to_verdict" })).toMatchObject({ ok: false, status: "needs_budget" });
  expect(entries(s)).toHaveLength(before);
});
test("a plan-only token gets 403 from run and nothing is logged", async () => {
  const t = served({ run: true, tokens: [{ name: "planner", value: PLANNER, run: false }, { name: "runner", value: RUNNER, run: true }] });
  try {
    const res = await t.request("/v1/run", { method: "POST", headers: { "content-type": "application/json", ...as(PLANNER) }, body: JSON.stringify(ok) });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, reasons: ["this token may plan but not run"] });
    expect((await t.request("/v1/log", { headers: as(PLANNER) })).status).toBe(403);
    expect(await t.post("/v1/render", look, as(PLANNER))).toMatchObject({ ok: true });
    expect(await t.get("/v1/log", as(RUNNER))).toMatchObject({ ok: true, entries: 1 });
    expect(await t.post("/v1/run", ok, as(RUNNER))).toMatchObject({ ok: true });
    expect(entries(t).find((e) => e.type === "query.issued")!.payload).toMatchObject({ caller: "runner" });
  } finally {
    await t.stop();
  }
});
test("follow walks to an inventory goal and every lookup it sent is in the log", async () => {
  const before = entries(s).filter((e) => e.type === "query.issued").length;
  const r = await s.post("/v1/follow", { starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "inventory", inventory: "assets" }], window: W, why: "triage" });
  expect(r).toMatchObject({ ok: true, goals: [{ key: "inventory:assets", outcome: "answered" }] });
  expect(r.trail.length).toBeGreaterThan(0);
  for (const t of r.trail) expect(t.run.query).toMatch(/^Q-\d+$/);
  const issued = entries(s).filter((e) => e.type === "query.issued").slice(before);
  expect(issued).toHaveLength(r.trail.length);
  expect(issued.map((e) => e.payload.why)).toEqual(r.trail.map((t: { hop: { title: string } }) => `triage — ${t.hop.title}`));
});
test("log gives the head, and it is the head verify reports", async () => {
  const r = await s.get("/v1/log");
  const v = verifyLog(join(s.dataDir, "run-log.sqlite"));
  expect(r).toEqual({ ok: true, head: v.head, entries: v.entries });
});
test("a third run while two are in flight is 429", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const slow = startStandin({ "GET /v1/reputation/192.0.2.10": async () => { await gate; return Response.json({ results: [] }); } });
  const t = served({ run: true, budgets: { lookups: 10 }, edit: (root) => setLocation(root, slow.url) });
  try {
    const verdict = { ...ok, pivot: "address_to_verdict" };
    const first = t.post("/v1/run", verdict);
    const second = t.post("/v1/run", verdict);
    for (let i = 0; i < 200 && slow.requests.length < 2; i++) await Bun.sleep(10);
    expect(slow.requests).toHaveLength(2);
    const third = await t.request("/v1/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(verdict) });
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ ok: false, reasons: ["the service is running 2 lookups; try again"] });
    release();
    expect(await first).toMatchObject({ ok: true, outcome: "empty" });
    expect(await second).toMatchObject({ ok: true });
    expect(await t.post("/v1/run", verdict)).toMatchObject({ ok: true });
  } finally {
    release();
    await t.stop();
    slow.stop();
  }
});
test("a source may not point at the service itself", async () => {
  // the reputation source is moved onto the port the service will then take
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  const t = served({ run: true, budgets: { lookups: 10 }, port, edit: (root) => setLocation(root, `http://127.0.0.1:${port}`) });
  try {
    const r = await t.post("/v1/render", { ...look, pivot: "address_to_verdict" });
    expect(r).toMatchObject({ ok: false });
    expect(r.reasons.join(" ")).toContain("own server");
    expect(await t.post("/v1/run", { ...ok, pivot: "address_to_verdict" })).toMatchObject({ ok: false, status: "refused" });
    expect(entries(t).filter((e) => e.type === "query.issued")).toEqual([]);
  } finally {
    await t.stop();
  }
});

test("a follow keeps to the ceiling in total, not per lookup", async () => {
  const t = served({ run: true, budgets: { lookups: 10 } });
  try {
    const starts = ["192.0.2.10", "192.0.2.11", "192.0.2.12", "192.0.2.13"].map((value) => ({ type: "address", value }));
    const r = await t.post("/v1/follow", { starts, goals: [{ kind: "type", type: "verdict" }], window: W, limits: { max_hops: 1 }, why: "how bad are they" });
    expect(r.ok).toBe(true);
    // address_to_verdict weighs 5 lookups: two fit under a ceiling of 10, the third would pass it
    const results = entries(t).filter((e) => e.type === "query.result");
    expect(results).toHaveLength(2);
    expect(r.caveats).toContain("address_to_verdict: needs a budget");
  } finally {
    await t.stop();
  }
});
