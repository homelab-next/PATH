# pivot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build pivot: a catalogue of data adapters and a route planner between typed starting values and goals, usable as a library, a CLI, a loopback HTTP service with a graph page, and (opt-in) a logged query runner; then switch the workbench over to import it.

**Architecture:** The catalogue, query guard, connectors and route finder move out of the workbench with minimal change. Planning (`planRoutes`, `renderPivot`, proof rules) is pure. Execution is behind an executor seam: pivot's service runs lookups through `runLogged`, which writes a hash-chained SQLite log; the workbench keeps `runQuery` and its ledger and never imports pivot's run code.

**Tech Stack:** TypeScript on Bun. No runtime npm dependencies. `Bun.YAML`, `bun:sqlite`, `Bun.serve`, `fetch`, `Bun.CryptoHasher`, `Bun.build`. Dev only: `@types/bun ^1.4.5`, `typescript ^7.0.2`, `happy-dom 21.0.4`.

**Spec:** `docs/design.md` (sections are cited as D§n).

## Global Constraints

- `$WORKBENCH` is a checkout of the workbench repository at the commit the controller names. Tasks 0-12 read it and never write to it. Task 13 is the only task that changes it.
- **Move, do not rewrite.** "Move `X` to `Y`" means: copy the file, add the SPDX line, fix import paths, and change nothing else except what the task lists under "Changes". Names, signatures, messages and constants stay.
- **Moved tests:** copy the test file, fix import paths, change nothing else. A test in a moved file that opens a `Workbench`, takes a `CaseSession`, reads a `Ledger` or calls `runQuery` stays behind in the workbench: delete it from pivot's copy and list it in the commit message.
- No runtime dependency is ever added to `package.json`.
- Imports have no file extension. `tsconfig.json` is the workbench's, unchanged.
- First line of every `.ts` and `.css` file under `src/`, `tests/`, `scripts/`, `sample/`: `// SPDX-License-Identifier: Apache-2.0` (`/* … */` in CSS).
- Public repository: addresses only from loopback, `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`; host names only under `example.com`, `example.net`, `example.org`, `.example`, `.test`, `.invalid`, `.localhost`. No home-directory paths. No name from the owner's environment.
- Every test that spawns a command passes `cleanEnv(home)` from `tests/helpers/clean-env.ts`.
- Defaults, verbatim from the spec: port `4750`; bind `127.0.0.1`; `max_hops 4` (cap 6); `max_routes 5` (cap 20); search step cap `20000`; starts at most 50; goals at most 20; follow fan-out 5 and at most 50 lookups; request body at most 1 MiB; token at least 32 characters; `purpose` at most 400 characters; `answers` at most 8 lines of 200; `meaning` and `about` at most 200; question at most 2000; `why` at most 240 (model) and 500 (run).
- Commit after each task's last step, on a branch, with the files the task names. Do not push.

## Review Focus

1. **A dense catalogue** (many pivots among few types): the search must end and say `search stopped early`, not hang. Test in Task 5.
2. **A start that is not of its type,** of an unknown type, or over 512 characters: listed under `refused`; the other starts are still planned; the HTTP answer is 200. Tests in Tasks 5 and 10.
3. **The process dies between `query.issued` and its result,** or the catalogue changes between render and run: the next open closes the query as failed and `verify` passes; a stale `pivot_hash` is refused with nothing logged. Tests in Tasks 3 and 8.
4. **A model that answers in valid JSON but wrongly:** a start value that is not in the question, a `why` holding markup or control characters, or no answer at all. Dropped, shown as text, or a timeout with a reason. Tests in Tasks 9 and 11.
5. **A LAN bind set up half way:** a token whose environment variable is unset, a `Host` not on the list, `run` called with a plan-only token. The service does not start; 403; 403 with nothing logged. Tests in Task 10.

## File Structure

```
src/base/{canonical,hash,schema}.ts     copied helpers                        T0
src/types.ts                            shared vocabulary                     T0
src/catalogue/{manifests,registry,observables,playbooks,inventories,roots}.ts T1
src/catalogue/views.ts                  adapter and catalogue views           T6
src/guard/sqlguard.ts                                                          T2
src/run/{log,verify}.ts                 hash-chained log                      T3
src/run/{run,results}.ts                runLogged, result store               T8
src/secrets.ts, src/connectors/*                                               T4
src/plan/{seeker,search,window}.ts      multi-start, multi-goal search        T5
src/plan/{pivots,render,proof,observe}.ts                                      T7
src/plan/follow.ts                      route walker with an executor         T8
src/goals/{schema,check,model,goals}.ts                                        T9
src/service/{config,auth,app,handlers}.ts                                      T10
src/web/*                               shared layout and builders; the page  T11
src/cli/pivot.ts, src/index.ts, README.md, docs/security-notes.md             T12
sample/, scripts/make-sample-data.ts    invented adapters and data            T1 (fields added in T6)
```

## Parallel groups

Tasks in one group touch disjoint files and may run at once; a group starts when the one before it is merged.

| Group | Tasks |
|---|---|
| A | 0 |
| B | 1, 2, 3 |
| C | 4, 5 |
| D | 6, 7 |
| E | 8, 9 |
| F | 10 |
| G | 11, 12 |
| H | 13 (workbench repository) |

---

### Task 0: Scaffold, hygiene, base

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `NOTICE`, `src/index.ts`, `src/base/canonical.ts`, `src/base/hash.ts`, `src/base/schema.ts`, `src/types.ts`, `tests/helpers/clean-env.ts`
- Test: `tests/repo/hygiene.test.ts`, `tests/base/canonical.test.ts`, `tests/base/hash.test.ts`, `tests/base/schema.test.ts`

**Interfaces:**
- Produces: `canonical`, `isPlainObject`, `parseJson`, `CanonicalError`, `Json` (`src/base/canonical`); `sha256Hex`, `GENESIS` (`src/base/hash`); `validate`, `Schema`, `SchemaError` (`src/base/schema`); from `src/types`: `Marking`, `MARKINGS`, `isMarking`, `Where`, `WHERES`, `TimeWindow`, `Observable`, `Span`, `Sighting`, `Observed`, `MAX_SIGHTINGS` (100), `MAX_POINTS` (24), `Coverage`, `Cost`, `EmptyMeans`, `EMPTY_MEANS`, `isCoverage`, `isObserved`, `BELONGS_ID` (`"does-it-belong"`); `cleanEnv(home, extra?)`.

- [ ] **Step 1: Write `package.json`, `tsconfig.json`, `.gitignore`, `NOTICE`**

```json
{
  "name": "pivot", "version": "0.1.0", "private": true, "license": "Apache-2.0", "type": "module",
  "exports": { ".": "./src/index.ts", "./web": "./src/web/index.ts", "./*": "./src/*.ts" },
  "bin": { "pivot": "./src/cli/pivot.ts" },
  "scripts": { "test": "bun test", "typecheck": "tsc --noEmit", "pivot": "bun run src/cli/pivot.ts", "sample:data": "bun run scripts/make-sample-data.ts" },
  "devDependencies": { "@types/bun": "^1.4.5", "happy-dom": "21.0.4", "typescript": "^7.0.2" }
}
```

`tsconfig.json`: a byte copy of `$WORKBENCH/tsconfig.json` with `include` set to `["src", "tests", "scripts", "sample"]`. `.gitignore`: `node_modules/`, `sample/data/`, `*.sqlite`, `.tmp-*`. `NOTICE`: two lines, the project name and "Licensed under the Apache License, Version 2.0". `src/index.ts`: the SPDX line and `export const VERSION = "0.1.0";`. Run `bun install`.

- [ ] **Step 2: Write the hygiene test**

Copy `$WORKBENCH/tests/repo/hygiene.test.ts` and `tests/helpers/clean-env.ts`. Changes: the private-terms variable is `PIVOT_PRIVATE_TERMS`; `cleanEnv` sets `PIVOT_CONFIG` to `""` and deletes `PIVOT_PRIVATE_TERMS`; drop the last test (it spawns the workbench's server; Task 12 adds pivot's). Keep the address test and the `cleanEnv` rule test as they are. Add three tests:

```ts
test("every source file starts with the SPDX line", () => {
  const bad = textFiles().filter((f) => /^(src|tests|scripts|sample)\/.*\.(ts|css)$/.test(f.path)
    && !/^(\/\/|\/\*) SPDX-License-Identifier: Apache-2\.0/.test(f.lines[0] ?? "")).map((f) => f.path);
  expect(bad).toEqual([]);
});

const HOST_OK = /^(127\.0\.0\.1|localhost|\[::1\]|(.+\.)?example\.(com|net|org)|.+\.(example|test|invalid|localhost)|github\.com|www\.apache\.org|spdx\.org)$/;
test("every URL host in the repository is loopback, a reserved example name, or on the short list", () => {
  const hits: string[] = [];
  for (const f of textFiles()) f.lines.forEach((line, i) => {
    for (const m of line.matchAll(/https?:\/\/([^\s\/:"'<>)`\\{}$]+)/g)) {
      const host = m[1]!.toLowerCase();
      if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) continue; // the address test owns these
      if (!HOST_OK.test(host)) hits.push(`${f.path}:${i + 1}`);
    }
  });
  expect(hits).toEqual([]);
});

