# pivot: routes between the data you have and the answers you want

Status: design, not yet built. The plan that implements it is `docs/plan.md`.

## 1. Intent

An analyst, or an agent working for one, holds a few values (an address, an account, a host name) and wants an answer ("is this device one of ours?", "who used this address last week?"). The data that answers it is spread over sources that each speak their own dialect. pivot holds a catalogue of **adapters** (what each source is, how it is reached, what goes in and what comes out, what it is for, which fields it has) and of **pivots** (one lookup: a value of one type in, values of another type out). Given starting values and goals, it returns the **routes** between them: which lookups, in which order, at what cost, and what an empty answer would prove.

By default pivot only plans. It renders the exact query a lookup would send and says whether the guard allows it, but it sends nothing. An opt-in endpoint runs a lookup, and every query that endpoint sends is written to pivot's own append-only, hash-chained log.

pivot is extracted from an analyst workbench (called "the workbench" below), which already has the catalogue, the query guard, the connectors and a single-goal route finder. That code moves here with as little change as possible; the workbench then imports pivot and keeps its own custody of every query it runs.

Three callers are served by the same code:

- **the lab**: agents and scripts that call the HTTP API, or the CLI;
- **the workbench**: imports pivot as a library, never calls the service;
- **a person**: a small graph page served by the service, for pivoting by hand.

## 2. Goals, non-goals, anti-goals

### Goals

1. **Adapters describe themselves.** A source manifest says what it is used for (`purpose`), what each field means, and its schema in and out, so a planner (a person, a program or a model) can match a question to the adapters and inventories that answer it.
2. **Many starts, many goals, one search.** `starts` (typed values) and `goals` (a type to reach, or an inventory to ask) go in; per goal, the routes that reach it come out, cheapest first, each with its cost, its caveats and what an empty answer along it would prove.
3. **Render without running.** A pivot, a value and a window give the exact query text the source would be sent and the guard's verdict, with the reasons when it refuses. No source is contacted.
4. **Semantic goals, checked.** An optional endpoint turns a question in plain words into proposed goals and starts. A configured model proposes; a deterministic check against the catalogue disposes. It never runs a query.
5. **Run is opt-in and leaves a record.** Off unless configured. When on, it takes the same input as render, renders again on the server, sends the query, and writes `query.issued` before the source is contacted and `query.result` or `query.failed` after, to a hash-chained log that a command verifies.
6. **Three ways in:** an HTTP JSON API (loopback by default), a CLI, a library entry point.
7. **A graph page** that shows the catalogue as a graph of types, takes starts and goals, shows routes, and lets a person pivot by hand (render always; run only when the service has it on).
8. **The workbench can switch over** by replacing its moved modules with imports, with no change to its ledger, its record of past cases or its `runQuery` custody point.

### Non-goals (first version)

- Ad hoc query text from a caller. The service renders and runs **pivots** only; text never arrives in a request. (The library still exposes the guard and the connectors, which is what the workbench's ad hoc path uses.)
- Running playbooks. The playbook manifest and its checks move here (they are catalogue), and the catalogue endpoint lists them; walking one with custody stays in the workbench.
- Cases, cards, markings policy, budgets as proposals, reuse of earlier answers. Those need the workbench's case record.
- Multi-user accounts, TLS termination, a job queue, saved GUI sessions, a result browser. The log is verified by a command, not browsed.
- A keyword or embedding fallback when no model is configured: `plan-goals` then answers that it is not configured.
- New connector kinds. The four that exist move: local SQL, files, HTTP, Trino.

### Anti-goals (these make it a failure even if it runs)

- A query reaches a source through pivot and is not in the log, or is in the log only after the source answered.
- The run endpoint accepts query text, or runs text that was not rendered from a loaded pivot and passed by the guard in the same call.
- A guard rule is weakened or dropped in the move (guarded tables, window literals, number-glued keywords, control characters, single statement, read only, explain shape, table functions).
- An empty answer is reported as a proven negative without both a complete inventory and full coverage.
- A model's output decides anything without passing the deterministic check, or model text is shown as markup.
- A real host name, address, account or table name from the owner's environment is committed. This repository is public.
- The workbench's custody is split: some of its queries logged by pivot, some by its ledger.

## 3. Constraints

- **TypeScript on Bun, no runtime npm dependencies.** Development dependencies only: `@types/bun`, `typescript`, `happy-dom`. YAML is `Bun.YAML`, SQLite is `bun:sqlite`, HTTP is `Bun.serve` and `fetch`, hashing is `Bun.CryptoHasher`.
- **Compiles under the workbench's compiler settings.** The workbench type-checks the sources it imports, so pivot's `tsconfig.json` is the workbench's (strict, `verbatimModuleSyntax`, bundler resolution, imports without extensions).
- **Move, do not rewrite.** A moved file keeps its names, signatures, messages and tests. A change to a moved file is listed in the plan with its reason; there are few.
- **Public repository.** Sample adapters and data are invented. Addresses are loopback or the documentation ranges; names are under `example.net` and the reserved test names. A hygiene test enforces it, and an optional list of private terms kept outside the repository is checked when present.
- **Apache-2.0.** Every source file carries one SPDX line.
- **One process, one writer.** The log has one writer at a time; a second process that opens it for writing is refused.

## 4. What moves, what stays, and the seam

Paths on the left are the workbench's, relative to its repository root.

| Workbench file | Goes to (pivot) | Note |
|---|---|---|
| `src/core/canonical.ts`, `hash.ts`, `schema.ts` | `src/base/` | **Copied**, not moved: see ruling R3 |
| vocabulary in `src/core/types.ts` (`Marking`, `Where`, `TimeWindow`, `Observable`, `Coverage`, `Cost`, `EmptyMeans`, `Span`, `Sighting`, `Observed`, their lists and limits), `isCoverage` and `isObserved` from `src/core/state/shapes.ts`, `BELONGS_ID` from `src/core/wire.ts` | `src/types.ts` | The workbench re-exports them |
| `src/modules/manifests.ts` | `src/catalogue/manifests.ts` | Extended (section 5) |
| `src/modules/observables.ts`, `playbooks.ts`, `inventories.ts` | `src/catalogue/` | Unchanged but for import paths and one message |
| `src/modules/registry.ts` | `src/catalogue/registry.ts` | Loses `record` (the ledger write); gains `manifests()` and a `trustedOnlyKinds` option |
| `RootConfig` from `src/modules/config.ts` | `src/catalogue/roots.ts` | The rest of `config.ts` stays |
| `src/modules/sqlguard.ts` | `src/guard/sqlguard.ts` | Unchanged |
| `src/modules/secrets.ts` | `src/secrets.ts` | Unchanged |
| `src/modules/connectors/*` | `src/connectors/*` | `rowsOfBlob` takes a structural `issued` type instead of a ledger payload |
| `src/modules/seeker.ts` | `src/plan/seeker.ts` | `cheapestSeeker` kept as a wrapper over the new search |
| `bindPivot`, `PivotError`, `yielded` from `src/modules/pivots.ts` | `src/plan/pivots.ts` | `yielded` takes columns and rows |
| `checkBound`, `checkWindow`, `overlaps`, `rowsHash`, and the empty-meaning and reading rules inside `runner.ts` | `src/plan/render.ts`, `src/plan/proof.ts` | Lifted out as exported functions; the runner calls them |
| `src/modules/observe.ts` | `src/plan/observe.ts` | Unchanged |
| the loop of `runRoute` in `src/modules/routes.ts` | `src/plan/follow.ts` | The call to `runPivot` becomes an executor argument |
| `src/web/graphlayout.ts`, `dom.ts`, `svg.ts` | `src/web/` | Unchanged; the layout takes a structural model type |

**Stays in the workbench:** `runner.ts` (`runQuery`, the one way its queries reach a source), `runPivot`, `runRoute` as a wrapper, `reuse.ts`, `playbook-run.ts`, `proposals.ts`, `revalidate.ts`, `pins.ts`, `config.ts`, the ledger, the fold (including `graphOf(CaseState)`), every lens, and its own `canonical`, `hash` and `schema`.

**The seam.** pivot exposes pure planning and the means to reach a source; whoever calls decides custody.

- `Registry`, `Observables`, the guard, `ConnectorPool`: the catalogue and the means.
- `planRoutes`, `renderPivot`, `emptyMeans`, `observe`, `yielded`: pure. They contact nothing and write nothing.
- `followRoute(…, exec)`: the route walker with an **executor** argument. The workbench passes one that calls its `runPivot` (ledger custody). pivot's service passes one that calls `runLogged` (pivot's log). The walker itself never touches a connector.
- `runLogged`, `RunLog`, the service: pivot's own custody. The workbench never imports these; a test in the workbench fails if it does.

