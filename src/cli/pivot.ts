#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// The command line: JSON on stdout, reasons on stderr; exit 0 done, 1 a refusal or a failed check, 2 usage or configuration.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../base/canonical";
import { Observables } from "../catalogue/observables";
import { Registry } from "../catalogue/registry";
import { describeOf } from "../catalogue/describe";
import type { CommandShape } from "../catalogue/describe";
import { catalogueOf, catalogueSnapshot, clashingIds } from "../catalogue/views";
import { ConnectorPool } from "../connectors";
import { proposeGoals } from "../goals/goals";
import { chatModel } from "../goals/model";
import { followRoutes } from "../plan/follow";
import type { HopRun } from "../plan/follow";
import { explore, EXPLORE_CAPS } from "../plan/explore";
import type { ExploreLimits, ExploreSort, ExploreStart } from "../plan/explore";
import { renderPivot } from "../plan/render";
import { planRoutes } from "../plan/search";
import type { Goal, PlanInput, SearchLimits, Start } from "../plan/search";
import { checkWindow } from "../plan/window";
import { LogBusyError, RunLog } from "../run/log";
import { ResultStore } from "../run/results";
import { MAX_WHY, runLogged } from "../run/run";
import type { Spent } from "../run/run";
import type { RunDeps, RunResult } from "../run/run";
import { verifyLog } from "../run/verify";
import { Secrets, SecretError } from "../secrets";
import { startService } from "../service/app";
import { ConfigError, loadConfig } from "../service/config";
import type { PivotConfig } from "../service/config";
import type { TimeWindow } from "../types";
import { VERSION } from "../version";

type Kind = "value" | "many" | "flag";
/** `emits` is the schema of the document a command prints, when it has one. */
interface Command { options: Record<string, Kind>; positional?: string; summary: string; emits?: string }

const WINDOW_OPTIONS: Record<string, Kind> = { "--from": "value", "--to": "value" };
const PLAN_OPTIONS: Record<string, Kind> = {
  "--start": "many", "--goal": "many", ...WINDOW_OPTIONS, "--max-hops": "value", "--allow-unconfirmed": "flag",
};
const ROUTES_OPTIONS: Record<string, Kind> = { ...PLAN_OPTIONS, "--sort": "value", "--max": "value" };
const RENDER_OPTIONS: Record<string, Kind> = { "--pivot": "value", "--value": "value", ...WINDOW_OPTIONS };

const COMMANDS: Record<string, Command> = {
  serve: { options: { "--port": "value" }, summary: "serve the HTTP API (and the page) until interrupted" },
  catalogue: { options: { "--json": "flag", "--date": "value" }, summary: "print the catalogue; with --json, the library-catalogue/1 snapshot (--date <YYYY-MM-DD>)", emits: "library-catalogue/1" },
  describe: { options: { "--json": "flag" }, summary: "print what pivot emits, as library-describe/1", emits: "library-describe/1" },
  check: { options: {}, summary: "check the manifests; exit 1 when any is refused" },
  routes: { options: ROUTES_OPTIONS, summary: "plan routes from --start <type>[=<value>] to --goal <type> or inventory:<id>" },
  render: { options: RENDER_OPTIONS, summary: "render a pivot's query for a value, contacting nothing" },
  goals: { options: {}, positional: "<question>", summary: "turn a question into proposed goals (needs a model)" },
  run: { options: { ...RENDER_OPTIONS, "--why": "value", "--budget": "value" }, summary: "send one pivot's lookup, logged (needs run.enabled)" },
  follow: { options: { ...PLAN_OPTIONS, "--why": "value" }, summary: "walk the routes, logging every lookup (needs run.enabled)" },
  verify: { options: { "--head": "value" }, summary: "verify the run log's chain; --head is a hash kept earlier" },
};

function usage(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((c) => c.length));
  return [
    `pivot ${VERSION}`,
    "usage: pivot <command> [options]   (every command also takes --config <path>)",
    ...Object.entries(COMMANDS).map(([name, c]) => `  ${name.padEnd(width)}  ${c.summary}`),
    "exit: 0 done, 1 refused or failed, 2 usage or configuration, 3 served with something left out",
  ].join("\n");
}

class Exit extends Error {
  constructor(readonly code: 0 | 1 | 2 | 3, message: string) {
    super(message);
  }
}
const usageError = (message: string): Exit => new Exit(2, `${message}\n${usage()}`);

interface Parsed { opts: Map<string, string[]>; flags: Set<string>; rest: string[] }