test("no home-directory path is in the repository", () => {
  const hits: string[] = [];
  for (const f of textFiles()) f.lines.forEach((line, i) => { if (/\/(home|Users)\/[A-Za-z0-9._-]+\/|[A-Z]:\\Users\\/.test(line)) hits.push(`${f.path}:${i + 1}`); });
  expect(hits).toEqual([]);
});
```

- [ ] **Step 3: Run it.** `bun test tests/repo` — expected: PASS (the private-terms test is skipped unless the variable is set).

- [ ] **Step 4: Copy the base and its tests.** `$WORKBENCH/src/core/{canonical,hash,schema}.ts` to `src/base/`; `$WORKBENCH/tests/core/{canonical,hash,schema}.test.ts` to `tests/base/`. No changes but imports.

- [ ] **Step 5: Write `src/types.ts`.** Lift, verbatim, from `$WORKBENCH/src/core/types.ts` the declarations named under Produces (with the private `listOf` helper), `isCoverage` and `isObserved` with the guards they need from `$WORKBENCH/src/core/state/shapes.ts` and `guards.ts` (`PARTIAL_REASONS` comes too), and `BELONGS_ID` from `$WORKBENCH/src/core/wire.ts`. Nothing else from those files.

- [ ] **Step 6: Verify.** `bun test && bun run typecheck` — expected: all pass, no type errors.

- [ ] **Step 7: Commit.** `git commit -m "chore: scaffold, hygiene test, base helpers and vocabulary"`

---

### Task 1: Move the catalogue (parallel: group B)

**Files:**
- Create: `src/catalogue/{manifests,registry,observables,playbooks,inventories,roots}.ts`, `sample/{types.yaml,pivots.yaml,README.md}`, `sample/sources/*.yaml`, `sample/inventories/*.yaml`, `sample/playbooks/address-triage.yaml`, `sample/fixture/reputation-server.ts`, `scripts/make-sample-data.ts`, `tests/helpers/sample-root.ts`
- Test: `tests/catalogue/{observables,registry,playbooks,inventories}.test.ts`, `tests/sample/sample.test.ts`

**Interfaces:**
- Consumes: Task 0's base and `src/types`.
- Produces: everything the six workbench files export today, under the same names, plus:
  - `interface RootConfig { path: string; trusted: boolean; credentials: string[] }` in `src/catalogue/roots.ts`
  - `Registry.load(roots: RootConfig[], opts?: { trustedOnlyKinds?: readonly string[] }): Registry`
  - `Registry.prototype.manifests(): LoadedManifest[]` (every loaded manifest, load order)
  - `const PIVOT_TRUSTED_ONLY: readonly string[] = ["playbook", "inventory"]` (the trusted-only kinds pivot itself reads)
  - `const TRUSTED_ONLY_KINDS: readonly string[]`: the workbench's whole list (17 kinds), and what `Registry.load` refuses from an untrusted root by default; `trustedOnlyKinds` adds to it and cannot take a kind off it (final review I5: a missed option fails closed)
  - `copySample(into: string): void`, `sampleRegistry(dir: string): { root: string; registry: Registry }` in `tests/helpers/sample-root.ts`

- [ ] **Step 1: Copy the tests** from `$WORKBENCH/tests/modules/{observables,registry,playbooks,inventories}.test.ts` to `tests/catalogue/` under the moved-tests rule (the registry's `module.loaded` / `module.rejected` tests and `belongsTwice` stay behind). Tests that expect a workbench-only kind (`model`, `stage`, `check`, …) to be trusted-only pass `{ trustedOnlyKinds: [...] }` with the list the test needs.
- [ ] **Step 2: Run them.** `bun test tests/catalogue` — expected: FAIL, modules not found.
- [ ] **Step 3: Move the six files** from `$WORKBENCH/src/modules/`. Changes, and only these:
  - `registry.ts`: delete `record`, the `chain`/`actor` options, `DEFAULT_ACTOR` and the `Ledger`/`Actor` imports; `TRUSTED_ONLY_KINDS` stays exported under its name and is the default; the `trustedOnlyKinds` option, stored on the instance, adds kinds to it; add `manifests()`; `RootConfig` is imported from `./roots`.
  - `playbooks.ts`: the reserved-id message reads `the id "does-it-belong" is reserved for the "does it belong?" playbook; choose another id`.
  - `BELONGS_ID` is imported from `src/types`.
- [ ] **Step 4: Copy the sample.** From `$WORKBENCH/sample/`: `types.yaml`, `pivots.yaml`, `sources/`, `inventories/`, `playbooks/address-triage.yaml`, `fixture/reputation-server.ts`; and `$WORKBENCH/scripts/make-sample-data.ts`. Not the stages, checks, models, context or scripts folders. Write `sample/README.md`: six lines saying every value is invented. Write `tests/helpers/sample-root.ts` from the workbench's helper, keeping `copySample` and the registry half only.
- [ ] **Step 5: Write `tests/sample/sample.test.ts`**

```ts
test("the sample loads with no problems", () => {
  const { registry } = sampleRegistry(mkdtempSync(join(tmpdir(), "pv-")));
  expect(registry.problems).toEqual([]);
  expect(registry.sources().map((s) => s.id).sort()).toEqual(["assets", "dns-logs", "flows", "leases", "reputation", "signins"]);
  expect(registry.pivots()).toHaveLength(8);
  expect(registry.inventory("assets")?.complete).toBe(true);
  expect(registry.pivot("address_to_asset")?.empty_means).toBe("proven-negative");
  expect(registry.pivot("address_to_asset_by_lease")?.empty_means).toBe("not-seen");
});
```

- [ ] **Step 6: Verify.** `bun test && bun run typecheck` — expected: PASS.
- [ ] **Step 7: Commit.** `git commit -m "feat: move the catalogue (manifests, registry, observables, playbooks, inventories) and the sample"`

---

### Task 2: Move the query guard (parallel: group B)

**Files:**
- Create: `src/guard/sqlguard.ts`
- Test: `tests/guard/sqlguard.test.ts`

**Interfaces:**
- Produces, unchanged: `GuardError`, `TableGuard`, `WindowLiterals`, `assertReadOnly(sql)`, `checkGuardrails(sql, guards): string[]`, `checkGuardedShape(sql, guards, window, maxRows?): string[]`, `stripForAnalysis(sql)`, `tablePattern(table, metadata?)`, `escapeRe(x)`.

- [ ] **Step 1:** Copy `$WORKBENCH/tests/modules/sqlguard.test.ts` to `tests/guard/sqlguard.test.ts`, import path fixed, nothing else.
- [ ] **Step 2:** `bun test tests/guard` — expected: FAIL, module not found.
- [ ] **Step 3:** Copy `$WORKBENCH/src/modules/sqlguard.ts` to `src/guard/sqlguard.ts`. Changes: the SPDX line. Nothing else; `git diff --no-index` against the original must show only that line.
- [ ] **Step 4:** `bun test tests/guard` — expected: PASS, the same number of tests as in the workbench (`bun test tests/modules/sqlguard.test.ts` there prints the count to match).
- [ ] **Step 5:** `git commit -m "feat: move the query guard with its tests, unchanged"`

---

### Task 3: The run log and its verifier (parallel: group B)

**Files:**
- Create: `src/run/log.ts`, `src/run/verify.ts`
- Test: `tests/run/log.test.ts`, `tests/run/verify.test.ts`

**Interfaces:**
- Consumes: `canonical`, `Json`, `sha256Hex`, `GENESIS`.
- Produces:

```ts
export type LogType = "log.opened" | "query.issued" | "query.result" | "query.failed";
export interface LogEntry { seq: number; ts: string; type: LogType; payload: Record<string, Json>; prev_hash: string; hash: string }
export class LogBusyError extends Error {}
/** sha256Hex(prev_hash + "\n" + canonical({ seq, ts, type, payload })) */
export function entryHash(e: Omit<LogEntry, "hash">): string;
export const INTERRUPTED = "the service stopped before the answer was recorded";
export class RunLog {
  /** Opens or creates the file, holds the writer lock, closes every issued query that has no result or failure with query.failed (INTERRUPTED), then appends log.opened with `opened`. Throws LogBusyError when another process holds the lock. */
  static open(path: string, opened: Record<string, Json>, opts?: { now?: () => Date }): RunLog;
  append(type: Exclude<LogType, "log.opened">, payload: Record<string, Json>): LogEntry;
  read(from?: number, limit?: number): LogEntry[];
  head(): { entries: number; head: string };
  close(): void;
}
export interface VerifyReport {
  ok: boolean; entries: number; head: string; first_bad: { seq: number; reason: string } | null;
  bad_results: { query: string; state: "missing" | "differs" }[]; head_found: boolean | null; line: string;
}
/** Read-only. `results` is the folder of kept raw results (null: not checked). `head` is a hash the caller kept earlier. */
export function verifyLog(path: string, opts?: { results?: string | null; head?: string | null }): VerifyReport;
```

Storage: one table `entries(seq INTEGER PRIMARY KEY, ts TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL)`; `payload` is canonical JSON text; triggers `BEFORE UPDATE` and `BEFORE DELETE` on `entries` that `RAISE(ABORT, 'the log is append-only')`. The writer lock is `PRAGMA locking_mode = EXCLUSIVE` plus one write at open. A query's id is `Q-<seq of its query.issued>`; `query.result` and `query.failed` carry `query` in their payload. `seq` starts at 1; the first `prev_hash` is `GENESIS`.

- [ ] **Step 1: Write the failing tests** (`tests/run/log.test.ts`)

```ts
test("entries chain from GENESIS and read back as written", () => {
  const log = RunLog.open(path, { version: "0.1.0" }, { now });
  const a = log.append("query.issued", { pivot: "p", text: "select 1" });
  expect(a.seq).toBe(2);
  expect(log.read()[0]!.prev_hash).toBe(GENESIS);
  expect(a.prev_hash).toBe(log.read()[0]!.hash);
  expect(a.hash).toBe(entryHash({ seq: a.seq, ts: a.ts, type: a.type, payload: a.payload, prev_hash: a.prev_hash }));
  expect(log.head()).toEqual({ entries: 2, head: a.hash });
});
test("a second writer is refused", () => {
  const log = RunLog.open(path, {});
  expect(() => RunLog.open(path, {})).toThrow(LogBusyError);
  log.close();
});
test("rows cannot be changed or removed through SQL", () => {
  RunLog.open(path, {}).close();
  const db = new Database(path);
  expect(() => db.run("update entries set ts = 'x'")).toThrow("append-only");
  expect(() => db.run("delete from entries")).toThrow("append-only");
});
test("a query left open by a dead process is closed as failed at the next open", () => {
  const first = RunLog.open(path, {});
  const issued = first.append("query.issued", { pivot: "p" });
  first.close();
  const second = RunLog.open(path, {});
  const closed = second.read().find((e) => e.type === "query.failed")!;
  expect(closed.payload).toEqual({ query: `Q-${issued.seq}`, error: INTERRUPTED });
  expect(verifyLog(path).ok).toBe(true);
});
test("a payload that is not plain JSON is refused and nothing is written", () => {
  const log = RunLog.open(path, {});
  expect(() => log.append("query.issued", { n: Number.NaN } as never)).toThrow();
  expect(log.head().entries).toBe(1);
});
```

`tests/run/verify.test.ts`, each on a log of five entries edited with a raw `Database` after dropping the triggers:

```ts
test("an untouched log verifies", () => { expect(verifyLog(path)).toMatchObject({ ok: true, entries: 5, first_bad: null }); });
test("a changed payload is found at its seq", () => { /* edit seq 3 */ expect(verifyLog(path).first_bad).toEqual({ seq: 3, reason: "the entry's hash does not match its content" }); });
test("a removed entry is found as a gap", () => { /* delete seq 3 */ expect(verifyLog(path).first_bad).toEqual({ seq: 4, reason: "seq 3 is missing" }); });
test("a result recorded twice for one query is found", () => { expect(verifyLog(path).first_bad?.reason).toBe("query Q-2 is closed twice"); });
test("a result for a query that was never issued is found", () => { expect(verifyLog(path).first_bad?.reason).toBe("query Q-9 was never issued"); });
test("a kept head that is no longer in the log is reported", () => { expect(verifyLog(path, { head: "f".repeat(64) })).toMatchObject({ ok: false, head_found: false }); });
test("a kept result whose bytes changed is listed", () => { expect(verifyLog(path, { results }).bad_results).toEqual([{ query: "Q-2", state: "differs" }]); });
test("verify does not write", () => { /* file bytes equal before and after, and it runs while a RunLog holds the file */ });
```

- [ ] **Step 2:** `bun test tests/run` — expected: FAIL, module not found.
- [ ] **Step 3: Implement `src/run/log.ts` and `src/run/verify.ts`** to the interfaces above. `verifyLog` opens read-only. `line` is `"<n> entries, chain intact, head <first 12 of head>"` or `"entry <seq>: <reason>"`. A kept result is found at `<results>/<sha256>`; `query.result` payloads name it as `result: { sha256, bytes }`.
- [ ] **Step 4:** `bun test tests/run && bun run typecheck` — expected: PASS.
- [ ] **Step 5:** `git commit -m "feat: hash-chained append-only run log and its verifier"`

---

### Task 4: Move secrets and the connectors (parallel: group C)

**Files:**
- Create: `src/secrets.ts`, `src/connectors/{index,types,shared,placeholders,rows,sqlite,files,http,trino,local-host,local-child,deps}.ts`, `tests/helpers/{http-standin,trino-standin,sample-deps}.ts`
- Test: `tests/connectors/{connector-files,connector-http,connector-sqlite,connector-trino,own-server,rows,single-helpers}.test.ts`, `tests/secrets.test.ts`, `tests/connectors/custody.test.ts`

**Interfaces:**
- Consumes: Tasks 0, 1, 2.
- Produces: everything `$WORKBENCH/src/modules/connectors/index.ts` and `secrets.ts` export today (`ConnectorPool`, `makeConnector`, `Connector`, `ConnectorContext`, `QueryRequest`, `QueryOutcome`, `Bound`, `ConnectorError`, `MIN_TS`, `MAX_TS`, `placeholders`, `effectiveBound`, `isUtcTimestamp`, `Secrets`, `SecretError`), the helpers of `shared.ts` (`parseBase`, `readCapped`, `scrub`, `loadCredential`, `assertNoEcho`, `refuseOwnServer`, `LOOPBACK`, `NUMERIC_LOOPBACK`, `CONTROL`, `TimedOut`, `TooBig`), and:
  - `interface PlanDeps { registry: Registry; pool: ConnectorPool; observables: Observables }` in `src/connectors/deps.ts`
  - `interface IssuedQuery { connector: string; text: string; bound: Record<string, Json>; window: TimeWindow }`; `rowsOfBlob(source: SourceManifest, issued: IssuedQuery, bytes: Uint8Array, recorded: number | null)`
  - `sampleDeps(dir: string): { root: string; registry: Registry; deps: PlanDeps; fixture: { url: string; stop(): void }; close(): void }` in `tests/helpers/sample-deps.ts` (data generated, reputation fixture on `127.0.0.1` port 0)

- [ ] **Step 1: Copy the tests and stand-ins** under the moved-tests rule: `$WORKBENCH/tests/modules/{connector-files,connector-http,connector-sqlite,connector-trino,own-server,secrets,single-helpers}.test.ts` and `tests/helpers/{http-standin,trino-standin}.ts`. In `single-helpers.test.ts` the expected homes become `connectors/placeholders.ts`, `connectors/shared.ts`, `guard/sqlguard.ts`, `catalogue/manifests.ts`. Write `tests/connectors/rows.test.ts` fresh (the workbench's opens a `Workbench`): for each of the four connector kinds, run one query against the sample or a stand-in, pass `out.raw` to `rowsOfBlob`, and expect the columns and rows of `out`.
- [ ] **Step 2: Write `tests/connectors/custody.test.ts`**

```ts
test("a connector's run is called in one file", () => {
  const callers = sources.filter(({ file, text }) => !file.startsWith("connectors/") && /\bconnector\.run\(|\.pool\.for\([^)]*\)\.run\(/.test(text)).map((s) => s.file);
  expect(callers).toEqual([]); // becomes ["run/run.ts"] in Task 8
});
```

- [ ] **Step 3:** `bun test tests/connectors tests/secrets.test.ts` — expected: FAIL, modules not found.
- [ ] **Step 4: Move the files.** Changes: import paths; `rows.ts` takes `IssuedQuery` (declared in `types.ts`) in place of the ledger payload type. Write `deps.ts` and `sample-deps.ts`.
- [ ] **Step 5:** `bun test && bun run typecheck` — expected: PASS.
- [ ] **Step 6:** `git commit -m "feat: move secrets and the four connectors with their tests and stand-ins"`

---

### Task 5: Multi-start, multi-goal route search (parallel: group C)

**Files:**
- Create: `src/plan/seeker.ts`, `src/plan/search.ts`, `src/plan/window.ts`
- Test: `tests/plan/seeker.test.ts`, `tests/plan/search.test.ts`, `tests/plan/window.test.ts`

**Interfaces:**
- Consumes: `Registry`, `Observables`, `pivotWeight`, `InventoryManifest`, vocabulary types.
- Produces:

```ts
// window.ts — lifted from $WORKBENCH/src/modules/runner.ts, bodies unchanged
export function checkWindow(w: unknown): TimeWindow | string;
export function overlaps(note: { from: string | null; to: string | null }, w: TimeWindow): boolean;

// seeker.ts — the workbench's file; Hop gains `inventory: string | null`
export interface Hop { /* as today */ inventory: string | null }
export interface Route { hops: Hop[]; weight: number }
export interface SeekLimits { max_weight: number | null; allow_unconfirmed: boolean; max_hops: number }
export const DEFAULT_LIMITS: SeekLimits;
export interface Seeker { routes(have: string[], want: string, limits: SeekLimits, blocked?: ReadonlySet<string>): Route[] }
export function cheapestSeeker(registry: Registry): Seeker;      // now: enumerate() with one type goal, cut to 5
export const SEEKERS: Record<string, (registry: Registry) => Seeker>;

// search.ts
export interface Start { type: string; value: string }
export type Goal = { kind: "type"; type: string } | { kind: "inventory"; inventory: string };
export const goalKey = (g: Goal): string => (g.kind === "type" ? `type:${g.type}` : `inventory:${g.inventory}`);
export interface SearchLimits extends SeekLimits { max_routes: number; max_steps: number }
export const DEFAULT_SEARCH: SearchLimits; // { max_weight: null, allow_unconfirmed: false, max_hops: 4, max_routes: 5, max_steps: 20000 }
export const SEARCH_CAPS = { max_hops: 6, max_routes: 20, starts: 50, goals: 20 } as const;
export interface RouteProof { empty: EmptyMeans; inventory: { id: string; title: string; scope: string; complete: boolean; basis: string } | null; line: string }
export interface PlannedRoute { from: string; hops: Hop[]; weight: number; costs: Cost[]; proof: RouteProof; caveats: string[] }
export interface GoalRoutes { goal: Goal; key: string; routes: PlannedRoute[]; reason: string | null }
export interface RoutePlan { goals: GoalRoutes[]; starts: { type: string; values: string[] }[]; refused: string[]; caveats: string[] }
export interface PlanInput { starts: Start[]; goals: Goal[]; window: TimeWindow; limits?: Partial<SearchLimits>; blocked?: ReadonlySet<string> }
/** Routes per goal key over the given start types; the shared walk. `arrives` says which hops satisfy which goals. */
export function enumerate(registry: Registry, have: string[], goals: Goal[], limits: SearchLimits, blocked?: ReadonlySet<string>): { routes: Map<string, Route[]>; stopped: boolean };
export function routeProof(registry: Registry, hops: Hop[]): RouteProof;
export function planRoutes(registry: Registry, observables: Observables, input: PlanInput): RoutePlan;
```

Rules the tests do not fully determine:
- A hop **arrives** at a type goal when `hop.to === goal.type`; at an inventory goal when `hop.inventory === goal.inventory`. On arrival the route is recorded for that goal and the walk continues with that goal removed from the set carried down this path; the walk returns when the set is empty or `max_hops` is reached.
- `routeProof`: `empty` is `proven-negative` only when every hop's `empty_means` is. `inventory` is the last hop's, or null. `line` is one of exactly:
  - `an empty answer is a proven negative for <scope>, if every lookup reports full coverage and no value is left unfollowed` (proven-negative, inventory named)
  - `an empty answer is a proven negative, if every lookup reports full coverage and no value is left unfollowed` (proven-negative, no inventory)
  - `<inventory title> is not declared complete: an empty answer means not seen` (last hop's inventory not complete)
  - `an empty answer means not seen (not proof of absence)` (otherwise)
- Caveats, exact wording, in hop order: `<pivot>: needs a budget (<weight> <unit>)`; `<pivot>: unconfirmed source <source>`; `<pivot>: needs a window with both ends set`; `<source>: <note id>: <note text>` for each quality note of a trusted-root source that `overlaps` the window.
- `reason` when a goal has no routes, first that applies: `unknown type: <id>` / `unknown inventory: <id>`; `no pivot finds a <type>` / `no pivot asks <inventory>`; `the only routes use unconfirmed sources: <ids, sorted, comma-separated>`; `the only routes are over the weight limit`; `no route within <max_hops> hops`. The unconfirmed and weight reasons are found by searching again with that one limit lifted.
- `refused`, exact wording: `start <n>: unknown type <type>`; `start <n>: the value is not a <type>` (n counts from 1). More than 50 starts or 20 goals, or a window `checkWindow` refuses, is thrown as a `RangeError` whose message is the reason; the caller turns it into a refusal.
- Limits given above the caps are lowered to the caps.

- [ ] **Step 1: Copy `$WORKBENCH/tests/modules/seeker.test.ts`** to `tests/plan/seeker.test.ts`, imports fixed. Copy the runner's `checkWindow` tests into `tests/plan/window.test.ts` as direct calls (find them in `$WORKBENCH/tests/modules/runner.test.ts` by the window refusal messages).
- [ ] **Step 2: Write `tests/plan/search.test.ts`** (on `sampleRegistry`, `W` a closed window of one week, `A` = `{ type: "address", value: "192.0.2.10" }`)

```ts
test("three goals from one start are answered in one plan", () => {
  const plan = planRoutes(registry, observables, { starts: [A], window: W, goals: [
    { kind: "type", type: "account" }, { kind: "inventory", inventory: "assets" }, { kind: "type", type: "verdict" }] });
  const [account, assets, verdict] = plan.goals;
  expect(account!.routes[0]!.hops.map((h) => h.pivot)).toEqual(["address_to_asset", "asset_to_accounts"]);
  expect(account!.routes[0]!.proof.empty).toBe("not-seen");
  expect(assets!.routes[0]!.hops.map((h) => h.pivot)).toEqual(["address_to_asset"]);
  expect(assets!.routes[0]!.proof).toMatchObject({ empty: "proven-negative", inventory: { id: "assets", complete: true, scope: "internal hosts" } });
  expect(assets!.routes[0]!.proof.line).toBe("an empty answer is a proven negative for internal hosts, if every lookup reports full coverage and no value is left unfollowed");
  expect(verdict!.routes[0]).toMatchObject({ weight: 5, costs: [{ amount: 5, unit: "lookups" }], caveats: ["address_to_verdict: needs a budget (5 lookups)"] });
});
test("an inventory behind an unconfirmed source says why it has no route, and has one when allowed", () => {
  const goals: Goal[] = [{ kind: "inventory", inventory: "leases" }];
  expect(planRoutes(registry, observables, { starts: [A], goals, window: W }).goals[0]).toMatchObject({ routes: [], reason: "the only routes use unconfirmed sources: leases" });
  const r = planRoutes(registry, observables, { starts: [A], goals, window: W, limits: { allow_unconfirmed: true } }).goals[0]!.routes[0]!;
  expect(r.caveats).toEqual(["address_to_asset_by_lease: unconfirmed source leases"]);
  expect(r.proof.line).toBe("Lease records is not declared complete: an empty answer means not seen");
});
test("an open window is a caveat on each hop that needs one", () => {
  const r = planRoutes(registry, observables, { starts: [A], goals: [{ kind: "type", type: "account" }], window: { from: null, to: null } }).goals[0]!.routes[0]!;
  expect(r.caveats).toEqual(["asset_to_accounts: needs a window with both ends set"]);
});
test("starts of several types are searched together and grouped by type", () => {
  const plan = planRoutes(registry, observables, { starts: [A, { type: "domain", value: "www.example.net" }, { type: "address", value: "192.0.2.11" }], goals: [{ kind: "type", type: "asset" }], window: W });
  expect(plan.starts).toEqual([{ type: "address", values: ["192.0.2.10", "192.0.2.11"] }, { type: "domain", values: ["www.example.net"] }]);
  expect(plan.goals[0]!.routes.map((r) => r.from)).toContain("domain");
});
test("a bad start is refused by number and the rest are planned", () => {
  const plan = planRoutes(registry, observables, { starts: [{ type: "address", value: "not an address" }, { type: "widget", value: "x" }, { type: "address", value: "9".repeat(513) }, A], goals: [{ kind: "type", type: "asset" }], window: W });
  expect(plan.refused).toEqual(["start 1: the value is not a address", "start 2: unknown type widget", "start 3: the value is not a address"]);
  expect(plan.goals[0]!.routes.length).toBeGreaterThan(0);
});
test("an unknown goal and an unreachable goal each say why", () => {
  const plan = planRoutes(registry, observables, { starts: [{ type: "verdict", value: "benign" }], window: W, goals: [{ kind: "type", type: "widget" }, { kind: "type", type: "asset" }, { kind: "inventory", inventory: "nope" }] });
  expect(plan.goals.map((g) => g.reason)).toEqual(["unknown type: widget", "no route within 4 hops", "unknown inventory: nope"]);
});
test("a dense catalogue ends the search early and says so", () => {
  // a registry built in a temp root: 4 types, 40 free pivots between every ordered pair, limits { max_hops: 6, max_routes: 20 }
  const started = performance.now();
  const plan = planRoutes(dense, denseObservables, { starts: [{ type: "t0", value: "a" }], goals: [{ kind: "type", type: "t3" }], window: W, limits: { max_hops: 9, max_routes: 99 } });
  expect(plan.caveats).toContain("search stopped early");
  expect(plan.goals[0]!.routes).toHaveLength(20);
  expect(performance.now() - started).toBeLessThan(2000);
});
test("more than 50 starts is a RangeError", () => { expect(() => planRoutes(registry, observables, { starts: Array(51).fill(A), goals: [], window: W })).toThrow("at most 50 starts"); });
test("planning contacts nothing", () => { /* the registry is the only argument that knows a source; no pool is passed. Asserted by the signature; this test only checks plan.goals is plain JSON: canonical(plan) does not throw */ });
```

- [ ] **Step 3:** `bun test tests/plan` — expected: FAIL, modules not found.
- [ ] **Step 4: Implement.** Move `seeker.ts`; lift its walk into `enumerate` in `search.ts` with the arrival rule above and a step counter; `cheapestSeeker` calls `enumerate` with `{ ...limits, max_routes: 5, max_steps: 20000 }` and one type goal. The sort is the workbench's (weight, hops, joined pivot ids).
- [ ] **Step 5:** `bun test tests/plan && bun run typecheck` — expected: PASS, with `tests/plan/seeker.test.ts` unedited since Step 1.
- [ ] **Step 6:** `git commit -m "feat: route search over many starts and many goals; the seeker moves and wraps it"`

---

### Task 6: Adapter fields and catalogue views (parallel: group D)

**Files:**
- Modify: `src/catalogue/manifests.ts`, `sample/sources/*.yaml`, `sample/pivots.yaml`
- Create: `src/catalogue/views.ts`
- Test: `tests/catalogue/adapters.test.ts`, `tests/catalogue/views.test.ts`

**Interfaces:**
- Consumes: Task 1; `scrub` and `CONTROL` from `src/connectors/shared` (Task 4).
- Produces:
  - `SourceManifest` gains `purpose: string` (default `""`), `answers: string[]` (`[]`); `TableManifest` gains `about: string`; a table column is `{ name: string; type: string | null; meaning: string }`; `EndpointManifest` gains `fields: { name: string; type: string | null; meaning: string }[]` (its `columns: string[]` stays, holding the names); `PivotManifest` gains `answers: string`.
  - In `views.ts`:

```ts
export interface FieldView { table: string; name: string; type: string | null; meaning: string }
export interface AdapterIn { pivot: string; type: string; binds: string[]; needs_window: boolean; answers: string }
export interface AdapterOut { pivot: string; column: string; type: string | null; role: "yield" | "time" | "count"; meaning: string }
export interface AdapterView {
  id: string; title: string; purpose: string; answers: string[]; text_withheld: boolean;
  access: { connector: string; where: Where; marking: Marking; confirmed: boolean; adhoc: boolean; cost: { weight: number; unit: string }; limits: { max_rows: number; timeout_ms: number }; needs_credential: boolean };
  in: AdapterIn[]; out: AdapterOut[]; fields: FieldView[]; inventories: string[]; quality: string;
}
export interface PivotView { id: string; title: string; answers: string; from: string; to: string; source: string; free: boolean; weight: number; unit: string; needs_window: boolean; empty_means: EmptyMeans; inventory: string | null; hash: string }
export interface InventoryView { id: string; title: string; holds: string; scope: string; complete: boolean; basis: string; derived: boolean }
export interface PlaybookView { id: string; title: string; about: string; inputs: { name: string; type: string }[]; steps: { id: string; pivot: string; from: string; when: string | null; max_values: number }[]; end: string[]; max_lookups: number }
export interface Catalogue { types: { id: string; title: string }[]; adapters: AdapterView[]; pivots: PivotView[]; playbooks: PlaybookView[]; inventories: InventoryView[]; problems: { path: string; error: string }[] }
export function adapterView(registry: Registry, source: SourceManifest): AdapterView;
export function catalogueOf(registry: Registry): Catalogue;
```

- [ ] **Step 1: Write `tests/catalogue/adapters.test.ts`** (each on a temp trusted root)

```ts
test("a source with none of the new fields loads as before, with empty text", () => { expect(src).toMatchObject({ purpose: "", answers: [] }); expect(src.tables[0]!.columns[0]).toEqual({ name: "asset", type: "asset", meaning: "" }); });
test("purpose, answers, about and meaning load", () => { /* the YAML of D§5 */ expect(src.purpose).toBe("Says whether a host or address is one the organisation owns."); expect(src.tables[0]!.columns[1]!.meaning).toBe("The address it was issued."); });
test("a purpose over 400 characters is a problem naming the field", () => { expect(registry.problems[0]!.error).toContain("purpose"); });
test("more than 8 answers is a problem", () => { expect(registry.problems[0]!.error).toContain("answers"); });
test("a control character in a meaning is refused", () => { expect(registry.problems[0]!.error).toBe('source "assets": meaning of column "asset" holds a control character'); });
test("endpoint columns may be names or fields", () => { expect(e.columns).toEqual(["address", "verdict"]); expect(e.fields[1]).toEqual({ name: "verdict", type: "verdict", meaning: "What the feed said." }); });
test("a pivot's answers loads; absent is empty", () => { expect(registry.pivot("p")!.answers).toBe("which asset holds this address"); });
test("the manifest hash is still the hash of the file's bytes", () => { expect(src.hash).toBe(sha256Hex(readFileSync(file))); });
```

`tests/catalogue/views.test.ts` (on the sample):

```ts
test("an adapter's schema in and out are derived from its pivots", () => {
  const a = catalogueOf(registry).adapters.find((x) => x.id === "dns-logs")!;
  expect(a.in).toContainEqual({ pivot: "address_to_domains", type: "address", binds: ["value", "window.from", "window.to"], needs_window: true, answers: expect.any(String) });
  expect(a.out).toContainEqual({ pivot: "address_to_domains", column: "name", type: "domain", role: "yield", meaning: expect.any(String) });
  expect(a.out).toContainEqual({ pivot: "address_to_domains", column: "events", type: null, role: "count", meaning: "" });
});
test("no view holds a location, a credential name, a user, a folder or a root", () => {
  const text = JSON.stringify(catalogueOf(registry));
  for (const s of registry.sources()) for (const secret of [s.location, s.dir, s.root]) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/"(location|credential|user|dir|root)"/);
});
test("an untrusted root's text is withheld", () => { expect(view).toMatchObject({ title: "extra", purpose: "", answers: [], quality: "", text_withheld: true }); expect(view.fields.every((f) => f.meaning === "")).toBe(true); });
test("every sample adapter states a purpose and every sample pivot states what it answers", () => {
  const c = catalogueOf(registry);
  expect(c.adapters.filter((a) => a.purpose === "").map((a) => a.id)).toEqual([]);
  expect(c.pivots.filter((p) => p.answers === "").map((p) => p.id)).toEqual([]);
});
test("problems carry paths relative to their root", () => { expect(c.problems[0]!.path).toBe("sources/broken.yaml"); });
```

- [ ] **Step 2:** `bun test tests/catalogue` — expected: the two new files FAIL.
- [ ] **Step 3: Extend `manifests.ts`.** Schema: `purpose` `{ type: "string", maxLength: 400 }`; `answers` `{ type: "array", maxItems: 8, items: { type: "string", maxLength: 200 } }`; `about`, `meaning`, pivot `answers` `maxLength: 200`; endpoint `columns` items `anyOf` a string or `{ name, type?, meaning? }`. `toSource` and `toPivot` fill the defaults and throw `ManifestError` for a control character (`CONTROL`), naming the field as in the test. An `out` column's meaning is looked up by name among the tables of the source whose names appear in the pivot's query, or the fields of the endpoint it names.
- [ ] **Step 4: Write `views.ts`.** `binds` is `placeholders(pivot.query)` for SQL sources and the placeholders of the endpoint's path for an http source. A source or pivot from an untrusted root follows D§5's withholding rule (the test for trust is `registry.rootOf(source.dir)?.trusted === true`, as the seeker does).
- [ ] **Step 5: Fill the sample.** Give each of the six sources a `purpose`, one to three `answers`, and a `meaning` for every column; give each of the eight pivots `answers`. Fix any connector test that builds a `SourceManifest` or `TableManifest` literal by adding the new fields.
- [ ] **Step 6:** `bun test && bun run typecheck` — expected: PASS.
- [ ] **Step 7:** `git commit -m "feat: adapters say what they are for; catalogue views with schema in and out"`

---

### Task 7: Render, proof and what a result observed (parallel: group D)

**Files:**
- Create: `src/plan/pivots.ts`, `src/plan/render.ts`, `src/plan/proof.ts`, `src/plan/observe.ts`
- Test: `tests/plan/{pivots,render,proof,observe}.test.ts`

**Interfaces:**
- Consumes: `PlanDeps`, `Connector`, `QueryRequest`, `Bound`, `GuardError`, `checkWindow`, `overlaps`, `routeProof`, `RouteProof`, `pivotWeight`.
- Produces:

```ts
// pivots.ts
export class PivotError extends Error {}
export function bindPivot(pivot: PivotManifest, value: string, observables: Observables): { text: string; bound: Bound };  // unchanged
export function yielded(pivot: PivotManifest, columns: string[], rows: Json[][], observables: Observables): Observable[];  // was (pivot, result, observables)
// render.ts
export function checkBound(bound: unknown): Bound | string;                 // lifted from runner.ts, body unchanged
export function rowsHash(columns: string[], rows: Json[][]): string;        // lifted from runner.ts
export interface RenderInput { pivot: string; value: string; window: TimeWindow }
export type Rendered =
  | { ok: true; pivot: string; pivot_hash: string; source: string; source_hash: string; connector: string; text: string; bound: Bound; window: TimeWindow;
      weight: number; unit: string; estimate: Cost | null; proof: RouteProof; caveats: string[] }
  | { ok: false; reasons: string[] };
