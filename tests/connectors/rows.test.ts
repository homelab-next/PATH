// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rowsOfBlob } from "../../src/connectors/rows";
import type { QueryRequest } from "../../src/connectors/types";
import { Secrets } from "../../src/secrets";
import { Observables } from "../../src/catalogue/observables";
import { makeConnector } from "../../src/connectors";
import type { SourceManifest } from "../../src/catalogue/manifests";
import { startTrino } from "../helpers/trino-standin";
import type { TrinoStandin } from "../helpers/trino-standin";
import { sampleDeps } from "../helpers/sample-deps";

let s: ReturnType<typeof sampleDeps>;
let t: TrinoStandin;
beforeAll(() => { s = sampleDeps(mkdtempSync(join(tmpdir(), "pv-rows-"))); t = startTrino(); });
afterAll(() => { s.close(); t.stop(); });

const window = { from: "2026-11-17T00:00:00.000Z", to: "2026-11-24T00:00:00.000Z" };
const base = { window, max_rows: 5, timeout_ms: 5000, budget: null };

test("each connector's raw bytes read back as the columns and rows its run made", async () => {
  const cases: { id: string; req: QueryRequest }[] = [
    { id: "flows", req: { ...base, text: "select * from flows limit 3", bound: {} } },
    { id: "assets", req: { ...base, text: "select * from assets limit 3", bound: {} } },
    { id: "reputation", req: { ...base, text: "lookup", bound: { value: "198.51.100.77" } } },
  ];
  for (const { id, req } of cases) {
    const source = s.registry.source(id)!;
    const c = s.deps.pool.for(source);
    const text = id === "reputation" ? c.render(req) : req.text;
    const out = await c.run(req);
    expect(out.rows.length).toBeGreaterThan(0);
    const read = rowsOfBlob(source, { connector: source.connector, text, bound: req.bound, window }, out.raw, null);
    expect(read).toEqual({ columns: out.columns, rows: out.rows });
  }
});

test("the trino connector's raw bytes read back as its columns and rows", async () => {
  const source: SourceManifest = {
    id: "lake", title: "Lake", hash: "h1", dir: "/nonexistent", root: "/nonexistent", connector: "trino", location: t.url, credential: null, user: "pivot",
    tls_verify: true, marking: "TLP:AMBER", where: "hosted", confirmed: true, adhoc: false, cost: { weight: 0, unit: "" },
    limits: { max_rows: 5, timeout_ms: 2000 }, purpose: "", answers: [], quality: "", quality_notes: [],
    tables: [{ name: "iceberg.s.events", about: "", time_column: "ts", guarded: true, large_columns: [], file: null, format: null, columns: [] }], endpoints: [],
  };
  const c = makeConnector(source, { secrets: new Secrets({}, null), observables: new Observables([]) });
  const text = "select a from iceberg.s.events where ts >= {window.from} and ts < {window.to} limit 5";
  t.on(/iceberg\.s\.events/, { columns: ["a"], pages: [[["x"], ["y"]]] });
  const out = await c.run({ ...base, text, bound: {} });
  const read = rowsOfBlob(source, { connector: "trino", text, bound: {}, window }, out.raw, null);
  expect(read).toEqual({ columns: out.columns, rows: out.rows });
});

test("bytes that are not what the connector keeps read back as null", () => {
  expect(rowsOfBlob(s.registry.source("flows")!, { connector: "sql", text: "x", bound: {}, window }, new Uint8Array([1, 2, 3]), null)).toBeNull();
  expect(rowsOfBlob(s.registry.source("flows")!, { connector: "nope", text: "x", bound: {}, window }, new Uint8Array(), null)).toBeNull();
});

test("a fakeathena result's raw bytes read back as a sql result's do: the stats beside the rows are ignored, and the rows are cut at the source's limit", () => {
  const source = { ...s.registry.source("flows")!, connector: "fakeathena" as const, limits: { max_rows: 2, timeout_ms: 1000 } };
  const issued = { connector: "fakeathena", text: "select a from t", bound: {}, window };
  const raw = new TextEncoder().encode(JSON.stringify({ columns: ["a"], rows: [["x"], ["y"], ["z"]], stats: { bytes_scanned: 1, billed_bytes: 10_000_000, partitions: 1, usd: 0.00005 } }));
  expect(rowsOfBlob(source, issued, raw, null)).toEqual({ columns: ["a"], rows: [["x"], ["y"]] });
  expect(rowsOfBlob(source, issued, raw, 1)).toEqual({ columns: ["a"], rows: [["x"]] });
  expect(rowsOfBlob(source, issued, new Uint8Array([1, 2, 3]), null)).toBeNull();
});
