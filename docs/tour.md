# A five-minute tour

The repository's `sample/` is a small invented network. With no configuration file, pivot uses it as a trusted root. Write its data first (it is not committed):

```sh
bun run sample:data
```

What is in the catalogue, and whether every manifest loads:

```sh
bun run pivot catalogue
bun run pivot check
```

For another program to read there are two documents. `catalogue --json` prints a `library-catalogue/1` snapshot: every loaded inventory, pivot and playbook (what a task can name) with its kind, title, `sha256`, `action_effect`, `sections` (none) and `status` (`null`: PATH states none), sorted by id, with the type ids in `vocab.types`, the types reached from each by one or more pivots in `vocab.reach`, and a `content_sha256` over everything but itself and `taken` (a date you give with `--date`). It holds no path and no location, and the same manifests give the same bytes. A snapshot of your own roots still names your catalogue's items, so treat it as private. An id that two of those three kinds hold is left out, both items, so that a reference is never ambiguous. It exits 3 when a manifest was refused or an id was left out, naming such ids on standard error. `describe --json` prints `library-describe/1` (the schemas, commands and words) and reads no configuration.

```sh
bun run pivot catalogue --json --date 2026-01-31
bun run pivot describe --json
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

Turn a question into proposed goals (needs a `model`, see `configuration.md`; the model proposes and a deterministic check against the catalogue disposes):

```sh
bun run pivot goals "is 192.0.2.10 one of ours?"
```

Serve the HTTP API on `127.0.0.1:4750` until interrupted. It prints one line, `{ "url": ... }`:

```sh
bun run pivot serve
bun run pivot serve --port 4801
```

`serve` also serves pivot's own page at that address, so pivot works on its own, with no other program. Open `http://127.0.0.1:4750/` in a browser: it plans from types and columns and runs nothing (see `explore.md`, "The explorer's page").

To try `run` on the sample, give a configuration such as:

```yaml
roots:
  - { path: ./sample, trusted: true, credentials: [] }
run:
  enabled: true
  budgets: { lookups: 20 }
```

Every command takes `--config <path>`, prints JSON on stdout and reasons on stderr, and exits `0` on success, `1` on a refusal or a failed check, `2` on bad usage or configuration, and `3` when `catalogue --json` leaves a refused manifest or a repeated id out. `verify` prints a line of text. `pivot` can also be run as `bun run src/cli/pivot.ts`.

## Run: off by default

`run` and `follow` send queries to sources. They need `run.enabled: true` in the configuration and refuse with exit 2 and `run is not enabled (set run.enabled)` otherwise. With it on:

```sh
bun run pivot run --pivot address_to_asset --value 192.0.2.10 --why "is it ours"
bun run pivot follow --start address=203.0.113.250 --goal inventory:assets --why "is it ours"
bun run pivot verify
```

`verify` prints one line, for example `3 entries, chain intact, head 1a2b3c4d5e6f`, and exits 1 when the chain, a gap, a double result or a kept result does not check. A chain cannot show that the end was cut off, so keep a head hash somewhere else (the service's `GET /v1/log` gives it) and check it with `pivot verify --head <hash>`. `verify` reads a copy of the file's bytes: a copy taken in the middle of a commit, or after a crash that left a journal beside the file, can fail, and passes again once the writer is idle or the log has been reopened.

`run` and `follow` open the same log file as the service, which has one writer. While the service runs they are refused with `the log is in use by another process (stop the service, or call its run endpoint)`. `run` also takes `--budget <n>` for a lookup that costs something, up to the ceiling in `run.budgets`.