/** Renders what the source would be sent and runs every guard the connector runs. Contacts no source and writes nothing. */
export function renderPivot(deps: PlanDeps, input: RenderInput): Promise<Rendered>;
/** The same checks, also returning what a caller needs in order to run it. For src/run and for the workbench's runner. */
export function prepare(deps: PlanDeps, input: RenderInput): Promise<{ rendered: Extract<Rendered, { ok: true }>; pivot: PivotManifest; source: SourceManifest; connector: Connector; req: QueryRequest } | { ok: false; reasons: string[] }>;
// proof.ts — the two rules inside the runner's issueAndRun and bodyOf, lifted
export function emptyMeans(pivot: Pick<PivotManifest, "empty_means"> | null, inventory: Pick<InventoryManifest, "complete"> | null, coverage: Coverage, rows: number): EmptyMeans | null;
export function readingOf(rows: number, coverage: Coverage, empty: EmptyMeans | null, inventory: InventoryManifest | null): string;   // bodyOf, wording unchanged
// observe.ts — moved unchanged: observe, readTime, MAX_POINTS, MAX_SIGHTINGS
```

Refusal reasons of `prepare`, exact, in this order of checking (the first three are the runner's wording): `unknown pivot: <id>`; `pivot <id> takes a <from>; the value given is not one`; the `checkWindow` message; `pivot <id> needs a window with both ends set`; then whatever `pool.for(source)` or `connector.render(req)` throws: a `GuardError`'s `violations`, else the error's first line. `req` is `{ text, bound, window, max_rows: source.limits.max_rows, timeout_ms: source.limits.timeout_ms, budget: null }`. `estimate` is `connector.estimate(req)` (which never contacts a source), null if it throws. `caveats` are those of Task 5 for a one-hop route over this pivot; `proof` is `routeProof(registry, [hop])`.

- [ ] **Step 1: Copy `$WORKBENCH/tests/modules/observe.test.ts`** to `tests/plan/observe.test.ts`. From `$WORKBENCH/tests/modules/pivots.test.ts` copy the `bindPivot` and `yielded` tests into `tests/plan/pivots.test.ts`, calling `yielded(pivot, columns, rows, observables)`.
- [ ] **Step 2: Write `tests/plan/render.test.ts` and `tests/plan/proof.test.ts`**

```ts
test("a sample pivot renders the text its source would be sent", async () => {
  const r = await renderPivot(deps, { pivot: "address_to_asset", value: "192.0.2.10", window: W });
  expect(r).toMatchObject({ ok: true, source: "assets", connector: "files", weight: 0, bound: { value: "192.0.2.10" } });
  if (r.ok) { expect(r.text).toContain("from assets where address ="); expect(r.pivot_hash).toBe(deps.registry.pivot("address_to_asset")!.hash); expect(r.proof.empty).toBe("proven-negative"); }
});
test("a value of the wrong type is refused in the runner's words", async () => {
  expect(await renderPivot(deps, { pivot: "address_to_asset", value: "ws-10.example.net", window: W })).toEqual({ ok: false, reasons: ["pivot address_to_asset takes a address; the value given is not one"] });
});
test("an unknown pivot, an open window on a pivot that needs one, and a bad window are refused", async () => { /* three reasons, as listed above */ });
test("a guarded table gets the window's own literals, and a pivot that breaks the guard is refused with the guard's reasons", async () => {
  // a temp root with a trino source (guarded table events, time_column ts) at a trino stand-in, and two pivots:
  //   good: select host from lake.main.events where ts >= {window.from} and ts < {window.to} and addr = {value}
  //   bad:  select host from lake.main.events where addr = {value}
  expect(good).toMatchObject({ ok: true }); if (good.ok) expect(good.text).toContain("TIMESTAMP '");
  expect(bad).toEqual({ ok: false, reasons: expect.arrayContaining(["the where clause must begin with ts >= {window.from} and ts < {window.to}"]) });
  expect(standin.requests).toHaveLength(0);
});
test("a costly pivot renders with its weight, unit and a caveat", async () => { expect(r).toMatchObject({ ok: true, weight: 5, unit: "lookups", caveats: ["address_to_verdict: needs a budget (5 lookups)"] }); expect(fixtureRequests()).toBe(0); });
test("rendering never contacts a source", async () => { /* render all eight sample pivots; the reputation fixture and a counting wrapper round each connector's run see zero calls */ });

