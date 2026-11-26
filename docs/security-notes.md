# Security notes: the service, the log and the page

What pivot relies on, and what it does not do. Each claim below names the test that holds it; the file is where to look. Nothing here is a promise about a machine you do not trust. pivot is built for one person, or one lab, on a network that person controls.

## Bind and auth

- **It listens on `127.0.0.1` and answers only to its own name.** The default bind is `127.0.0.1:4750`. A request must carry `Host: 127.0.0.1:<port>` exactly (`localhost:<port>` is refused), an `Origin` must be the service's own, `Sec-Fetch-Site` must be `same-origin` or `none`, a `POST` must be `application/json` and at most 1 MiB (counted as the body arrives, whatever `Content-Length` said), and only `GET` and `POST` are answered. No `Access-Control-*` header is ever sent. (`tests/service/boundaries.test.ts`, `tests/service/auth.test.ts`; `Bun.serve` appears in one file, held by the first test in `tests/service/boundaries.test.ts`.)
- **A bind off loopback needs three things, or the service does not start:** `server.allow_lan: true`, at least one token, and a `server.hosts` list of the `host:port` names it answers to. With `run.enabled` on a LAN there must also be a token marked `run: true`. A `Host` outside the list is refused, which is the defence against DNS rebinding. (`tests/service/auth.test.ts`, `tests/service/boundaries.test.ts`.)
- **Tokens are named, from the environment, and compared whole.** Each is `{ name, env, run }`; the value is read from the environment variable `env`, must be at least 32 characters, and is compared in constant time over SHA-256 digests, every token every time. A variable that is unset, or a short value, stops the service starting. A token with `run: false` may plan but not run: its `run`, `follow` and `log` calls are 403 and write nothing. The log records the token's name, never its value. (`tests/service/auth.test.ts`, `tests/service/boundaries.test.ts`, `tests/service/run-api.test.ts`.)
- **On loopback with no token configured, anyone who can connect is the caller `loopback`, and may run** if run is enabled. There is no defence against another process on the same machine on loopback without a token: it can set `Host` and `Origin` itself. The checks protect against a web page in a browser, not against code running next to the service. (`tests/service/auth.test.ts`.)
- **There is no TLS.** On a LAN a token crosses in the clear. Put the service behind a tunnel, or a proxy that adds TLS, and let the proxy's name be in `server.hosts`.

## Planning never reaches a source

- **`routes`, `render`, `recognise`, `plan-goals` and the catalogue send nothing.** Route search is a function of the catalogue and the request; `render` binds and checks a query and stops; `recognise` matches patterns; `plan-goals` asks a model, never a source; the catalogue view is built from manifests. The tests put a listener where the source would be and count contacts: zero. (`tests/plan/search.test.ts` "planning contacts nothing", `tests/plan/render.test.ts` "rendering never contacts a source", `tests/goals/goals.test.ts` "proposing goals reaches no source", `tests/service/api.test.ts`.)
- **No lookup is cached into a decision.** A render is advice. `run` renders again on the server, so a client's earlier render is never trusted. (`tests/run/run.test.ts`.)

## The run endpoint

