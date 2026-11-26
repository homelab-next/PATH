# pivot

Routes between the data you have and the answers you want.

An analyst, or an agent working for one, holds a few values (an address, an account, a host name) and wants an answer ("is this device one of ours?", "who used this address last week?"). The data that answers it is spread over sources that each speak their own dialect.

- pivot holds a catalogue of **adapters** (a source: what it is, how it is reached, what goes in and out, what it is for, its fields), **pivots** (one lookup: a value of one type in, values of another type out) and **inventories** (a list that says whether a value belongs).
- Given starting values and goals, it returns the **routes** between them: which lookups, in which order, at what cost, and what an empty answer along each would prove.
- By default it only plans. It renders the exact query a lookup would send (with the source named by its id where its address would be), says whether the guard allows it, and sends nothing.
- An opt-in `run` sends one lookup, or follows routes, and writes every query to its own append-only, hash-chained log before the source is contacted. `verify` checks that log.
- It has an HTTP API (loopback by default), a command line, and a library entry point. The service never takes query text from a caller: only pivots the catalogue's owner wrote.

The design is in `docs/design.md`. What the service relies on, and what it does not do, is in `docs/security-notes.md`.

## Install and test

pivot is TypeScript on Bun with no runtime dependencies.

```sh
bun install
bun test
bun run typecheck
```

## A five-minute tour

The repository's `sample/` is a small invented network. With no configuration file, pivot uses it as a trusted root. Write its data first (it is not committed):

```sh
bun run sample:data
```

What is in the catalogue, and whether every manifest loads:

```sh
bun run pivot catalogue
bun run pivot check
```

Plan routes from an address to the asset list ("is it one of ours?") and to accounts. `--start` and `--goal` repeat; a goal is a type, or `inventory:<id>`:

```sh
bun run pivot routes --start address=192.0.2.10 --goal inventory:assets --goal account
```

Render the lookup a pivot would send, contacting nothing. A value that is not of the pivot's type is refused, with the reason, and exit 1:

```sh
bun run pivot render --pivot address_to_asset --value 192.0.2.10
bun run pivot render --pivot address_to_domains --value 192.0.2.10 --from 2026-11-16T00:00:00.000Z --to 2026-11-23T00:00:00.000Z
```

Turn a question into proposed goals (needs a `model`, see below; the model proposes and a deterministic check against the catalogue disposes):

```sh
bun run pivot goals "is 192.0.2.10 one of ours?"
```

Serve the HTTP API on `127.0.0.1:4750` until interrupted. It prints one line, `{ "url": ... }`:

```sh
bun run pivot serve
bun run pivot serve --port 4801
```

Every command takes `--config <path>`, prints JSON on stdout and reasons on stderr, and exits `0` on success, `1` on a refusal or a failed check, `2` on bad usage or configuration. `pivot` can also be run as `bun run src/cli/pivot.ts`.

### Run: off by default

`run` and `follow` send queries to sources. They need `run.enabled: true` in the configuration and refuse with exit 2 and `run is not enabled (set run.enabled)` otherwise. With it on:

```sh
bun run pivot run --pivot address_to_asset --value 192.0.2.10 --why "is it ours"
bun run pivot follow --start address=203.0.113.250 --goal inventory:assets --why "is it ours"
bun run pivot verify
```