// proof.test.ts
test.each([
  ["proven-negative", { complete: true }, { kind: "full" }, 0, "proven-negative"],
  ["proven-negative", { complete: true }, { kind: "partial", reason: "row_limit" }, 0, "not-seen"],
  ["proven-negative", { complete: false }, { kind: "full" }, 0, "not-seen"],
  ["proven-negative", null, { kind: "full" }, 0, "proven-negative"],
  ["not-seen", { complete: true }, { kind: "full" }, 0, "not-seen"],
  ["proven-negative", { complete: true }, { kind: "full" }, 3, null],
])("empty_means %s, inventory %j, coverage %j, %i rows → %s", (em, inv, cov, rows, want) => {
  expect(emptyMeans({ empty_means: em as EmptyMeans }, inv, cov as Coverage, rows)).toBe(want as EmptyMeans | null);
});
test("the reading says what the answer proves", () => {
  expect(readingOf(0, { kind: "full" }, "proven-negative", assets)).toBe("No rows · proven negative · not in Asset list, which is complete for internal hosts");
  expect(readingOf(0, { kind: "full" }, "not-seen", leases)).toBe("No rows · not seen (not proof of absence) · Lease records is not declared complete");
  expect(readingOf(2, { kind: "full" }, null, assets)).toBe("2 rows · in Asset list");
});
```

- [ ] **Step 3:** `bun test tests/plan` — expected: the four new files FAIL.
- [ ] **Step 4: Implement.** Move `observe.ts`; lift the named functions out of `$WORKBENCH/src/modules/runner.ts` and `pivots.ts` with their bodies unchanged; write `prepare` and `renderPivot` (`renderPivot` is `prepare` with the handles dropped).
- [ ] **Step 5:** `bun test && bun run typecheck` — expected: PASS.
- [ ] **Step 6:** `git commit -m "feat: render a pivot with the guard's verdict; proof rules and observe move"`

---

### Task 8: Run with custody, and the route walker (parallel: group E)

**Files:**
- Create: `src/run/run.ts`, `src/run/results.ts`, `src/plan/follow.ts`
- Modify: `tests/connectors/custody.test.ts` (expected callers become `["run/run.ts"]`)
- Test: `tests/run/run.test.ts`, `tests/plan/follow.test.ts`

**Interfaces:**
- Consumes: `prepare`, `emptyMeans`, `readingOf`, `rowsHash`, `observe`, `yielded`, `RunLog`, `enumerate`, `planRoutes`, `Goal`, `Start`, `Hop`, `Route`, `isCoverage`, `scrub`.
- Produces:

```ts
// results.ts
export class ResultStore { constructor(dir: string); put(bytes: Uint8Array): { sha256: string; bytes: number } }   // files named by hash, mode 0600, written once
// run.ts
export interface RunDeps extends PlanDeps { log: RunLog; results: ResultStore | null; budgets: Record<string, number> }
export interface RunInput { pivot: string; value: string; window: TimeWindow; why: string; caller: string; pivot_hash?: string | null; budget?: number | null }
export type RunResult =
  | { status: "done"; query: string; seq: number; outcome: "answered" | "empty" | "partial"; rows: number; rows_hash: string; coverage: Coverage;
      columns: string[]; data: Json[][]; empty: EmptyMeans | null; reading: string; observed: Observed; cost: Cost | null }
  | { status: "failed"; query: string; error: string }
  | { status: "needs_budget"; estimate: Cost | null; ceiling: number | null; unit: string }
  | { status: "refused"; reasons: string[] };