function parse(command: Command, args: string[]): Parsed {
  const kinds: Record<string, Kind> = { "--config": "value", ...command.options };
  const opts = new Map<string, string[]>();
  const flags = new Set<string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) { rest.push(a); continue; }
    const kind = Object.hasOwn(kinds, a) ? kinds[a]! : null;
    if (kind === null) throw usageError(`unknown option ${a}`);
    if (kind === "flag") { flags.add(a); continue; }
    const value = args[++i];
    if (value === undefined) throw usageError(`${a} needs a value`);
    const have = opts.get(a) ?? [];
    if (kind === "value" && have.length > 0) throw usageError(`${a} is given twice`);
    opts.set(a, [...have, value]);
  }
  if (command.positional === undefined && rest.length > 0) throw usageError(`unexpected argument ${rest[0]}`);
  return { opts, flags, rest };
}

const one = (p: Parsed, name: string): string | null => p.opts.get(name)?.[0] ?? null;
const need = (p: Parsed, name: string): string => {
  const v = one(p, name);
  if (v === null) throw usageError(`${name} is required`);
  return v;
};
function whole(p: Parsed, name: string): number | null {
  const v = one(p, name);
  if (v === null) return null;
  if (!/^\d{1,9}$/.test(v)) throw usageError(`${name} must be a whole number`);
  return Number(v);
}

function windowOf(p: Parsed): TimeWindow {
  const w = checkWindow({ from: one(p, "--from"), to: one(p, "--to") });
  if (typeof w === "string") throw new Exit(2, w);
  return w;
}

const goalsOf = (p: Parsed): Goal[] =>
  (p.opts.get("--goal") ?? []).map((g) => (g.startsWith("inventory:") ? { kind: "inventory", inventory: g.slice("inventory:".length) } : { kind: "type", type: g }));

function planOf(p: Parsed): PlanInput {
  const starts: Start[] = (p.opts.get("--start") ?? []).map((s) => {
    const at = s.indexOf("=");
    if (at < 1) throw usageError(`--start takes type=value, not ${s}`);
    return { type: s.slice(0, at), value: s.slice(at + 1) };
  });
  const goals = goalsOf(p);
  if (starts.length === 0) throw usageError("at least one --start is required");
  if (goals.length === 0) throw usageError("at least one --goal is required");
  const limits: Partial<SearchLimits> = {};
  const hops = whole(p, "--max-hops");
  if (hops !== null) limits.max_hops = hops;
  if (p.flags.has("--allow-unconfirmed")) limits.allow_unconfirmed = true;
  return { starts, goals, window: windowOf(p), ...(Object.keys(limits).length > 0 ? { limits } : {}) };
}

/** True when every --start is type=value: `routes` then prints today's plan, with the explorer's beside it when --sort or --max is given. */
const everyStartHasValue = (p: Parsed): boolean => (p.opts.get("--start") ?? []).every((s) => s.includes("="));

/** The explorer's input for `routes`: --start type or type=value, --sort, --max; a limit out of range is explore's refusal. */
function exploreOf(p: Parsed, clampHops: boolean): { starts: ExploreStart[]; goals: Goal[]; window: TimeWindow; sort: ExploreSort; limits: Partial<ExploreLimits> } {
  const sortGiven = one(p, "--sort");
  if (sortGiven !== null && sortGiven !== "hops" && sortGiven !== "cost") throw usageError("--sort takes hops or cost");
  const max = whole(p, "--max");
  const starts: ExploreStart[] = (p.opts.get("--start") ?? []).map((s) => {
    const at = s.indexOf("=");
    if (at === 0 || s === "") throw usageError(`--start takes type or type=value, not ${s}`);
    return at < 0 ? { type: s } : { type: s.slice(0, at), value: s.slice(at + 1) };
  });
  const goals = goalsOf(p);
  if (starts.length === 0) throw usageError("at least one --start is required");
  if (goals.length === 0) throw usageError("at least one --goal is required");
  const limits: Partial<ExploreLimits> = {};
  const hops = whole(p, "--max-hops");
  // with values an old command never starts failing: its --max-hops is clamped, as planRoutes clamps it
  if (hops !== null) limits.max_hops = clampHops ? Math.max(1, Math.min(hops, EXPLORE_CAPS.max_hops)) : hops;
  if (max !== null) limits.max_routes = max;
  if (p.flags.has("--allow-unconfirmed")) limits.allow_unconfirmed = true;
  return { starts, goals, window: windowOf(p), sort: sortGiven === "cost" ? "cost" : "hops", limits };
}

/** The commands as describe lists them: each with its option names, and an example where one needs no data. */
const commandShapes = (): CommandShape[] => Object.entries(COMMANDS).map(([name, c]) => ({
  name, arguments: [...Object.keys(c.options).filter((o) => o !== "--json").map((o) => o.slice(2)), ...(c.positional === undefined ? [] : [c.positional.replace(/[<>]/g, "")])],
  emits: c.emits ?? null, example: c.emits === undefined ? null : [name, "--json"],
}));

