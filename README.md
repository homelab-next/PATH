# PATH

**PATH** (Pivot Analysis & Traversal Hub) finds routes between the data you have and the answers you want. It is a catalogue of data sources and lookups, a query guard, connectors and a route search. Apache-2.0. TypeScript on Bun, no runtime dependencies. This repository was called `pivot` and the code still is: the package, the imports and the `pivot` command.

An analyst, or an agent working for one, holds a few values (an address, an account, a host name) and wants an answer ("is this device one of ours?"). The data that answers it is spread over sources that each speak their own dialect. PATH holds **adapters** (a source and its fields), **pivots** (one lookup: a value of one type in, values of another type out) and **inventories** (a list that says whether a value belongs). Given starting values, or only their types, and goals, it returns the routes between them, ranked, with the cost of each hop and what an empty answer would prove.

## Status

Version 0.18.1. Built and tested:

- The catalogue, with manifests read under size and depth limits, and `catalogue --json` and `describe --json` for other programs.
- Route planning (`routes`) and the route explorer, with a page served by `serve`. The page plans and shows; it runs nothing.
- Rendering the exact query a pivot would send, and the guard's verdict, without sending it.
- An opt-in `run` and `follow` with an append-only, hash-chained log that `verify` checks. Connectors: local SQL, files, HTTP and Trino.
- A generator for an invented company (a lake, a catalogue and ground truth) to practise on.

Not built: running playbooks, cases, accounts, TLS. The first version's goals and non-goals are in `docs/design.md`. Changes by release are in `docs/releases.md`.

## Try it

From a clone, with Bun installed:

```sh
bun install
bun run sample:data
bun run pivot check
bun run pivot routes --start address=192.0.2.10 --goal inventory:assets --goal account
bun run pivot render --pivot address_to_asset --value 192.0.2.10
bun run pivot serve
```

On the shipped `sample/` (a small invented network, trusted by default), `sample:data` writes its data under `sample/data` and exits 0. `check` prints `"ok": true` with no problems and exits 0. `routes` prints JSON with five routes to the asset list and three to an account, exit 0. `render` prints the query it would send, `select asset from assets where address = $value`, with the value bound and nothing sent, exit 0. A value of the wrong type is refused with the reason and exit 1. `serve` prints `{ "url": "http://127.0.0.1:4750" }` and runs until interrupted; open that address in a browser for the explorer page.

Every command takes `--config <path>`, prints JSON on stdout and reasons on stderr, and exits `0` on success, `1` on a refusal or a failed check, `2` on bad usage or configuration, and `3` when `catalogue --json` leaves a refused manifest or a repeated id out. More commands and the `run` setup are in `docs/tour.md`.

## Commands

| Command | What it does |
|---|---|
| `catalogue` | Print the catalogue; with `--json`, the `library-catalogue/1` snapshot. |
| `describe` | Print what PATH emits, as `library-describe/1` (`--json`). |
| `check` | Check every manifest; exit 1 when any is refused. |
| `routes` | Plan routes from `--start` to `--goal` (a type, or `inventory:<id>`). |
| `render` | Show the query a pivot would send for a value; contacts nothing. |
| `goals` | Turn a question into proposed goals (needs a configured model). |
| `serve` | Serve the HTTP API and the explorer page. |
| `run` | Send one lookup, logged (needs `run.enabled`). |
| `follow` | Walk routes, logging every lookup (needs `run.enabled`). |
| `verify` | Check the run log's chain; `--head <hash>` checks a hash kept earlier. |

## What it does not do

By default PATH only plans: it sends nothing to any source. `run` and `follow` are refused unless the configuration sets `run.enabled`, and each query is written to the log before the source is contacted. The service never takes query text from a caller, only pivots the catalogue's owner wrote. It listens on loopback unless you configure otherwise, and has no TLS. What it relies on, and what it does not do, is in `docs/security-notes.md`.

## Where it sits in the family

PATH is the catalogue, query guard, connectors and route search that CASE (Case Analysis & Synthesis Environment) uses; a project can depend on a PATH release tag by git. See the family page: https://github.com/homelab-next/HUB/blob/main/docs/family.md

## Read more

- `docs/tour.md`: the full five-minute tour, the other commands, and how `run` is turned on.
- `docs/explore.md`: the route explorer, its HTTP endpoint and the explorer page.
- `docs/configuration.md`: the configuration file, tokens and budgets.
- `docs/adapters.md`: writing sources, pivots, inventories and field notes.
- `docs/library.md`: using PATH as a library.
- `docs/synthetic-company.md`: the invented company and its layouts (generic, stack, org, insider, evidence, hardened, effects, CTI).
- `docs/design.md`: the design. `docs/security-notes.md`: what the service relies on.
- `docs/plan-json.md`: the `path-plan` document. `docs/releases.md`: changes by release.
- `docs/org-company.md`, `docs/hardening.md`, `docs/effects.md`, `docs/cti.md`: the synthetic company's layers. `docs/plan.md`: the original build plan.

Tests: `bun test` (about nine minutes), and `bun run typecheck`.

Before a push: `tools/check` (the privacy scan, the copies, the suite; `--fast` for the quick part).
Pre-push hook: `tools/install-prepush-hook.sh` (add `--fast` for the quick part).

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.
