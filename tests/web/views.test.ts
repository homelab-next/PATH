// SPDX-License-Identifier: Apache-2.0
// The page's token: sent as a header, kept in neither storage nor the URL.
import { afterEach, expect, test } from "bun:test";
import type { Catalogue } from "../../src/catalogue/views";
import type { Health } from "../../src/web/api";
import { makeApi } from "../../src/web/api";
import { mount } from "../../src/web/main";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";

const catalogue = (): Catalogue => ({ types: [{ id: "address", title: "Address" }], adapters: [], pivots: [], playbooks: [], inventories: [], problems: [] });
const health = (): Health => ({ ok: true, version: "0.1.0", run_enabled: false, goals_enabled: false, problems: 0 });
async function until(f: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
let d: Dom | null = null;
afterEach(async () => { await d?.close(); d = null; });

test("the token is sent as a header and is in neither storage nor the URL", async () => {
  const dd = dom();
  d = dd;
  const seen: { url: string; auth: string | null }[] = [];
  const TOKEN = "t".repeat(40);
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  let token = "" as string;
  const fetcher = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const auth = new Headers(init.headers).get("authorization");
    seen.push({ url, auth });
    if (auth !== `Bearer ${TOKEN}`) return json({ ok: false, reasons: ["a valid token is needed"] }, 401);
    token = TOKEN;
    if (url.endsWith("/v1/graph")) return json({ ok: true, format: "path-graph", version: 1, types: [], columns: [], sources: [], pivots: [], notes: [] });
    return url.endsWith("/v1/health") ? json(health()) : json({ ok: true, ...catalogue() });
  };
  const app = await mount(dd.doc, dd.root, fetcher);
  await until(() => dd.all("input[type=password]").length === 1);
  expect(dd.text()).toContain("token");
  dd.fill("input[type=password]", TOKEN);
  dd.click("button[data-action=token]");
  await until(() => dd.all("textarea").length > 0);
  expect(token).toBe(TOKEN);
  expect(seen.filter((s) => s.auth === `Bearer ${TOKEN}`).length).toBeGreaterThan(0);
  expect(seen.every((s) => !s.url.includes(TOKEN))).toBe(true);
  expect(dd.win.location.href).not.toContain(TOKEN);
  expect(dd.win.location.search + dd.win.location.hash).toBe("");
  for (const store of [dd.win.localStorage, dd.win.sessionStorage]) expect(store.length).toBe(0);
  expect(dd.doc.cookie).toBe("");
  app.destroy();
});

test("makeApi sends the token only after it is set, and reports a 401 as one", async () => {
  const sent: (string | null)[] = [];
  const api = makeApi(async (_url, init) => { sent.push(new Headers(init?.headers).get("authorization")); return new Response(JSON.stringify({ ok: false, reasons: ["no"] }), { status: 401 }); });
  await expect(api.health()).rejects.toMatchObject({ status: 401 });
  api.setToken("abc");
  await expect(api.health()).rejects.toMatchObject({ status: 401 });
  expect(sent).toEqual([null, "Bearer abc"]);
});
