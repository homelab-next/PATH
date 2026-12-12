// SPDX-License-Identifier: Apache-2.0
// The service's settings: one YAML file, every key checked, nothing unknown accepted.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isPlainObject } from "../base/canonical";
import type { Schema } from "../base/schema";
import { validate } from "../base/schema";
import { parseYamlBounded } from "../base/yaml";
import type { RootConfig } from "../catalogue/roots";
import type { ModelConfig } from "../goals/model";

export interface TokenConfig { name: string; env: string; run: boolean }
export interface PivotConfig {
  /** The file the settings came from, or null when the defaults were used. */
  path: string | null; data_dir: string; roots: RootConfig[]; secrets_file: string | null;
  server: { bind: string; port: number; allow_lan: boolean; hosts: string[]; tokens: TokenConfig[] };
  run: { enabled: boolean; keep_results: boolean; budgets: Record<string, number>; parallel: number };
  model: ModelConfig | null;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const DEFAULT_PORT = 4750;
export const DEFAULT_BIND = "127.0.0.1";
export const DEFAULT_PARALLEL = 2;
export const DEFAULT_MODEL_TIMEOUT_MS = 30_000;

const NAME = "^[A-Za-z0-9_.-]{1,64}$";
const CONFIG_SCHEMA: Schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    data_dir: { type: "string", minLength: 1 },
    roots: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["path"],
        properties: { path: { type: "string", minLength: 1 }, trusted: { type: "boolean" }, credentials: { type: "array", items: { type: "string", minLength: 1 } } },
      },
    },
    secrets_file: { type: "string", minLength: 1 },
    server: {
      type: "object",
      additionalProperties: false,
      properties: {
        bind: { type: "string", minLength: 1 },
        port: { type: "integer", minimum: 0, maximum: 65535 },
        allow_lan: { type: "boolean" },
        hosts: { type: "array", items: { type: "string", minLength: 1 } },
        tokens: {
          type: "array",
          items: {
            type: "object", additionalProperties: false, required: ["name", "env", "run"],
            properties: { name: { type: "string", pattern: NAME }, env: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]*$" }, run: { type: "boolean" } },
          },
        },
      },
    },
    run: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        keep_results: { type: "boolean" },
        budgets: { type: "object", additionalProperties: { type: "number", minimum: 0 } },
        parallel: { type: "integer", minimum: 1 },
      },
    },
    model: {
      type: "object",
      additionalProperties: false,
      required: ["base_url", "model"],
      properties: {
        base_url: { type: "string", minLength: 1 }, model: { type: "string", minLength: 1 }, credential: { type: "string", minLength: 1 },
        timeout_ms: { type: "integer", minimum: 1 }, allow_remote: { type: "boolean" },
      },
    },
  },
};

const expandHome = (p: string, home: string): string => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);

/** Reads the file and returns its top-level keys; a key with nothing after it counts as not given. */
function readFile(path: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = parseYamlBounded(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ConfigError(`${path}: cannot be read as YAML: ${(err as Error).message.split("\n")[0]}`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (!isPlainObject(parsed)) throw new ConfigError(`${path}: must be a mapping of settings`);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) if (v !== null) out[k] = v;
  return out;
}

interface Given {
  data_dir?: string; roots?: { path: string; trusted?: boolean; credentials?: string[] }[]; secrets_file?: string;
  server?: { bind?: string; port?: number; allow_lan?: boolean; hosts?: string[]; tokens?: TokenConfig[] };
  run?: { enabled?: boolean; keep_results?: boolean; budgets?: Record<string, number>; parallel?: number };
  model?: { base_url: string; model: string; credential?: string; timeout_ms?: number; allow_remote?: boolean };
}

/** PIVOT_CONFIG, else ~/.config/pivot/config.yaml, else defaults: the repo's sample as a trusted root, 127.0.0.1:4750, run off, no model, data_dir $XDG_DATA_HOME/pivot. Unknown keys are refused. */
export function loadConfig(opts: { path?: string; env?: Record<string, string | undefined>; home?: string } = {}): PivotConfig {
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const repoRoot = resolve(import.meta.dir, "..", "..");
  const homeFile = join(home, ".config", "pivot", "config.yaml");

  let path: string | null = null;
  if (opts.path !== undefined) path = resolve(expandHome(opts.path, home));
  else if (env.PIVOT_CONFIG) path = resolve(expandHome(env.PIVOT_CONFIG, home));
  else if (existsSync(homeFile)) path = homeFile;
  if (path !== null && !existsSync(path)) throw new ConfigError(`${path}: no such configuration file`);

  const raw = path === null ? {} : readFile(path);
  const errors = validate(CONFIG_SCHEMA, raw);
  if (errors.length > 0) throw new ConfigError(`${path}: ${errors.map((e) => `${e.path.replace(/^\$\.?/, "") || "file"} ${e.message}`).join("; ")}`);
  const given = raw as Given;

  const base = path === null ? process.cwd() : dirname(path);
  const place = (p: string): string => resolve(base, expandHome(p, home));
  const defaultSecrets = join(home, ".config", "pivot", "secrets.yaml");
  const server = given.server ?? {};
  const run = given.run ?? {};
  const m = given.model;

  return {
    path,
    data_dir: given.data_dir !== undefined ? place(given.data_dir) : join(env.XDG_DATA_HOME ? env.XDG_DATA_HOME : join(home, ".local", "share"), "pivot"),
    roots: given.roots !== undefined
      ? given.roots.map((r) => ({ path: place(r.path), trusted: r.trusted ?? false, credentials: [...(r.credentials ?? [])] }))
      : [{ path: join(repoRoot, "sample"), trusted: true, credentials: [] }],
    secrets_file: given.secrets_file !== undefined ? place(given.secrets_file) : existsSync(defaultSecrets) ? defaultSecrets : null,
    server: {
      bind: server.bind ?? DEFAULT_BIND, port: server.port ?? DEFAULT_PORT, allow_lan: server.allow_lan ?? false,
      hosts: [...(server.hosts ?? [])], tokens: (server.tokens ?? []).map((t) => ({ name: t.name, env: t.env, run: t.run })),
    },
    run: { enabled: run.enabled ?? false, keep_results: run.keep_results ?? true, budgets: { ...(run.budgets ?? {}) }, parallel: run.parallel ?? DEFAULT_PARALLEL },
    model: m === undefined ? null : {
      base_url: m.base_url, model: m.model, credential: m.credential ?? null, timeout_ms: m.timeout_ms ?? DEFAULT_MODEL_TIMEOUT_MS, allow_remote: m.allow_remote ?? false,
    },
  };
}
