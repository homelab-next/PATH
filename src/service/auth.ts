// SPDX-License-Identifier: Apache-2.0
// Who may talk to the service at all, decided before any handler runs; and the settings it refuses to start with.
import { createHash, timingSafeEqual } from "node:crypto";
import type { PivotConfig } from "./config";

export interface Caller { name: string; run: boolean }
export type Refusal = { status: 400 | 401 | 403 | 405 | 413 | 415; reason: string };

export const MAX_BODY_BYTES = 1_048_576;
export const MIN_TOKEN_LENGTH = 32;
/** The binds that are loopback. Anything else is a LAN bind and needs allow_lan, a token and a host list. */
export const LOOPBACK_BINDS: readonly string[] = ["127.0.0.1", "::1"];

export const isLoopback = (bind: string): boolean => LOOPBACK_BINDS.includes(bind);

/** Every reason the configuration may not start a service, in a fixed order. Empty when it may. */
export function startupProblems(config: PivotConfig, env: Record<string, string | undefined>): string[] {
  const { server } = config;
  const out: string[] = [];
  const lan = !isLoopback(server.bind);
  if (lan) {
    if (!server.allow_lan) out.push(`server.bind ${server.bind} is not loopback: set server.allow_lan to true to allow it`);
    if (server.tokens.length === 0) out.push("a service that is not on loopback needs at least one token");
    if (server.hosts.length === 0) out.push("a service that is not on loopback needs server.hosts (the host:port names it answers to)");
  }
  const seenName = new Set<string>();
  const byValue = new Map<string, string>();
  for (const t of server.tokens) {
    if (seenName.has(t.name)) out.push(`two tokens are both named ${t.name}: every token's name must be its own`);
    seenName.add(t.name);
    const value = env[t.env];
    if (value !== undefined && value !== "") {
      const first = byValue.get(value);
      if (first !== undefined && first !== t.name) out.push(`tokens ${first} and ${t.name} have the same value: every token's value must be its own`);
      else byValue.set(value, t.name);
    }
    if (value === undefined || value === "") out.push(`token ${t.name}: the environment variable ${t.env} is not set`);
    else if (value.length < MIN_TOKEN_LENGTH) out.push(`token ${t.name}: the value is under ${MIN_TOKEN_LENGTH} characters`);
  }
  if (lan && config.run.enabled && !server.tokens.some((t) => t.run)) out.push("run.enabled on a service that is not on loopback needs a token with run: true");
  return out;
}

const digest = (s: string): Buffer => createHash("sha256").update(s, "utf8").digest();

/** The token the value is, compared in constant time over SHA-256 digests; every token is compared, so the time does not say which. */
function matchToken(value: string, tokens: readonly { name: string; value: string; run: boolean }[]): Caller | null {
  const given = digest(value);
  let found: Caller | null = null;
  for (const t of tokens) if (timingSafeEqual(given, digest(t.value)) && found === null) found = { name: t.name, run: t.run };
  return found;
}

/**
 * A refusal as { status, reason }, or the caller. In order: the method, the Host (DNS rebinding), the fetch site and the Origin
 * (another page in the person's browser), a POST's type and declared size, then the token.
 */
export function admit(
  req: Request,
  own: { origin: string; hosts: readonly string[]; loopback: boolean },
  tokens: { name: string; value: string; run: boolean }[],
): Caller | Refusal {
  if (req.method !== "GET" && req.method !== "POST") return { status: 405, reason: "only GET and POST are answered" };
  const host = (req.headers.get("host") ?? "").toLowerCase();
  if (!own.hosts.some((h) => h.toLowerCase() === host)) return { status: 403, reason: `this service answers only as ${own.hosts.join(", ")}` };
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return { status: 403, reason: "this service does not answer cross-site requests" };
  const from = req.headers.get("origin");
  // off loopback a proxy that adds TLS may stand in front, and the browser then sends the same listed name over https
  const proxied = !own.loopback && from?.toLowerCase() === `https://${host}`;
  if (from !== null && from !== own.origin && from.toLowerCase() !== `http://${host}` && !proxied) return { status: 403, reason: "this service does not answer requests from another origin" };
  if (req.method === "POST") {
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return { status: 415, reason: "a POST must be application/json" };
    const length = req.headers.get("content-length");
    if (length !== null && Number(length) > MAX_BODY_BYTES) return { status: 413, reason: "the body is larger than 1 MiB" };
  }
  if (own.loopback && tokens.length === 0) return { name: "loopback", run: true };
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer ([^\s]+)$/.exec(auth);
  const caller = m === null ? null : matchToken(m[1]!, tokens);
  return caller ?? { status: 401, reason: "a valid token is needed (Authorization: Bearer <token>)" };
}