export function runLogged(deps: RunDeps, input: RunInput): Promise<RunResult>;
// follow.ts
export type HopRun =
  | { status: "done"; coverage: Coverage; columns: string[]; rows: Json[][] }
  | { status: "failed" } | { status: "needs_budget" } | { status: "refused" };
export interface FollowItem<R extends HopRun> { hop: Hop; value: string; run: R; found: string[] }
export interface FollowOneInput { have: Observable[]; goal: Goal; limits: SearchLimits; max_fanout?: number; max_runs?: number }
export interface FollowOneResult<R extends HopRun> { outcome: "answered" | "blocked"; reached: Observable[]; trail: FollowItem<R>[]; blocked: string[]; caveats: string[]; complete: boolean }
/** The loop of the workbench's runRoute; `exec` is the only thing that can reach a source. */
export function followRoute<R extends HopRun>(registry: Registry, observables: Observables, input: FollowOneInput, exec: (hop: Hop, value: string) => Promise<R>): Promise<FollowOneResult<R>>;
export interface FollowResult<R extends HopRun> { goals: { key: string; outcome: "answered" | "proven-negative" | "not-seen" | "blocked"; reached: Observable[] }[]; trail: FollowItem<R>[]; caveats: string[]; refused: string[] }
/** Every goal in turn over one memo of (pivot, value) → run, so no lookup is sent twice; at most max_runs (50) sends in all. */
export function followRoutes<R extends HopRun>(registry: Registry, observables: Observables, input: PlanInput & { max_fanout?: number; max_runs?: number }, exec: (hop: Hop, value: string) => Promise<R>): Promise<FollowResult<R>>;
export const MAX_PIVOT_RUNS = 50;
```

`runLogged`, in order; each refusal writes nothing:
1. `why` is a non-empty string of at most 500 characters, else refused: `a run needs a why (at most 500 characters)`.
2. `prepare`; on refusal, return its reasons.
3. `pivot_hash` given and different from the loaded pivot's: `pivot <id> has changed since it was rendered`.
4. Weight above zero: the ceiling is `deps.budgets[unit]` (absent: `needs_budget` with `ceiling: null`). The budget is `min(input.budget ?? ceiling, ceiling)`. If `connector.estimateRequest(req)` is not null, that request is issued, run and logged first with `purpose: "estimate"` and its estimate read with `readEstimate`. An estimate above the budget is `needs_budget`. Otherwise the request runs with `budget` set.
5. Append `query.issued` (payload of D§8, `text` being the rendered text) and only then call `connector.run(req)`.
6. On a throw: `query.failed` with the first line passed through `scrub`. On an outcome whose coverage, columns or rows are malformed: `query.failed` with the runner's three messages. Otherwise `query.result` with `{ query, rows, rows_hash, coverage, cost, duration_ms, empty, result: { sha256, bytes } | null }`.
7. `empty` is `emptyMeans(pivot, inventory, coverage, rows)`; `reading` is `readingOf(...)`; `observed` is `observe(pivot, value, columns, rows, observables)`.

`followRoute` is `$WORKBENCH/src/modules/routes.ts`'s `runRoute` with these changes only: `seeker.routes(have, want, …)` becomes `enumerate(registry, have, [goal], limits, blocked)`; `runPivot(…)` becomes `exec(hop, value)`; a value counts as reached only when found by a hop that arrives at the goal (Task 5's rule), kept in its own set; trail items are `FollowItem`; the caveat texts are unchanged except the budget one, which is `<pivot>: needs a budget`. `complete` is true when no fan-out cap, run cap, failure, refusal or budget wait occurred and every `done` run had full coverage. `followRoutes` gives a goal `proven-negative` when its `followRoute` reached nothing, was `complete`, and `planRoutes` gives that goal a route with `proof.empty === "proven-negative"` all of whose hops are in the trail; `blocked` when its trail is empty; else `not-seen`.

- [ ] **Step 1: Write `tests/run/run.test.ts`** (on `sampleDeps`, a `RunLog` and `ResultStore` in a temp folder)

```ts
test("issued is in the log before the source is contacted, and the result after", async () => {
  const seen: number[] = [];
  wrapRun(deps, () => seen.push(deps.log.head().entries));       // records the log length at the moment run() is entered
  const r = await runLogged(deps, { pivot: "address_to_asset", value: "192.0.2.10", window: W, why: "triage", caller: "loopback" });
  expect(r).toMatchObject({ status: "done", outcome: "answered", rows: 1, reading: "1 rows · in Asset list", empty: null });
  const [, issued, result] = deps.log.read();
  expect(seen).toEqual([2]);
  expect(issued).toMatchObject({ type: "query.issued", payload: { pivot: "address_to_asset", bound: { value: "192.0.2.10" }, why: "triage", caller: "loopback", purpose: "result", inventory: { id: "assets", complete: true } } });
  expect(result).toMatchObject({ type: "query.result", payload: { query: "Q-2", rows: 1, coverage: { kind: "full" } } });
  expect(verifyLog(logPath, { results: resultsDir }).ok).toBe(true);
});
test("an address absent from a complete inventory is a proven negative", async () => {
  const r = await runLogged(deps, { pivot: "address_to_asset", value: "203.0.113.250", window: W, why: "x", caller: "loopback" });
  expect(r).toMatchObject({ status: "done", outcome: "empty", empty: "proven-negative", reading: "No rows · proven negative · not in Asset list, which is complete for internal hosts" });
});
test("the same question of an incomplete list is only not seen", async () => { /* address_to_asset_by_lease → empty: "not-seen" */ });
test("a refusal writes nothing", async () => {
  for (const input of [{ ...ok, value: "nope" }, { ...ok, why: "" }, { ...ok, pivot_hash: "0".repeat(64) }, { ...ok, pivot: "none" }]) expect((await runLogged(deps, input)).status).toBe("refused");
  expect(deps.log.head().entries).toBe(1);
});
test("a stale pivot_hash says the pivot changed", async () => { expect(r).toEqual({ status: "refused", reasons: ["pivot address_to_asset has changed since it was rendered"] }); });
test("a costly pivot with no configured ceiling needs a budget and sends nothing", async () => { expect(r).toMatchObject({ status: "needs_budget", ceiling: null, unit: "lookups" }); expect(fixtureRequests()).toBe(0); });
test("a costly pivot within the configured ceiling runs", async () => { /* budgets: { lookups: 10 } → done, fixtureRequests() === 1 */ });
test("a request cannot raise the ceiling", async () => { /* budgets: { lookups: 3 }, budget: 100, weight 5 → needs_budget, ceiling 3 */ });
test("a source error is a failed query with a scrubbed first line", async () => { /* fixture stopped → status failed; log has issued then query.failed; the fixture's URL is not in the error */ });
test("with no result store the hash is kept and the bytes are not", async () => { expect(result.payload.result).toBeNull(); expect(result.payload.rows_hash).toMatch(/^[0-9a-f]{64}$/); });
```

- [ ] **Step 2: Write `tests/plan/follow.test.ts`.** Port every test of `$WORKBENCH/tests/modules/routes.test.ts` that asserts on `outcome`, `reached`, `blocked`, `caveats` or the order of lookups, replacing the session with an in-memory executor over `sampleDeps` (it calls `connector.run` directly; this is a test file, outside the custody test's reach). Tests about cards, proposals or ledger entries stay in the workbench. Add:

```ts
test("an inventory goal on a listed address is answered; on an absent one it is a proven negative", async () => {
  expect((await followRoutes(registry, observables, { starts: [A], goals: [ASSETS], window: W }, exec)).goals[0]).toMatchObject({ outcome: "answered", reached: [{ type: "asset", value: "ws-10.example.net" }] });
  expect((await followRoutes(registry, observables, { starts: [ABSENT], goals: [ASSETS], window: W }, exec)).goals[0]!.outcome).toBe("proven-negative");
});
test("partial coverage on the way turns a proven negative into not seen", async () => { /* exec returns coverage { kind: "partial", reason: "row_limit" } → "not-seen" */ });
test("a goal that only a lookup needing a budget could answer is blocked or not seen, never proven", async () => { /* goal verdict, exec returns needs_budget → outcome "not-seen", caveats ["address_to_verdict: needs a budget"] */ });
test("two goals that share a hop send its lookup once", async () => { /* goals account and inventory assets from A: exec called once with address_to_asset and 192.0.2.10 */ });
test("fifty lookups is the most one call sends", async () => { /* a fan-out catalogue; calls.length === 50; caveats contains "stopped after 50 lookups" */ });
test("an asset found by the lease pivot does not answer the assets inventory goal", async () => { /* allow_unconfirmed; exec answers only address_to_asset_by_lease → goal assets not "answered" */ });
```

- [ ] **Step 3:** `bun test tests/run tests/plan/follow.test.ts` — expected: FAIL, modules not found.
- [ ] **Step 4: Implement** `results.ts`, `run.ts`, `follow.ts` as specified; update the custody test's expected list.
- [ ] **Step 5:** `bun test && bun run typecheck` — expected: PASS.
- [ ] **Step 6:** `git commit -m "feat: runLogged writes issued before contact and the result after; the route walker takes an executor"`

---

### Task 9: Semantic goals (parallel: group E)

**Files:**
- Create: `src/goals/schema.ts`, `src/goals/check.ts`, `src/goals/model.ts`, `src/goals/goals.ts`, `tests/helpers/model-standin.ts`
- Test: `tests/goals/{schema,check,model,goals}.test.ts`

**Interfaces:**
- Consumes: `catalogueOf`, `Catalogue`, `planRoutes`, `Goal`, `goalKey`, `Start`, `Schema`, `validate`, `Secrets`, `parseBase`, `readCapped`, `loadCredential`, `assertNoEcho`, `refuseOwnServer`, `scrub`, `NUMERIC_LOOPBACK`, `CONTROL`.
- Produces:

```ts
// schema.ts
export function goalSchema(catalogue: Catalogue): Schema;          // strict: every property required, additionalProperties false
export function cataloguePrompt(catalogue: Catalogue): string;      // types, adapters (purpose, answers), inventories (scope, complete); never text_withheld adapters' text
export const SYSTEM_PROMPT: string;
// check.ts
export interface ProposedGoal { goal: Goal; key: string; why: string; reachable: boolean }
export interface ProposedStart { type: string; value: string; why: string; from: "question" | "model" }
export interface GoalProposal { goals: ProposedGoal[]; starts: ProposedStart[]; note: string; model: string }
export function recogniseStarts(question: string, observables: Observables): ProposedStart[];
export function checkAnswer(catalogue: Catalogue, observables: Observables, question: string, answer: Json): { goals: { goal: Goal; why: string }[]; starts: ProposedStart[]; note: string } | { problems: string[] };
// model.ts
export interface ModelConfig { base_url: string; model: string; credential: string | null; timeout_ms: number; allow_remote: boolean }
export interface GoalModel { id: string; ask(req: { system: string; user: string; schema: Schema }): Promise<Json> }
export class ModelError extends Error {}
export function chatModel(config: ModelConfig, ctx: { secrets: Secrets; refuse_hosts?: () => readonly string[] }): GoalModel;
// goals.ts
export function proposeGoals(deps: { registry: Registry; observables: Observables; model: GoalModel }, input: { question: string; starts?: Start[]; window?: TimeWindow }): Promise<{ ok: true; proposal: GoalProposal } | { ok: false; reasons: string[] }>;
```

The answer schema: `{ goals: [{ kind: enum["type","inventory"], id: enum[<every type id>, <every inventory id>], why: string }] (1 to 5), starts: [{ type: enum[<type ids>], value: string, why: string }] (0 to 10), note: string }`.

`checkAnswer` problems, exact: `the answer does not match the schema: <first error>`; `goal <n>: <id> is not a type` / `is not an inventory`. Not problems, silently dropped: a duplicate goal; a start whose value is not a substring of the question or does not match its type. `why` and `note` have `CONTROL` characters removed and are cut to 240. A question of zero or more than 2000 characters is refused before any model call: `the question must be 1 to 2000 characters`.

`recogniseStarts` splits the question on whitespace, strips leading and trailing `"'()[]<>,;:!?` and a trailing `.`, and keeps the distinct pieces `observables.recognise` gives a type; `why` is `named in the question`.

`proposeGoals`: recognise; ask; check; on problems ask once more with the problems appended to the user text as `Your last answer was refused: <problems joined by "; ">`; on problems again, `{ ok: false, reasons: problems }`. A `ModelError` is `{ ok: false, reasons: [message] }`. Starts are the caller's, then the question's, then the model's, de-duplicated by type and value. `reachable` comes from `planRoutes` over those starts (window: the caller's, or open).

`chatModel`: `POST <base_url>/chat/completions` with `{ model, messages: [system, user], temperature: 0, max_tokens: 1024, response_format: { type: "json_schema", json_schema: { name: "goals", schema, strict: true } } }`; response capped at 1 MiB; the content of the first choice parsed as JSON. Building it throws `ModelError` when the host is not `127.0.0.1` or `[::1]` and `allow_remote` is false (`the goal model must be on 127.0.0.1 or [::1]; set model.allow_remote to send questions elsewhere`), or when it is one of `refuse_hosts()`. Errors are `ModelError` with a scrubbed first line; a timeout is `the goal model did not answer within <timeout_ms> ms`.

