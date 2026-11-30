// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PAGE } from "../../src/web/page";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
let s: Served;
beforeAll(() => { s = served(); });
afterAll(async () => { await s.stop(); });

test("the page is a constant with one script and one stylesheet, under the policy", async () => {
  const res = await s.request("/");
  const html = await res.text();
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/html");
  expect(res.headers.get("content-security-policy")).toBe(POLICY);
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
  expect(html).toBe(PAGE);
  expect(html.match(/<script/g)).toHaveLength(1);
  expect(html.match(/<link/g)).toHaveLength(1);
  expect(html.match(/<div id="app">/g)).toHaveLength(1);
  expect(html).toContain(`<script src="/app.js" type="module">`);
  expect(html).toContain(`<link rel="stylesheet" href="/app.css">`);
  expect(html).not.toMatch(/\sstyle=|\son\w+=/);
  expect(html).toContain(`<meta name="viewport" content="width=device-width, initial-scale=1">`);
});

test("the two files carry the same headers", async () => {
  for (const [path, type] of [["/app.js", "text/javascript"], ["/app.css", "text/css"]] as const) {
    const res = await s.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain(type);
    expect(res.headers.get("content-security-policy")).toBe(POLICY);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
  }
});

test("the page is the same bytes whatever the catalogue holds", async () => {
  const other = served({ edit: (root) => { const f = join(root, "types.yaml"); writeFileSync(f, readFileSync(f, "utf8").replace("title: Address", "title: Addresses of ours")); } });
  try {
    expect(await (await other.request("/")).text()).toBe(await (await s.request("/")).text());
    expect(((await other.get("/v1/catalogue")).types as { title: string }[]).some((t) => t.title === "Addresses of ours")).toBe(true);
    expect(await (await other.request("/app.js")).text()).toBe(await (await s.request("/app.js")).text());
  } finally {
    await other.stop();
  }
});

test("app.js is built from src/web/main.ts and names no node: module", async () => {
  const js = await (await s.request("/app.js")).text();
  expect(js.length).toBeGreaterThan(1000);
  expect(js).not.toMatch(/["'`]node:[a-z]/); // a module specifier; the store has a field named node
  expect(js).toContain("/v1/catalogue");
  expect(js).not.toMatch(/\binnerHTML\b/);
  expect((await (await s.request("/app.css")).text())).toBe(readFileSync(join(import.meta.dir, "../../src/web/style.css"), "utf8"));
});

test("the page needs no token but the API behind it still does", async () => {
  const t = served({ tokens: [{ name: "a", value: "k".repeat(40), run: false }] });
  try {
    expect((await t.request("/")).status).toBe(200);
    expect((await t.request("/app.js")).status).toBe(200);
    expect((await t.request("/v1/catalogue")).status).toBe(401);
    expect((await t.request("/v1/catalogue", { headers: { authorization: `Bearer ${"k".repeat(40)}` } })).status).toBe(200);
  } finally {
    await t.stop();
  }
});

test("a page request is held to the same Host and method rules", async () => {
  expect((await s.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(405);
  expect((await s.request("/", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  expect((await s.request("/nope.js")).status).toBe(404);
});
