// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GoalModel } from "../../src/goals/model";
import { loadConfig } from "../../src/service/config";
import type { PivotConfig } from "../../src/service/config";
import { startService } from "../../src/service/app";
import { sampleDeps } from "./sample-deps";

export interface ServedToken { name: string; value: string; run: boolean }
export interface ServedOptions {
  run?: boolean;
  budgets?: Record<string, number>;
  parallel?: number;
  tokens?: ServedToken[];
  goalModel?: GoalModel | null;
  /** The port to bind (default 0: a free one). */
  port?: number;
  /** Changes the sample's manifests before the service loads them. */
  edit?: (root: string) => void;
}
/** Parsed JSON, read loosely by the tests. */
export type Body = Record<string, any>;
export interface Served {
  url: string;
  port: number;
  dataDir: string;
  root: string;
  config: PivotConfig;
  get(path: string, headers?: Record<string, string>): Promise<Body>;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<Body>;
  /** The raw answer, for status and header checks. */
  request(path: string, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
}

/** A service on 127.0.0.1 (port 0 unless given) over the sample, with its data generated and its reputation fixture running. */
export function served(opts: ServedOptions = {}): Served {
  const dir = mkdtempSync(join(tmpdir(), "served-"));
  const sample = sampleDeps(dir);
  opts.edit?.(sample.root);
  const home = join(dir, "home");
  const dataDir = join(dir, "data-dir");
  const env: Record<string, string> = {};
  const base = loadConfig({ env: {}, home });
  const config: PivotConfig = {
    ...base,
    data_dir: dataDir,
    roots: [{ path: sample.root, trusted: true, credentials: [] }],
    server: {
      ...base.server, port: opts.port ?? 0,
      tokens: (opts.tokens ?? []).map((t) => {
        const name = `PIVOT_TOKEN_${t.name.toUpperCase()}`;
        env[name] = t.value;
        return { name: t.name, env: name, run: t.run };
      }),
    },
    run: { ...base.run, enabled: opts.run ?? false, budgets: opts.budgets ?? {}, parallel: opts.parallel ?? base.run.parallel },
  };
  let service: ReturnType<typeof startService>;
  try {
    service = startService(config, { env, ...(opts.goalModel !== undefined ? { goalModel: opts.goalModel } : {}) });
  } catch (err) {
    sample.close();
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  const request = (path: string, init?: RequestInit): Promise<Response> => fetch(`${service.url}${path}`, init);
  const read = async (res: Response): Promise<Body> => (await res.json()) as Body;
  return {
    url: service.url, port: service.port, dataDir, root: sample.root, config,
    get: async (path, headers = {}) => read(await request(path, { headers })),
    post: async (path, body, headers = {}) =>
      read(await request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })),
    request,
    async stop() {
      await service.stop();
      sample.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
