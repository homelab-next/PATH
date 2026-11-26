// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test } from "bun:test";
import { ConnectorError, makeConnector } from "../../src/connectors";
import { refuseOwnServer } from "../../src/connectors/shared";
import type { QueryRequest } from "../../src/connectors";
import type { SourceManifest } from "../../src/catalogue/manifests";
import { Observables } from "../../src/catalogue/observables";
import { Secrets } from "../../src/secrets";
import { startTrino } from "../helpers/trino-standin";
import type { TrinoStandin } from "../helpers/trino-standin";

const OWN = "the workbench's own server";
const stops: (() => void)[] = [];
afterEach(() => { while (stops.length > 0) stops.pop()!(); });

test("the shared check: the same host:port under any loopback name, https or http, is the server; another port is not", () => {
  expect(() => refuseOwnServer("http://127.0.0.1:4747", ["127.0.0.1:4747"])).toThrow(OWN);
  expect(() => refuseOwnServer("http://localhost:4747/x", ["127.0.0.1:4747"])).toThrow(OWN);
  expect(() => refuseOwnServer("http://[::1]:4747", ["127.0.0.1:4747"])).toThrow(OWN);
  expect(() => refuseOwnServer("http://127.0.0.1:4748", ["127.0.0.1:4747"])).not.toThrow();
  expect(() => refuseOwnServer("https://lake.example.com", ["127.0.0.1:4747"])).not.toThrow();
  expect(() => refuseOwnServer("http://127.0.0.1:4747", [])).not.toThrow();
  expect(() => refuseOwnServer("not a url", ["127.0.0.1:4747"])).not.toThrow();
});

test("the shared check sees through other spellings of loopback: 127.1, 0x7f000001, a trailing dot, the IPv6 long and mapped forms", () => {
  const refused = (location: string): boolean => { try { refuseOwnServer(location, ["127.0.0.1:4747"]); return false; } catch (e) { return String(e).includes(OWN); } };
  const missed: string[] = [];
  for (const scheme of ["http", "https"]) {
    for (const host of ["127.1", "0x7f000001", "2130706433", "127.0.0.1.", "localhost.", "LOCALHOST", "[0:0:0:0:0:0:0:1]", "[::ffff:127.0.0.1]"]) {
      if (!refused(`${scheme}://${host}:4747/x`)) missed.push(`${scheme}://${host}:4747`);
      if (refused(`${scheme}://${host}:4748/x`)) missed.push(`not ${scheme}://${host}:4748`);
    }
  }
  expect(missed).toEqual([]);
  // and the server's own address given in another spelling is the same server
  expect(() => refuseOwnServer("http://127.0.0.1:4747", ["localhost.:4747"])).toThrow(OWN);
});

function source(location: string): SourceManifest {
  return {
    id: "lake", title: "Lake", hash: "h1", dir: "/nonexistent", root: "/nonexistent", connector: "trino", location, credential: null, user: "workbench",
    tls_verify: true, marking: "TLP:AMBER", where: "hosted", confirmed: true, adhoc: false, cost: { weight: 0, unit: "" },
    limits: { max_rows: 5, timeout_ms: 500 }, purpose: "", answers: [], quality: "", quality_notes: [],
    tables: [{ name: "iceberg.s.events", about: "", time_column: "ts", guarded: true, large_columns: [], file: null, format: null, columns: [] }], endpoints: [],
  };
}
const req: QueryRequest = {
  text: "select a from iceberg.s.events where ts >= {window.from} and ts < {window.to} limit 5", bound: {},
  window: { from: "2026-11-20T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" }, max_rows: 5, timeout_ms: 500, budget: null,
};

test("the trino connector refuses a source that points at the server, at construction and before each request", async () => {
  const t: TrinoStandin = startTrino();
  stops.push(() => t.stop());
  const own = new URL(t.url).host;
  const ctx = (hosts: () => readonly string[]) => ({ secrets: new Secrets({}, null), observables: new Observables([]), refuse_hosts: hosts });
  expect(() => makeConnector(source(t.url), ctx(() => [own]))).toThrow(OWN);
  expect(() => makeConnector(source(t.url), ctx(() => ["127.0.0.1:1"]))).not.toThrow();
  let hosts: string[] = [];
  const c = makeConnector(source(t.url), ctx(() => hosts));
  hosts = [own];
  const before = t.statements.length;
  const err = await c.run(req).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectorError);
  expect((err as Error).message).toBe(`this source points at ${OWN}`);
  expect(t.statements.length).toBe(before);
});
