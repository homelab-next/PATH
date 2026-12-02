# Hardening the stack storylines

The org, insider and evidence layers are built to one standard: no query over the lake separates a storyline's rows or actors from the background's, except what the analyst is meant to find (its INTENDED_SIGNALS). The eleven older stack storylines (`synth/storylines-stack/*.yaml`) were written before that standard and carry tells. Hardening brings them to it behind an opt-in build parameter, so every default build keeps its bytes.

## The parameter

`hardened: true` (`--hardened` in `bun run synth`) is a build parameter of the stack layout. It is refused with a sentence on the generic layout (`hardened needs the stack layout ...`) and when it is not a boolean (`hardened must be true or false, not ...`); `false` is the same as absent. It composes with `org`, `insider` and `evidence`. It is recorded in the build's params, and in the lake's `_lake_meta`, only when set.

Status: phase 2a (the value class). A phase 1 hardened build was byte for byte the default build but for the recorded param; from phase 2a on it differs (decoys and drawn values, below), pinned in `tests/synth/hardened-pins.test.ts`. Later phases change it again, each with its own pins; default builds never change. Default pins: `tests/synth/generic-golden.test.ts`, `org-pins.test.ts`, `org/stack-pins.test.ts`, `insider/pins.test.ts`, `evidence/pins.test.ts`, and `hardened-pins.test.ts` (org+evidence, org+insider+evidence).

## The standard

For each storyline, no query over the BUILT lake separates its rows or actors from the background's except the documented INTENDED_SIGNALS. The sweep (`tests/helpers/stack-tells.ts`, run by `tests/synth/stack/hardening-sweep.test.ts` over a 14-day, 100-user stack company that places all eleven) labels each lake row by replaying the placement, then looks for:

