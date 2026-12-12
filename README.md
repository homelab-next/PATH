# pivot

**PATH** (Pivot Analysis & Traversal Hub) is this repository's name on GitHub, `homelab-next/PATH`; it was `pivot`. It is used by **CASE** (Case Analysis & Synthesis Environment, `homelab-next/CASE`). Inside the code the name is still `pivot` for now: the package, the imports and the `pivot` command.

Routes between the data you have and the answers you want.

An analyst, or an agent working for one, holds a few values (an address, an account, a host name) and wants an answer ("is this device one of ours?", "who used this address last week?"). The data that answers it is spread over sources that each speak their own dialect.

- pivot holds a catalogue of **adapters** (a source: what it is, how it is reached, what goes in and out, what it is for, its fields), **pivots** (one lookup: a value of one type in, values of another type out) and **inventories** (a list that says whether a value belongs).
- Given starting values (or only their types) and goals, it returns the **routes** between them: which lookups, in which order, at what cost, and what an empty answer along each would prove. The route explorer ranks them by fewest hops or lowest cost, grades every hop, gates the paid and unconfirmed ones, and assembles a final plan for CASE (see "Explore routes").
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

Turn a question into proposed goals (needs a `model`, see below; the model proposes and a deterministic check against the catalogue disposes):

```sh
bun run pivot goals "is 192.0.2.10 one of ours?"
```

Serve the HTTP API on `127.0.0.1:4750` until interrupted. It prints one line, `{ "url": ... }`:

```sh
bun run pivot serve
bun run pivot serve --port 4801
```

`serve` also serves pivot's own page at that address, so pivot works on its own, with no other program. Open `http://127.0.0.1:4750/` in a browser: it plans from types and columns and runs nothing (see "The explorer's page" below).

To try `run` on the sample, give a configuration such as:

```yaml
roots:
  - { path: ./sample, trusted: true, credentials: [] }
run:
  enabled: true
  budgets: { lookups: 20 }
```

Every command takes `--config <path>`, prints JSON on stdout and reasons on stderr, and exits `0` on success, `1` on a refusal or a failed check, `2` on bad usage or configuration, and `3` when `catalogue --json` leaves a refused manifest or a repeated id out. `verify` prints a line of text. `pivot` can also be run as `bun run src/cli/pivot.ts`.

### Run: off by default

`run` and `follow` send queries to sources. They need `run.enabled: true` in the configuration and refuse with exit 2 and `run is not enabled (set run.enabled)` otherwise. With it on:

```sh
bun run pivot run --pivot address_to_asset --value 192.0.2.10 --why "is it ours"
bun run pivot follow --start address=203.0.113.250 --goal inventory:assets --why "is it ours"
bun run pivot verify
```