- [ ] **Step 1: Write the tests**

```ts
// schema.test.ts
test("goal ids are an enum of the loaded types and inventories", () => { expect(idEnumOf(goalSchema(c))).toEqual([...c.types.map((t) => t.id), ...c.inventories.map((i) => i.id)]); });
test("the prompt names every adapter's purpose and no location", () => { for (const a of c.adapters) expect(p).toContain(a.purpose); for (const s of registry.sources()) expect(p).not.toContain(s.location); });
test("text from an untrusted root is not in the prompt", () => { expect(p).not.toContain("IGNORE PREVIOUS"); });
// check.test.ts
const Q = "is 192.0.2.10 one of ours, and who signed in to it?";
test("the question's own values are recognised without a model", () => { expect(recogniseStarts(Q, observables)).toEqual([{ type: "address", value: "192.0.2.10", why: "named in the question", from: "question" }]); });
test("a well-formed answer passes", () => { expect(checkAnswer(c, observables, Q, { goals: [{ kind: "inventory", id: "assets", why: "the asset list says what is ours" }, { kind: "type", id: "account", why: "sign-ins name accounts" }], starts: [{ type: "address", value: "192.0.2.10", why: "given" }], note: "" })).toMatchObject({ goals: [{ goal: { kind: "inventory", inventory: "assets" } }, { goal: { kind: "type", type: "account" } }] }); });
test("a kind that disagrees with its id is a problem", () => { expect(checkAnswer(c, observables, Q, ans({ kind: "type", id: "assets" }))).toEqual({ problems: ["goal 1: assets is not a type"] }); });
test("a start the question does not contain is dropped", () => { /* value "198.51.100.7" → starts [] */ });
test("a start that is not of its type is dropped", () => { /* { type: "domain", value: "192.0.2.10" } → starts [] */ });
test("markup and control characters in a why are text, cut to 240", () => { const r = checkAnswer(c, observables, Q, ans({ kind: "type", id: "account", why: "<img src=x onerror=1>\u0007" + "a".repeat(400) })); expect("goals" in r && r.goals[0]!.why).toBe(("<img src=x onerror=1>" + "a".repeat(400)).slice(0, 240)); });
test("an id outside the enum fails the schema", () => { expect(checkAnswer(c, observables, Q, ans({ kind: "type", id: "widget" }))).toEqual({ problems: [expect.stringContaining("the answer does not match the schema")] }); });
// goals.test.ts (a scripted GoalModel)
test("a good answer becomes a proposal with reachability", async () => { expect(r).toMatchObject({ ok: true, proposal: { goals: [{ key: "inventory:assets", reachable: true }, { key: "type:account", reachable: true }], starts: [{ value: "192.0.2.10", from: "question" }] } }); });
test("a bad answer is asked about once, with the problems, then accepted if fixed", async () => { expect(model.asked).toHaveLength(2); expect(model.asked[1]!.user).toContain("Your last answer was refused: goal 1: assets is not a type"); });
test("two bad answers are a refusal with the reasons", async () => { expect(r).toEqual({ ok: false, reasons: ["goal 1: assets is not a type"] }); expect(model.asked).toHaveLength(2); });
test("a question over 2000 characters never reaches the model", async () => { expect(model.asked).toHaveLength(0); });
test("proposing goals reaches no source", async () => { /* a pool whose every connector throws on run and render: the proposal is still returned */ });
// model.test.ts (tests/helpers/model-standin.ts, copied from the workbench's)
test("the request carries the schema as strict structured output", async () => { expect(seen.body.response_format).toEqual({ type: "json_schema", json_schema: { name: "goals", schema, strict: true } }); expect(seen.body.temperature).toBe(0); });
test("a model off this machine is refused unless allowed", () => { expect(() => chatModel({ ...cfg, base_url: "http://models.example.net/v1" }, ctx)).toThrow("must be on 127.0.0.1 or [::1]"); });
test("a model that never answers is a timeout with a reason", async () => { await expect(chatModel({ ...cfg, timeout_ms: 50 }, ctx).ask(req)).rejects.toThrow("did not answer within 50 ms"); });
test("a reply that is not JSON, and one that echoes the credential, are ModelErrors", async () => { /* two stand-in replies */ });
```

- [ ] **Step 2:** `bun test tests/goals` — expected: FAIL, modules not found.
- [ ] **Step 3: Implement** the four files as specified. `SYSTEM_PROMPT` says, in four sentences: propose goals and starting values for the question; choose ids only from the lists; copy starting values exactly from the question; never invent a value.
- [ ] **Step 4:** `bun test && bun run typecheck` — expected: PASS.
- [ ] **Step 5:** `git commit -m "feat: semantic goals: a model proposes under an enum schema, a deterministic check disposes"`

---

### Task 10: The HTTP service

**Files:**
- Create: `src/service/config.ts`, `src/service/auth.ts`, `src/service/handlers.ts`, `src/service/app.ts`, `tests/helpers/served.ts`
- Test: `tests/service/{config,auth,api,run-api,boundaries}.test.ts`

**Interfaces:**
- Consumes: everything Tasks 1-9 produce.
- Produces:

```ts
// config.ts
export interface TokenConfig { name: string; env: string; run: boolean }
export interface PivotConfig {
  path: string | null; data_dir: string; roots: RootConfig[]; secrets_file: string | null;
  server: { bind: string; port: number; allow_lan: boolean; hosts: string[]; tokens: TokenConfig[] };
  run: { enabled: boolean; keep_results: boolean; budgets: Record<string, number>; parallel: number };
  model: ModelConfig | null;
}
export class ConfigError extends Error {}
/** PIVOT_CONFIG, else ~/.config/pivot/config.yaml, else defaults: the repo's sample as a trusted root, 127.0.0.1:4750, run off, no model, data_dir $XDG_DATA_HOME/pivot. Unknown keys are refused. */
export function loadConfig(opts?: { path?: string; env?: Record<string, string | undefined>; home?: string }): PivotConfig;
// auth.ts
export interface Caller { name: string; run: boolean }
export function startupProblems(config: PivotConfig, env: Record<string, string | undefined>): string[];
/** A refusal as { status, reason }, or the caller. */
export function admit(req: Request, own: { origin: string; hosts: readonly string[]; loopback: boolean }, tokens: { name: string; value: string; run: boolean }[]): Caller | { status: 400 | 401 | 403 | 405 | 413 | 415; reason: string };
// app.ts
export interface Service { url: string; port: number; stop(): Promise<void> }
export function startService(config: PivotConfig, opts?: { env?: Record<string, string | undefined>; goalModel?: GoalModel | null }): Service;   // throws ConfigError listing startupProblems
// handlers.ts
export interface ServiceContext { config: PivotConfig; registry: Registry; observables: Observables; deps: PlanDeps; run: RunDeps | null; model: GoalModel | null; inFlight: { n: number } }
export const ROUTES: Record<string, { method: "GET" | "POST"; needsRun: boolean; handle: (ctx: ServiceContext, body: Json, caller: Caller) => Promise<{ status: number; body: Record<string, Json> }> }>;
```

Routes and answers are D§9's table. Fixed behaviour:
- Every answer is JSON with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, and no `Access-Control-*` header.
- `admit`, in order: method not GET/POST → 405; `Host` not `127.0.0.1:<port>` (loopback) or not in `server.hosts` (LAN) → 403 `this service answers only as <the names>`; `Sec-Fetch-Site: cross-site` or an `Origin` that is not the service's → 403; POST not `application/json` → 415; body over 1 MiB → 413; a token is needed (LAN, or any configured) and the `Authorization: Bearer` value matches none → 401. Token comparison is `timingSafeEqual` over SHA-256 digests. With no tokens on loopback the caller is `{ name: "loopback", run: true }`.
- `startupProblems`, exact: `server.bind <bind> is not loopback: set server.allow_lan to true to allow it`; `a service that is not on loopback needs at least one token`; `a service that is not on loopback needs server.hosts (the host:port names it answers to)`; `token <name>: the environment variable <env> is not set`; `token <name>: the value is under 32 characters`; `run.enabled on a service that is not on loopback needs a token with run: true`.
- A route with `needsRun` when `run.enabled` is false → 404 `{ ok: false, reasons: ["not found"] }`, the same as an unknown path. With run enabled and a caller whose `run` is false → 403 `this token may plan but not run`.
- More than `run.parallel` (default 2) run or follow requests in flight → 429 `the service is running <n> lookups; try again`.
- `plan-goals` with no model → 501 `no model is configured for plan-goals`.
- Body shape errors → 400 with reasons from a `Schema` per route. `routes` with a refused start is 200 with `refused` filled.
- A handler's unexpected throw → 500 `{ ok: false, reasons: ["the service could not answer: <scrubbed first line>"] }`.
- Starting with run enabled opens `RunLog` at `<data_dir>/run-log.sqlite` with `{ version, manifests: { "<kind>:<id>": "<hash>" } }`, a `ResultStore` at `<data_dir>/results` when `keep_results`, and hands the service's own `host:port` to the connector pool and the goal model as `refuse_hosts`. `log.caller` is the caller's name.
- `follow` uses `followRoutes` with an executor that calls `runLogged` (why: `<the request's why> — <hop title>`) and maps its result to a `HopRun` that also carries `query`.

- [ ] **Step 1: Write the tests** (`tests/helpers/served.ts` starts a service on port 0 over `sampleDeps` and returns `{ url, get(path, headers?), post(path, body, headers?), dataDir, stop }`)

```ts
// config.test.ts
test("the defaults are loopback, port 4750, run off, no model", () => { expect(loadConfig({ env: {}, home })).toMatchObject({ server: { bind: "127.0.0.1", port: 4750, allow_lan: false, tokens: [] }, run: { enabled: false, keep_results: true, parallel: 2 }, model: null }); });
test("an unknown key is refused by name", () => { expect(() => loadConfig({ path })).toThrow("runn"); });
// auth.test.ts
test.each([
  [{ bind: "0.0.0.0" }, "server.bind 0.0.0.0 is not loopback: set server.allow_lan to true to allow it"],
  [{ bind: "0.0.0.0", allow_lan: true }, "a service that is not on loopback needs at least one token"],
  [{ bind: "0.0.0.0", allow_lan: true, tokens: [T] }, "a service that is not on loopback needs server.hosts (the host:port names it answers to)"],
  [{ tokens: [T] }, "token lab: the environment variable PIVOT_TOKEN_LAB is not set"],
])("%j does not start: %s", (server, reason) => { expect(startupProblems(cfg(server), {})).toContain(reason); });
test("a token under 32 characters does not start", () => { expect(startupProblems(cfg({ tokens: [T] }), { PIVOT_TOKEN_LAB: "short" })).toEqual(["token lab: the value is under 32 characters"]); });
test("run on a LAN with only plan tokens does not start", () => { /* the sixth problem */ });
// boundaries.test.ts
test("the socket is bound to 127.0.0.1 by default and Bun.serve appears in one file", () => { /* source scan: only src/service/app.ts */ });
test.each([["Host", "localhost:PORT", 403], ["Origin", "http://evil.example", 403], ["Sec-Fetch-Site", "cross-site", 403]])("a request with %s %s is refused", async (h, v, status) => { /* … */ });
test("a POST that is not JSON is 415, a body over 1 MiB is 413, a PUT is 405", async () => { /* … */ });
test("no answer, refusal or error carries an Access-Control header", async () => { /* … */ });
test("on a LAN bind a Host outside server.hosts is refused, and a listed one with the token is served", async () => { /* bind 127.0.0.1 with allow_lan semantics simulated through admit(): unit test on admit */ });
test("a wrong token is 401 and a right one is served", async () => { /* … */ });
// api.test.ts
test("health says what is on", async () => { expect(await s.get("/v1/health")).toMatchObject({ ok: true, version: "0.1.0", run_enabled: false, goals_enabled: false, problems: 0 }); });
test("the catalogue has the five lists and no location", async () => { /* types, adapters, pivots, playbooks, inventories; no source location in the text */ });
test("recognise types each value or gives null", async () => { expect((await s.post("/v1/recognise", { values: ["192.0.2.10", "???"] })).values).toEqual([{ value: "192.0.2.10", type: "address" }, { value: "???", type: null }]); });
test("routes answers many goals at once and lists a refused start with status 200", async () => { /* Task 5's first test over HTTP; plus one bad start */ });
test("render gives text and proof; a wrong value gives 200 with ok false and the reason", async () => { /* … */ });
test("plan-goals without a model is 501; with a scripted one it returns the proposal", async () => { /* … */ });
test("with run off, run, follow and log are 404 and nothing is created in the data folder", async () => { expect(existsSync(join(s.dataDir, "run-log.sqlite"))).toBe(false); });
test("a body of the wrong shape is 400 naming the field", async () => { expect((await s.post("/v1/routes", { starts: "x" })).reasons[0]).toContain("starts"); });
// run-api.test.ts (run.enabled: true)
test("run answers with rows, the reading and observed, and the log verifies", async () => { /* then verifyLog(path, { results }).ok */ });
test("a run request that carries query text is refused as a bad shape", async () => { expect((await s.post("/v1/run", { ...ok, text: "select 1" })).reasons[0]).toContain("text"); });
test("a plan-only token gets 403 from run and nothing is logged", async () => { /* entries stays 1 */ });
test("follow walks to an inventory goal and every lookup it sent is in the log", async () => { /* count of query.issued === trail length */ });
test("log gives the head, and it is the head verify reports", async () => { /* … */ });
test("a third run while two are in flight is 429", async () => { /* a slow stand-in source */ });
test("a source may not point at the service itself", async () => { /* an http source whose location is the service's own port → render refuses */ });
```

