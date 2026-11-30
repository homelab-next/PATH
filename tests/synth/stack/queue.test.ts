// SPDX-License-Identifier: Apache-2.0
// The stack's L1 queue (slice 18), pure: what an alert's entity is, how the queue alerts group into items (one entity's alerts
// within two hours, at most sixteen, numbered by UTC day and time), and the public task of an item, built by one template from
// its public facts. Hand-built alerts only; every value is invented (internal addresses through internalAddress).
import { expect, test } from "bun:test";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS } from "../../../src/synth/params";
import { worldOf } from "../../../src/synth/stack/noise";
import {
  GROUP_HOURS, ITEM_ALERTS_MAX, QUEUE_ITEMS_MAX, QUEUE_LEVEL, groupQueue, itemTask, queueEntity, queueLimitProblem, type QueueAlert,
} from "../../../src/synth/stack/queue";
import * as pivot from "../../../src/index";

const company = makeCompany({ ...TINY_PARAMS, layout: "stack" });
const world = worldOf(company);
const ws = world.hosts.find((h) => h.role === "workstation")!;
const srv = world.hosts.find((h) => h.role === "server")!;
const sensor = world.sensors[0]!;

const alert = (id: string, timestamp: string, entity: string, rule = "100211", description = "Sysmon: a process started from a temporary folder", key?: string): QueueAlert =>
  ({ id, timestamp, rule_id: rule, rule_description: description, entity: { type: "host", value: entity }, key: key ?? `${timestamp}|${entity}|${rule}` });

test("the constants are the global constraints'", () => {
  expect([QUEUE_LEVEL, GROUP_HOURS, ITEM_ALERTS_MAX, QUEUE_ITEMS_MAX]).toEqual([8, 2, 16, 1000]);
  expect(pivot.QUEUE_LEVEL).toBe(8);
  expect(typeof pivot.groupQueue).toBe("function");
  expect(typeof pivot.itemTask).toBe("function");
});

test("an agent's alert is about its agent; a sensor's is about the company host of its address, else the outside address", () => {
  const ctx = { hosts: world.hosts, sensors: world.sensors.map((s) => s.name) };
  expect(queueEntity({ agent_name: ws.name, decoder_name: "windows_eventchannel", location: "EventChannel", data_json: "{}" }, ctx)).toEqual({ type: "host", value: ws.name });
  const eve = (src: string, dst: string): Record<string, string> =>
    ({ agent_name: sensor.name, decoder_name: "json", location: "/opt/example/suricata/eve.json", data_json: JSON.stringify({ src_ip: src, dest_ip: dst }) });
  expect(queueEntity(eve(ws.ip, "198.51.100.7"), ctx)).toEqual({ type: "host", value: ws.name });
  expect(queueEntity(eve("203.0.113.9", srv.ip), ctx)).toEqual({ type: "host", value: srv.name });
  expect(queueEntity(eve("203.0.113.9", "198.51.100.7"), ctx)).toEqual({ type: "address", value: "203.0.113.9" });
  // Zeek's rows name the addresses srcip and dstip
  const zeek = { agent_name: sensor.name, decoder_name: "zeek-conn", location: "/opt/example/zeek/logs/current/conn.log", data_json: JSON.stringify({ srcip: srv.ip, dstip: "198.51.100.7" }) };
  expect(queueEntity(zeek, ctx)).toEqual({ type: "host", value: srv.name });
  // a sensor's own log (not eve.json, not Zeek) is about the sensor
  expect(queueEntity({ agent_name: sensor.name, decoder_name: "sshd", location: "/var/log/auth.log", data_json: JSON.stringify({ srcip: ws.ip }) }, ctx)).toEqual({ type: "host", value: sensor.name });
});

test("one entity's alerts within two hours are one item; at two hours a new one opens; entities interleave", () => {
  const items = groupQueue([
    alert("1791000000.000001", "2026-10-02T08:00:00.000Z", "ws-a"),
    alert("1791000100.000002", "2026-10-02T08:30:00.000Z", "ws-b"),
    alert("1791007140.000003", "2026-10-02T09:59:00.000Z", "ws-a"),
    alert("1791007200.000004", "2026-10-02T10:00:00.000Z", "ws-a"),
    alert("1791007300.000005", "2026-10-02T10:20:00.000Z", "ws-b"),
  ]);
  expect(items.map((i) => ({ item: i.item, entity: i.entity.value, alerts: i.alerts.map((a) => a.id) }))).toEqual([
    { item: "q-20261002-0001", entity: "ws-a", alerts: ["1791000000.000001", "1791007140.000003"] },
    { item: "q-20261002-0002", entity: "ws-b", alerts: ["1791000100.000002", "1791007300.000005"] },
    { item: "q-20261002-0003", entity: "ws-a", alerts: ["1791007200.000004"] },
  ]);
  expect(items[0]!.first).toBe("2026-10-02T08:00:00.000Z");
  expect(items[0]!.last).toBe("2026-10-02T09:59:00.000Z");
});

