// SPDX-License-Identifier: Apache-2.0
// layoutGraph, which the workbench imports, pinned before explorer v2. The models are two graphs of that time, written out; the
// pins were computed on unmodified v0.7.0 code (7d87f48); no later change edits them.
import { expect, test } from "bun:test";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { sha256Hex } from "../../src/base/hash";
import { layoutGraph } from "../../src/web/graphlayout";
import type { LayoutModel } from "../../src/web/graphlayout";

const pin = (x: unknown): string => sha256Hex(canonical(JSON.parse(JSON.stringify(x)) as Json));
const TYPES = {"nodes": [{"key": "address", "type": "address", "value": "Address", "starting": true, "pivots": ["address_to_host"]}, {"key": "email", "type": "email", "value": "Email", "starting": false, "pivots": ["email_to_user"]}, {"key": "host", "type": "host", "value": "Host", "starting": false, "pivots": ["host_to_users"]}, {"key": "account", "type": "account", "value": "Account", "starting": false, "pivots": ["account_to_email"]}, {"key": "name", "type": "name", "value": "Name", "starting": false, "pivots": ["name_to_account"]}], "edges": [{"key": "[\"address\",\"host\"]", "from": "address", "to": "host", "pivots": ["address_to_host"]}, {"key": "[\"email\",\"account\"]", "from": "email", "to": "account", "pivots": ["email_to_user"]}, {"key": "[\"host\",\"account\"]", "from": "host", "to": "account", "pivots": ["host_to_users"]}, {"key": "[\"account\",\"email\"]", "from": "account", "to": "email", "pivots": ["account_to_email"]}, {"key": "[\"name\",\"account\"]", "from": "name", "to": "account", "pivots": ["name_to_account"]}], "goals": ["account", "name"], "onRoute": []} as unknown as LayoutModel;
const REACH = {"nodes": [{"key": "address", "type": "address", "value": "Address", "starting": false, "pivots": ["address_to_host"], "reached": false}, {"key": "email", "type": "email", "value": "Email", "starting": false, "pivots": ["email_to_user"], "reached": false}, {"key": "host", "type": "host", "value": "Host", "starting": true, "pivots": ["host_to_users"], "reached": true}, {"key": "account", "type": "account", "value": "Account", "starting": false, "pivots": ["account_to_email"], "reached": false}, {"key": "name", "type": "name", "value": "Name", "starting": false, "pivots": ["name_to_account"], "reached": false}], "edges": [{"key": "[\"address\",\"host\"]", "from": "address", "to": "host", "pivots": ["address_to_host"], "also": false}, {"key": "[\"email\",\"account\"]", "from": "email", "to": "account", "pivots": ["email_to_user"], "also": false}, {"key": "[\"host\",\"account\"]", "from": "host", "to": "account", "pivots": ["host_to_users"], "also": false}, {"key": "[\"account\",\"email\"]", "from": "account", "to": "email", "pivots": ["account_to_email"], "also": false}, {"key": "[\"name\",\"account\"]", "from": "name", "to": "account", "pivots": ["name_to_account"], "also": false}, {"key": "[\"address\",\"account\"]", "from": "address", "to": "account", "pivots": ["address_to_host"], "also": true}, {"key": "[\"email\",\"name\"]", "from": "email", "to": "name", "pivots": ["email_to_user"], "also": true}], "goals": ["name"], "onRoute": ["[\"host\",\"account\"]", "[\"account\",\"email\"]", "[\"email\",\"account\"]", "[\"email\",\"name\"]"]} as unknown as LayoutModel;

test("layoutGraph keeps its bytes", () => {
  const got = {
    layoutWide: pin(layoutGraph(TYPES, { dir: "wide", types: null, focus: null })),
    layoutTall: pin(layoutGraph(REACH, { dir: "tall", types: null, focus: null })),
    layoutFocus: pin(layoutGraph(REACH, { dir: "wide", types: new Set(["host", "account", "email", "name"]), focus: "account" })),
  };
  expect(got).toEqual({
    layoutWide: "ac1eb3a61d1855ce66aff64bc8eb38350e3ed130aef59274024a3d0fcde3d9b1",
    layoutTall: "d93299ac3183c5806e5c42908cfaffe9c81820bb6a0b13d58bda837cbf08f86d",
    layoutFocus: "2abdba1cf5d107059c6ed56a8ce6822c70fa04323d2e7843ac24987e0c37f5a2",
  });
});