const print = (x: unknown): void => { process.stdout.write(`${JSON.stringify(x, null, 2)}\n`); };

/** The pieces every command that reads the catalogue needs. */
function open(config: PivotConfig): { registry: Registry; observables: Observables; secrets: Secrets; pool: ConnectorPool } {
  const registry = Registry.load(config.roots);
  const observables = new Observables(registry.types());
  let secrets: Secrets;
  try {
    secrets = new Secrets(process.env, config.secrets_file);
  } catch (err) {
    throw new Exit(2, (err as Error).message);
  }
  return { registry, observables, secrets, pool: new ConnectorPool({ secrets, observables }) };
}

const logPath = (config: PivotConfig): string => join(config.data_dir, "run-log.sqlite");

async function withRun<T>(config: PivotConfig, f: (deps: RunDeps) => Promise<T>): Promise<T> {
  if (!config.run.enabled) throw new Exit(2, "run is not enabled (set run.enabled)");
  const { registry, observables, pool } = open(config);
  mkdirSync(config.data_dir, { recursive: true, mode: 0o700 });
  const manifests: Record<string, Json> = {};
  for (const m of registry.manifests()) manifests[`${m.kind}:${m.id}`] = m.hash;
  let log: RunLog;
  try {
    log = RunLog.open(logPath(config), { version: VERSION, manifests });
  } catch (err) {
    pool.closeAll();
    if (err instanceof LogBusyError) throw new Exit(1, "the log is in use by another process (stop the service, or call its run endpoint)");
    throw err;
  }
  try {
    return await f({ registry, pool, observables, log, results: config.run.keep_results ? new ResultStore(join(config.data_dir, "results")) : null, budgets: { ...config.run.budgets } });
  } finally {
    pool.closeAll();
    log.close();
  }
}

const whyOf = (p: Parsed): string => {
  const why = need(p, "--why");
  if (why.length > MAX_WHY) throw usageError(`--why is at most ${MAX_WHY} characters`);
  return why;
};

/** A run's result: printed, and exit 1 unless it was done. */
function runOutcome(r: RunResult): Exit {
  print({ ok: r.status === "done", ...r });
  return new Exit(r.status === "done" ? 0 : 1, r.status === "done" ? "" : r.status === "refused" ? r.reasons.join("\n") : r.status === "failed" ? r.error : `needs a budget: ${r.unit}`);
}

