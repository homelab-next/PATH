// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { admit } from "../../src/service/auth";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const SRC = join(import.meta.dir, "..", "..", "src");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
const TOKEN = "t".repeat(40);

let s: Served;
let guarded: Served;
beforeAll(() => {
  s = served();
  guarded = served({ tokens: [{ name: "lab", value: TOKEN, run: true }] });
});
afterAll(async () => {
  await s.stop();
  await guarded.stop();
});

test("the socket is bound to 127.0.0.1 by default and Bun.serve appears in one file", () => {
  const callers = files(SRC).filter((f) => readFileSync(f, "utf8").includes("Bun.serve")).map((f) => relative(SRC, f));
  expect(callers).toEqual(["service/app.ts"]);
  expect(readFileSync(join(SRC, "service", "app.ts"), "utf8")).toContain("hostname: config.server.bind");
  expect(s.config.server.bind).toBe("127.0.0.1");
  expect(s.url).toBe(`http://127.0.0.1:${s.port}`);
});
test.each([["Host", "localhost:PORT", 403], ["Origin", "http://evil.example", 403], ["Sec-Fetch-Site", "cross-site", 403]])("a request with %s %s is refused", async (h, v, status) => {
  const res = await s.request("/v1/health", { headers: { [h]: v.replace("PORT", String(s.port)) } });
  expect(res.status).toBe(status);
  expect(((await res.json()) as { ok: boolean }).ok).toBe(false);
});
test("a POST that is not JSON is 415, a body over 1 MiB is 413, a PUT is 405", async () => {
  expect((await s.request("/v1/recognise", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })).status).toBe(415);
  const big = JSON.stringify({ values: ["x".repeat(1_048_576)] });
  // the server closes a connection whose body it did not read; a fresh connection each time keeps the client from reusing it
  const fresh = { keepalive: false } as RequestInit;
  expect((await s.request("/v1/recognise", { ...fresh, method: "POST", headers: { "content-type": "application/json" }, body: big })).status).toBe(413);
  // the size is counted as the body arrives, whatever a Content-Length says
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
  expect((await s.request("/v1/recognise", { ...fresh, method: "POST", headers: { "content-type": "application/json" }, body: stream })).status).toBe(413);
  expect((await s.request("/v1/recognise", { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(405);
  expect((await s.request("/v1/recognise", { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" })).status).toBe(400);
});
test("no answer, refusal or error carries an Access-Control header", async () => {
  const answers = [
    await s.request("/v1/health"),
    await s.request("/v1/health", { headers: { origin: "http://evil.example" } }),
    await s.request("/v1/nowhere"),
    await s.request("/v1/health", { method: "OPTIONS", headers: { origin: `http://127.0.0.1:${s.port}`, "access-control-request-method": "POST" } }),
    await s.request("/v1/routes", { method: "POST", headers: { "content-type": "application/json" }, body: "[]" }),
    await guarded.request("/v1/health"),
  ];
  for (const res of answers) {
    const names = [...res.headers.keys()];
    expect(names.filter((n) => n.startsWith("access-control-"))).toEqual([]);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toContain("application/json");
  }
});
test("on a LAN bind a Host outside server.hosts is refused, and a listed one with the token is served", () => {
  const own = { origin: "http://pivot.example.net:4750", hosts: ["pivot.example.net:4750", "198.51.100.7:4750"], loopback: false };
  const tokens = [{ name: "lab", value: TOKEN, run: false }];
  const at = (host: string, headers: Record<string, string> = {}): Request => new Request(`http://${host}/v1/health`, { headers: { host, ...headers } });
  expect(admit(at("rebound.example:4750", { authorization: `Bearer ${TOKEN}` }), own, tokens)).toEqual({ status: 403, reason: "this service answers only as pivot.example.net:4750, 198.51.100.7:4750" });
  expect(admit(at("127.0.0.1:4750", { authorization: `Bearer ${TOKEN}` }), own, tokens)).toMatchObject({ status: 403 });
  expect(admit(at("198.51.100.7:4750"), own, tokens)).toMatchObject({ status: 401 });
  expect(admit(at("198.51.100.7:4750", { authorization: `Bearer ${TOKEN}` }), own, tokens)).toEqual({ name: "lab", run: false });
  expect(admit(at("198.51.100.7:4750", { authorization: `Bearer ${TOKEN}`, origin: "http://198.51.100.7:4750" }), own, tokens)).toEqual({ name: "lab", run: false });
  expect(admit(at("198.51.100.7:4750", { authorization: `Bearer ${TOKEN}`, origin: "http://rebound.example:4750" }), own, tokens)).toMatchObject({ status: 403 });
  // on a LAN a token is needed even when none is configured
  expect(admit(at("198.51.100.7:4750"), own, [])).toMatchObject({ status: 401 });
});
test("a wrong token is 401 and a right one is served", async () => {
  expect((await guarded.request("/v1/health")).status).toBe(401);
  expect((await guarded.request("/v1/health", { headers: { authorization: `Bearer ${"x".repeat(40)}` } })).status).toBe(401);
  const res = await guarded.request("/v1/health", { headers: { authorization: `Bearer ${TOKEN}` } });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true });
});