`verify` prints one line, for example `3 entries, chain intact, head 1a2b3c4d5e6f`, and exits 1 when the chain, a gap, a double result or a kept result does not check. A chain cannot show that the end was cut off, so keep a head hash somewhere else (the service's `GET /v1/log` gives it) and check it with `pivot verify --head <hash>`. `verify` reads a copy of the file's bytes: a copy taken in the middle of a commit, or after a crash that left a journal beside the file, can fail, and passes again once the writer is idle or the log has been reopened.

`run` and `follow` open the same log file as the service, which has one writer. While the service runs they are refused with `the log is in use by another process (stop the service, or call its run endpoint)`. `run` also takes `--budget <n>` for a lookup that costs something, up to the ceiling in `run.budgets`.

## Configuration

One YAML file. It is `--config <path>`, else `$PIVOT_CONFIG`, else `~/.config/pivot/config.yaml`, else the defaults below. A key that is not listed is refused by name. A relative path is relative to the file; `~` is the home folder.

```yaml
data_dir: ~/.local/share/pivot     # default: $XDG_DATA_HOME/pivot. Holds run-log.sqlite and results/
roots:                             # default: the repository's sample, trusted
  - path: ./my-adapters
    trusted: false                 # default false. Only a trusted root may add playbooks and inventories
    credentials: []                # names of credentials this root's sources may use
secrets_file: ~/.config/pivot/secrets.yaml   # default: that file if it exists, else none
server:
  bind: 127.0.0.1                  # default
  port: 4750                       # default; 0 picks a free port
  allow_lan: false                 # a bind off loopback needs this, a token and hosts
  hosts: []                        # the host:port names the service answers to on a LAN
  tokens: []                       # [{ name: ci, env: PIVOT_TOKEN_CI, run: false }]
run:
  enabled: false                   # default: plan only
  keep_results: true               # false keeps only each result's hash
  budgets: {}                      # a ceiling per cost unit, e.g. { lookups: 10 }; see "What a ceiling caps"
  parallel: 2                      # run and follow requests at once
model:                             # default: none (plan-goals answers 501)
  base_url: http://127.0.0.1:1234/v1
  model: a-model-name
  credential: null                 # a name in the secrets file
  timeout_ms: 30000
  allow_remote: false              # a model off this machine is refused unless true
```

**What a ceiling caps.** A lookup whose pivot costs something (weight above zero) runs only when its cost fits under `run.budgets[unit]`; a unit with no ceiling runs nothing. The cost is the larger of the pivot's declared weight and the source's estimate. One `run` call is capped at the ceiling (or at its `--budget`/`budget`, if lower). One `follow` call is capped at the ceiling **in total**: its lookups share one tally per unit, and once the next would pass the ceiling it answers "needs a budget" for that hop. The ceiling does not limit separate calls: each `run` and each `follow` starts again from zero, and so does each process. Asking a source for an estimate (a Trino `EXPLAIN`) is logged but not counted. Lookups that cost nothing are limited only by the follow's 50-lookup cap.

Tokens are read from the environment variable named by `env`, must be at least 32 characters, and a token with `run: false` may plan but not run.

## Writing an adapter

An adapter is a source manifest plus the pivots and inventories that use it. Put them in a root folder (`sources/*.yaml`, `pivots.yaml`, `types.yaml`, `inventories/*.yaml`) and name that folder under `roots`. The sample's `sources/assets.yaml`:

```yaml
kind: source
id: assets
title: Asset list
connector: files            # files, sql, http or trino
location: ../data
marking: "TLP:GREEN"
where: machine
purpose: Says whether a host or address is one the organisation owns.   # at most 400 characters
answers:                                                                # at most 8 lines of 200
  - is this address one of ours
tables:
  - name: assets
    about: One row per internal host.
    file: assets.csv
    format: csv
    columns:
      - { name: asset, type: asset, meaning: The host's registered name. }
      - { name: address, type: address, meaning: The address it was issued. }
```

A pivot is one lookup over it, in `pivots.yaml`. `{value}` is bound, never pasted into the text; a window is `{window.from}` and `{window.to}`:

```yaml
kind: pivots
pivots:
  - id: address_to_asset
    title: Asset with the address, by asset list
    answers: which asset holds this address
    from: address
    to: asset
    source: assets
    query: "select asset from assets where address = {value}"
    inventory: assets
    empty_means: proven-negative
    yields: { asset: asset }
```

An inventory says what a list holds and whether it is complete:

```yaml
kind: inventory
id: assets
title: Asset list
holds: asset
scope: internal hosts
complete: true
basis: Every internal host is entered by hand before it is given an address.
derived: false
```

An empty answer is a proven negative only when the pivot's `empty_means` is `proven-negative`, the inventory it names is complete, and the source reported full coverage. Anything else is "not seen". Run `pivot check` after editing; it lists every manifest that does not load, and warns about adapters with no `purpose`, which a planner needs in order to match a question to them. Text from a root that is not trusted is withheld from any model.

## As a library

```ts
import { Registry, Observables, ConnectorPool, Secrets, planRoutes, renderPivot } from "pivot";

const registry = Registry.load([{ path: "./sample", trusted: true, credentials: [] }]);
const observables = new Observables(registry.types());
const window = { from: null, to: null };

const plan = planRoutes(registry, observables, {
  starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "inventory", inventory: "assets" }], window,
});
const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
const query = await renderPivot({ registry, pool, observables }, { pivot: "address_to_asset", value: "192.0.2.10", window });
pool.closeAll();
console.log(plan.goals[0]?.routes.length, query.ok && query.text);
```

Planning and rendering are pure: they contact nothing and write nothing. `followRoutes` takes an executor, so whoever calls decides custody; pivot's own is `runLogged` with `RunLog`. `pivot/web` is the browser-safe part (layout, DOM and SVG builders). Deep paths such as `pivot/guard/sqlguard` resolve too. A project can depend on a tag by git, for example `"pivot": "github:<owner>/pivot#v0.1.0"`.

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.
