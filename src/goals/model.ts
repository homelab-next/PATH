// SPDX-License-Identifier: Apache-2.0
import type { Json } from "../base/canonical";
import { isPlainObject } from "../base/canonical";
import type { Schema } from "../base/schema";
import { assertNoEcho, CONTROL, loadCredential, NUMERIC_LOOPBACK, parseBase, readCapped, refuseOwnServer, scrub, TimedOut, TooBig } from "../connectors/shared";
import type { Secrets } from "../secrets";

export interface ModelConfig { base_url: string; model: string; credential: string | null; timeout_ms: number; allow_remote: boolean }
export interface GoalModel { id: string; ask(req: { system: string; user: string; schema: Schema }): Promise<Json> }
export class ModelError extends Error {}

const MAX_BYTES = 1024 * 1024;
const MAX_TOKENS = 1024;
const CONTROLS = new RegExp(CONTROL.source, "g");

/**
 * A chat-completions endpoint asked for one structured answer. Temperature 0, a capped reply, strict json_schema output.
 * Bun's own fetch timeout is off, so timeout_ms is the only deadline.
 */
export function chatModel(config: ModelConfig, ctx: { secrets: Secrets; refuse_hosts?: () => readonly string[] }): GoalModel {
  let url: URL;
  try {
    url = new URL(config.base_url);
  } catch {
    throw new ModelError("the goal model's base_url is not a valid URL");
  }
  if (!NUMERIC_LOOPBACK.has(url.hostname) && !config.allow_remote) {
    throw new ModelError("the goal model must be on 127.0.0.1 or [::1]; set model.allow_remote to send questions elsewhere");
  }
  let secret: string | null = null;
  const fail = (message: string): ModelError => new ModelError(scrub(message, secret === null ? [] : [secret]).replace(CONTROLS, " ").trim().split("\n")[0]!.slice(0, 300));
  const refuseOwn = (): void => {
    try { refuseOwnServer(config.base_url, ctx.refuse_hosts?.() ?? []); } catch { throw fail("the goal model points at this server's own address"); }
  };
  let base: string;
  try {
    base = parseBase(config.base_url).href.replace(/\/+$/, "");
    if (config.credential !== null) secret = loadCredential(ctx.secrets, config.credential);
  } catch (err) {
    throw fail((err as Error).message);
  }
  refuseOwn();

  return {
    id: config.model,
    async ask(req) {
      refuseOwn();
      const body = JSON.stringify({
        model: config.model,
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
        temperature: 0,
        max_tokens: MAX_TOKENS,
        response_format: { type: "json_schema", json_schema: { name: "goals", schema: req.schema, strict: true } },
      });
      const ctl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, config.timeout_ms);
      try {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (secret !== null) headers.authorization = `Bearer ${secret}`;
        const res = await fetch(`${base}/chat/completions`, { method: "POST", headers, body, redirect: "error", signal: ctl.signal, timeout: false });
        const raw = await readCapped(res, ctl.signal, MAX_BYTES);
        let parsed: unknown;
        try { parsed = JSON.parse(new TextDecoder().decode(raw)); } catch { parsed = undefined; }
        assertNoEcho(raw, secret === null ? [] : [secret], parsed);
        if (res.status !== 200) throw fail(`the goal model answered ${res.status}`);
        const choice = isPlainObject(parsed) && Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
        const content = isPlainObject(choice) && isPlainObject(choice.message) ? choice.message.content : undefined;
        if (typeof content !== "string") throw fail("the goal model's reply has no content");
        try {
          return JSON.parse(content) as Json;
        } catch {
          throw fail("the goal model's reply is not JSON");
        }
      } catch (err) {
        if (err instanceof ModelError) throw err;
        if (timedOut || err instanceof TimedOut) throw fail(`the goal model did not answer within ${config.timeout_ms} ms`);
        if (err instanceof TooBig) throw fail(`the goal model's reply was larger than ${MAX_BYTES} bytes; refused`);
        throw fail(`the goal model could not be used: ${(err as Error).message ?? String(err)}`);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