- **Off by default, and absent when off.** With `run.enabled: false`, `/v1/run`, `/v1/follow` and `/v1/log` are 404 and nothing is created in the data folder. (`tests/service/api.test.ts`.)
- **Pivots only, rendered on the server, no query text.** A body is `{ pivot, value, window, why, pivot_hash?, budget? }`. A field that carries text is refused as an unexpected property (400) before anything is rendered. The server loads the pivot from the catalogue, binds the value, runs the guard, and only then sends. (`tests/service/run-api.test.ts`, `tests/run/run.test.ts`.)
- **`pivot_hash` stops a stale decision.** If it is given and the loaded pivot has changed, the run is refused with nothing logged. (`tests/run/run.test.ts`.)
- **Ceilings come from the configuration.** A lookup that costs something runs only within `run.budgets[unit]`; with no ceiling configured it needs a budget and sends nothing. A request's `budget` can lower the figure but never raise the ceiling. (`tests/run/run.test.ts`.)
- **At most `run.parallel` lookups are in flight** (default 2); the next request is 429 and nothing is logged for it. A follow is at most 50 lookups with a fan-out of 5 per hop. (`tests/service/run-api.test.ts`, `tests/plan/follow.test.ts`.)
- **One place calls a connector's `run`:** `src/run/run.ts`. (`tests/connectors/custody.test.ts`.)
- **A source may not point at the service itself.** A source or model address that is this service's own port, under any spelling of loopback, is refused when built and before each request. (`tests/connectors/own-server.test.ts`, `tests/service/run-api.test.ts`.)

## The log

- **Issued before contact.** `query.issued` is committed before the connector is called; `query.result` or `query.failed` follows. A refusal before contact, or a wait for a budget, writes nothing. (`tests/run/run.test.ts`.)
- **What an entry holds.** `query.issued`: the pivot and source with their hashes, the inventory, the connector kind, the rendered query text, the bound value, the window, the `why`, the caller's name and the purpose. `query.result`: the row count and rows hash, coverage, cost, duration, what an empty answer meant, and the hash and size of the raw result. It holds the text and the value, and **no location and no credential**: an error line has the source's location, folders and roots scrubbed before it is written. Anyone who can read the log can read what was asked. (`tests/run/run.test.ts`.)
- **Kept results.** The raw result is kept by hash under `results/`, mode `0600`, unless `run.keep_results: false`, in which case only the hash is kept. Rows in a kept file are as sensitive as the source. (`tests/run/run.test.ts`.)
- **A process that dies mid-query.** At the next open, an issued query with no result is closed with `query.failed` ("the service stopped before the answer was recorded"), and `verify` passes. (`tests/run/log.test.ts`.)
- **One writer.** A second process that opens the log for writing is refused; `pivot run` and `pivot follow` say `the log is in use by another process (stop the service, or call its run endpoint)`. `verify` only reads. (`tests/run/log.test.ts`, `tests/run/verify.test.ts`, `tests/cli/cli.test.ts`.)
- **What `verify` proves.** Each entry's hash is `sha256(prev_hash + "\n" + canonical({ seq, ts, type, payload }))` from 64 zeros; sequence numbers run without a gap; each issued query is closed at most once and after it was issued; each kept result matches its hash. A changed payload, a removed entry and a result for a query never issued are each found. (`tests/run/verify.test.ts`, `tests/cli/cli.test.ts`.)
- **What `verify` cannot prove.** A chain cannot show that the end was cut off, or that the whole file was replaced by another valid chain. The answer is the head: keep the hash `GET /v1/log` gives somewhere else, and check it with `pivot verify --head <hash>`. (`tests/run/verify.test.ts`, `tests/service/run-api.test.ts`.)
- **Triggers are a guard, file permissions are the barrier.** SQL triggers refuse `UPDATE` and `DELETE`, which stops a mistake and a casual edit. Anyone who can write the file can drop a trigger and edit a row; `verify` then reports the entry whose hash no longer matches (`tests/cli/cli.test.ts`), but only the file's permissions keep the file from being replaced. The data folder is made mode `0700`. (`tests/run/log.test.ts`.)

## The guard