- [ ] **Step 2:** `bun test tests/service` — expected: FAIL, modules not found.
- [ ] **Step 3: Implement** `config.ts` (modelled on `$WORKBENCH/src/modules/config.ts`: same YAML reading, `~` expansion and schema check), `auth.ts`, `handlers.ts`, `app.ts`. `app.ts` is the only file that calls `Bun.serve`.
- [ ] **Step 4:** `bun test && bun run typecheck` — expected: PASS.
- [ ] **Step 5:** `git commit -m "feat: the HTTP service: catalogue, recognise, routes, render, plan-goals; run, follow and log when enabled"`

---

### Task 11: The graph page (parallel: group G)

**Files:**
- Create: `src/web/{graphlayout,dom,svg}.ts` (moved), `src/web/{index,page,build,api,store,typegraph,valuegraph,main}.ts`, `src/web/views/{starts,goals,graph,routes,detail}.ts`, `src/web/style.css`, `tests/helpers/dom.ts`
- Modify: `src/service/app.ts` (serve `GET /`, `/app.js`, `/app.css`)
- Test: `tests/web/{graphlayout,svg,dom,lint,typegraph,valuegraph,views,page}.test.ts`

**Interfaces:**
- Consumes: the service's JSON answers as types (`Catalogue`, `RoutePlan`, `Rendered`, `RunResult`, `GoalProposal`, imported with `import type`).
- Produces:

```ts
// graphlayout.ts — moved; its model parameter is narrowed
export interface LayoutNode { key: string; type: string; value: string; starting: boolean }
export interface LayoutEdge { key: string; from: string; to: string }
export interface LayoutModel { nodes: LayoutNode[]; edges: LayoutEdge[] }
export function layoutGraph(model: LayoutModel, opts: { dir: "wide" | "tall"; types: ReadonlySet<string> | null; focus: string | null }): GraphLayout;   // GRAPH, PlacedNode, PlacedEdge, GraphLayout unchanged
// typegraph.ts
export interface TypeGraph extends LayoutModel { edges: (LayoutEdge & { pivots: string[] })[]; goals: string[]; onRoute: string[] }
/** A node per type (key and value are the type's id and title; starting when a start has that type); an edge per ordered pair of types that some pivot joins. */
export function typeGraph(catalogue: Catalogue, starts: Start[], goals: Goal[], route: PlannedRoute | null): TypeGraph;
// valuegraph.ts
export interface ValueGraph extends LayoutModel { nodes: (LayoutNode & { queries: string[] })[]; edges: (LayoutEdge & { via: { pivot: string; query: string }[] })[] }
export const valueKey = (type: string, value: string): string => JSON.stringify([type, value]);
export function emptyValues(starts: Start[]): ValueGraph;
export function addObserved(graph: ValueGraph, observed: Observed, query: string): ValueGraph;     // pure: returns a new graph
// page.ts
export const CSP: string;      // the policy of D§10, verbatim
export const PAGE: string;     // a constant document: one <script src="/app.js" type="module">, one <link rel="stylesheet" href="/app.css">, one <div id="app">
// build.ts
export function buildApp(): Promise<{ js: string; css: string }>;     // Bun.build of main.ts for the browser, as the workbench's build.ts does
// index.ts (browser-safe): re-exports graphlayout, dom, svg, typegraph, valuegraph
```

Behaviour of the page (D§10), pinned where the tests need it:
- On load: `GET /v1/health` and `/v1/catalogue`. A 401 shows a token field; the token is kept in a variable and sent as `Authorization: Bearer`; it is never put in storage or in the URL.
- Starts: a text area; on change, `POST /v1/recognise`; each value is listed with its type in a `select` of the catalogue's types (unrecognised values are listed as "no type" and not sent).
- Goals: a multi-select of types and inventories. When `goals_enabled`, a question field and an Ask button: the proposal is listed with each `why` as text, marked "proposed by a model", each with an Accept control. Nothing is added to the goals until accepted.
- Routes: `POST /v1/routes` whenever starts, goals or window change (debounced 300 ms). Per goal: its routes with weight, costs, the proof line and caveats, or its reason.
- Graph: two tabs, Types and Values, each drawn with `layoutGraph` and the SVG builder; nodes are focusable and selected by Enter; past 60 nodes the layout's `unreached` values are listed beside the graph so every value can still be selected.
- Detail (a selected value): the pivots that take its type. Choosing one posts to `/v1/render` and shows the text in a `pre`, the reasons when refused, the proof line and the caveats. A Run button is created only when `run_enabled` is true; it posts to `/v1/run` with the rendered `pivot_hash` and a required why field; the answer's `reading`, a table of at most 50 rows, and `addObserved` on the value graph follow.
- The served page and its two files carry `Content-Security-Policy: <CSP>`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.

- [ ] **Step 1: Move the shared code and its tests.** `$WORKBENCH/src/web/{graphlayout,dom,svg}.ts`; `$WORKBENCH/tests/web/{graphlayout,svg}.test.ts`; from `tests/web/dom.test.ts` the tests of `makeH`, `link`, `fileLink`, `clear`, `syncList`, `keepFocus`, `TAGS`; `$WORKBENCH/tests/web/lint.test.ts` (it scans `src/web`); `$WORKBENCH/tests/helpers/dom.ts` cut down to what these need. Changes: `graphlayout.ts` declares and takes `LayoutModel` in place of importing `GraphModel`; the layout test builds plain objects of that shape.
- [ ] **Step 2: Write the new tests**

```ts
// typegraph.test.ts (on the sample catalogue)
test("there is a node per type and one edge per joined pair", () => { expect(g.nodes.map((n) => n.key).sort()).toEqual(["account", "address", "asset", "domain", "host", "verdict"]); expect(g.edges.find((e) => e.from === "address" && e.to === "asset")!.pivots).toEqual(["address_to_asset", "address_to_asset_by_lease"]); });
test("start types are starting, goal types are goals, and a route's hops are marked", () => { expect(g.nodes.find((n) => n.key === "address")!.starting).toBe(true); expect(g.goals).toEqual(["account"]); expect(g.onRoute).toEqual([JSON.stringify(["address", "asset"]), JSON.stringify(["asset", "account"])]); });
test("a pivot from a type to itself adds no edge and is still listed for the type", () => { /* address_to_internal_peers */ });
// valuegraph.test.ts
test("observed values become nodes linked from the value the pivot ran on", () => { const g = addObserved(emptyValues([A]), observed, "Q-2"); expect(g.nodes.map((n) => n.value)).toEqual(["192.0.2.10", "ws-10.example.net"]); expect(g.edges[0]!.via).toEqual([{ pivot: "address_to_asset", query: "Q-2" }]); });
test("the same link found twice is one edge with two vias; a value found twice is one node", () => { /* … */ });
test("addObserved does not change the graph it was given", () => { /* deep-equal before and after */ });
// views.test.ts (happy-dom, a fake api object)
test("text from a source, a manifest and a model is put in as text", () => { /* a title, a row cell and a why of "<img src=x onerror=1>": root.querySelector("img") is null and the text is present */ });
test("there is no Run control when the service has run off, and one when it is on", () => { /* … */ });
test("a model's proposal changes the goals only when accepted", () => { /* goals before Accept unchanged; after, one added */ });
test("a refused render shows the guard's reasons and no Run control", () => { /* … */ });
test("past 60 nodes the values not drawn are listed and can be selected", () => { /* 80 observed values */ });
test("the token is sent as a header and is in neither storage nor the URL", () => { /* … */ });
// page.test.ts (over a started service)
test("the page is a constant with one script and one stylesheet, under the policy", async () => { expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'"); expect(html.match(/<script/g)).toHaveLength(1); expect(html.match(/<link/g)).toHaveLength(1); expect(html).not.toMatch(/style=|on\w+=/); });
test("the page is the same bytes whatever the catalogue holds", async () => { /* two services over different roots */ });
test("app.js is built from src/web/main.ts and names no node: module", async () => { expect(js).not.toContain("node:"); });
```

- [ ] **Step 3:** `bun test tests/web` — expected: the moved tests PASS, the new ones FAIL.
- [ ] **Step 4: Implement** the models, `page.ts`, `build.ts`, the views and `main.ts`; add the three routes to `app.ts` (the page routes need no token; the API calls the page makes do). Views take `(h, s, state, api)` and build with `makeH` / `makeS` only.
- [ ] **Step 5:** `bun test && bun run typecheck` — expected: PASS, including `tests/web/lint.test.ts`.
- [ ] **Step 6: See it.** `bun run pivot serve` (after Task 12) or `bun -e 'import("./src/service/app").then(m => console.log(m.startService((await import("./src/service/config")).loadConfig()).url))'`; open the address; paste `192.0.2.10`; pick the goal `assets`; confirm a route is listed with its proof line and the Types graph marks `address` and `asset`.
- [ ] **Step 7:** `git commit -m "feat: the graph page; the layout and the DOM and SVG builders move here"`

---

### Task 12: CLI, library entry, notes, release (parallel: group G)

**Files:**
- Create: `src/cli/pivot.ts`, `README.md`, `docs/security-notes.md`
- Modify: `src/index.ts`
- Test: `tests/cli/cli.test.ts`, `tests/repo/library.test.ts`, `tests/repo/docs.test.ts`, `tests/sample/acceptance.test.ts`

**Interfaces:**
- Consumes: everything.
- Produces:
  - `src/index.ts` re-exports, by name, the public surface: `VERSION`; `Registry`, `RootConfig`, `PIVOT_TRUSTED_ONLY`, manifest types; `Observables`; `catalogueOf` and the view types; the guard's exports; `ConnectorPool`, `makeConnector`, connector types, `Secrets`, `PlanDeps`; `planRoutes`, `enumerate`, `routeProof`, `cheapestSeeker`, `SEEKERS`, `DEFAULT_LIMITS`, `DEFAULT_SEARCH`, `Goal`, `Start`, `Hop`, `Route`, `RoutePlan`; `checkWindow`, `checkBound`, `overlaps`, `rowsHash`; `bindPivot`, `yielded`, `PivotError`; `renderPivot`, `prepare`; `emptyMeans`, `readingOf`; `observe`, `readTime`; `followRoute`, `followRoutes`, `HopRun`; `runLogged`, `RunLog`, `verifyLog`, `ResultStore`; `proposeGoals`, `chatModel`, `GoalModel`; `loadConfig`, `startService`; the vocabulary of `src/types`.
  - The CLI: `pivot <command> [options]`, JSON on stdout, reasons on stderr, exit `0` success, `1` refusal or failed check, `2` usage or configuration.

| Command | Options | Prints |
|---|---|---|
| `serve` | `--port <n>` | one line `{ "url": … }`, then serves until interrupted |
| `catalogue` | | the catalogue |
| `check` | | `{ ok, problems }`; exit 1 when any; also lists adapters with no `purpose` under `warnings` |
| `routes` | `--start type=value` (repeat), `--goal <type>` or `--goal inventory:<id>` (repeat), `--from`, `--to`, `--max-hops`, `--allow-unconfirmed` | the route plan |
| `render` | `--pivot`, `--value`, `--from`, `--to` | the rendering; exit 1 when refused |
| `goals` | `<question>` | the proposal; exit 1 when refused or not configured |
| `run` | as `render`, plus `--why`, `--budget` | the run result; exit 2 with `run is not enabled (set run.enabled)` when off |
| `follow` | as `routes`, plus `--why` | the follow result; same gate |
| `verify` | `--head <hash>` | the report's `line`; exit 1 when not ok |

All take `--config <path>`. `run` and `follow` open the same log as the service and so are refused with `the log is in use by another process (stop the service, or call its run endpoint)` while it runs.

- [ ] **Step 1: Write the tests**

