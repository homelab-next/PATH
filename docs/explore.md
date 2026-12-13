# Explore routes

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

## The explorer's page (v0.8.0)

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