- **What it refuses.** Before a query is sent, `assertReadOnly` requires one statement, a read, no write word, no control or separator character, and no backtick or bracket identifier. On a guarded table, `checkGuardrails` and `checkGuardedShape` also require a time filter that begins the where clause with exactly the request's two window literals, no `select *`, no exact distinct count, a sort only with a limit, time literals that carry a zone, one select over the one table, a numeric limit within the source's row limit, no join, union, intersect, except, with, or, offset, no table function and no metadata table; a number must end at a space or punctuation; `explain` only as `explain (type ..., format ...)`. (`tests/guard/sqlguard.test.ts`.)
- **It is a refusal filter, not a parser.** It reads text for forms it knows to be wrong; text it does not understand can pass it. It was written to sit behind a person's review.
- **So the service adds "pivots only" in front of it.** The text that reaches the guard is rendered from a pivot the catalogue's owner wrote, with the value bound as a parameter, never pasted in. The set of query shapes is the set of pivots. (`tests/service/run-api.test.ts`, `tests/plan/render.test.ts`.)

## The model

- **It is on this machine unless you allow otherwise.** `model.base_url` must be `127.0.0.1` or `[::1]`, because the question may hold values you would not send off the machine; `model.allow_remote: true` lifts that. A model at the service's own address is refused. (`tests/goals/model.test.ts`.)
- **What it is sent.** The question, values already given, and the catalogue as text: types, adapters with purpose and answers, inventories with scope. Text from a root that is not trusted is left out. **Never sent:** rows from any source, a location, a credential, a folder. The model's own credential is sent only as a bearer token to the model, and a reply that echoes it is refused. (`tests/goals/schema.test.ts`, `tests/goals/model.test.ts`, `tests/catalogue/views.test.ts`.)
- **It proposes; a check disposes.** The request carries a strict JSON schema whose ids are enums of the loaded type and inventory ids. The answer is then checked against the catalogue: a goal's kind and id must agree and exist, a start's value must appear verbatim in the question and match its type, at most 5 goals, and a `why` is cut to 240 characters with control characters removed. One corrective re-ask; a second bad answer is a refusal with the reasons. The model never runs a query. (`tests/goals/check.test.ts`, `tests/goals/goals.test.ts`.)
- **Its text is shown as text.** A proposal's words are untrusted: the page puts them in as text nodes and marks them as a model's. (`tests/goals/check.test.ts`, `tests/web/dom.test.ts`.)

## The page

- **A constant page.** One document, one script, one stylesheet, served under `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'`. No data is written into it, and the page itself needs no token (the API behind it still does). It is held to the same `Host` and method rules as the API. (`tests/web/page.test.ts`.)
- **Builders only.** Every element is made by the DOM builder or the SVG builder from fixed lists of tags and attributes; text goes in as a text node; a link is made only for `https`. Nothing from data names a tag or an attribute. (`tests/web/dom.test.ts`, `tests/web/svg.test.ts`.)
- **Trusted Types is the barrier and the lint is the warning.** `tests/web/lint.test.ts` fails the build when code under `src/web` uses an HTML sink, but a lint reads source and can be walked around by code it cannot see. What stops an HTML sink working is the browser: `require-trusted-types-for 'script'` with `trusted-types 'none'` makes each such assignment throw. The policy is only as good as the browser that enforces it. (`tests/web/lint.test.ts`, `tests/web/page.test.ts`.)
- **The token is in memory only.** When a token is needed it is typed in, sent as a header, and is in neither `localStorage`, `sessionStorage` nor a URL. A reload starts clean. (`tests/web/views.test.ts`.)

## What this does not do

- **It does not authenticate people.** A token names a caller, not a person; there are no accounts, roles or sessions.
- **It does not encrypt traffic.** There is no TLS (see Bind and auth).
- **It does not sandbox a trusted root's manifests.** A root marked `trusted: true` may add playbooks and inventories (including a claim that a list is complete, which makes an empty answer a proven negative) and its sources' text reaches a model. Do not trust a root you would not trust to say what is complete.
- **It does not stop hostile text in data.** Rows from a source and a model's output are untrusted text. They are shown as text and handled as data; a trusted source can still say something misleading.
- **It does not vouch for a source's answer.** A proven negative says: the pivot claims it, the inventory is declared complete, and the source reported full coverage. It does not say the source was right. (`tests/run/run.test.ts`.)
