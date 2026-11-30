// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 12: the selected node's panel. A type with its metadata and every column that carries it; a column with the pivots that
// read and yield it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { makeNode } from "../../src/web/views/node";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { v2Api, v2Page, v2Store } from "../helpers/v2-page";
import type { V2Page } from "../helpers/v2-page";

let p: V2Page;
beforeAll(() => { p = v2Page(); });
afterAll(() => p.close());
let d: Dom;
afterEach(async () => { await d.close(); });

function mount(node: Parameters<ReturnType<typeof v2Store>["update"]>[0]["node"], graph = p.graph) {
  d = dom();
  const store = v2Store(p);
  store.update({ xgraph: graph, node });
  d.root.append(makeNode(d.h, d.s, store, v2Api(p)));
  return store;
}

test("the type panel: id, title, tags, normalise and STIX", () => {
  mount({ kind: "type", type: "ip" });
  expect(d.q("h2").textContent).toBe("ip");
  expect(d.q("span.title").textContent).toBe("IP address");
  expect(d.all("ul.tags li").map((l) => l.textContent)).toEqual(["network", "time-sensitive"]);
  expect(d.q("p.normalise").textContent).toBe("normalise: dotted quad, no leading zeros");
  expect(d.q("p.stix").textContent).toBe("STIX: ipv4-addr");
});

test("set type as start and set type as goal add type refs, once each", () => {
  const store = mount({ kind: "type", type: "ip" });
  d.click(`button[data-action="type-start"]`);
  d.click(`button[data-action="type-start"]`);
  d.click(`button[data-action="type-goal"]`);
  d.click(`button[data-action="type-goal"]`);
  expect(store.state.refs).toEqual({ starts: [{ kind: "type", type: "ip" }], goals: [{ kind: "type", type: "ip" }] });
  expect(store.state.stale).toBe(true);
});

test("Columns that carry it (29) lists every column in key order; each carrier has start and goal that add column refs", () => {
  const store = mount({ kind: "type", type: "ip" });
  expect(d.all("h3").map((h) => h.textContent)).toContain("Columns that carry it (29)");
  const keys = d.all("li.carrier").map((l) => l.getAttribute("data-column")!);
  expect(keys.length).toBe(29);
  expect(keys).toEqual([...keys].sort());
  const li = d.q(`li.carrier[data-column="cloud.ec2_ips.public_ip"]`);
  expect(li.textContent).toContain("cloud.ec2_ips.public_ip");
  d.click(li.querySelector(`button[data-action="column-start"]`)!);
  d.click(li.querySelector(`button[data-action="column-goal"]`)!);
  d.click(li.querySelector(`button[data-action="column-start"]`)!);
  expect(store.state.refs).toEqual({ starts: [{ kind: "column", column: "cloud.ec2_ips.public_ip" }], goals: [{ kind: "column", column: "cloud.ec2_ips.public_ip" }] });
});

test("the carriers can be filtered by text", () => {
  mount({ kind: "type", type: "ip" });
  d.fill(d.q(`input[aria-label="Filter columns"]`), "ec2");
  expect(d.all("li.carrier").map((l) => l.getAttribute("data-column"))).toEqual(["cloud.ec2_ips.public_ip"]);
  expect(d.all("h3").map((h) => h.textContent)).toContain("Columns that carry it (29)");
});

test("a type with stix [] shows STIX: none; the sources' own names for it are listed when they state them", () => {
  const g = { ...p.graph, types: p.graph.types.map((t) => (t.id === "domain" ? { ...t, stix: [] } : t)), columns: p.graph.columns.map((c) => (c.key === "dnsdb.account_domains.domain" ? { ...c, native: "inet:fqdn" } : c)) };
  mount({ kind: "type", type: "domain" }, g);
  expect(d.q("p.stix").textContent).toBe("STIX: none");
  expect(d.q("ul.mappings").textContent).toContain("dnsdb: inet:fqdn");
});

test("the column panel: key, type, meaning, the pivots that read and yield it, start, goal and explore as field", async () => {
  const store = mount({ kind: "column", column: "cloud.ec2_ips.account_id" });
  expect(d.q("h2").textContent).toBe("cloud.ec2_ips.account_id");
  expect(d.q("p.column-type").textContent).toBe("type: aws_account");
  expect(d.q("p.meaning").textContent).toContain("The account_id.");
  expect(d.all("ul.yielded-by li").map((l) => l.textContent)).toEqual(["ip_to_aws_account"]);
  expect(d.all("ul.read-by li").map((l) => l.textContent)).toEqual([]);
  d.click(`button[data-action="column-start"]`);
  d.click(`button[data-action="column-goal"]`);
  expect(store.state.refs).toEqual({ starts: [{ kind: "column", column: "cloud.ec2_ips.account_id" }], goals: [{ kind: "column", column: "cloud.ec2_ips.account_id" }] });
  d.click(`button[data-action="explore-field"]`);
  d.click(`button[data-action="explore-field"]`);
  expect(store.state.field).toBe(true);
  expect(store.state.refs.starts.length).toBe(1);
  await d.close();
  mount({ kind: "column", column: "dnsdb.account_domains.account_id" });
  expect(d.all("ul.read-by li").map((l) => l.textContent)).toEqual(["aws_account_to_domain"]);
});

test("nothing selected says so; a hostile title is text; no run, follow, render or take", async () => {
  mount(null);
  expect(d.text()).toContain("Click a node");
  await d.close();
  const g = { ...p.graph, types: p.graph.types.map((t) => (t.id === "ip" ? { ...t, title: "<img src=x onerror=alert(1)>", tags: ["<b>x</b>"] } : t)) };
  mount({ kind: "type", type: "ip" }, g);
  expect(d.root.querySelector("img")).toBeNull();
  expect(d.root.querySelector("b")).toBeNull();
  expect(d.text()).not.toMatch(/\b(run|follow|render|take)\b/i);
});