test("an item holds at most sixteen alerts: the seventeenth opens a new one", () => {
  const xs = Array.from({ length: 17 }, (_, i) => alert(`1791000000.${String(i).padStart(6, "0")}`, `2026-10-02T08:${String(i).padStart(2, "0")}:00.000Z`, "srv-a"));
  const items = groupQueue(xs);
  expect(items.map((i) => i.alerts.length)).toEqual([16, 1]);
  expect(items.map((i) => i.item)).toEqual(["q-20261002-0001", "q-20261002-0002"]);
});

test("ids are q-YYYYMMDD-NNNN by the UTC day of the first alert and (first time, first id) within it, whatever the input order", () => {
  const items = groupQueue([
    alert("1791100000.000009", "2026-10-03T23:59:00.000Z", "h3"),
    alert("1791000000.000002", "2026-10-02T07:00:00.000Z", "h2"),
    alert("1791000000.000001", "2026-10-02T07:00:00.000Z", "h1"),
    // the same entity across midnight: one item, numbered on its first alert's day
    alert("1791100100.000001", "2026-10-04T00:30:00.000Z", "h3"),
  ]);
  expect(items.map((i) => [i.item, i.entity.value, i.alerts.length])).toEqual([
    ["q-20261002-0001", "h1", 1], ["q-20261002-0002", "h2", 1], ["q-20261003-0001", "h3", 2],
  ]);
});

test("a re-sent copy (the same row under another id) falls in its original's item", () => {
  const items = groupQueue([
    alert("1791000000.000004", "2026-10-02T08:00:00.000Z", "ws-a", "100610", "Suricata: alert", "k1"),
    alert("1791000000.000005", "2026-10-02T08:00:00.000Z", "ws-a", "100610", "Suricata: alert", "k1"),
    alert("1791000300.000001", "2026-10-02T08:05:00.000Z", "ws-b"),
  ]);
  expect(items.map((i) => i.alerts.map((a) => a.id))).toEqual([["1791000000.000004", "1791000000.000005"], ["1791000300.000001"]]);
});

test("an item's public task is the template over its public facts", () => {
  const [item] = groupQueue([
    alert("1791000000.000001", "2026-10-02T08:00:00.000Z", "srv-db01", "100402", "sshd: many authentication failures from one address"),
    alert("1791000600.000002", "2026-10-02T08:10:00.000Z", "srv-db01", "100310", "Audit: command run from /tmp"),
    alert("1791000700.000003", "2026-10-02T08:11:40.000Z", "srv-db01", "100402", "sshd: many authentication failures from one address"),
  ]);
  expect(itemTask(item!)).toEqual({
    storyline: "q-20261002-0001",
    case_type: "alert-triage",
    title: "Alerts on srv-db01: sshd: many authentication failures from one address",
    question: "Is the alert group q-20261002-0001 on srv-db01 (3 alerts from 2026-10-02T08:00:00.000Z: sshd: many authentication failures from one address; Audit: command run from /tmp) malicious, and what should happen next?",
    starting: [
      { type: "alert", value: "1791000000.000001" }, { type: "alert", value: "1791000600.000002" }, { type: "alert", value: "1791000700.000003" },
      { type: "host", value: "srv-db01" },
    ],
    window: { from: "2026-10-01T08:00:00.000Z", to: "2026-10-02T14:11:40.000Z" },
    want: "alert",
    seed_route: ["alert_to_details"],
  });
  const [byAddress] = groupQueue([{ ...alert("1791000000.000001", "2026-10-02T08:00:00.000Z", "x"), entity: { type: "address", value: "203.0.113.9" } }]);
  expect(itemTask(byAddress!).starting.at(-1)).toEqual({ type: "address", value: "203.0.113.9" });
});

test("over QUEUE_ITEMS_MAX items the build is refused with its sentence", () => {
  expect(queueLimitProblem(QUEUE_ITEMS_MAX)).toBeNull();
  expect(queueLimitProblem(QUEUE_ITEMS_MAX + 1)).toBe(
    "the queue holds 1001 items, more than 1000; take fewer days, hosts or less volume",
  );
});
