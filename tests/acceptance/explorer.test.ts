// SPDX-License-Identifier: Apache-2.0
// The owner's question end to end (v0.5.0): "users on a box from an ip and an email address".
// Words to start types and a goal (a stand-in model over HTTP), ranked routes from types alone, a taken hop, the CLI's same plan.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Secrets } from "../../src/secrets";
import { chatModel } from "../../src/goals/model";
import * as pivot from "../../src/index";
import { cleanEnv } from "../helpers/clean-env";
import { writeExplorerFixture } from "../helpers/explorer-fixture";
import { startModelStandin } from "../helpers/model-standin";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const REPO = join(import.meta.dir, "../..");
const QUESTION = "users on a box from an ip and an email address";
const ANSWER = {
  goals: [{ kind: "type", id: "account", why: "the users on the box" }],
  starts: [],
  start_types: [{ type: "address", why: "the analyst has an ip" }, { type: "email", why: "the analyst has an email address" }],
  note: "",
};

const toFixture = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerFixture(root);
};

let dir: string;
let model: ReturnType<typeof startModelStandin>;
let s: Served;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "acceptance-explorer-"));
  model = startModelStandin({ replies: [{ json: { choices: [{ message: { content: JSON.stringify(ANSWER) }, finish_reason: "stop" }] } }] });
  const goalModel = chatModel({ base_url: model.url, model: "stand-in", credential: null, timeout_ms: 5000, allow_remote: false }, { secrets: new Secrets({}, null) });
  s = served({ edit: toFixture, goalModel });
});
afterAll(async () => { await s.stop(); model.stop(); rmSync(dir, { recursive: true, force: true }); });

const explore = async (body: unknown): Promise<{ status: number; text: string }> => {
  const res = await s.request("/v1/explore", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
};
const STARTS = [{ type: "address" }, { type: "email" }];
const GOALS = [{ kind: "type", type: "account" }];

test("1. plan-goals proposes the start types address and email and the goal account, nothing dropped", async () => {
  const r = await s.post("/v1/plan-goals", { question: QUESTION });
  expect(r.ok).toBe(true);
  expect(r.proposal.start_types.map((t: { type: string }) => t.type)).toEqual(["address", "email"]);
  expect(r.proposal.goals.map((g: { key: string }) => g.key)).toEqual(["type:account"]);
  expect(r.proposal.starts).toEqual([]);
  expect(r.proposal.dropped).toEqual([]);
  expect(model.requests).toHaveLength(1);
});

test("2. /v1/explore from the two types alone ranks address_to_host first", async () => {
  const r = await explore({ starts: STARTS, goals: GOALS });
  expect(r.status).toBe(200);
  const plan = JSON.parse(r.text);
  expect(plan.ok).toBe(true);
  expect(plan.complete).toBe(true);
  const account = plan.goals.find((g: { key: string }) => g.key === "type:account");
  expect(account.status).toBe("open");
  expect(account.routes[0]).toBe("address_to_host");
  expect(account.routes).toContain("email_to_user");
  expect(plan.routes[0].id).toBe("address_to_host");
  // same-row reach: one lookup of the host table finds the host and the user
  expect(plan.routes[0].reaches).toEqual(["account", "host"]);
});

test("3. taking address_to_host reaches account, and the plan says by which hop", async () => {
  const r = await explore({ starts: STARTS, goals: GOALS, taken: ["address_to_host"] });
  expect(r.status).toBe(200);
  const plan = JSON.parse(r.text);
  expect(plan.taken.map((h: { pivot: string; new: string[] }) => [h.pivot, h.new])).toEqual([["address_to_host", ["account", "host"]]]);
  expect(plan.reached).toEqual([
    { type: "address", by: null }, { type: "email", by: null },
    { type: "account", by: "address_to_host" }, { type: "host", by: "address_to_host" },
  ]);
  expect(plan.goals).toEqual([expect.objectContaining({ key: "type:account", status: "reached", by: "address_to_host", routes: [], reason: null })]);
});

test("4. the CLI's routes prints the same explore bytes as the service, for the same input", async () => {
  const home = join(dir, "home");
  mkdirSync(join(home, ".config", "pivot"), { recursive: true });
  writeFileSync(join(home, ".config", "pivot", "config.yaml"), `data_dir: ${join(home, "data")}\nroots:\n  - path: ${s.root}\n    trusted: true\nrun:\n  enabled: false\n`);
  const r = Bun.spawnSync(["bun", "run", "src/cli/pivot.ts", "routes", "--start", "address", "--start", "email", "--goal", "account"], { cwd: REPO, env: cleanEnv(home), stdout: "pipe", stderr: "pipe" });
  expect(r.stderr.toString()).toBe("");
  expect(r.exitCode).toBe(0);
  const cli = JSON.parse(r.stdout.toString());
  expect(Object.keys(cli)).toEqual(["ok", "explore"]);
  const { ok, ...service } = JSON.parse((await explore({ starts: STARTS, goals: GOALS })).text);
  expect(ok).toBe(true);
  expect(JSON.stringify(cli.explore)).toBe(JSON.stringify(service));
});

test("5. the library exports the explorer, and the version is 0.10.0 everywhere", async () => {
  expect(typeof pivot.explore).toBe("function");
  expect(typeof pivot.reachOf).toBe("function");
  expect(pivot.EXPLORE_DEFAULTS).toEqual({ max_hops: 6, max_routes: 20, max_weight: null, allow_unconfirmed: false });
  expect(pivot.EXPLORE_CAPS).toEqual({ max_hops: 6, max_routes: 20, max_steps: 100_000, starts: 50, goals: 20, taken: 20 });
  expect(pivot.VERSION).toBe("0.10.0");
  expect(JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version).toBe("0.10.0");
  expect((await s.get("/v1/health")).version).toBe("0.10.0");
});