```ts
// cli.test.ts — each spawns `bun run src/cli/pivot.ts …` with cleanEnv(home)
test("catalogue prints the sample's catalogue", () => { expect(out.adapters).toHaveLength(6); expect(code).toBe(0); });
test("routes takes many starts and goals", () => { /* --start address=192.0.2.10 --goal account --goal inventory:assets → two goals with routes */ });
test("render exits 1 with the reasons on a wrong value", () => { expect(code).toBe(1); expect(err).toContain("the value given is not one"); });
test("run is refused with exit 2 unless run.enabled", () => { expect(code).toBe(2); expect(err).toContain("run is not enabled"); });
test("with run enabled, run then verify: one line, exit 0", () => { expect(verifyOut).toMatch(/^3 entries, chain intact, head [0-9a-f]{12}$/); });
test("verify exits 1 on a log edited behind its back", () => { /* … */ });
test("an unknown command or option is exit 2 with usage", () => { /* … */ });
test("a command reads its configuration from the given HOME", () => { /* a config.yaml with an unknown key under home/.config/pivot → exit 2 naming the key */ });
// library.test.ts
test("the package's entry points resolve and the main one exports the planning surface", async () => { const m = await import("pivot"); for (const name of ["Registry", "planRoutes", "renderPivot", "followRoutes", "runLogged", "verifyLog", "proposeGoals", "startService", "assertReadOnly", "checkGuardedShape"]) expect(typeof (m as Record<string, unknown>)[name]).toBe("function"); });
test("pivot/web imports nothing from node: or bun:", () => { /* walk the import graph from src/web/index.ts */ });
test("nothing under src/catalogue, src/guard, src/plan or src/goals imports src/run or src/service", () => { /* source scan */ });
// docs.test.ts
test("every test file the security notes name exists", () => { /* `tests/…` paths in docs/security-notes.md */ });
test("every command the README shows is a command of the CLI", () => { /* … */ });
// acceptance.test.ts — over HTTP, run enabled, a scripted goal model
test("a question becomes goals, goals become routes, a route is followed, and the log verifies", async () => {
  // plan-goals("is 192.0.2.10 one of ours?") → goal inventory:assets, start 192.0.2.10
  // routes → one route, proof proven-negative; render its hop → ok; follow → outcome "answered", reached ws-10.example.net
  // the same for 203.0.113.250 → outcome "proven-negative"
  // GET /v1/log head equals verifyLog(...).head; ok true
});
```

- [ ] **Step 2:** `bun test tests/cli tests/repo tests/sample` — expected: the new tests FAIL.
- [ ] **Step 3: Implement `src/cli/pivot.ts`** (argument parsing by hand, as the workbench's CLIs do) and fill `src/index.ts`.
- [ ] **Step 4: Write `README.md`:** what pivot is (D§1 in ten lines); install and `bun test`; a five-minute tour on the sample using the CLI commands above; the configuration file with every key and its default; how to write an adapter (the YAML of D§5, a pivot, an inventory); how to use it as a library (twelve lines); that run is off by default and how to turn it on.
- [ ] **Step 5: Write `docs/security-notes.md`** in the form of the workbench's notes (each claim names the test that holds it), with these sections and claims:
  - **Bind and auth:** loopback by default; the three things a LAN bind needs; the `Host` list; tokens (named, from the environment, 32 characters, constant-time, plan or run); no TLS, so a tunnel or a TLS proxy on a LAN; no defence against another process on the same machine on loopback without a token.
  - **Planning never reaches a source:** `routes`, `render`, `recognise`, `plan-goals` and the catalogue (the tests of Tasks 5, 7 and 9 that count contacts).
  - **The run endpoint:** off by default and absent when off; pivots only, rendered on the server, no query text; `pivot_hash`; ceilings from the configuration that a request cannot raise; the concurrency cap; one place calls a connector's `run`.
  - **The log:** issued before contact; what each entry holds; that it holds the rendered query text, the bound value and where no location or credential; kept results and how to turn them off; what `verify` proves and what it cannot (a cut-off end) and the head as the answer to that; triggers are a guard, file permissions are the barrier.
  - **The guard:** the list of D§5; that it is a refusal filter and not a parser; that the service adds "pivots only" in front of it.
  - **The model:** loopback unless allowed; what it is sent (catalogue text from trusted roots, the question) and never sent (rows, locations, credentials); enum schema and the deterministic check; its text is shown as text.
  - **The page:** the policy; builders only; Trusted Types as the barrier and the lint as the warning; the token in memory only.
  - **What this does not do:** authenticate people, encrypt traffic, sandbox a trusted root's manifests, stop hostile text in data, or vouch for a source's answer.
- [ ] **Step 6:** `bun test && bun run typecheck` — expected: PASS, whole suite.
- [ ] **Step 7:** `git commit -m "feat: CLI, library entry point, README and security notes"`. Then `git tag v0.1.0` locally. Do not push; the owner pushes the branch and the tag.

---

### Task 13: Switch the workbench over (separate repository: `$WORKBENCH`)

This task changes the workbench, on a new branch there, after `v0.1.0` of pivot is pushed. Paths are the workbench's.

**Files:**
- Modify: `package.json`, `bun.lock`, `src/core/types.ts`, `src/core/wire.ts`, `src/core/state/shapes.ts`, `src/modules/{runner,pivots,routes,config}.ts`, `src/modules/connectors/rows.ts` callers, every caller of `Registry.load(..., { chain })`, `README.md`, `docs/security-notes.md`
- Replace with one-line re-exports: `src/modules/{manifests,registry,observables,playbooks,inventories,sqlguard,secrets,seeker,observe}.ts`, `src/modules/connectors/*.ts`, `src/web/{graphlayout,dom,svg}.ts`
- Create: `src/modules/registry-record.ts`, `tests/repo/pivot-seam.test.ts`
- Delete: the tests that moved whole (`tests/modules/{sqlguard,observables,playbooks,seeker,observe,connector-files,connector-http,connector-sqlite,connector-trino,own-server,secrets}.test.ts`, `tests/web/{graphlayout,svg}.test.ts`) and, from files that moved in part, only the tests pivot now holds

**Interfaces:**
- Consumes: `pivot` at `v0.1.0`.
- Produces: no change to any export name the rest of the workbench imports; `loadRegistry(roots: RootConfig[], opts?: { chain?: Ledger; actor?: Actor }): Registry` in `src/modules/registry-record.ts`.

- [ ] **Step 1: Add the dependency.** In `package.json`: `"dependencies": { "pivot": "github:homelab-next/pivot#v0.1.0" }`. `bun install`; commit `bun.lock`. The workbench's rule becomes: no third-party runtime dependency; pivot is its one first-party one.
- [ ] **Step 2: Write `tests/repo/pivot-seam.test.ts`**

```ts
test("the workbench never imports pivot's run code or service", () => { expect(where(/from "pivot\/(run|service)\//g)).toEqual([]); expect(where(/\b(runLogged|RunLog|startService)\b/g)).toEqual([]); });
test("a connector's run is still called only by the runner", () => { /* the existing custody test's assertion, kept */ });
test("each moved module is a re-export and nothing else", () => { for (const f of SHIMS) expect(readFileSync(f, "utf8").trim().split("\n").filter((l) => !l.startsWith("//"))).toEqual([expect.stringMatching(/^export \* from "pivot\/[\w\/-]+";$/)]); });
test("the workbench's canonical, hash and schema agree with pivot's on the vectors", () => { for (const v of VECTORS) { expect(canonical(v)).toBe(pivotCanonical(v)); expect(sha256Hex(canonical(v))).toBe(pivotSha(pivotCanonical(v))); } /* and validate() gives equal error lists for ten schema/value pairs */ });
test("the installed pivot is the tagged commit the lock file names", () => { /* node_modules/pivot/package.json version === "0.1.0"; bun.lock holds a commit hash for it */ });
```

- [ ] **Step 3:** `bun test tests/repo/pivot-seam.test.ts` — expected: FAIL (the shims do not exist yet).
- [ ] **Step 4: Replace the moved modules with re-exports.** Each becomes its header comment and one line, for example `src/modules/sqlguard.ts`: `export * from "pivot/guard/sqlguard";`. The map: `manifests`, `observables`, `playbooks`, `inventories` → `pivot/catalogue/<same>`; `registry` → `pivot/catalogue/registry`; `sqlguard` → `pivot/guard/sqlguard`; `secrets` → `pivot/secrets`; `seeker` → `pivot/plan/seeker`; `observe` → `pivot/plan/observe`; `connectors/<x>` → `pivot/connectors/<x>`; `web/graphlayout|dom|svg` → `pivot/web/<same>`.
- [ ] **Step 5: Vocabulary.** In `src/core/types.ts` replace the declarations pivot now owns (the list in pivot's Task 0) with `export { … } from "pivot/types"` and `export type { … } from "pivot/types"`; the same for `isCoverage` and `isObserved` in `shapes.ts` and `BELONGS_ID` in `wire.ts`. `src/core/{canonical,hash,schema}.ts` are **not** touched (design R3).
- [ ] **Step 6: The registry's ledger write.** Write `src/modules/registry-record.ts`: the deleted `record` method as a function over `registry.manifests()` and `registry.problems`, and `loadRegistry`, which calls `Registry.load(roots, { trustedOnlyKinds: WORKBENCH_TRUSTED_ONLY })` (the full list the workbench has today) and then records when a chain is given. `src/modules/registry.ts`'s shim re-exports `TRUSTED_ONLY_KINDS` with the rest (`tests/pipeline/checks.test.ts` imports it); `tests/catalogue/trusted-only.test.ts` in pivot is the seam that keeps a missed option failing closed. Change every `Registry.load(` call in `src/` and `tests/` to `loadRegistry(` (`grep -rn "Registry.load(" src tests`). The registry tests about `module.loaded` and `module.rejected` stay and call `loadRegistry`.
- [ ] **Step 7: The runner keeps custody and loses its copies.** In `src/modules/runner.ts`: import `checkBound`, `rowsHash` from `pivot/plan/render`, `checkWindow`, `overlaps` from `pivot/plan/window`, `emptyMeans`, `readingOf` from `pivot/plan/proof`; delete the local `checkBound`, `checkWindow`, `overlaps`, `bodyOf`, and the inline empty-meaning expression (it becomes `emptyMeans(pivot, inv, out.coverage, rows)`); keep exporting `rowsHash`. `RunnerDeps` becomes `export type RunnerDeps = PlanDeps`. `runQuery` and `issueAndRun` are otherwise untouched: they remain the only code that calls `connector.run`.
- [ ] **Step 8: Pivots and routes.** `src/modules/pivots.ts`: `bindPivot` and `PivotError` re-exported from `pivot/plan/pivots`; `yielded(pivot, result, observables)` stays as a two-line wrapper over pivot's (`result.status !== "done" ? [] : yielded(pivot, result.columns, result.data, observables)`); `runPivot` unchanged. `src/modules/routes.ts`: `runRoute` keeps its signature and result and becomes a wrapper over `followRoute` with `goal: { kind: "type", type: input.want }` and an executor that calls `runPivot` and returns the `RunQueryResult` (mapped to the `HopRun` statuses, `rows` from `data`); the wrapper builds `TrailItem`s and `cards` from the trail and restores the proposal id in the budget caveat. `MAX_PIVOT_RUNS` is re-exported.
- [ ] **Step 9: Small follow-ons.** `src/modules/config.ts` imports `RootConfig` from `pivot/catalogue/roots` and re-exports it. Callers of `rowsOfBlob` pass the `query.issued` payload as before (it satisfies `IssuedQuery`). Test fixtures that build a `SourceManifest`, `TableManifest` or `PivotManifest` by hand add `purpose`, `answers`, `about`, `meaning`, `fields` as the compiler asks. A test that expects the old reserved-playbook-id message expects the new one. Delete the moved tests listed above.
- [ ] **Step 10: Verify.** `bun run typecheck && bun test` — expected: PASS, whole suite. Then `bun run sample:data && bun run investigate` on the sample and `bun run verify` — expected: the run completes and custody verifies. Then open a case recorded before the switch and run `bun run verify` on it — expected: it verifies unchanged (no entry, hash or manifest hash moved: manifest hashes are of file bytes, and the vocabulary types are the same shapes).
- [ ] **Step 11: Notes.** `README.md`: one paragraph on pivot and the pinned tag. `docs/security-notes.md`: the claims about the guard, the connectors and the page builders now point at pivot's tests as well; add "The workbench does not use pivot's run endpoint or log; every query it sends is `runQuery`'s (`tests/repo/pivot-seam.test.ts`)".
- [ ] **Step 12: Commit.** `git commit -m "refactor: the catalogue, guard, connectors and route search come from pivot v0.1.0; runQuery keeps custody"`

---

## Self-review

- **Spec coverage.** D§4 seam: Tasks 1, 4, 5, 7, 8, 13. D§5 adapters and guard: Tasks 2, 6. D§6 routing and proof: Tasks 5, 7, 8. D§7 semantic goals: Task 9. D§8 run and log: Tasks 3, 8, 10. D§9 API, CLI, library: Tasks 10, 12. D§10 page and shared code: Task 11. Hygiene and licence: Task 0. Security notes: Task 12. Switch-over: Task 13. Rulings R10 and R12 are the owner's to confirm before Task 12's tag; neither changes a task's shape.
- **Types.** `Hop.inventory` is added in Task 5 and read in Tasks 7, 8, 11. `PlanDeps` (Task 4) is what Tasks 7, 8, 10 and 13 take. `Goal`/`goalKey` (Task 5) are what Tasks 8, 9, 10, 11 use. `Rendered.pivot_hash` (Task 7) is what `RunInput.pivot_hash` (Task 8) and the page (Task 11) carry. `HopRun` (Task 8) is what Task 10's executor and Task 13's wrapper return. `LayoutModel` (Task 11) is what Task 13's lens passes.
- **Review Focus.** Each of the five has its test named in the task that owns the code (Tasks 3, 5, 8, 9, 10, 11).
- **Known order hazard.** Task 6 adds fields to manifest types that Task 4's moved tests may build by hand; Task 6 Step 5 owns the fix. Task 11 Step 6 can use the CLI only once Task 12 has landed; the one-liner is given for when it has not.
