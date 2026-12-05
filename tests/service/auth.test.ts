// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admit, startupProblems } from "../../src/service/auth";
import { loadConfig } from "../../src/service/config";
import type { PivotConfig, TokenConfig } from "../../src/service/config";

const T: TokenConfig = { name: "lab", env: "PIVOT_TOKEN_LAB", run: true };
const LONG = "a".repeat(32);
const base = loadConfig({ env: {}, home: join(tmpdir(), "pivot-auth-no-home") });
const cfg = (server: Partial<PivotConfig["server"]>, run: Partial<PivotConfig["run"]> = {}): PivotConfig =>
  ({ ...base, server: { ...base.server, ...server }, run: { ...base.run, ...run } });

test.each([
  [{ bind: "0.0.0.0" }, "server.bind 0.0.0.0 is not loopback: set server.allow_lan to true to allow it"],
  [{ bind: "0.0.0.0", allow_lan: true }, "a service that is not on loopback needs at least one token"],
  [{ bind: "0.0.0.0", allow_lan: true, tokens: [T] }, "a service that is not on loopback needs server.hosts (the host:port names it answers to)"],
  [{ tokens: [T] }, "token lab: the environment variable PIVOT_TOKEN_LAB is not set"],
])("%j does not start: %s", (server, reason) => { expect(startupProblems(cfg(server), {})).toContain(reason); });
test("two tokens with one name do not start, and the message names the duplicate", () => {
  const out = startupProblems(cfg({ tokens: [T, { ...T, env: "PIVOT_TOKEN_OTHER" }] }), { PIVOT_TOKEN_LAB: LONG, PIVOT_TOKEN_OTHER: "b".repeat(32) });
  expect(out).toEqual(["two tokens are both named lab: every token's name must be its own"]);
});
test("two tokens with one value do not start, naming both tokens and never the value", () => {
  const out = startupProblems(cfg({ tokens: [T, { name: "ops", env: "PIVOT_TOKEN_OPS", run: false }] }), { PIVOT_TOKEN_LAB: LONG, PIVOT_TOKEN_OPS: LONG });
  expect(out).toEqual(["tokens lab and ops have the same value: every token's value must be its own"]);
  expect(out.join(" ")).not.toContain(LONG);
});
test("a token under 32 characters does not start", () => { expect(startupProblems(cfg({ tokens: [T] }), { PIVOT_TOKEN_LAB: "short" })).toEqual(["token lab: the value is under 32 characters"]); });
test("run on a LAN with only plan tokens does not start", () => {
  const lan = { bind: "0.0.0.0", allow_lan: true, hosts: ["pivot.example.net:4750"], tokens: [{ ...T, run: false }] };
  expect(startupProblems(cfg(lan, { enabled: true }), { PIVOT_TOKEN_LAB: LONG })).toEqual(["run.enabled on a service that is not on loopback needs a token with run: true"]);
  expect(startupProblems(cfg(lan, { enabled: false }), { PIVOT_TOKEN_LAB: LONG })).toEqual([]);
  expect(startupProblems(cfg({ ...lan, tokens: [T] }, { enabled: true }), { PIVOT_TOKEN_LAB: LONG })).toEqual([]);
});
test("the defaults start with no problem", () => { expect(startupProblems(base, {})).toEqual([]); });

const OWN = { origin: "http://127.0.0.1:4750", hosts: ["127.0.0.1:4750"], loopback: true };
const req = (init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Request =>
  new Request("http://127.0.0.1:4750/v1/health", { method: init.method ?? "GET", headers: { host: "127.0.0.1:4750", ...init.headers }, body: init.body });

test("on loopback with no token configured the caller is loopback and may run", () => {
  expect(admit(req(), OWN, [])).toEqual({ name: "loopback", run: true });
});
test("the checks run in order: method, Host, site, Origin, type, size, token", () => {
  expect(admit(req({ method: "DELETE", headers: { host: "evil.example" } }), OWN, [])).toMatchObject({ status: 405 });
  expect(admit(req({ headers: { host: "evil.example", origin: "http://evil.example" } }), OWN, [])).toEqual({ status: 403, reason: "this service answers only as 127.0.0.1:4750" });
  expect(admit(req({ headers: { "sec-fetch-site": "cross-site" } }), OWN, [])).toMatchObject({ status: 403 });
  expect(admit(req({ headers: { "sec-fetch-site": "same-origin" } }), OWN, [])).toEqual({ name: "loopback", run: true });
  expect(admit(req({ headers: { origin: "http://127.0.0.1:4751" } }), OWN, [])).toMatchObject({ status: 403 });
  expect(admit(req({ headers: { origin: "http://127.0.0.1:4750" } }), OWN, [])).toEqual({ name: "loopback", run: true });
  expect(admit(req({ method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), OWN, [])).toMatchObject({ status: 415 });
  expect(admit(req({ method: "POST", headers: { "content-type": "application/json", "content-length": String(1_048_577) } }), OWN, [])).toMatchObject({ status: 413 });
  expect(admit(req(), OWN, [{ name: "lab", value: LONG, run: true }])).toMatchObject({ status: 401 });
});
test("a token is compared whole and names the caller", () => {
  const tokens = [{ name: "plan", value: "p".repeat(40), run: false }, { name: "lab", value: LONG, run: true }];
  expect(admit(req({ headers: { authorization: `Bearer ${"p".repeat(40)}` } }), OWN, tokens)).toEqual({ name: "plan", run: false });
  expect(admit(req({ headers: { authorization: `Bearer ${LONG}` } }), OWN, tokens)).toEqual({ name: "lab", run: true });
  expect(admit(req({ headers: { authorization: `Bearer ${LONG.slice(1)}` } }), OWN, tokens)).toMatchObject({ status: 401 });
  expect(admit(req({ headers: { authorization: LONG } }), OWN, tokens)).toMatchObject({ status: 401 });
});
test("off loopback, a TLS proxy's https origin of the same listed name is admitted, and no other", () => {
  const lan = { origin: "http://0.0.0.0:4750", hosts: ["pivot.example.org", "other.example.org"], loopback: false };
  const tokens = [{ name: "lab", value: LONG, run: true }];
  const from = (origin: string): Request => req({ method: "POST", headers: { host: "pivot.example.org", origin, authorization: `Bearer ${LONG}`, "content-type": "application/json" }, body: "{}" });
  expect(admit(from("https://pivot.example.org"), lan, tokens)).toEqual({ name: "lab", run: true });
  expect(admit(from("https://Pivot.Example.org"), lan, tokens)).toEqual({ name: "lab", run: true });
  for (const origin of ["https://other.example", "https://other.example.org", "https://pivot.example.org:8443", "null"]) expect(admit(from(origin), lan, tokens)).toMatchObject({ status: 403 });
});
test("on loopback an https origin is refused", () => {
  expect(admit(req({ headers: { origin: "https://127.0.0.1:4750" } }), OWN, [])).toMatchObject({ status: 403 });
});
