# Hardening the stack storylines

The org, insider and evidence layers are built to one standard: no query over the lake separates a storyline's rows or actors from the background's, except what the analyst is meant to find (its INTENDED_SIGNALS). The eleven older stack storylines (`synth/storylines-stack/*.yaml`) were written before that standard and carry tells. Hardening brings them to it behind an opt-in build parameter, so every default build keeps its bytes.

## The parameter

`hardened: true` (`--hardened` in `bun run synth`) is a build parameter of the stack layout. It is refused with a sentence on the generic layout (`hardened needs the stack layout ...`) and when it is not a boolean (`hardened must be true or false, not ...`); `false` is the same as absent. It composes with `org`, `insider` and `evidence`. It is recorded in the build's params, and in the lake's `_lake_meta`, only when set.

Status: phase 1. A hardened build is byte for byte the default build but for the recorded param (pinned in `tests/synth/hardened-pins.test.ts`). The data changes in later phases, each with its own pins; default builds never change. Default pins: `tests/synth/generic-golden.test.ts`, `org-pins.test.ts`, `org/stack-pins.test.ts`, `insider/pins.test.ts`, `evidence/pins.test.ts`, and `hardened-pins.test.ts` (org+evidence, org+insider+evidence).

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

It builds with `hardened: true`, prints the red list, and fails one test per storyline listing its tells. Phase 2 turns it green and drops the gate.

## Status per storyline (phase 1, the red list: tells by class on the hardened build)

| storyline | tells |
|---|---|
| backup-job | cadence 7, count 9, fanout 16, id 1, lag 3, queue 1, size 2, time 3, value 21 |
| crypto-miner | cadence 6, count 6, fanout 11, join 1, lag 2, queue 4, rule 4, size 1, time 2, value 51 |
| firewall-beacon | cadence 1, count 2, fanout 1, queue 2, rule 1, time 1, value 19 |
| insider-exfil | cadence 13, count 5, fanout 7, lag 8, queue 3, size 3, time 1, value 13 |
| it-admin | count 5, fanout 11, queue 1, rule 4, time 8, value 52 |
| password-spray | count 15, fanout 31, id 2, join 2, lag 8, queue 4, rule 2, time 2, value 47 |
| phish-chain | cadence 5, count 4, fanout 7, join 1, lag 2, queue 2, rule 4, size 1, time 6, value 62 |
| smart-tv | cadence 12, count 2, fanout 7, lag 2, size 1, value 15 |
| ssh-key | count 11, fanout 15, lag 1, queue 4, rule 1, size 5, value 23 |
| travel-ssh | count 11, fanout 30, queue 1, time 8, value 14 |
| waf-burst | count 5, fanout 26, id 2, lag 2, time 1, value 21 |

Counts are the numbers on the 14-day sweep company; the detail of each tell (the key and the background count) is in the gated suite's failure messages.
