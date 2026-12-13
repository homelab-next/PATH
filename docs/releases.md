# Release notes

What a caller or a catalogue's author can notice in each release, newest first. The version in use is `VERSION` in `src/version.ts`.

## Changes in 0.18.1

- Manifests, the configuration file and the secrets file are read with limits: at most 1 MiB, 100,000 values and 64 levels deep, and no mapping or list reached twice, so a small alias-heavy file can no longer stall the reader. An alias of a plain scalar still reads; the synthetic storylines keep the plain reader.
- A manifest that used an anchor or merge key to share a mapping or list is now refused; write the collection out. None of the shipped samples does this.

## Changes in 0.18.0

- `pivot catalogue --json` now writes a `library-catalogue/1` snapshot that a reader of the shared contract takes as it is. Its items are only the inventories, pivots and playbooks, each with `sections: []` and `status: null`; the type ids are in `vocab.types`, and `vocab.reach` says which types one or more pivots reach from each; sources are no longer in it. Item hashes are unchanged.
- An id held by two of an inventory, a pivot and a playbook is left out, both items, and the command exits 3 naming it.
- `describe --json` lists those three as `vocab.kinds`.
- A caller of `catalogueSnapshot` gets the new shape; `SnapshotKind` no longer has `source` or `type`.

## Changes in 0.17.0

- A pivot's `hash` (`pivot_hash`) is now the SHA-256 of its own item's canonical JSON, not of its file, so every `pivot_hash` changes. A caller that holds one from before must plan or render again, and one that checks it against the file's bytes must change. The manifest entry (`Registry.get("pivot", id).hash`, and the manifests in the run log) is still the file's.
- New: `pivot catalogue --json` and `pivot describe --json`.

## Changes in 0.16.0

Both planners now count the same reach: one lookup reaches its `to` and every type it yields. `explore` already did; `routes`, `follow` and the seeker did not.

- `/v1/routes`, `pivot routes`, `follow` and `cheapestSeeker` give routes through any typed yield, so they find routes they did not, and rank them differently.
- `follow` takes every typed column of a result as a value of its type. `yielded` is as before (the pivot's `to` only); `yieldedAll` is the new one.
- A route that ends on a column beside the pivot's `to` never claims a proven negative.
- The search takes shorter routes first. It reaches its step cap more often (`search stopped early`); a stopped search has every route shorter than the ones it lost.

## Changes in 0.15.0

Review fixes. What a caller or a catalogue's author can notice:

- On SQLite sources (`sql`, `files`, `fakeathena`) a query with a `[` outside a literal, or a variable with a `(...)` or `::` suffix, is refused.
- An extract rule or a type pattern with more than one unbounded repeat is refused; type patterns are no longer timed.
- An id that a trusted and an untrusted root both define is the trusted one's. A source or pivot title is one line of at most 200 characters, and `/v1/graph` names an untrusted root's sources and pivots by id.
- Rendered and logged SQL is shown as written; only an http request's base URL is replaced.
- Off loopback, a TLS proxy's `https` origin of a listed host is admitted; `plan-goals` has an in-flight limit.
- Removed: the page views nothing mounted, `typeGraph`, `reachGraph` and the value-graph helpers from `pivot/web`, `probePattern`, `PATTERN_PROBE_LIMIT_MS`, `isPlaybookWord`, `SqliteConnector.handle`, and the test-only reference searches from `src/plan/explore.ts`.
- The synthetic lake and truth are unchanged. A `--cti` build's catalogue file for the `actor` type changed.