A connector's `run` is called in exactly two places across both projects: the workbench's `runner.ts` and pivot's `src/run/run.ts`. Each project has a test that holds its own to one place.

## 5. Adapters

An adapter is a source manifest plus the pivots and inventories that use it. The source manifest gains optional fields; every manifest that loads today still loads, with the same hash (the hash is of the file's bytes).

```yaml
kind: source
id: assets
title: Asset list
purpose: Says whether a host or address is one the organisation owns.   # new: what it is used for
answers:                                                                # new: questions it helps with
  - is this address one of ours
  - which asset holds this address
connector: files
location: ../data
marking: "TLP:GREEN"
where: machine
tables:
  - name: assets
    about: One row per internal host.                                   # new
    file: assets.csv
    format: csv
    columns:
      - { name: asset,   type: asset,   meaning: The host's registered name. }      # meaning is new
      - { name: address, type: address, meaning: The address it was issued. }
```

- `purpose` (at most 400 characters), `answers` (at most 8 lines of at most 200), `tables[].about` and `columns[].meaning` (at most 200 each). Control characters are refused. Endpoint `columns` may be written as names (as today) or as `{ name, type, meaning }`.
- A pivot may state `answers:` (one line, at most 200 characters): the question the lookup answers.
- **Schema in** is derived, not written twice: for each pivot of the source, the type it takes, the placeholders its query binds, and whether it needs a window. **Schema out** is the pivot's `yields` (column to type), its `times` columns, and the columns of the tables or endpoint it reads, with their meanings.
- The catalogue gives each adapter as one view: `{ id, title, purpose, answers, access: { connector, where, marking, confirmed, cost, limits, needs_credential }, in, out, fields, inventories, quality }`. As in the workbench, `location`, `credential`, `user`, folders and roots are never in a view.
- Text from an untrusted root is withheld from any model and from titles, as the workbench does: the id stands in for the title, and `purpose`, `answers`, `about` and `meaning` are dropped with `text_withheld: true`.

The guard is unchanged. What it enforces, by where: `assertReadOnly` (one statement, a read, no write word, no control or separator character, backtick and bracket identifiers refused; for text a SQLite engine is given, every `[` and every variable with a `(...)` or `::` suffix refused too); `checkGuardrails` on guarded tables (a time filter, no `select *`, no exact distinct count, a sort needs a limit, time literals carry a zone); `checkGuardedShape` (one select over the guarded table alone, a where clause that begins with the time column against exactly the request's two window literals, numeric limits within the source's row limit, no join, union, intersect, except, with, or, offset; a number must end at a space or punctuation; explain only as `explain (type …, format …)`; no table functions; no metadata tables). Its tests move with it, unedited.

### 5.1 A synthetic company: the `fakeathena` connector, its cost, storylines and mess

A generator (`bun run synth <synth>`, `buildSynth` in the library) writes a fake company into one folder: `<synth>/lake.sqlite`, a root over it at `<synth>/root/`, and the ground truth at `<synth>/truth/`, never in the lake or the root. The same parameters give the same bytes: every draw comes from a seeded stream named for what it draws, and nothing reads the clock. The lake's `_lake_meta` holds `kind = pivot-synthetic-lake`, `format = 1`, the parameters and a digest of the rows; `_lake_tables` gives each table's columns, the simulated width of a row and whether it is partitioned by day (`dt`); `_lake_partitions` gives each table's rows and simulated bytes per day (`rows * row_bytes * scale`).

**The connector.** `fakeathena` is a lake connector over that file. A request is guarded as a `trino` request is: `render` writes the text once with every placeholder as a literal and gives it to `assertReadOnly`, `checkGuardedShape` and `checkGuardrails`, unchanged. It is then kept to its own tables (no other source's table, no `_lake_*`, `sqlite_*` or `pragma_*`), and run as a `sql` source's query is, with bound parameters, in a local child that opens the file read-only. The raw result is `{ columns, rows, stats: { bytes_scanned, billed_bytes, partitions, usd } }`, so what a query scanned is in its stored result. The lake speaks SQLite's SQL; nothing is translated. A `fakeathena` source is accepted only from a trusted root, and its `location` (relative to the manifest) may lead outside it.

**The cost model.** `scanOf(statement, window, catalog, pricing)` is pure. The partitions read are the days from `window.from` to the day of the last millisecond before `window.to` (every partition when an end is open; a table with no `dt` is one partition). The columns read are the table's columns the statement names as whole words (`select *`: all of them; at least one). For each table, `bytes = ceil(partition bytes * named columns / all columns)`; `billed = max(sum of bytes, 10 000 000)`; and

```
usd = Math.round(billed * per_tb / 1e12 * 1e6) / 1e6        # per_tb is the source's cost.per_tb, else 5
```

A source with `cost.per_lookup` costs that for every query, and is priced without asking the lake. Any other estimate is a query of its own, `EXPLAIN (TYPE IO, FORMAT JSON) <text>`, issued and recorded by the runner and answered from the partition list without running the statement; the price a result reports is the price that was estimated. Budgets are as for any source: the charge is the larger of the weight and the estimate, within `run.budgets.USD` less what a follow has spent.

**A storyline** is a YAML manifest (`kind: storyline`) under `synth/storylines/`: `params` (values its templates may use), a `span_days` and a `start` (fractions of the period and an hour), a `cast` drawn from the company (`pick: user | host | site | external_address | external_domain | access_point | new_device | sha256`, with `where`, `count` and `distinct_from`), `events` (a table, an offset from the start, an optional `repeat`, and a row of templates such as `{{victim.account}}`), an optional `quiet` (a cast member the noise leaves silent in named tables for a time), an optional `mess` (the drop rules it leaves its rows to), a `task` (what the analyst is asked: title, question, starting values, window, the type wanted, a `seed_route`) and a `truth` (summary, entities, findings with a likelihood and a confidence, within the limits of a known answer: 600 characters, 12 findings, 300 characters a claim, the seven likelihood terms). A storyline names a host by its role in the cast, never by an address. One that does not fit the period is left out and named.

**The mess** is seven rules, each a transform of one table's rows for one day. Four are declared as quality notes in the source's manifest: a logging gap (`proxy`), a duplicated window (`dns`), partial coverage (the last site is missing from `flows`; never `site-a`, since there are at least two sites) and clock skew (`wifi`, seven minutes fast). DNS is complete for the corporate networks and partial for the guest network, which is declared as inventories are (`dns-corp`, complete; `dns-guest`, not). Two are not declared, because finding them is the work: a host renamed half-way (the asset list holds the new name) and a device with a randomised MAC (a new one each day). The mess never removes a storyline's evidence unless the storyline opts into a rule and its truth says so. Everything the rules did is in `<synth>/truth/mess.json`.

**The source-health truths** (`sourceHealthTruths` in `src/synth/health.ts`) are made from the mess's record, never from the lake, one per 7-day window of the period from its first day (the last one shorter, at most five), written to `<synth>/truth/source-health-<k>.json`. Each is a format 2 ground truth of kind `source-health`: its task (case type `source-gap`, no starting value, no seed route) names its window and nothing the mess did. It holds one item per rule that touched the week, keyed `<source>|<cause>`: `proxy|gap` and `dns|duplicate` with their intervals, clipped to the window and only in the weeks they overlap; `flows|coverage`, `wifi|skew`, `dhcp|random-mac` and `dns|partial` in every week; `assets|rename` in the weeks from the rename's day on. Its parts are the items (a set, matched by interval overlap of at least half), `gap-hours` (6, in the week of the gap) and `skew-minutes` (7), with one finding in words per item. `mess.json` keeps the shape it had.

**Scored parts.** A format 2 truth carries `kind`, `parts` and `claims_weight`. A storyline declares its parts under `truth.parts`, templated like its claims; a window is given as offsets from its start. They are checked when it loads (the verdict agrees with `malicious`, a set key is the `type:value` of one of its entities) and when it is placed (the window lies within its events' span, give or take its slack). The nine storylines each score their verdict, entities and window, a malicious one forbids `benign`, and a benign one credits `undetermined`.

### 5.2 The stack layout (v0.6.0): derived tables, catalog format 2, width prices, the stack mess

**Two layouts.** `SynthParams.layout` is absent (generic) or `"stack"`; `checkParams` drops `layout: "generic"`, so a generic build writes what v0.5.0 wrote, byte for byte (pinned by `tests/synth/generic-golden.test.ts`). `tablesOf(layout)`, `loadStorylines(dir, layout)`, `makeMess` and `sourceHealthTruths` dispatch on the layout; `buildSynth` reads `synth/catalogue-stack` and `synth/storylines-stack` for a stack build unless its options name other folders, and a storyline that leaves its rows to a drop rule must name the stack's declaring note (`sensor-gap`, `sensor-site-coverage`, `zeek-dns-guest`). The generic tables are not views of the stack's: a view reads base tables of another source, which the plan check refuses and the cost model would bill wrongly.

**Tables with their own time and derived tables.** A `TableSpec` may name its time column (`time`, default `ts`), say it has no `dt` column (Iceberg's hidden day partitioning has none), and be `derive`d: its rows are `map(row, company)` of a base table's final rows of the same day, after the storylines and the mess. `buildLake` builds a derived table from the day's base rows it holds for that day only; the mess never touches a derived table. The stack's `wazuh_alerts` (archive rows with `rule_level >= 3`) and six OCSF tables are derived from `wazuh_events`, so one event is in the archive, the alert index and OCSF, and a defect of the archive shows downstream. Indexes are on `(key, time)` and on `time` where there is no `dt`; the lake is still partitioned by the UTC day of the time column.

**Catalog format 2 and width prices.** A stack table gives each column a simulated width in bytes. `writeLakeCatalog` writes format 1 exactly as before when no table has widths, and format 2 (`_lake_meta.format = 2`, a `widths` column in `_lake_tables`) when one has; `readLakeCatalog` reads both. In `scanOf`, a table with widths is read at `sum(widths of the named columns) / sum(all widths)` of each partition in the window; one without is read at the count share, as before, so a format 1 lake prices as it did. Reading `data_json` and `full_log` therefore costs most of an archive day, and `event_timestamp, agent_name, rule_id` a few per cent.

**Event kinds.** Every archive row is rendered by `renderKind(kind, at, agent, fields, ctx)` (`src/synth/stack/kinds.ts`) from semantic fields into the tool's own shape: `data_json` and `full_log` as canonical JSON of at most 4000 characters (the renderer throws naming the kind otherwise), Community ID v1 from the 5-tuple, Zeek uids and process GUIDs from the event's stream. The background noise and the storylines call the same renderers, so a storyline's row is never told apart by its shape.

**Storyline rows that look like the background.** Beyond the renderers, a stack storyline's rows are held to the background's formats (`tests/synth/stack/tells.test.ts`): no identifier column (a request id, a uid, a time, a URI) differs in width or characters, no hand-written row leaves null what the background fills (the honeypot's host and listening address are filled from the world), and a SafeLine attack event is numbered in the noise's own series (the `waf_event` pool: `10,000,000 + day * 1000 + i`, above the numbers the background uses that day), its requests carry 32-hex ids (`{{event.hex}}`) and numbered URIs from the noise's list (`{{event.num}}`), and its `end_at` and `updated_at` close at its last request as the background's do. Times are shifted off their schedule from the storyline's `shape` stream: a time on a whole minute moves up to 59.999 s later, on a whole second up to 0.999 s (whole seconds for SafeLine's event time, as the background's), never past the storyline's next scheduled time or the end of its day, so the share of rows on `.000Z` or on `:00` is the background's. **Known limit:** the generic layout's storylines still write their times on whole seconds and minutes (the background's carry random milliseconds); fixing it there would move generic rows, and the generic layout is pinned byte for byte to v0.5.0, so it is left as is.

**The stack mess.** The same seven rule names, so `DROP_RULES`, a storyline's `mess:` and the health truths' kinds are unchanged, with the stack's effects on the archive (and the agent list for the rename): `gap` six hours with no Zeek or Suricata row from any sensor, the window drawn clear of every storyline's sensor rows (`placeStorylines` hands the mess `held`, by drop rule the archive rows of the storylines that rule must leave; the window is re-drawn from `mess:stack:gap` up to 64 times, then the first clear one in order is taken, and a period with none is refused), so the declared window is truly empty and its emptiness never points at a storyline; `coverage` the last site's sensor `never_connected`, none of its site's network rows kept; `skew` UniFi's own times inside the CEF line seven minutes ahead of `event_timestamp` (a JSON cell is parsed, changed and written again with `canonical()`, never edited as text); `rename` one workstation renamed from the middle day; `random_mac` one wireless workstation with a new locally administered MAC each day; `dns_guest` 60 % of guest Zeek DNS rows dropped (inventories `zeek-dns-corp`, `zeek-dns-guest`); `duplicate` four hours of one sensor's rows written twice, the copy differing only in `ingested_at`, so the profile pivot `wazuh_events_duplicate_keys` counts rows alike in every other column. The notes go to `wazuh-archive` and, for the gap and coverage, to `ocsf` as well; a source-health item is keyed per affected source (`wazuh-archive|gap`, `ocsf|gap`, ...).

**Queue rules and the queue's background (v0.7.0).** Three content rules fire in the renderer, from the row, when the caller names no rule: a Sysmon process whose command line holds an encoded command (` -e `, ` -ec `, ` -enc ` or ` -EncodedCommand `, any case; Sysmon's own `ruleName` is left as tagged) is 100213; an sshd success from an address that is not the company's own is 100404; the Zeek row of a connection that sends `LARGE_TRANSFER_BYTES` or more out to an outside address is 100702 (its Suricata flow row keeps 100600). `LARGE_TRANSFER_BYTES` is 100,000,000: insider-exfil's uploads are 180 MB each, under the 1 GB first planned, so the threshold is the least round figure that still fires on them (and backup-job's 48 GB, and ssh-key's 850 MB), far above the background's at most 20,000 bytes. No v0.6.2 background row is re-ruled; the storylines it re-rules are backup-job, insider-exfil, it-admin, password-spray (its one success from the attacker), ssh-key and travel-ssh (`tests/synth/stack/guard-v062.test.ts`). The queue's six lines (`src/synth/stack/queue-noise.ts`) and the top-up to two background alerts a period for 100210–100212 and Suricata's 100610 at level 9 or 12 are appended to each archive day, each from its own streams, so no queue-level rule fires only on a storyline; a 100610 the mess could drop (the last site's sensor, or the hours the sensor gap may cover) is not counted, and the top-up's are placed where the mess cannot drop them. `buildSynth(dir, params, { queue: false })` is a test seam only.

**Profiles inside their limit.** A profile pivot over a week must not be cut by its `limit 500`. The archive's decoder profile, `wazuh_events_decoder_hourly`, is one row an hour with a count column per decoder (and `other_decoders` for one that has no column), not one row an hour and decoder: at DEFAULT size the latter is over 1,300 rows in seven days. Every other stack profile is one row an hour or a day.

**The explorer gate.** The explorer is unchanged; the stack catalogue (53 route pivots, seventeen types) is held to it: every single-goal plan completes at five hops, every pair returns routes at the defaults, and each storyline's plan completes at five. At six hops 5 of 272 single-goal plans stop at the step cap and say so.

**The queue's types and pivots (v0.7.0).** Two types, `alert` (a Wazuh alert id, never recognised in text) and `change` (`CHG` and seven digits), and six pivots in `pivots-queue.yaml`: `alert_to_details` and `host_to_alert_ids` (level 8 or more) over the alert index, and `host_to_changes`, `account_to_changes`, `change_to_details` and `host_to_ci` over the free, modelled ITSM. A change is found by its planned window overlapping the case's window (`start_date < {window.to} and end_date > {window.from}`), not by `opened_at`, so the change that covers an alert, opened one to three days before it, is found from the alert's own window; `itsm_change_request` is therefore not a guarded table (it stays partitioned on `opened_at`). With 59 route pivots and nineteen types, every single-goal plan completes at five hops (worst 2,925 steps) and at six (worst 6,001; none stops) under the chain search.

### 5.3 The stack's L1 queue (v0.7.0): alerts at level 8 grouped per entity, a triage truth per item

**The predicates.** A queue alert is a `wazuh_alerts` row with `rule_level >= QUEUE_LEVEL` (8, `src/synth/stack/queue.ts`). Below 8 the index is what analysts search (about 620 rows a DEFAULT day), not a queue. Suricata enters only as rule 100610 at 9 (severity 2) or 12 (severity 1); UniFi blocks (3), SafeLine's attack events, the WAF log and the honeypot are never queued (enrichment), so waf-burst and smart-tv have no item. An alert's entity (`queueEntity`) is its `agent_name`, except an alert of a sensor on traffic (decoder `json` from `eve.json`, or `zeek-*`): the stack world's host of `src_ip` / `srcip`, else of `dest_ip` / `dstip`, else the outside address (the source's unless it is the company's), typed `host` or `address`. `groupQueue` takes the alerts in `(timestamp, id)` order; an item opens at an alert whose entity has no open item and takes that entity's later alerts with `timestamp < first + GROUP_HOURS` (2 h), at most `ITEM_ALERTS_MAX` (16; the 17th opens a new item). An item is `q-YYYYMMDD-NNNN`: the UTC day of its first alert and its 1-based place in the day by (first time, first alert id), true and false alike. Over `QUEUE_ITEMS_MAX` (1000) items the build is refused: "the queue holds N items, more than 1000; take fewer days, hosts or less volume". `itemTask` makes the public task from the item alone (case type `alert-triage`; window `[first − 24 h, last + 6 h)`; want `alert`; seed route `alert_to_details`).

**Content rules and the threshold.** 100213 (an encoded command line: ` -e `, ` -ec `, ` -enc `, ` -EncodedCommand `, any case), 100404 (an sshd success from an address that is not an `internalAddress` of the company) and 100702 (a Zeek connection with `orig_bytes >= LARGE_TRANSFER_BYTES` to an outside address) fire in the renderer when the caller names no rule. `LARGE_TRANSFER_BYTES` is 100,000,000 (§5.2). The three join `CUSTOM_FINDINGS`, so their alerts become OCSF detection findings like the other custom rules, background and storyline alike (ruling K4).

**The queue's lines at DEFAULT.** A line's events a period are `max(2, round(rate × members × volume × days))`: `q.tmp_exec` 6, `q.ssh_burst` 3, `q.group_add` 14, `q.encoded` 32, `q.encoded_fp` 24, `q.ssh_outside` 15, `q.big_upload` 18. An event is a burst of two to four alerts on one host within two hours (sizes and offsets from `stack:noise:queue:<line>:burst:<day>`), as a storyline's are, so an item's size does not tell true from false; `q.big_upload` also runs on some workstations (a workstation's own sync) and `q.encoded_fp` carries rule 100213 as a false line (a user's reporting tool, no change request), so neither rule nor host role tells the class. A change covers one burst of a covered line on its host, its window round the burst, and the storylines' changes cover only their activity windows (travel-ssh a window a day, backup-job one a night); `clearPatching` drops a night-patching change's row for a CI whose window holds a queue-level row that is not a benign-tp's, so only an approved change that authorises an item covers it (`tests/synth/stack/queue-leak.test.ts`: TINY and 8-day, 40-host seeds 3 and 4). What stays separable: a hostile item of six or eight alerts (insider-exfil's bursts) is larger than any background burst. The top-up adds what 100210, 100211, 100212 and 100610 lack of two background alerts a period; it counts only the background alerts that neither the mess nor the storylines' quiet drops (`placeStorylines` tells the queue's background the quiet through `quietQueue` before the top-up counts, ruling K5), and redraws a top-up row the quiet would drop. A test holds, on the final lake of TINY and three other seeds, that every rule that alerts on a storyline row alerts on two background rows or more (a level-0 rule names a decoded event and fires no alert).

**The ITSM rows of the storylines.** it-admin, travel-ssh and backup-job carry plain `itsm_change_request` events (`STACK_PLAIN_TABLES`): it-admin one normal change on each of its two days for its five workstations and the hour of the run (a deployment repeated the next day needs its own change); travel-ssh "Remote administration while travelling", standard, its account requesting, for the server, one change for each of its three days (a window round the sign-in); backup-job one standard change for each of its three nights' backup, a window round the run. A change row's `start_date`, `end_date` and `closed_at` are written as offsets from the storyline's start (as `at` is), its times are never shifted (an ITSM's change times are on whole minutes, and no shape draw is spent on them, so no other row moves), and its number is pending (`CHG?…`) until the numbering transform numbers it with the background's. `opened_at` is never before the storyline's first day, so the investigation task's window does not move; each investigation truth keeps its task, summary, findings, entities, parts and claims weight byte for byte (pinned against v0.6.2 in `tests/synth/stack/triage.test.ts`); only `events` grows.

**The origin map and the labels.** While the build places rows it keeps, for every queue-level archive row of a storyline or a queue line, its origin (`originMap`, `src/synth/stack/triage.ts`), keyed by what the mess never changes in a row: every archive column but `ingested_at` (a re-sent copy's only difference) and `agent_name`, `full_log`, `data_json` (which the rename rewrites). A row the map does not hold is the v0.6.2 background's (`ws.sysmon_fp` for the Sysmon custom rules' false positives, `net.alert` for Suricata's), `fp`. Two origins for one key would be a build that cannot label its queue, and is refused. After the lake is written, the queue alerts are read back, each alert's key computed from its archive columns (the index renames `timestamp`, `rule_mitre_id`, `rule_mitre_tactic`), grouped, and each item labelled: the highest of its members' dispositions (`tp-escalate > benign-tp > fp`; a storyline's alert gives its storyline's, a line's alert its line's). A `tp-escalate` item routes to `incident-response` when its host's CMDB criticality is 1 or 2 (by its name, or for a renamed host its agent's original name), else to `investigation`. A `benign-tp` item's events name the approved change rows on its host whose window holds one of its alerts. A storyline item takes the storyline's summary, findings and entities and one more claim naming its alerts (and, for a benign one, the covering change, without its number); a background item its line's cause (at most 300 characters) as summary and its one finding, `likely`, `moderate`. The labels reach nothing an investigator reads: no lake column, no root file, no task, title or question (`tests/synth/stack/triage.test.ts`, `tests/synth/stack/tells.test.ts`). `buildSynth(dir, params, { queue: false })`, a test seam only, writes no `truth/triage`; a generic build never does.

## 6. Routing

### 6.1 Input and output

```
starts: [{ type, value }]            at most 50
goals:  [{ kind: "type", type } | { kind: "inventory", inventory }]     at most 20
window: { from, to }                 each null or a UTC timestamp with milliseconds
limits: { max_hops 4 (cap 6), max_routes 5 per goal (cap 20), max_weight null, allow_unconfirmed false }
```

- A **type goal** is reached by any route that arrives at that type. Asking for a type already among the starts asks for new values of it (the workbench's rule).
- An **inventory goal** is reached by a route whose last hop is a pivot that names that inventory. This is the "does it belong?" question; "one of ours" is one inventory goal per list that could say so.

The answer is per goal: its routes, or the reason it has none (`unknown type`, `no pivot finds a <type>`, `no route within <n> hops`, `the only routes use unconfirmed sources: <ids>`, `the only routes are over the weight limit`). A start whose value is not of its type, or whose type is unknown, is listed under `refused` and left out; the rest of the request is still answered.

### 6.2 Search

One pass. Each pivot is an edge between types, as now. From each distinct start type the search walks simple paths over pivots (no pivot twice) depth-first to `max_hops`. Arriving at a node that satisfies a goal records a route for that goal; the walk carries on for the other goals but records nothing more for that goal further down the same path, so a route still ends at its first arrival. Routes are sorted by weight, then hops, then pivot ids, and cut to `max_routes` per goal. The walk counts its steps and stops at 20 000 with the caveat `search stopped early`; a dense catalogue cannot hang a request.

`cheapestSeeker(registry).routes(have, want, limits, blocked)` remains, as this search with one type goal, so the workbench and its tests see no change.

### 6.3 What each route says

- `hops`: each with pivot, title, source, from, to, weight, unit, free, needs_window, empty_means, confirmed, marking, and (new) inventory.
- `weight` (the sum, used for order) and `costs` (the sum per unit, since units differ between sources).
- `caveats`, in fixed wording: a hop that needs a budget; an unconfirmed source (when allowed); a hop that needs a window when the window is open; a source quality note whose range overlaps the window.
- `proof`: what an empty answer along this route would mean.

### 6.4 Proof

The workbench's rule, kept exactly, for one lookup: an empty answer is a **proven negative** only when the pivot's `empty_means` is `proven-negative`, the inventory it names (if any) is declared complete, **and** the source reported full coverage. Anything else is **not seen**. A complete inventory must state its basis and may not be derived; a pivot that names an inventory takes its `empty_means` from it. All of that is the registry's existing cross-check.

For a route, at planning time: `proof.empty` is `proven-negative` only when every hop's is. The line says the condition out loud: "an empty answer is a proven negative for <scope>, if every lookup reports full coverage and no value is left unfollowed".

When a route is followed: a goal's outcome is `proven-negative` only when nothing was reached, some route for the goal has `proof.empty` of `proven-negative`, and on that route every hop ran on every value it had with status done and full coverage (no fan-out cap, no run cap, no failure, no budget wait). Otherwise it is `not-seen`, or `blocked` when nothing could run.

### 6.5 The route explorer (v0.5.0)

The owner's question is "users on a box, from an ip and an email address". The analyst holds an address and an email address, perhaps without either value to hand, and wants to know every way the catalogue can reach accounts. The search in 6.2 cannot answer that: it walks from values one type at a time and treats a lookup as an edge to its `to` type only. The explorer, `explore` in `src/plan/explore.ts`, plans from types, treats one lookup as reaching every type its row yields, ranks the alternatives by fewest hops, and plans again from the hops the person takes. It contacts nothing and runs nothing.

**Reach.** `reachOf(p)` is the distinct types of `p.to` and of every value of `p.yields`, sorted. One lookup reads one row and reaches all of them at once. A pivot from address to host whose row also holds the user reaches `host` and `account` in one hop. The edges are every pivot that is not a profile, not blocked, and whose source exists and is confirmed (or unconfirmed sources are allowed). A pivot's weight is its weight as in 6.2; a free pivot weighs 0.

**What a route is.** A route is a sequence of distinct pivots h1..hk, with k at most `max_hops`, over a reached set. The reached set R0 is the start types. After each hop it grows: Ri is Ri-1 together with `reachOf(hi)`. Five rules make a sequence a route for a goal:

1. *Applicable.* Each hop starts from a type already reached: `hi.from` is in Ri-1.
2. *Progress.* Every hop before the last reaches at least one type not yet reached. A hop that only finds more values of a held type can only be a final hop.
3. *First arrival.* The last hop reaches the goal, and no earlier hop does. A type goal is reached when its type is in `reachOf(h)`. An inventory goal is reached when `h` asks that inventory.
4. *Minimal.* No earlier hop can be dropped with the rest still applicable and still arriving first at the last hop.
5. *Taken pivots are not used again.*

The same set of pivots in another order is one route, kept in its least order, compared pivot id by pivot id in code units. Its id is those pivot ids joined by `>`.

**Search.** Iterative deepening from depth 1 to `max_hops`. At each depth a depth-first walk tries candidate hops in ascending pivot id. Two cuts keep it small, and an oracle test (a brute force over every sequence of up to three pivots on the synthetic catalogue) shows that they lose no route. First: a hop placed right after hop p is skipped when it could already have gone before p and its id is smaller, because that order is found elsewhere. Second: a partial route is cut when more of its middle hops leave new types unused than there are hops left to place. A step is one candidate hop tried. The walk stops at 100 000 steps over all depths. Hitting that cap is not a refusal: the plan keeps what it found, says `complete: false` with the caveat `the search stopped after 100000 steps: some routes may be missing`, and a goal with no route gives the reason `no route found before the search stopped`. With the hops sort, deepening ends early once every goal has its full count of routes, since a longer route cannot outrank them.

*The chain search (v0.7.0).* The walk above tries every hop whose from-type is reached at every position, so its cost grows with the number of paths, and a goal with few minimal routes made it exhaustive (on the stack catalogue with the queue's pivots, 5 single-goal plans stopped at five hops). From v0.7.0 it walks chains only. Every hop's from-type is reached first by exactly one earlier hop, or is a start: its producer. Rule 4 makes every hop before the last the producer of a later one, and each hop has one producer, so the only hop no hop starts from is the last: the route is a single chain from a start, each hop starting from a type its predecessor reached first. Such a chain is minimal and is the only order of its set, so the two cuts are implied. The walk also leaves a chain as soon as no goal it still seeks can be arrived at within the hops left, by the fewest hops from a type to a hop that arrives at the goal over the type graph (each hop from its from-type to every type it reaches; a hop before the last never arrives), an admissible bound. The old walk is kept as a reference function; a test over 320 random catalogues (self-loops, hops yielding their own from-type, costly and unconfirmed pivots, taken hops, weight limits, both sorts, every `max_hops` from 1 to 6) requires byte-identical plans but for `steps` wherever the reference completes. On the stack catalogue with the queue's pivots the worst single-goal plan at five hops fell from the cap to under 3,000 steps.

**Ranking.** `sort: "hops"` (the default) orders by hop count, then weight, then id. `sort: "cost"` orders by weight, then hop count, then id. Ids are compared by code units, never by locale. Each goal keeps at most `max_routes` (default and cap 20). The plan's `routes` is the union of every goal's routes, each once. A route lists in `goals` every goal not yet reached that any of its hops reaches. Each route carries its hops (each with what it `reaches` and what is `new`), its weight, its costs per unit, its caveats and its proof line, as in 6.3 and 6.4.

**Re-plan, goal status and reasons.** `taken` is the list of pivot ids the person chose, in order. Each must apply to the reached set so far, or the request is refused with a sentence. `reached` lists each type with the taken pivot that first reached it (`null` for a start). A goal is `reached` when a taken hop reaches it. It is `held` when it is a type goal whose type is a start type: routes to new values of it are still sought. Otherwise it is `open`. A goal with no route says why, giving the first reason that applies: unknown type or inventory, no start, no pivot reaches it, the only routes use unconfirmed sources, the only routes are over the weight limit, the search stopped, or no route within the hop limit. Playbooks whose inputs are all reached are listed beside the routes, with what their steps reach and which goals they touch. They are not ranked with routes.

**Where it shows.** `POST /v1/explore`. `pivot routes` with a `--start` that has no value, or with `--sort` or `--max`. The page's explorer: start and goal chips, ranked routes, take a hop or a route, undo, and the type graph with the reached set. `plan-goals` also proposes start types (`start_types`, a type and a why, no value) and lists in `dropped` a start type no pivot takes or a goal no pivot reaches. A dropped goal stays in `goals`. A goal with no route from the value starts, the page's start types (`start_types` in the body, optional) and the model's is not dropped: it stays acceptable, with its `reason` (the person overrules). An answer without `start_types` checks as if it had none.

**The explorer never runs.** It plans and shows. Running is the workbench's job, under its custody. pivot's own `run`, `follow`, `/v1/run` and `/v1/follow` are unchanged and separate; the v0.8.0 page (6.6) has no run, follow or render control at all.

#### Rulings for the explorer

- **R1. A new function.** `explore` is a new pure function in its own file. `enumerate`, `planRoutes`, `cheapestSeeker` and `followRoute(s)` do not change, not even in their sort order: the old ones sort by weight then hops, the explorer by hops then weight.
- **R2. Re-plan is a list of taken pivots,** not a bare list of types. The planner derives the reached set from the starts and the taken hops, checks that each taken hop applies, and says which hop first reached each type. Taking a route sets `taken` to its hops, taking a first hop appends one pivot, and undo removes the last.
- **R3. The explorer reasons about types.** A middle hop must reach a type not yet reached. A hop that only finds more values of a type already reached (address to peer addresses) is offered only as a final hop to a goal of that type. The value-oriented routes through held types stay in `/v1/routes`.
- **R4. Routes are minimal, and one set is one route.** No hop can be dropped and the route still apply and arrive. Routes over the same pivots are one route, kept in its least order. Many orderings of independent lookups are one plan, not many.
- **R5. A route may combine starts.** A later hop may start from any start type or any type an earlier hop reached, not only from what the first hop reached. That is the owner's "ip and email as starting points".
- **R6. Same-row reach is exactly a pivot's declared `yields`, plus `to`.** A column of a source's table that no pivot yields is not reached. A type a field note extracts from a cell's text is not reached, because it depends on what the cell holds. A join across tables is an ordinary hop.
- **R7. Inventories and playbooks.** An inventory goal is reached by a hop whose pivot asks that inventory. An inventory pivot reaches its yields like any other. Playbooks are listed beside the routes, never ranked as routes and never expanded into hops.
- **R8. Refuse what is out of bounds; keep what a stopped search found.** Refused with a sentence (HTTP 400, exit 1): limits above a cap, too many starts, goals or taken hops, a bad window, and a taken hop that does not apply. Hitting the step cap is not a refusal (see Search). The old `/v1/routes` keeps clamping silently.
- **R10. `/v1/routes` does not move.** It stays byte-identical and keeps its schema, where a start needs a value. Types-only planning is the new `POST /v1/explore`. `plan-goals` gains two fields, `start_types` and `dropped`. No other endpoint changes.
- **R11. No new field on what the workbench reads.** `catalogueOf` gains no field, because the workbench shows that object to a model and its bytes are in recorded runs. The page reads a pivot's yields from the adapters' `out` fields. `Hop` gains no field either: the explorer's hop is `ExploreHop`, which extends it.

### 6.6 Explorer v2 (v0.8.0): columns, grades, gates and a final plan

v0.8.0 turns the explorer into a graph-first page that assembles a plan for CASE. The routes of 6.5 are unchanged for callers that do not use the new inputs; every new output field appears only when the request uses a new input.

**The column model.** A category (a type) groups real fields; it is not one. A column is `source.table.column` (`columnKey`, `parseColumnKey`), carries the id of its type (or none), its meaning, optionally a source-native name (`native`) and, for a pivot's yields that are not declared table columns, a *derived* column keyed under the first table read (`derived: true`, `via` the pivot). Each pivot knows the columns it reads and yields (`in_columns`, `out_columns`). A start or a goal is a type or a column, freely mixed: a column start is a value of its type read from that field; a column goal is reached only by a hop that yields that exact column. One chain search routes from every start to every goal.

**Grades and classes.** A hop's *evidence grade* is `verified`, `api-model`, `tool-name` or `weak` (strongest first): stated on the pivot, else derived (a complete inventory, a confirmed source, an unconfirmed source). Its *cost class* is `free`, `S`, `M`, `L` or `XL` by weight (`COST_BOUNDS` S 0.01, M 1, L 10). Filters cut the graph: a cost ceiling and a weakest link allowed (floor `weak` is the only floor that allows unconfirmed sources). A route has `weakest`, `highest_cost` and `gates`.

**Gates.** A hop is gated when its source costs money (a paid API, or a pay-per-lookup or per-terabyte store, even if the estimate rounds to free) or when its source is unconfirmed. A gate asks a person to approve the hop in CASE; PATH itself never runs it.

**The final plan.** The person adds a route whole or a hop alone (a *waypoint*, which hangs where its from-type is already had and commits no goal). `assemblePlan` makes a forest from the starts, a summary (`summaryLine`) and the tree lines the page shows; `planJson` writes the `path-plan` version 1 document (`docs/plan-json.md`), key order fixed by construction, no timestamps, `path_version` the release passed in. A breaking change to the shape later means `version: 2`. CASE's import is a later CASE slice.

**The page.** `GET /v1/graph` gives the types with their columns, the sources and every pivot graded, classed and gated; it withholds untrusted text. The page is three columns: set-up, a force-directed graph (a seeded layout, so nothing moves between views) with All, Layers and Path views, and the selected node. The page plans from types and columns only: it has no pasted values (`/v1/explore` still accepts values as before). It has no run, follow or render control, and the browser test holds that.

**Rulings in short.** R1 PATH plans and shows only. R2 and the owner's clarification C1: categories group real fields, and the plan names the real input and output fields. R3 hops name `in_columns` and `out_columns`. R5 the filters apply together with the unconfirmed setting. R9 the plan is a forest with a summary. R13 the views share one layout. R17 type metadata (`normalise`, `stix`, `tags`) is stated on the stack catalogue's types only; the generic synthetic catalogue and the sample are byte-identical. R18 the screenshot fixture's expected routes, tree and summary are pinned in the pure test, the acceptance test and Chromium. R19 the plan JSON's version rule. R20 layers are computed over the pivots the filters allow. R21 a waypoint is one hop added by itself. R22 a yielded column that is not a table column is derived. R23 the page has no values. R24 every new behaviour lives in new modules; the only edits to shared modules are additive. C2 the right panel's mappings are each source's own name for the category (a column may declare `native:`), not a fixed standard. C3 gates as above. The remaining numbers are in the build plan.

**Open for the owner.** (1) `where: hosted` as a gate (R8): a source that runs on a vendor's service could be gated by where it is, not only by cost or confirmation; v0.8.0 does not. (2) A Storm mapping beside the STIX one (R11): a type states STIX types and each source its own name; whether to add a Storm field is the owner's call.

## 7. Semantic goals

`plan-goals` takes `{ question, starts? }` and returns proposed goals and starts, each with a one-line why.

1. **Deterministic first.** Words of the question that match a type's pattern become starts marked `from: "question"`. No model is needed for that.
2. **The model proposes.** It is sent the catalogue as text (types, adapters with purpose and answers, inventories with scope; trusted roots only) and the question. The request carries a JSON schema with `strict` output whose `id` fields are enums of the loaded type and inventory ids: the lesson the workbench learned is that an id in free text is an id misspelt.
3. **The check disposes.** Each goal's kind and id must agree and exist. Each start's value must appear verbatim in the question and match its type's pattern. At most 5 goals. `why` is cut to 240 characters with control characters removed. One corrective re-ask names the problems; a second bad answer is a refusal with the reasons.
4. **Reachability is attached,** by running the route search on the proposal. Nothing is rendered or run.

The model is any OpenAI-compatible chat endpoint. It must be on loopback unless `model.allow_remote: true`, because the question may hold values the owner would not send off the machine. Its credential is named in the configuration and read from the secrets file; a response that echoes it is refused. Model text is untrusted: the page shows it as text and marks it as a model's.

## 8. The run endpoint and the log

Off by default (`run.enabled: false`); with it off, the route does not exist (404).

`run` takes `{ pivot, value, window, why, pivot_hash?, budget? }`: the input of render plus a reason. The server renders again and checks again; nothing rendered by a client is trusted. If `pivot_hash` is given and the loaded pivot has changed, it refuses. A costly pivot (weight above zero) runs only within `run.budgets[unit]` from the configuration and the request's `budget`; with no ceiling configured for its unit it is refused. The ceiling caps one call: a `run`, or a `follow` in total, whose lookups share one tally per unit. Separate calls are not summed. An estimate that has to ask the source is itself issued and logged, with purpose `estimate`.

`follow` (same switch) takes the input of `routes` and walks the routes with the workbench's walker: fan-out 5 per hop, 50 lookups at most, each one through `runLogged`. It returns per-goal outcomes, the trail and the caveats.

**The log** is a SQLite file, `run-log.sqlite` in the data directory, with one table of entries: `seq, ts, type, payload, prev_hash, hash`, where `hash = sha256(prev_hash + "\n" + canonical({ seq, ts, type, payload }))` and the first `prev_hash` is 64 zeros. Triggers refuse `UPDATE` and `DELETE`. Entry types:

- `log.opened`: the service version and the catalogue's manifest hashes, once per start.
- `query.issued`: written and committed **before** the connector is called. Pivot id and hash, source id and hash, inventory id, hash and completeness if any, the connector kind, the rendered text, the bound value, the window, the why, the caller (the token's name, or `loopback`), the purpose (`result` or `estimate`).
- `query.result`: rows, rows hash, coverage, cost, duration, what an empty answer meant, and the sha256 and size of the raw result.
- `query.failed`: the error's first line, scrubbed.

At start, an issued query with no result or failure (the process died mid-flight) is closed with `query.failed: the service stopped before the answer was recorded`. Raw results are kept by content hash under `results/` (mode 0600) unless `run.keep_results: false`, in which case only the hash is kept.

`pivot verify` re-reads the file, recomputes the chain, checks that sequence numbers run without a gap, that each issued query is closed at most once and after it was issued, and that each kept result matches its hash. It prints one line and the first bad entry, and exits 0 or 1. A chain proves order and that nothing in the middle changed; it cannot show that the end was cut off. So `GET /v1/log` gives the head hash and count for a caller to keep elsewhere, and `pivot verify --head <hash>` checks the file still contains it.

## 9. API

HTTP, JSON, under `/v1`. Every answer is `{ ok: true, … }` or `{ ok: false, reasons: [...] }`.

| Route | Does |
|---|---|
| `GET /v1/health` | version, `run_enabled`, `goals_enabled`, manifest problem count |
| `GET /v1/catalogue` | types, adapters, pivots, playbooks, inventories, problems |
| `POST /v1/recognise` | `{ values }` to the type of each, or null |
| `POST /v1/routes` | section 6 |
| `POST /v1/render` | `{ pivot, value, window }` to query text, bound value, weight, local estimate, proof, caveats; or the guard's reasons |
| `POST /v1/plan-goals` | section 7; 501 when no model is configured |
| `POST /v1/run`, `POST /v1/follow` | section 8; 404 unless enabled |
| `GET /v1/log` | head hash and entry count; 404 unless run is enabled |
| `GET /`, `/app.js`, `/app.css` | the graph page |

**Bind and auth.** The default is `127.0.0.1:4750`. On loopback the checks are the workbench's: `Host` must be exactly `127.0.0.1:<port>`, an `Origin` if present must be the service's own, `Sec-Fetch-Site: cross-site` is refused, a `POST` must be `application/json` and at most 1 MiB, only `GET` and `POST`, and no `Access-Control-*` header is ever sent. Binding anywhere else needs `server.allow_lan: true`, at least one token, and a `server.hosts` list of the `host:port` names the service answers to (a `Host` outside it is refused, which is the defence against DNS rebinding); without all three the service does not start. Tokens are named in the configuration (`{ name, env, run }`), read from the environment, at least 32 characters, compared in constant time. A token with `run: false` can plan but not run. On loopback a token is required only if one is configured. There is no TLS: on a LAN the token crosses in the clear, and the security notes say to put it behind a tunnel or a proxy that adds TLS.

**CLI.** `pivot serve | catalogue | check | routes | render | goals | run | follow | verify`, each printing JSON, exit 0 on success, 1 on a refusal or failed check, 2 on bad usage or configuration. `run` and `follow` in the CLI need `run.enabled` like the service and write the same log.

**Library.** `import { Registry, planRoutes, renderPivot, … } from "pivot"` and the browser-safe `pivot/web` (layout, DOM and SVG builders, view types). Deep paths (`pivot/guard/sqlguard`) resolve too, for the workbench's one-line re-export files.

## 10. The graph page

A constant page with one script and one stylesheet, under the workbench's policy: `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'`. Every element is made by the DOM builder or the SVG builder from fixed lists of tags and attributes; text from the catalogue, from a source or from a model goes in as text nodes. A lint test refuses HTML sinks under `src/web`; Trusted Types is the barrier.

What it does:

- **Starts.** Paste values; each is recognised by type (the person can correct the type). **Goals.** Pick types or inventories, or type a question and review what `plan-goals` proposes; a proposal is applied only when the person accepts it.
- **Types view.** The catalogue as a graph: a node per type, an edge per pivot. Start types and goal types are marked, and the hops of the selected route are highlighted. A route list beside it gives weight, costs, caveats and the proof line.
- **Values view.** The start values as nodes. Selecting a value lists the pivots that take its type. Choosing one calls render and shows the query text, the guard's verdict, the proof line and the caveats. A Run control exists only when the service reports `run_enabled`; its result's found values become nodes linked to the value they came from, so the person pivots onward from any of them.
- Nothing is saved; a reload starts clean. A token, when one is needed, is typed in and held in memory only.

**Shared with the workbench's Graph lens:** the layered layout (`layoutGraph`), the SVG builder and the DOM builder move to pivot and both projects use them. The layout's input is narrowed to the fields it reads (`key`, `type`, `value`, `starting` on nodes; `key`, `from`, `to` on edges), so the workbench's `GraphModel` (with its cards) and pivot's own models both fit. The workbench's `graphOf`, which folds a case's record, and its lens stay where they are.

## 11. Approaches considered

**How the workbench depends on pivot.** (a) A published package: needs a registry account, a token and a publish step, for a consumer count of one. (b) A git submodule: two checkouts to keep in step by hand. (c) **A git dependency on a tag**, `"pivot": "github:homelab-next/pivot#v0.1.0"`. *Picked.* Bun runs TypeScript sources as they are, so there is no build to publish; the lock file records the commit the tag resolved to, so a moved tag cannot change what is installed; the repository is public, so installing needs no credential. For work across both at once, `bun link`.

**Where execution lives.** (a) pivot owns all execution and the workbench calls its run endpoint: splits the workbench's custody in two. (b) pivot has no execution at all: the lab cannot use it alone. (c) **An executor seam.** *Picked.* Planning is pure; the walker takes an executor; each project has one custody point.

**The log's storage.** (a) Reuse the workbench's ledger: it is built around cases, actors and blobs, and it stays there. (b) A JSON-lines file: easy to read, but a crash mid-write leaves a torn line to reason about and locking is by hand. (c) **SQLite via `bun:sqlite`.** *Picked.* Atomic commits, a writer lock for free, and the chain is the same construction as the ledger's.

**What the service will run.** (a) Any text that passes the guard: the guard is a refusal filter, not a parser, and was written to sit behind a person's review. (b) **Pivots only, rendered on the server.** *Picked.* The set of query shapes is the set the catalogue's owner wrote.

**Semantic matching.** (a) Embeddings over adapter text: a model, a store and a threshold to tune, for a catalogue of tens of adapters. (b) Free-text model output parsed afterwards: ids come back misspelt. (c) **A model with enum-constrained structured output, then a deterministic check.** *Picked.*

**Multi-goal search.** (a) Run the single-goal search once per start and goal: the same paths are walked again for every goal. (b) Shortest-path per goal (Dijkstra): gives one route, and the walker wants alternatives when one runs dry. (c) **One bounded depth-first enumeration that records arrivals for every goal.** *Picked.* It is the existing algorithm with a set of goals instead of one.

## 12. Rulings

These are the first version's rulings. The route explorer's are in section 6.5.

- **R1. Separate project, this repository.** The owner's decision.
- **R2. Plan by default; run is opt-in and logged to pivot's own hash-chained log.** The owner's decision.
- **R3. `canonical`, `hash` and `schema` are copied, not shared.** The workbench's ledger is verified with its own copies, so no dependency can change what a recorded hash means. The workbench gains a test that both copies agree on a set of vectors.
- **R4. The workbench depends on a tag by git** (section 11), and never imports `pivot/run/*` or `pivot/service/*`.
- **R5. The registry does not write.** Recording loaded manifests in a ledger is the workbench's; it moves to a function there that reads `registry.manifests()` and `registry.problems`.
- **R6. The trusted-only kinds are an option.** pivot's default is `playbook` and `inventory` (and `types`, as now, by its own rule); the workbench passes its full list.
- **R7. The service runs pivots only,** renders on the server, and takes no query text (section 8).
- **R8. Proof needs three things:** `empty_means: proven-negative`, a complete inventory where one is named, and full coverage. For a route, every hop and every value (section 6.4).
- **R9. LAN needs three things:** `allow_lan`, a token, and a host list (section 9). Run on a LAN needs a token marked `run: true`.
- **R10. Raw results are kept by default,** by hash, beside the log; `run.keep_results: false` keeps the hash only. *For the owner to confirm:* the default could as well be off.
- **R11. The layout and the two builders are shared; the models are not** (section 10).
- **R12. The moved code is published under Apache-2.0.** *For the owner to confirm:* the moved files are the owner's own work, and moving them here makes them public under this licence.
- **R13. Default port 4750.** It does not collide with the workbench's server or its sample fixture.
- **R14. The sample is the workbench's invented sample, cut down** to types, sources, pivots, inventories, one playbook, the data generator and the reputation fixture, with the new adapter fields filled in.

## 13. What comes after

Playbooks run by the service; a result browser over the log; saved sessions in the page; an MCP front for the same handlers; signing the log head.
