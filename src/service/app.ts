// SPDX-License-Identifier: Apache-2.0
// The HTTP service: the one place in pivot that opens a socket. Plans always; runs only when run.enabled, through runLogged.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../base/canonical";
import { Observables } from "../catalogue/observables";
import { Registry } from "../catalogue/registry";
import { ConnectorPool } from "../connectors";
import { chatModel } from "../goals/model";
import type { GoalModel } from "../goals/model";
import { VERSION } from "../version";
import { RunLog } from "../run/log";
import { ResultStore } from "../run/results";
import type { RunDeps } from "../run/run";
import { Secrets } from "../secrets";
import { admit, isLoopback, MAX_BODY_BYTES, startupProblems } from "./auth";
import { ConfigError } from "./config";
import type { PivotConfig } from "./config";
import { buildApp } from "../web/build";
import { CSP, PAGE } from "../web/page";
import { failureReason, ROUTES } from "./handlers";
import type { Answer, ServiceContext } from "./handlers";

export interface Service { url: string; port: number; stop(): Promise<void> }

class BodyTooLarge extends Error {}

/** Every answer's headers. No Access-Control-* header is ever set, so no other origin may read an answer. */
function reply(a: Answer): Response {
  return new Response(JSON.stringify(a.body), {
    status: a.status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cross-origin-resource-policy": "same-origin",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    },
  });
}
const refused = (status: number, ...reasons: string[]): Response => reply({ status, body: { ok: false, reasons } });

/** The body's text, counted as it arrives: BodyTooLarge past 1 MiB whatever Content-Length said. */
async function readText(req: Request): Promise<string> {
  if (req.body === null) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return new TextDecoder().decode(all);
}

/** The graph page and its two files: constants under the page's policy, whatever the catalogue holds. */
const PAGE_FILES: Record<string, { type: string; body: (assets: () => Promise<{ js: string; css: string }>) => Promise<string> }> = {
  "/": { type: "text/html; charset=utf-8", body: async () => PAGE },
  "/app.js": { type: "text/javascript; charset=utf-8", body: async (a) => (await a()).js },
  "/app.css": { type: "text/css; charset=utf-8", body: async (a) => (await a()).css },
};
const pageReply = (type: string, body: string): Response => new Response(body, {
  headers: { "content-type": type, "content-security-policy": CSP, "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "same-origin" },
});

const hostOf = (bind: string, port: number): string => (bind.includes(":") ? `[${bind}]:${port}` : `${bind}:${port}`);

/** Starts the service, or throws ConfigError listing every startup problem. */
export function startService(config: PivotConfig, opts: { env?: Record<string, string | undefined>; goalModel?: GoalModel | null } = {}): Service {
  const env = opts.env ?? process.env;
  const problems = startupProblems(config, env);
  if (problems.length > 0) throw new ConfigError(problems.join("; "));
  const tokens = config.server.tokens.map((t) => ({ name: t.name, value: env[t.env]!, run: t.run }));
  const loopback = isLoopback(config.server.bind);

  // the names this service answers to, known once the socket is bound; sources and the model may not point at any of them
  let own: string[] = [];
  const refuse_hosts = (): readonly string[] => own;

  const registry = Registry.load(config.roots);
  const observables = new Observables(registry.types());
  let secrets: Secrets;
  try {
    secrets = new Secrets(env, config.secrets_file);
  } catch (err) {
    throw new ConfigError((err as Error).message);
  }
  const pool = new ConnectorPool({ secrets, observables, refuse_hosts });
  let model: GoalModel | null;
  try {
    model = opts.goalModel !== undefined ? opts.goalModel : config.model === null ? null : chatModel(config.model, { secrets, refuse_hosts });
  } catch (err) {
    throw new ConfigError(`model: ${(err as Error).message}`);
  }

  let run: RunDeps | null = null;
  if (config.run.enabled) {
    mkdirSync(config.data_dir, { recursive: true, mode: 0o700 });
    const manifests: Record<string, Json> = {};
    for (const m of registry.manifests()) manifests[`${m.kind}:${m.id}`] = m.hash;
    const log = RunLog.open(join(config.data_dir, "run-log.sqlite"), { version: VERSION, manifests });
    run = { registry, pool, observables, log, results: config.run.keep_results ? new ResultStore(join(config.data_dir, "results")) : null, budgets: { ...config.run.budgets } };
  }
  const ctx: ServiceContext = { config, registry, observables, deps: { registry, pool, observables }, run, model, inFlight: { n: 0 }, goalsInFlight: { n: 0 } };

  // bundled on first use; a failed build is tried again
  let assets: Promise<{ js: string; css: string }> | null = null;
  const built = (): Promise<{ js: string; css: string }> => {
    assets ??= buildApp().catch((err: unknown) => { assets = null; throw err; });
    return assets;
  };

  let origin = "";
  let hosts: string[] = [];
  async function handle(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    const file = Object.hasOwn(PAGE_FILES, path) ? PAGE_FILES[path]! : null;
    const who = admit(req, { origin, hosts, loopback }, tokens);
    // the page and its files carry no data and need no token; the Host, Origin and method rules still hold for them
    if ("status" in who && !(file !== null && who.status === 401)) return refused(who.status, who.reason);
    if (file !== null) {
      if (req.method !== "GET") return refused(405, `${req.method} is not answered at ${path}`);
      try {
        return pageReply(file.type, await file.body(built));
      } catch (err) {
        return refused(500, failureReason(ctx, err, tokens.map((t) => t.value)));
      }
    }
    if ("status" in who) return refused(who.status, who.reason);
    const route = Object.hasOwn(ROUTES, path) ? ROUTES[path]! : null;
    // with run off, its routes are not there at all
    if (route === null || (route.needsRun && run === null)) return refused(404, "not found");
    if (route.method !== req.method) return refused(405, `${req.method} is not answered at ${path}`);
    if (route.needsRun && !who.run) return refused(403, "this token may plan but not run");
    try {
      let body: Json = null;
      if (req.method === "POST") {
        const text = await readText(req);
        try {
          body = JSON.parse(text) as Json;
        } catch {
          return refused(400, "the body is not JSON");
        }
      }
      return reply(await route.handle(ctx, body, who));
    } catch (err) {
      if (err instanceof BodyTooLarge) return refused(413, "the body is larger than 1 MiB");
      return refused(500, failureReason(ctx, err, tokens.map((t) => t.value)));
    }
  }

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ hostname: config.server.bind, port: config.server.port, fetch: handle });
  } catch (err) {
    run?.log.close();
    pool.closeAll();
    throw err;
  }
  const port = server.port!;
  const local = hostOf(config.server.bind, port);
  hosts = loopback ? [local] : [...config.server.hosts];
  own = [...new Set([...hosts, local, `127.0.0.1:${port}`])];
  origin = `http://${hosts[0]!}`;

  return {
    url: origin, port,
    async stop() {
      try {
        await server.stop(true);
      } finally {
        pool.closeAll();
        run?.log.close();
      }
    },
  };
}