async function execute(name: string, p: Parsed, config: PivotConfig): Promise<Exit> {
  switch (name) {
    case "serve": {
      const port = whole(p, "--port");
      const service = startService(port === null ? config : { ...config, server: { ...config.server, port } });
      print({ url: service.url });
      await new Promise<void>((done) => {
        for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => done());
      });
      await service.stop();
      return new Exit(0, "");
    }
    case "catalogue": {
      const taken = one(p, "--date");
      if (taken !== null && !p.flags.has("--json")) throw usageError("--date goes with --json");
      const { registry, pool } = open(config);
      pool.closeAll();
      if (p.flags.has("--json")) {
        let doc;
        try {
          doc = catalogueSnapshot(registry, taken ?? undefined);
        } catch (err) {
          if (err instanceof RangeError) throw new Exit(2, err.message);
          throw err;
        }
        print(doc);
        const refused = registry.problems.length;
        const clashing = clashingIds(registry);
        const left = [
          ...(refused === 0 ? [] : [`${refused} manifest problem${refused === 1 ? "" : "s"}: what was refused is not in the snapshot (see pivot check)`]),
          ...(clashing.length === 0 ? [] : [`left out, an id that two of an inventory, a pivot and a playbook hold: ${clashing.join(", ")}`]),
        ];
        return left.length === 0 ? new Exit(0, "") : new Exit(3, left.join("\n"));
      }
      print({ ok: true, ...catalogueOf(registry) });
      return new Exit(0, "");
    }
    case "check": {
      const { registry, pool } = open(config);
      pool.closeAll();
      const cat = catalogueOf(registry);
      const problems = registry.problems.map((x) => `${x.path}: ${x.error}`);
      const warnings = cat.adapters.filter((a) => a.purpose === "").map((a) => `adapter ${a.id} has no purpose`);
      print({ ok: problems.length === 0, problems, warnings });
      return new Exit(problems.length === 0 ? 0 : 1, problems.join("\n"));
    }
    case "routes": {
      const { registry, observables, pool } = open(config);
      pool.closeAll();
      try {
        if (everyStartHasValue(p)) {
          const input = planOf(p);
          const plan = exploreOf(p, true);
          const old = planRoutes(registry, observables, input);
          // today's bytes unless the explorer is asked for (--sort or --max)
          if (one(p, "--sort") === null && one(p, "--max") === null) print({ ok: true, ...old });
          else print({ ok: true, ...old, explore: explore(registry, observables, plan) });
        } else {
          print({ ok: true, explore: explore(registry, observables, exploreOf(p, false)) });
        }
      } catch (err) {
        if (err instanceof RangeError) return new Exit(1, err.message);
        throw err;
      }
      return new Exit(0, "");
    }
    case "render": {
      const deps = open(config);
      try {
        const r = await renderPivot(deps, { pivot: need(p, "--pivot"), value: need(p, "--value"), window: windowOf(p) });
        print(r);
        return new Exit(r.ok ? 0 : 1, r.ok ? "" : r.reasons.join("\n"));
      } finally {
        deps.pool.closeAll();
      }
    }
    case "goals": {
      if (p.rest.length !== 1) throw usageError("goals takes one question, in quotes");
      if (config.model === null) return new Exit(1, "no model is configured for goals (set model in the configuration)");
      const { registry, observables, secrets, pool } = open(config);
      pool.closeAll();
      let model;
      try {
        model = chatModel(config.model, { secrets });
      } catch (err) {
        throw new Exit(2, `model: ${(err as Error).message}`);
      }
      const r = await proposeGoals({ registry, observables, model }, { question: p.rest[0]! });
      print(r.ok ? { ok: true, proposal: r.proposal } : r);
      return new Exit(r.ok ? 0 : 1, r.ok ? "" : r.reasons.join("\n"));
    }
    case "run": {
      const why = whyOf(p);
      const budget = whole(p, "--budget");
      const input = { pivot: need(p, "--pivot"), value: need(p, "--value"), window: windowOf(p) };
      return withRun(config, async (deps) => runOutcome(await runLogged(deps, { ...input, why, caller: "cli", budget })));
    }
    case "follow": {
      const why = whyOf(p);
      const input = planOf(p);
      return withRun(config, async (deps) => {
        try {
          const spent: Spent = new Map(); // one tally for the whole follow: the ceiling caps its total
          const r = await followRoutes<HopRun & { query: string | null }>(deps.registry, deps.observables, input, async (hop, value) => {
            const run = await runLogged(deps, { pivot: hop.pivot, value, window: input.window, why: `${why} — ${hop.title}`.slice(0, MAX_WHY), caller: "cli", spent });
            switch (run.status) {
              case "done": return { status: "done", query: run.query, coverage: run.coverage, columns: run.columns, rows: run.data };
              case "failed": return { status: "failed", query: run.query };
              default: return { status: run.status, query: null };
            }
          });
          print({ ok: true, ...r });
          return new Exit(0, "");
        } catch (err) {
          if (err instanceof RangeError) return new Exit(1, err.message);
          throw err;
        }
      });
    }
    case "verify": {
      const path = logPath(config);
      if (!existsSync(path)) return new Exit(1, `no run log at ${path}`);
      const report = verifyLog(path, { results: config.run.keep_results ? join(config.data_dir, "results") : null, head: one(p, "--head") });
      process.stdout.write(`${report.line}\n`);
      return new Exit(report.ok ? 0 : 1, "");
    }
  }
  throw usageError(`unknown command ${name}`);
}

async function main(argv: string[]): Promise<Exit> {
  const [name, ...args] = argv;
  if (name === undefined || name === "--help" || name === "-h" || name === "help") {
    if (name === undefined) return new Exit(2, usage());
    process.stdout.write(`${usage()}\n`);
    return new Exit(0, "");
  }
  if (!Object.hasOwn(COMMANDS, name)) return usageError(`unknown command ${name}`);
  let parsed: Parsed;
  try {
    parsed = parse(COMMANDS[name]!, args);
  } catch (err) {
    if (err instanceof Exit) return err;
    throw err;
  }
  // describe reads nothing of this machine, so it is answered before any configuration is
  if (name === "describe") {
    print(describeOf(commandShapes()));
    return new Exit(0, "");
  }
  let config: PivotConfig;
  try {
    const path = one(parsed, "--config");
    config = loadConfig(path === null ? {} : { path });
  } catch (err) {
    if (err instanceof ConfigError) return new Exit(2, err.message);
    throw err;
  }
  try {
    return await execute(name, parsed, config);
  } catch (err) {
    if (err instanceof Exit) return err;
    if (err instanceof ConfigError || err instanceof SecretError) return new Exit(2, err.message);
    if (err instanceof LogBusyError) return new Exit(1, "the log is in use by another process (stop the service, or call its run endpoint)");
    throw err;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (r) => {
      if (r.message !== "") process.stderr.write(`${r.message}\n`);
      process.exit(r.code);
    },
    (err: unknown) => {
      process.stderr.write(`pivot: ${(err instanceof Error ? err.message : String(err)).split("\n")[0]}\n`);
      process.exit(1);
    },
  );
}
