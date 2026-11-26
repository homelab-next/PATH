// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test } from "bun:test";
import type { Schema } from "../../src/base/schema";
import { ModelError, chatModel } from "../../src/goals/model";
import type { ModelConfig } from "../../src/goals/model";
import { Secrets } from "../../src/secrets";
import { startModelStandin } from "../helpers/model-standin";
import type { StandinReply } from "../helpers/model-standin";

const schema: Schema = { type: "object", properties: { note: { type: "string" } }, required: ["note"], additionalProperties: false };
const req = { system: "sys", user: "usr", schema };
const KEY = "key-0123456789";
const ctx = { secrets: new Secrets({ GOAL_KEY: KEY }, null) };
const reply = (content: string): StandinReply => ({ json: { choices: [{ message: { content }, finish_reason: "stop" }] } });

let stop: (() => void) | null = null;
afterEach(() => { stop?.(); stop = null; });
function serve(...replies: StandinReply[]): { cfg: ModelConfig; requests: ReturnType<typeof startModelStandin>["requests"] } {
  const s = startModelStandin({ replies });
  stop = s.stop;
  return { cfg: { base_url: s.url, model: "m-1", credential: null, timeout_ms: 5000, allow_remote: false }, requests: s.requests };
}

test("the request carries the schema as strict structured output", async () => {
  const { cfg, requests } = serve(reply('{"note":"hi"}'));
  expect(await chatModel(cfg, ctx).ask(req)).toEqual({ note: "hi" });
  const seen = { path: requests[0]!.path, body: JSON.parse(requests[0]!.body) };
  expect(seen.path).toBe("/v1/chat/completions");
  expect(seen.body.response_format).toEqual({ type: "json_schema", json_schema: { name: "goals", schema, strict: true } });
  expect(seen.body.temperature).toBe(0);
  expect(seen.body.max_tokens).toBe(1024);
  expect(seen.body.model).toBe("m-1");
  expect(seen.body.messages).toEqual([{ role: "system", content: "sys" }, { role: "user", content: "usr" }]);
  expect(requests[0]!.headers.authorization).toBeUndefined();
});
test("the id is the model's name; a credential is sent as a bearer token", async () => {
  const { cfg, requests } = serve(reply('{"note":""}'));
  const m = chatModel({ ...cfg, credential: "GOAL_KEY" }, ctx);
  expect(m.id).toBe("m-1");
  await m.ask(req);
  expect(requests[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
});
test("a model off this machine is refused unless allowed", () => {
  const cfg: ModelConfig = { base_url: "http://models.example.net/v1", model: "m", credential: null, timeout_ms: 1000, allow_remote: false };
  expect(() => chatModel(cfg, ctx)).toThrow("must be on 127.0.0.1 or [::1]");
  expect(() => chatModel(cfg, ctx)).toThrow(ModelError);
  expect(() => chatModel({ ...cfg, base_url: "https://models.example.net/v1", allow_remote: true }, ctx)).not.toThrow();
  expect(() => chatModel({ ...cfg, base_url: "http://localhost:1234/v1" }, ctx)).toThrow("must be on 127.0.0.1 or [::1]");
});
test("a model at this server's own address is refused", () => {
  const cfg: ModelConfig = { base_url: "http://127.0.0.1:4750/v1", model: "m", credential: null, timeout_ms: 1000, allow_remote: false };
  expect(() => chatModel(cfg, { ...ctx, refuse_hosts: () => ["127.0.0.1:4750"] })).toThrow(ModelError);
});
test("a model that never answers is a timeout with a reason", async () => {
  const { cfg } = serve({ ...reply("{}"), delayMs: 1000 });
  await expect(chatModel({ ...cfg, timeout_ms: 50 }, ctx).ask(req)).rejects.toThrow("did not answer within 50 ms");
});
test("a reply that is not JSON, and one that echoes the credential, are ModelErrors", async () => {
  const a = serve(reply("not json at all"));
  await expect(chatModel(a.cfg, ctx).ask(req)).rejects.toThrow(ModelError);
  stop?.();
  const b = serve(reply(`{"note":"${KEY}"}`));
  const err = await chatModel({ ...b.cfg, credential: "GOAL_KEY" }, ctx).ask(req).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ModelError);
  expect((err as Error).message).not.toContain(KEY);
});
test("an error status, a missing choice and a redirect are ModelErrors", async () => {
  for (const r of [{ status: 500, text: "boom" }, { json: { choices: [] } }, { redirect: "http://127.0.0.1:1/x" }] as StandinReply[]) {
    const { cfg } = serve(r);
    await expect(chatModel(cfg, ctx).ask(req)).rejects.toThrow(ModelError);
    stop?.();
  }
});
test("a reply over 1 MiB is refused", async () => {
  const { cfg } = serve({ text: "x".repeat(1024 * 1024 + 10) });
  await expect(chatModel(cfg, ctx).ask(req)).rejects.toThrow("larger than");
});