| class | what it compares, storyline vs background (floor: at least 3 rows or 1% of the background's) |
|---|---|
| value | every literal or enumerated value in every column, including the leaves of the JSON cells (tools, paths, domains, accounts, hosts, hashes, user agents, URIs, ports), the words of identifier-like text, and whether a column is set |
| rule | rule ids, rule and finding descriptions, signatures |
| time | part of day (3 h), weekend, whole minute or second, quarter-minute, quarter-second, milliseconds, ingest lag |
| lag | the gap between one actor's consecutive rows (log2) |
| cadence | a run of three or more equal gaps (existence), an exact numeric value written three or more times |
| count, fanout | rows per actor; distinct partners per actor (a hash on N hosts, a source to N destinations) |
| size | log2 of a high-cardinality number (bytes, packets, duration) |
| id | numbered ids that sit in one block, or out of the background's time order |
| queue | an alert group's size, span, rules, entity, disposition, hour |
| join | the cross-table relations the storylines create: dns to connection and back, process to connection and back, process or alert covered by a change, change to process, failed to successful login and back, honeypot to WAF event to requests to web response, finding to file to process, login to process |

An INTENDED_SIGNAL (`tests/helpers/stack-intended.ts`, one line of reason each) is a relation or the existence of a feature, never a literal: a beacon's periodicity, a benign twin's covering change, an encoded command with no change. It excuses the feature's existence only; the interval, size, hour and every value stay judged. The answers (truth, verdicts, categories, expected parts), the queue items per storyline and the benign twin pairs stay the same in hardened builds; item sizes may vary within a natural range.

## Running the sweep

`bun test tests/synth/stack/hardening-sweep.test.ts` stays green: it proves the detector is live (the default build shows at least one tell for each storyline, in at least eight classes; the background alone shows none; planted tells are caught) and checks the registry. The assertion against the hardened build is gated:

    HARDENED_SWEEP=1 bun test tests/synth/stack/hardening-sweep.test.ts

It builds with `hardened: true`, prints the red list, and fails one test per storyline listing its tells. Phase 2c turns it green and drops the gate; the value and rule classes are asserted without the gate from phase 2a.

## Status per storyline (phase 2a, the red list: tells by class on the hardened build; phase 1 had 739, value 353 with rule)

| storyline | tells |
|---|---|
| backup-job | count 9, fanout 16, id 1, queue 1 |
| crypto-miner | count 10, fanout 11, join 1, lag 2, queue 3, time 4 |
| firewall-beacon | count 2, fanout 1, queue 2, time 1 |
| insider-exfil | cadence 4, count 7, fanout 7, id 1, lag 6, queue 3 |
| it-admin | count 7, fanout 11, queue 1, time 1 |
| password-spray | count 14, fanout 31, id 2, join 2, lag 6, queue 4, time 1 |
| phish-chain | count 5, fanout 7, join 1, lag 2, queue 2, time 5 |
| smart-tv | count 2, fanout 7 |
| ssh-key | count 10, fanout 15, queue 4 |
| travel-ssh | count 9, fanout 30, queue 1, time 2 |
| waf-burst | count 5, fanout 26, id 2, time 1 |

307 tells: fanout 162, count 80, queue 21, lag 16, time 15, id 6, cadence 4, join 4; value and rule 0 (phase 2b: count, fanout, cadence, lag, time, size; phase 2c: queue, rule, id, join). The decoys sit on the storylines' own cast, which is why count and fanout stay (a cast host or user has background rows of the storyline's kind only where a decoy put them, and the storyline's actor is the one with the most): 2b spreads decoys over other hosts and users of the same pool.

Counts are the numbers on the 14-day sweep company; the detail of each tell (the key and the background count) is in the gated suite's failure messages.

## Phase 2a: the value class (decoys and drawn values)

Code: `src/synth/stack/hardened.ts` (called from `placeStorylines` only when `hardened` is set; every draw comes from a `stack:hardened:*` stream, so a default build, which never reads one, keeps its bytes).

**Decoys.** Every value a storyline writes must also be written by the background of its column, at the floor (three rows). A hardened build adds BENIGN background analogues of each storyline, rendered by the storyline's own event machinery (the same event kinds, field shapes and cast, so the rows have the same shape in every table they reach, the derived OCSF tables included), on days clear of the storyline's own (its days and one either side), with the storyline's own random draws (so a random leaf, a port or a group identifier, is a value the background also writes) and fresh values for the ids of an event (guid, uid, hex, num, size) and for process guids:

| family | storylines | decoy | queue |
|---|---|---|---|
| benign twin: a routine that recurs | it-admin, backup-job, smart-tv (five runs, the guest DNS rule drops some), travel-ssh | the whole run, change request and all, three times on other days | benign-tp items of the line `hardened.<id>` (an approved change covers them) |
| hostile storyline: its pieces recur singly | crypto-miner, firewall-beacon, insider-exfil, password-spray, phish-chain, ssh-key | each event three times on its own, at other times (a research host that looks up a mining pool and is blocked, an authorised exercise tool, a package that writes under `/tmp`): never the chain, which stays the storyline's own relation (INTENDED_SIGNALS) | fp items of the line `hardened.<id>` |
| scanner | waf-burst | the whole burst by another scanner of the company's outside addresses of the same kind, three times, its attack events numbered above the background's and the storyline's | none (the WAF raises no alert) |

**Values.** The fixed literals of a storyline (a tool's name and path, a command's flags, a port, a CVE, a group, a user agent, a vendor domain) are drawn per build from a pool, from the storyline's own stream `stack:hardened:value:<id>` (`<id>.<k>` for a variant), and applied alike to its events, task and truth: the answer is the same answer in other words. The truth file of a hardened build is the default build's but for those values (tested: undo the drawn values and the two are equal).

**Detector.** The sweep (`tests/helpers/stack-tells.ts`) now reads a Suricata-style timestamp (`...+0000`) as a time, and a number whose background values are nearly all distinct (at least eight rows) as a measure (the size class), however few rows the background has; both were reading unique values of a sparse column as enumerated values.

Phase 2a covers all eleven storylines (the value and rule classes are zero on the sweep company). The value and rule classes are asserted in `hardening-sweep.test.ts` for every storyline in `HARDENED_STORYLINES`; the other classes (cadence, count, fanout, lag, time, queue, id, join, size) are phases 2b and 2c.