`verify` prints one line, for example `3 entries, chain intact, head 1a2b3c4d5e6f`, and exits 1 when the chain, a gap, a double result or a kept result does not check. A chain cannot show that the end was cut off, so keep a head hash somewhere else (the service's `GET /v1/log` gives it) and check it with `pivot verify --head <hash>`. `verify` reads a copy of the file's bytes: a copy taken in the middle of a commit, or after a crash that left a journal beside the file, can fail, and passes again once the writer is idle or the log has been reopened.

`run` and `follow` open the same log file as the service, which has one writer. While the service runs they are refused with `the log is in use by another process (stop the service, or call its run endpoint)`. `run` also takes `--budget <n>` for a lookup that costs something, up to the ceiling in `run.budgets`.

## Explore routes

The explorer answers "I have an address and an email address: what can I reach, and how, to find the users on a box?" with no value at all. It plans from **types**; a value is optional and only echoed back. A value of the right type never changes the plan; a value that does not match its type is refused and its type is not used.

The worked example is a catalogue with three tables, one source each:

| Table | Columns (type) | Pivot |
|---|---|---|
| `hosts` | `ip` (address), `hostname` (host), `user` (account) | `address_to_host`: from address, to host, yields `hostname` and `user` |
| `users` | `user` (account), `mail` (email), `display` (name) | `email_to_user`: from email, to account, yields `user` and `display` |
| `mail` | `user` (account), `mail` (email) | `account_to_email`: from account, to email |

Ask with two types-only starts and one goal:

```sh
bun run pivot routes --start address --start email --goal account
```

A `--start` without `=value` is a type alone; `--start address=192.0.2.10` still works. When any start has no value, `routes` prints `{ ok, explore }`. When every start has a value it prints today's plan, and adds `explore` only when `--sort` or `--max` is given, so existing callers see the same bytes.

- **Same-row reach.** One lookup reaches every type its row yields, not only its `to`. `address_to_host` reads one row of `hosts`, so it reaches `host` *and* `account` at once: the route to `account` is that single hop, and `email_to_user` is the other one-hop route (it also reaches `name`). A pivot reaches exactly its declared `yields` plus `to`. A column no pivot yields is not reached, and a join to another table is an ordinary hop: from `address` to `email` is `address_to_host>account_to_email`.
- **Ranked routes.** Per goal, every route up to `--max` (default and cap 20), at most `--max-hops` hops (default and cap 6). `--sort hops` (the default) ranks by fewest hops, then weight, then pivot ids; `--sort cost` by weight first. A route is minimal, every middle hop reaches a type not yet reached, and the same lookups in another order are one route. A route that reaches several goals is listed once, under each of them. Playbooks whose inputs are all reached are listed beside the routes, not ranked with them.
- **Re-plan on choice.** `taken` is the list of pivots the person chose, in order. The reached set is the starts plus every type the taken hops reach, and the routes are ranked again from there. Taking `address_to_host` above marks `account` as `reached` by `address_to_host`, and any goal still open is planned from `address`, `email`, `host` and `account`. A taken hop that does not apply is refused with a sentence.
- **Why there is no route.** Each goal with no route says why, for example `no pivot reaches a T`, `the only routes use unconfirmed sources: …` or `no route within 6 hops`. A search that hits its step cap keeps what it found and says `complete: false`.

Over HTTP the same plan is `POST /v1/explore` (a plan token is enough):

```json
{ "starts": [{ "type": "address" }, { "type": "email" }], "goals": [{ "kind": "type", "type": "account" }],
  "taken": ["address_to_host"], "sort": "hops", "limits": { "max_hops": 6, "max_routes": 20 } }
```

It answers `{ "ok": true, "sort", "limits", "starts", "taken", "reached", "goals", "routes", "playbooks", "refused", "caveats", "complete", "steps" }`, or 400 with `{ "ok": false, "reasons": [sentence] }`. With a model configured, `POST /v1/plan-goals` turns "users on a box from an ip and an email address" into the start types `address` and `email` and the goal `account`. It plans from the value starts, the page's start types (`start_types`, optional in the body) and the model's. It lists in `dropped`, with the reason, a start type no pivot takes or a goal no pivot reaches. A goal with no route is not dropped: it keeps its Accept and carries the reason (`reason`), which says when the search stopped at its step cap.

### The explorer's page (v0.8.0)

`pivot serve` opens a graph-first page: the set-up on the left, the graph in the middle, the selected node on the right. The page plans and shows. **It never runs a lookup, follows a route or renders a query**: no button on it does, and the browser test (`tests/web/browser-scenario.test.ts`) fails if the page ever asks for `/v1/run`, `/v1/follow` or `/v1/render`. Running stays where it was: `pivot run` and `pivot follow`, `/v1/run` and `/v1/follow`, all behind `run.enabled` and the run log. The page asks only `GET /v1/graph` and `POST /v1/explore`, and plans from types and columns alone: it has no pasted values.

**Categories group real fields.** A category is a type (`ip`, `email`, `aws_account`). It is not a field: it groups the real `source.table.column` fields that carry it, and the page lists them under it (in the explorer's test fixture 29 columns carry `ip`: 12 are drawn beside the node, `+17 more` are listed in the panel). A source may state its own name for the category (`native:` on a column), and the right panel shows each source's own name, not a fixed standard; a type may also state a normalisation rule, STIX types and tags.

**Starts and goals are of either kind, mixed.** Each start and each goal is a category or one real column (`cloud.ec2_ips.public_ip`). Choose them in the set-up column's lists (a Types group and a Columns group, searchable), or click a node and use the buttons on the right. A request to `POST /v1/explore` takes `{ "type": "ip" }` or `{ "column": "cloud.ec2_ips.public_ip" }` as a start, `{ "kind": "type", "type": ... }` or `{ "kind": "column", "column": ... }` as a goal, and optional `filters`. A column goal is reached only by a hop that yields that column; a column start is one value of its category, read from that field. Every hop names the field it reads and the fields it yields.

**Grades, cost classes, gates.** Every hop carries an *evidence grade*, `verified`, `api-model`, `tool-name` or `weak` (stated on the pivot, else derived from its source and inventory), and a *cost class* from its weight: `free`, `S` (up to 0.01), `M` (up to 1), `L` (up to 10) or `XL`. The set-up column's two filters cut the graph: a cost ceiling (default `XL`) and a weakest link allowed (default `weak`, which also allows unconfirmed sources). A hop is **gated** when its source costs money (a paid API, or a pay-per-lookup or per-terabyte store, even when the estimate rounds to free) or when its source is unconfirmed: a person must approve it in CASE. A goal that no route meets under the filters says why, for example `the only routes have a hop costlier than S`.

**The final plan.** Each goal's ranked paths show their hops. **Add to plan** puts a whole path (or one hop) into the final plan; **Update plan** drops the picks the filters no longer allow and says which. The plan is a tree from the starts with each hop's pivot, grade, cost class and a gate marker, the real fields at every hop, and a summary line such as `5 goal(s) committed · 4 distinct lookup(s) to run · weakest evidence weak · highest cost M · 2 gated hop(s)`. **copy JSON** gives the `path-plan` version 1 document (`docs/plan-json.md`, `PLAN_JSON_SCHEMA`), which CASE can import later; the same picks give the same bytes within a release.

**Plan first (v0.8.2).** The graph shows only the final plan: a found route is drawn faintly while the pointer is on it and is never highlighted, and in the Path view only the plan's nodes and edges show (before anything is added, just the starts and goals). Every route and hop has an **Add to plan** button; what is added leaves the paths list (a goal's section once a route for it is in the plan, a hop's row once it is), so clicking the same spot five times adds the best route for five goals. Removing a pick from the plan brings its section back, and `n in plan · show` at the end of the list reveals the hidden ones.

**Three views over the same graph.** *All* draws every type; *Layers* draws the types and sources by distance from the starts, to a chosen depth, over the pivots the filters allow; *Path* shows only what the found paths (or the plan's hops) touch. A seeded layout means nothing moves when the view changes. Field view draws columns as nodes, find a node highlights matches, and the view you chose is kept for the session (browser `sessionStorage`); the plan is not.

**The full catalogue (slice 25).** The synthetic company's catalogue is three folders, one per layer: `synth/catalogue-stack/`, then the org overlay `synth/catalogue-stack-org/` and the insider overlay `synth/catalogue-stack-org-insider/` (a build merges them into `<synth>/root/`, which also carries the mess's quality notes). The page's config takes several roots, and the three folders do not clash (each file name is its own), so to explore every table the company generates, name them all:

```yaml
roots:
  - { path: synth/catalogue-stack, trusted: true }
  - { path: synth/catalogue-stack-org, trusted: true }
  - { path: synth/catalogue-stack-org-insider, trusted: true }
```

Add `- { path: synth/catalogue-stack-org-evidence, trusted: true }` as a fourth root to explore the evidence tables too (`remote_sessions`, `host_artifacts`, `exhibits`, with the `exhibit` type). The page then shows the person-level, badge, share, exhibit and session fields, and the routes through them.

then `pivot serve`. `/v1/graph` then carries the person-level types (`unit`, `team`, `ticket`, `entitlement`, `badge`, `share`) and their pivots, and the explorer routes an `address` to an entitlement or a unit and an `account` to its file activity, shares and badges. (Pointing the page at `<synth>/root` of a built company does the same over one folder, and runs lookups too.) `tests/synth/explore-full-catalogue.test.ts` pins this; `tests/synth/catalogue-coverage.test.ts` checks, for each layout, that every table and column in the lake is declared, every type has a pivot in and out, and the person-level types lie in one component with `account`, `host` and `address`.

**Suggest paths** turns a few words ("an ip and an email, find the customer") into starts and goals from the catalogue's own words, offline; with a model configured it asks that model and checks its answer against the catalogue.

## A synthetic company

The sample is a few tables; a synthetic company is a lake big enough to investigate in. A generator writes a fake company of a few hundred people and hosts over a month (people, workstations, servers, sites, guest WiFi, outside services), the background noise of thirteen log sources, the real-world mess such logs have, and nine storylines placed into the noise, each with a known answer. Everything in it is invented: its people, hosts, vendors and domains (`*.example`), and its internal addresses, which are computed and never written out.

```sh
bun run synth <synth>                       # the default company: 30 days, 200 people, 300 hosts, 3 sites
bun run synth <synth> --days 4 --users 12 --hosts 16 --sites 2 --volume 0.05   # a tiny one, as the tests build
```

`<synth>` must be empty or new. The build writes three things into it and nowhere else:

- `<synth>/lake.sqlite`: the lake, one SQLite file whose `_lake_meta` says `kind = pivot-synthetic-lake`, `format = 1` (`2` for the stack layout, below), the parameters and a content digest. The same parameters give the same bytes. A build projected over 2 GB is refused before a file is made.
- `<synth>/root/`: a root over the lake: thirteen sources on the `fakeathena` connector, the pivots between them, field notes on every column, four inventories, and the mess's declared quality notes. Load it as a trusted root (a `fakeathena` source is accepted only from one).
- `<synth>/truth/`: one ground-truth file per storyline placed (`<storyline>.json`: the task an analyst is given, the summary, the entities, the expected findings and the scored parts), one per week of the period for the sources' health (`source-health-<k>.json`, at most five), and `mess.json` (everything the mess did, declared or not). **The ground truth is never in the lake or the root**; nothing a query can reach holds it.

The thirteen sources (id: table): `signins`: `signins`, `groups`: `group_members`, `process`: `process_start`, `dns`: `dns`, `proxy`: `proxy`, `flows`: `flows`, `dhcp`: `dhcp_leases`, `wifi`: `wifi_events`, `email`: `email`, `cloud`: `cloud_audit`, `vulns`: `vuln_findings`, `assets`: `assets`, `reputation`: `reputation`.

The nine storylines, five malicious and four benign look-alikes: `password-spray`, `phish-chain`, `insider-exfil`, `crypto-miner`, `cloud-key` (malicious); `vpn-travel`, `it-admin`, `backup-job`, `smart-tv` (benign). Each is a YAML manifest under `synth/storylines/`; a new one needs no code.

A ground truth is format 2 (`readGroundTruth` reads format 1 too, as before). Beside the findings (the claims, weighted by `claims_weight`) it holds up to eight **parts**, each scored by code against one field of the analyst's product: `label` (a verdict, `hostile | benign | undetermined`, with an optional `credit` for a near miss), `set` (entities as `type:value`, or conformance items as `<source>|<cause>`, by F-beta, an item with an interval matched by overlap), `interval` (the window, with a slack), `metric` (a whole number within a tolerance) and `forbid` (a value that zeroes the task). Each storyline scores its verdict (30), its entities (10) and its window (10) beside its claims (50); a malicious one also forbids `benign`, and a benign one gives `undetermined` 250 of the verdict. A source-health truth (`kind: source-health`, case type `source-gap`) is made from what the mess did in its week: its task starts from nothing and asks only whether the sources are complete, unique and on time in the window; its parts are the items (60), the proxy gap's hours in the week that has it (10) and the WiFi skew's minutes (10), beside its claims (20).

**What the connector bills.** `fakeathena` is billed as a scanning lake is: by the simulated bytes a statement reads, at 5 USD a terabyte (10^12 bytes), at least 10 MB a query, rounded once to a millionth of a dollar. Only the days the request's window touches are read, and only the share of the table's columns the statement names (`select *` reads them all). Seven sources are costly (`signins`, `process`, `dns`, `proxy`, `flows`, `email`, `cloud`), five are free (`groups`, `dhcp`, `wifi`, `vulns`, `assets`) and `reputation` costs 0.002 USD a lookup. An estimate is a query of its own (`EXPLAIN (TYPE IO, FORMAT JSON) ...`), recorded in the log and answered from the lake's partition list without running anything. Every stored result says what it scanned. The lake speaks SQLite's SQL; nothing is translated. To run costly pivots, give the service a ceiling in dollars:

```yaml
run:
  enabled: true
  budgets: { USD: 5 }
```

### Two layouts: generic and stack

A build has a `layout`: `generic` (the default, everything above) or `stack`. The generic layout builds exactly what v0.5.0 built for the same parameters, byte for byte; `layout: "generic"` is dropped from the checked parameters, so nothing it writes changes. The stack layout is a second, separate shape of the same invented company: its tables, catalogue (`synth/catalogue-stack`, `SYNTH_CATALOGUE_STACK`), storylines (`synth/storylines-stack`, `SYNTH_STORYLINES_STACK`) and mess are its own, and `layout: "stack"` is kept in the parameters the lake records. It mirrors a security stack of Wazuh (manager, archive and OpenSearch alert index), Windows Event Log and Sysmon, auditd, Zeek and Suricata sensors, a Caddy web front behind a SafeLine-style WAF, a honeypot, UniFi gateways sending CEF, and an OCSF copy of it all.

```sh
bun run synth <synth> --layout stack                                                         # the default company, stack-shaped
bun run synth <synth> --layout stack --days 4 --users 12 --hosts 16 --sites 2 --volume 0.05  # a tiny one, as the tests build
```

The stack's seven sources and fifteen tables. SQLite has no schemas, so Trino's `<schema>.<table>` is written `<schema>_<table>`; each table's field notes name what it mirrors.

| source (lookup weight) | table | mirrors |
|---|---|---|
| `wazuh-archive` (0.002) | `wazuh_events` | The manager's archive: every event, `decoder_name` saying which tool wrote it, the tool's own fields in `data_json`, the original line in `full_log`. The archive table is `wazuh_events`. |
| `wazuh-alerts` (0.001) | `wazuh_alerts` | The OpenSearch alert index (`rule.level` flattened to `rule_level`): the archive's rows at level 3 or more, with `id`, `rule_groups` and `manager_name`. |
| `ocsf` (0.001) | `ocsf_authentication`, `ocsf_network_activity`, `ocsf_dns_activity`, `ocsf_http_activity`, `ocsf_file_activity`, `ocsf_detection_finding`, `ocsf_vulnerability_finding` | `ocsf.authentication` and the rest: six computed from the archive's rows (Linux PAM, SSH and sudo; Zeek connections and Suricata flows; Zeek DNS; Caddy access; auditd watches and FIM; FIM and custom-rule findings), and a weekly vulnerability scan of its own. |
| `honeypot` (0) | `honeypot_events` | `honeypot.events`: hits on the trap from outside, with credentials and requests as markers only. |
| `safeline` (0) | `safeline_attack_events`, `waf_requests` | SafeLine's attack events with its API's field names and types (`start_at`, `end_at` in epoch seconds) plus `event_time`, the lake's copy of `start_at`; and a per-request log joined by `event_id`, which is modelled, not SafeLine's own. |
| `wazuh-agents` (0) | `wazuh_agents` | Wazuh's agent list, modelled: every host with an agent, its address, MAC, OS, group, site and status. The complete host inventory. |
| `itsm` (0) | `itsm_change_request`, `itsm_cmdb_ci` | An ITSM's change and CI tables as it exports them (v0.7.0), modelled: the owner's stack has none. One change row per affected CI, numbered `CHG0010001` onward over the period; the CMDB's criticality, exposure and data class per host. |

The firewall is not a table of its own: it is the archive's `unifi-cef` decoder, the CEF extensions (`src`, `dst`, `UNIFIsrcClientMac`, `UNIFIsrcClientHostname`, `UNIFIdstDomain`, ...) in `full_log`, so one Blocked by Firewall row ties a MAC, an address, a hostname and a destination. Every stack table has its tool's own time column (`event_timestamp`, `timestamp`, `time`, `event_time`) and no `dt`; the lake still partitions by the UTC day of it. JSON columns hold canonical JSON of at most 4000 characters; pivots read them with SQLite's `json_extract(data_json, '$.win.eventdata.targetUserName')`, whose Trino spelling is `json_extract_scalar`. `json_each` and every table-valued function are refused by the plan check. The field reference for `data_json` and `full_log`, decoder by decoder, is the stack catalogue's own README.

**Modelled, not taken from any real deployment:** the agent list, the per-request WAF log, UniFi's client-event extensions (`UNIFIclientMac`, `UNIFIaccessPointName`, ...), and the ruleset: rule ids 100100 to 100909 in Wazuh's custom range, levels on Wazuh's scale, alerts from level 3. Every host, account, address, domain, path, signature (`SYNTH ...`), payload (`<synthetic-payload-NNN>`) and CVE (`CVE-2099-NNNN`) is invented. **Not modelled:** `ocsf.compliance_finding`, Zeek HTTP (`ocsf_http_activity` carries Caddy only), syscollector, rootcheck, clamd, email and cloud audit, and a real OpenSearch connector. Windows logons are not mapped into `ocsf_authentication`, which holds Linux PAM, SSH and sudo only, so a Windows sign-in is found in the archive: a lesson in where to look.

**Derived tables and their price.** The alert index and the six derived OCSF tables are computed from the archive's final rows of each day, after the storylines and the mess, so one event is in three places and an archive defect (a sensor outage) shows in OCSF too. A stack lake's catalog is format 2: `_lake_tables` gains each column's simulated width, and a statement pays the share of a partition its named columns weigh, so one that reads `data_json` pays most of a day of the archive and one that names `event_timestamp, agent_name, rule_id` a few per cent. Under `sort: "cost"` the explorer therefore prefers the alert index and OCSF to the raw archive where both answer.

**Storylines and mess.** Eleven storylines, seven malicious and four benign: `crypto-miner`, `insider-exfil`, `password-spray`, `phish-chain`, `ssh-key`, `waf-burst`, `firewall-beacon` (malicious; `waf-burst` and `firewall-beacon` have the new case types `web-attack` and `blocked-connection`), and `backup-job`, `it-admin`, `smart-tv`, `travel-ssh` (benign). Nine are the generic storylines ported, seven keeping their ids, with `ssh-key` and `travel-ssh` in the places of `cloud-key` and `vpn-travel`, as the stack has no cloud audit and no VPN log; `waf-burst` and `firewall-beacon` are new, and no storyline id is a case type, so a case record names no storyline. A stack storyline names an event kind (`sysmon.process_create`, `sensor.connection`, `unifi.blocked`, ...) and its fields, rendered by the same code the background noise uses, so its rows have the noise's shape; its ids, URIs and times follow the background's formats too (milliseconds and seconds off the schedule, SafeLine ids in the noise's series). The generic layout's storylines still write whole-second times, a known limit kept so the generic build stays byte for byte v0.5.0's. The mess keeps the generic rule names with the stack's effects: a sensor outage (`sensor-gap`, its window drawn clear of every storyline's sensor rows, so it is truly empty, its length the note's amount in hours), the last site's sensor never connected (`sensor-site-coverage`), UniFi's own clock seven minutes ahead (`unifi-clock-skew`), a renamed workstation, a randomising wireless client, partial guest DNS (inventories `zeek-dns-corp` and `zeek-dns-guest`), and a re-sent sensor buffer whose copies differ only in `ingested_at` (`sensor-resend-duplicates`, declared on OCSF too as `ocsf-sensor-resend-duplicates`). The profile pivots give a source-health check one row an hour (the archive's has a column per decoder, so a week is 168 rows, inside its limit of 500).

**The L1 queue (v0.7.0).** A stack build also writes the ground truth of an analyst's first-line queue. *What is queued:* the alert index's rows at `rule_level >= 8` (`QUEUE_LEVEL`): the member-added rule (8), Suricata's alerts of severity 1 and 2 (as rule 100610 at 12 and 9; Suricata is never read again from the archive) and the custom rules at 10 to 12. *What is not:* the index below 8 (logons, sudo, FIM and watched files at 7, Suricata severity 3 at 6, every UniFi block at 3), which is the index analysts search, not a queue; and SafeLine's attack events, the WAF log and the honeypot, which are the WAF's and the trap's own records of what they handled, read as enrichment. So waf-burst and smart-tv raise no queue item and stay investigation tasks. *The grouping:* the queue alerts in `(timestamp, id)` order; an item opens at an alert whose entity has no open item and takes that entity's later alerts within two hours of its first (`GROUP_HOURS`), at most sixteen (`ITEM_ALERTS_MAX`). The entity is the alert's agent, except a sensor's alert on traffic (Suricata's `eve.json`, Zeek), which is about the company host of its source address (else its destination's), else the outside address. A re-sent copy falls in its original's item, so the grouping deduplicates the mess's re-sent buffer. Items are numbered `q-YYYYMMDD-NNNN` by the UTC day of their first alert and by time within it, true and false alike; a build of more than 1000 items (`QUEUE_ITEMS_MAX`) is refused. *The item's task* is public, one template over its facts (`itemTask`): case type `alert-triage`, title `Alerts on <entity>: <first rule>`, a question naming the item, its entity, its count, its first time and its rules, the alert ids and the entity as starting values, the window from a day before the first alert to six hours after the last, wanting an `alert`, seed route `alert_to_details`. An analyst could compute the whole queue from the lake.

*The truths* are beside the root, never in a lake row or the root: `<synth>/truth/triage/<item>.json` (a format 2 ground truth of kind `triage`, its `storyline` the item id) and `<synth>/truth/triage/queue.json` (`{ format: 1, items: [{ item, first, last, entity, alerts, rules, disposition, storyline, lines }] }` by first). The subfolder keeps `truth/*.json` what v0.6.2 wrote. An item's disposition is the highest of its alerts': a storyline's alert gives its storyline's (malicious `tp-escalate`, benign `benign-tp`), a background alert its line's (a change request authorises the six queue lines' `benign-tp` ones; every v0.6.2 line is `fp`). Its parts: a `cost` part on the disposition (`TRIAGE_COSTS`: a true alert called `fp` costs 1000, a false one called `tp-escalate` 300), a `route` label (`fp` to `detection-engineering`, `benign-tp` to `close`, each crediting the other 800; `tp-escalate` to `incident-response` on a host of CMDB criticality 1 or 2, else `investigation`), and for `tp-escalate` the storyline's entities. At TINY the queue holds 42 items (12 `tp-escalate`, 20 `benign-tp`, 10 `fp`); at DEFAULT about 250 (11, about 90, about 150).

*What it rests on.* Three content rules fire in the renderer from the row's content, the SIEM's own logic: an encoded command line (100213), an SSH success from an outside address (100404) and a large outbound transfer (100702); they produce OCSF detection findings like the other custom rules. Six queue lines and a top-up give every queue rule at least two background alerts a period (after the mess and the storylines' quiet), so no rule fires only on a storyline. The ITSM source holds the change requests that cover the benign lines and the benign storylines (it-admin, travel-ssh and backup-job carry their own), and the CMDB that sets the hostile route. *What stays the same:* the generic layout builds byte for byte what it built; every v0.6.2 stack catalogue file but its README keeps its bytes; every storyline's investigation truth keeps its task, summary, findings, entities and parts (only its `events` grow); no lake column holds a disposition, a line or a storyline.

**Pivoting through it.** Some worked chains, each hop a pivot of the stack catalogue (the values are the synthetic company's):

- *Address to the machine behind it:* `address_to_unifi_client` (the UniFi client events of the address name its MAC, hostname and access point) → `mac_to_agent` (the agent list: the host and its agent id).
- *A process on one host, and where else it ran:* `host_to_processes` (Sysmon 1 on `ws-1234`: the SHA256, the account, the process GUID) → `hash_to_processes` (every host where that SHA256 ran).
- *Sysmon process to Zeek connection by Community ID:* `host_to_processes` → `process_guid_to_network` (Sysmon 3 of that GUID: where it connected) → `address_conns_in` (OCSF network activity towards that address, with each flow's Community ID) → `community_id_to_flows` (the Zeek `conn` row and the Suricata `flow` row of that one connection, and the Zeek uid).
- *Suricata alert to Zeek DNS to host:* `signature_to_alerts` (the alert index: who tripped `SYNTH ...` and towards where) → `address_to_dns_queries` (the internal end's Zeek DNS lookups) → `domain_to_dns_clients` (who else asked for that name) → `address_to_agent` (which hosts those are).
- *Windows logon to account to Linux sudo:* `host_to_logons` (4624 on a Windows server: `a.ashford`, logon type 10, from which address) → `account_to_linux_commands` (what `a.ashford` ran with sudo, on which Linux host) → `host_to_linux_commands` (what auditd saw on that host, by uid).
- *WAF event to its requests to Caddy to the client to UniFi:* `address_to_waf_events` (SafeLine's attack events from `203.0.113.x`) → `waf_event_to_requests` (the requests, attack types and actions of one event) → `url_to_web_requests` (Caddy's access log through OCSF HTTP: who asked for that URL and what it answered) → `address_blocked_from` (what UniFi blocked that client address from reaching).

**The explorer on the stack catalogue.** The explorer is not changed in v0.6.0. Over the stack's 53 route pivots and seventeen types, every single-goal plan between two distinct types completes at five hops, and so does each storyline's start with its truth's entity types as goals. At the default six hops every pair still returns routes, but 5 of the 272 single-goal plans stop at the 100,000-step cap; such a plan says it is incomplete. From v0.7.0 the explorer walks chains only (a minimal route is a chain from a start, each hop starting from a type its predecessor reached first) and leaves a chain that cannot arrive in the hops left; its plans are byte-identical but for `steps`, and on the stack catalogue no single-goal plan stops, at five hops or six.

### The org-shaped company (v0.9.0)

A stack build can also be shaped as an organisation: `--org` (only with `--layout stack`) adds three business units (`unit-a`, `unit-b`, `unit-c`, invented; `unit-c` holds the OT segment), their teams and manager chains, five person-level tables (`org_people`, `hr_events`, `helpdesk_tickets`, `org_entitlements`, `org_unit_assets`), nineteen storylines in harmful/benign pairs, and a truth for each queue item's route. `--variants N` (2 to 4, only with `--org`) places every storyline N times, each variant with its own cast and a neutral key.

```sh
bun run synth <synth> --layout stack --org                           # the org-shaped company, one variant per storyline
bun run synth <synth> --layout stack --org --variants 3 --days 4 --users 12 --hosts 16 --sites 2 --volume 0.05
```

The five tables are modelled, not any real product's schema, and they hold invented people only. They are marked TLP:AMBER (`org-hr`, `helpdesk`, `entitlements`) and TLP:GREEN (`org-assets`, the unit's hosts and applications). Their presence is the owner's open question Q3 and is provisional. A build without `--org` writes exactly the bytes v0.8.3 wrote. The details (the role matrix, the storylines, the truth files and the limits) are in `docs/org-company.md`.

**The insider layer (v0.10.0).** `--insider` (only with `--org`; `insider: true` in the params) adds four modelled tables under the org: `badge_events` and `file_access` and `data_inventory` (TLP:AMBER, compartment `insider`), and `exercise_registry` (TLP:RED, compartment `exercise`). Six storylines in three harmful/benign pairs (`departing-insider`/`role-change`, `borrowed-badged-out`/`holder-badged-in`, `exercise-intrusion`/`exercise-activity`) route to `insider-inquiry` and carry the label parts `inquiry`, `deconfliction` and `notify`. The `compartment` field is a label only; enforcement is a future access layer. Details and limits are in `docs/org-company.md`.

```sh
bun run synth <synth> --layout stack --org --insider
```

**The evidence layer (v0.11.0).** `--evidence` (only with `--org`; `evidence: true` in the params) adds three modelled tables, `remote_sessions`, `host_artifacts` and `exhibits` (TLP:AMBER, compartment `exhibit`), and an exhibit per acquired host, each with two copies, one of which may be tampered. Three storylines (`cybercrime-intrusion` with its benign twin `admin-maintenance`, and `cybercrime-borrowed`, which needs `insider` too) route to `cybercrime-investigation` and carry the label part `referral` (`refer`, `hold` or `decline`), a `timeline` scorer and optional truth `statements` for a simulated witness. The data is modelled and invented. Details, caps and limits are in `docs/org-company.md`. Known limit: the older stack layout's storylines (slices 15 to 18) do not meet the stricter tells standard that the org, insider and evidence storylines meet; for one, `scriptrun.exe` appears only in storyline rows of a plain stack build (see `docs/org-company.md`, Known tells).

**v0.12.0.** Opt-in `hardened: true` (`--hardened` in `bun run synth`) on the stack layout: default builds are byte-identical. It adds benign look-alike decoys, per-build drawn values, natural cadences and counts, and joint id numbering across tables, so literal values, tool names, ids and cadences no longer separate a storyline from the background. Build cost: +1.5% lake bytes; the queue is 691 items against 257 at 30 days and 200 users. Blind red-team check (see `docs/hardening.md`): the hardened build's analyst found 5 of 7 attack storylines (the default's found all 7), and flagged three decoys as attacks; attacks with a distinctive behaviour chain remain detectable. CASE adopts it by pinning v0.12.0 and building hardened setups; a measurement run over an existing setup is not changed.

**The effects layer (v0.13.0).** `--effects` (stack layout only; `effects: true` in the params, recorded only when true) adds a simulated-response world: an empty `response_actions` table, a truth-side effect table (`truth/effects.json`) that says which rows belong to which storyline beat and which action stops each beat, and three storylines in `synth/storylines-stack-effects/`. It composes with `org`, `insider`, `evidence` and `hardened`, and a build whose projected lake is over 1.2 GB is refused, because the world lake a responder works on is a copy. PATH performs no action; see `docs/effects.md`.

```sh
bun run synth <synth> --layout stack --effects
```

**The CTI option (v0.14.0).** `--cti` (stack layout only; `cti: true` in the params, recorded only when true) adds invented open-source reporting: the tables `intel_reports`, `ioc_feed` and `ioc_history`, one outside host shared by three of the storylines, and four rollup tasks (by operator, vulnerability, nation and time window). It adds the part fields `claims` and `judgments` and the scorer `calibration`. Builds without it are unchanged; see `docs/cti.md`. v0.14.1 adds, in the cti overlay only, `report_to_addresses`, `report_to_domains` and `report_to_hashes`.

```sh
bun run synth <synth> --layout stack --cti
```

**v0.11.1.** (1) Refused picks: a pick that no node or start can feed is refused alone, and the plan, summary and JSON are built from the rest (additive `refused` field). (2) Catalogue completeness: the org and insider overlays declare every person-level type and pivot (new types `entitlement`, `team`, `badge`, `share`, and new pivots to and from them), the evidence overlay adds the `exhibit` type and pivots over its three tables, and `tests/synth/catalogue-coverage.test.ts` checks each layout, evidence included. (3) Shared ids with CASE: the pivots `account_to_file_activity`, `host_to_file_activity`, `account_file_summary`, `account_to_badge_days`, `account_touched_stores` and the source `person-data` are defined here with the same ids and definitions CASE used in its own overlay, so CASE can drop its copies. The roots of builds changed (the overlays gained types and pivots); the lakes and truth did not.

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
  parallel: 2                      # run and follow requests at once; plan-goals has its own count of the same size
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

### Field notes: what a field reveals, and the values in its text

A free-text field often holds more than its name says: a wireless controller's message names the device and the access point it joined, but a planner that sees only `message` cannot know that, and nothing pulls the values out. A column (or endpoint field) can say so with `reveals`, and carry `extract` rules that pull typed values out of its text. The sample's `sources/wifi.yaml`:

```yaml
    columns:
      - name: message
        meaning: The controller's message, as free text.
        reveals: >-                                   # at most 300 characters
          A connection message names the device's host name, the last two bytes of its hardware address, and the access point it
          joined, as "<host> <xx:xx> connected to <access point>. Connection Info: ...". A disconnection message names neither.
        extract:                                      # at most 8 rules
          - { id: device, type: asset, pattern: '^(\S+) [0-9a-f]{2}:[0-9a-f]{2} connected to ' }
          - { id: access_point, type: host, pattern: ' connected to (\S+?)\. Connection Info:' }
```

A rule's `type` must be a loaded observable type. Its `pattern` is a JavaScript regular expression of at most 200 characters with exactly one capture group, compiled with no flags. A pattern that does not compile, has no group or two, holds a control character, has a backreference (`\1`, `\k<name>`), or has a nested quantifier (a quantified group that holds a quantifier or an alternation: `(a+)+`, `(a*)*`, `(a|aa)+`) is refused when the catalogue loads, with a message naming the source, the field and the rule. Extract rules are accepted only from a trusted root, as types are, because a rule's pattern runs on every result.

A pivot can note its own result columns under `columns: { <name>: { means?, reveals?, extract? } }`. A column the pivot selects under the source column's own name (`select message from wifi ...`, not `select address as message ...`) inherits that column's meaning, reveals and rules; what the pivot states replaces what it inherits. The registry fills the result into the pivot's `columns`.

`extractObservables(columns, rows, notes, observables)` runs the rules over a result. For each column, each rule and each row in order, the rule runs once on the string cell, cut to 4096 characters; its capture, trimmed, is kept when it matches the rule's type. A value is given once per column and rule, at the first row it is in, and a rule gives at most 200. It returns `{ type, value, column, rule, row }[]`, and it is pure. The catalogue view shows each field's `reveals` and its rules as `{ id, type, leads }`, where `leads` names the pivots that take that type, so a planner sees that the WiFi message leads to `asset_to_accounts`. Each pivot's view lists its noted `columns`.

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
import { Registry, Observables, ConnectorPool, Secrets, planRoutes, explore, renderPivot, extractObservables } from "pivot";

const registry = Registry.load([{ path: "./sample", trusted: true, credentials: [] }]);
const observables = new Observables(registry.types());
const window = { from: null, to: null };

const plan = planRoutes(registry, observables, {
  starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "inventory", inventory: "assets" }], window,
});
// types alone: the explorer's ranked routes, no value needed
const ranked = explore(registry, observables, { starts: [{ type: "address" }], goals: [{ kind: "type", type: "account" }], window, sort: "hops" });
const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
const query = await renderPivot({ registry, pool, observables }, { pivot: "address_to_asset", value: "192.0.2.10", window });
pool.closeAll();
console.log(plan.goals[0]?.routes.length, ranked.routes[0]?.id, query.ok && query.text);

// typed values out of a free-text field, by the rules its notes carry
const message = registry.source("wifi")!.tables[0]!.columns.find((c) => c.name === "message")!;
const found = extractObservables(["message"], [["ws-17.example.net 3f:9a connected to ap-9. Connection Info: band=5GHz"]], { message: { extract: message.extract ?? [] } }, observables);
// [{ type: "asset", value: "ws-17.example.net", column: "message", rule: "device", row: 0 }, { type: "host", value: "ap-9", ... }]
```

Planning (`planRoutes` and `explore`) and rendering are pure: they contact nothing and write nothing. `followRoutes` takes an executor, so whoever calls decides custody; pivot's own is `runLogged` with `RunLog`. `pivot/web` is the browser-safe part (layout, DOM and SVG builders). Deep paths such as `pivot/guard/sqlguard` resolve too. A project can depend on a tag by git, for example `"pivot": "github:<owner>/PATH#v0.13.0"`.

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.
