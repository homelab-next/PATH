# Hardening the stack storylines

The org, insider and evidence layers are built to one standard: no query over the lake separates a storyline's rows or actors from the background's, except what the analyst is meant to find (its INTENDED_SIGNALS). The eleven older stack storylines (`synth/storylines-stack/*.yaml`) were written before that standard and carry tells. Hardening brings them to it behind an opt-in build parameter, so every default build keeps its bytes.

## The parameter

`hardened: true` (`--hardened` in `bun run synth`) is a build parameter of the stack layout. It is refused with a sentence on the generic layout (`hardened needs the stack layout ...`) and when it is not a boolean (`hardened must be true or false, not ...`); `false` is the same as absent. It composes with `org`, `insider` and `evidence`. It is recorded in the build's params, and in the lake's `_lake_meta`, only when set.

Status: phase 2c (the queue, id and join classes and the multi-seed tolerance; the cadence, count, fan-out, size, time and lag classes from 2b; the value and rule classes from 2a). A phase 1 hardened build was byte for byte the default build but for the recorded param; from phase 2a on it differs (decoys and drawn values, below), pinned in `tests/synth/hardened-pins.test.ts`. Later phases change it again, each with its own pins; default builds never change. Default pins: `tests/synth/generic-golden.test.ts`, `org-pins.test.ts`, `org/stack-pins.test.ts`, `insider/pins.test.ts`, `evidence/pins.test.ts`, and `hardened-pins.test.ts` (org+evidence, org+insider+evidence).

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

`bun test tests/synth/stack/hardening-sweep.test.ts` (seed 15) and `bun test tests/synth/stack/hardening-seeds.test.ts` (seeds 7, 21, 42 of the same company; about 26 s) are green and ungated: they prove the detector is live (the default build shows at least one tell for each storyline, in at least eight classes; the background alone shows none; planted tells are caught) and assert the hardened build in every class. The gated run covers more:

    HARDENED_SWEEP=1 bun test tests/synth/stack/hardening-sweep.test.ts      # seed 15, one test per storyline, the red list printed
    HARDENED_SWEEP=1 bun test tests/synth/stack/hardening-seeds.test.ts      # seeds 3, 7, 11, 15, 21, 42, then seeds 15 and 42 of the 30-day, 200-user company (about 75 s a build, several minutes a sweep)

## The tolerance over seeds (phase 2c)

One seed passes by luck if a tell is a draw. A tell is a *structure* (a literal, a rule text, an id out of its sequence, a relation only the storyline has: value, rule, id, join) or a *statistic of a sample* (count, fanout, time, lag, cadence, size, queue shape: a bucket the background happens to leave with two rows where the floor wants three). `persistent` (`tests/helpers/stack-tells.ts`) counts a structural tell on any seed, and a statistical tell only when the same tell (storyline, class, key) is on at least two of the seeds. A generator that writes a shape the background does not shows it on most seeds; a draw that lands in a thin bucket on one seed does not land in the same one on the next (a tell that is chance with probability p on each seed repeats with p squared). Tested with planted lists in `hardening-seeds.test.ts`.

The detector's loosenings, each with a planted tell in `hardening-seeds.test.ts` or `hardening-sweep.test.ts` that is still caught:

| rule | why | planted tell still caught |
|---|---|---|
| a queue item's disposition, storyline and lines are not compared | they are the truth (the answer, the generator's provenance), never public; the answers stay the same (R4) and a storyline's item has no `lines` by construction. What an analyst can compute stays: alerts, span, rules, entity, hour, a covering change, items per entity | a span no background item is near |
| a measure in log2 buckets (lag, size, queue span, ingest lag) is judged with the buckets either side | a gap of 60 s against background gaps of 70 s is a bucket's edge | a span four buckets from the background's |
| an actor the storyline lifts over the largest background-only actor by at most a quarter (`TOP_SLACK` 1.25) is the background's own | the 100+ bucket's edge: a sensor with 100 findings and 101 with the storyline's | 98 rows made 158 |
| a wazuh alert's id is ordered by the whole id (`secs.index`), not the index alone; contiguity is not judged for it | the index starts over every day, so ids of different days collided; an id that is its row's time sits beside its neighbours in time by construction | an id out of time order |
| the background's own ids are judged like the storyline's, by the background rows around them (never itself) | SafeLine numbers a day's events by the order they were drawn, not by time: the background is out of time order within a day as much as a storyline | a block of storyline ids next to each other |

## Status (phase 2c: the red list on the hardened build; phase 1 had 739 tells, 2a 308, 2b 20)

Seed 15 (the sweep company) shows no tell. Other seeds leave a few statistical tells at a floor, none on two seeds (the tolerance below): seed 3 two, 7 three, 11 one, 21 one, 42 one (8 tells over the six seeds, mostly crypto-miner's time buckets of its Suricata alert; 0 counted). All eleven storylines are hardened and asserted in every class: `hardening-sweep.test.ts` (seed 15), `hardening-seeds.test.ts` (seeds 7, 21, 42 ungated; 3, 7, 11, 15, 21, 42 and the large company gated).

## Phase 2c: queue, id, multi-seed

**Queue.** The sweep's red list per seed before the fixes: seed 3 35 tells, 7 31, 11 38, 15 20, 21 33, 42 28 (queue and id on every seed; waf-burst id, sec0 and value on most; the 100+ detection-finding count on 4; others at a floor). A storyline's queue items had spans no decoy had: the decoys cut the chain into pairs of neighbours, so a decoy never held the two alerts a few seconds or minutes apart that a storyline's item holds (the file run and the Suricata alert seven seconds later; the sign-in and the upload five minutes later). Now the decoys' singles within six minutes of the one before stay together (up to four to a cluster), and a series that starts within six minutes of such a cluster stays with it half the time (a command, then the traffic it starts: the background has hosts that make a connection right after an alert); a hostile storyline has four covers (three before) at the hours the storyline is within one (three before), so a time bucket the storyline writes has background rows. Queue items 391 on the sweep company (seed 15; it was 427).

**Ids.** A decoy's SafeLine attack events are the next numbers of the day's series (they were 20 and more above it, a hole a reader could see); the first cover of the scanner is the storyline's own scanner back on another night, so its address is the background's too; the burst starts a few seconds into the night's first minute (the scheduled shift cannot move a SafeLine event off the whole second when a request follows within seconds). The wazuh alert ids were numbered over background, storyline and decoys together by time already: the tell was the detector's (above).

**Red lists after.** Per seed: 3: 2 tells, 7: 3, 11: 1, 15: 0, 21: 1, 42: 1, none on two seeds. On the 30-day, 200-user company (seeds 15 and 42; the gigabyte lake does not fit the whole sweep in memory, so its queue and id classes are judged, the other classes on the sweep company): no queue or id tell; queue 654 and 638 items (cap 1,000; 691 before this phase); the default lake is 1,030,582,272 bytes, the hardened lake 1,045,741,568 (1.5 per cent more), the build 75 s (the default 72 s). The gated multi-seed run takes about 210 s; the ungated seeds test about 26 s.

## Phase 2b: cadence, count, fan-out, size, time, lag

Code: `src/synth/stack/hardened.ts` (decoys, `hardenedShape`), the sweep and its detector in `tests/helpers/stack-tells.ts`.

**Decoys over other hosts and users.** Phase 2a put the decoys on each storyline's own cast, so the storyline's host or user had the most rows of its kind. Now a decoy population has two parts: the *covers* (a benign twin's run twice, a hostile storyline's every event three times with a series cut to three; five for a smart TV, three for it-admin and backup-job) take the storyline's own cast, literals and draws, so every value it writes, its host's and user's names among them, is the background's too at the floor, and the storyline's actors gain only a few rows; the *alternatives* (three groups of four occurrences, one group of four for waf-burst) sit on other hosts and users drawn from the same pools as the storyline's cast (a site the storyline does not use, so the sensors and gateways of the other sites see them as they see the storyline), with other tools, outside addresses and hashes from the same pools (the four of a group share theirs, so a literal is seen on four hosts, as the storyline's is on one), other sizes and counts, and names for the hosts its params name (another Linux server for the ssh failures, another Windows server for the file share). A hostile storyline's alternative is never its chain: each event, a series as one, sits on a day of its own at an hour of its own, a neighbour pair stays together now and then (a file written and run, a lookup and its alert), and the times keep the stack's shift. No decoy is on a host or user any storyline's cast holds, a user's workstation included. A hardened build's decoys are made once every storyline's cast is drawn.

**Drawn numbers.** A repeating event (a series of three or more under a day) takes a count, an interval and a jitter from natural ranges per build (count 0.6 to 1.5 times the manifest's, interval 0.5 to 2 times in whole minutes, jitter 4 to 20 per cent of it, never over four minutes; a series over a cast list keeps its count and takes 0.6 to 1.4 times the interval); every event of a series alike, so the sensors that see one beacon agree. A transfer (sensor flows with sizes) is exploded into one event per repeat with its own total, packets, duration and time (a series' flows never share a size to the byte), around a per-build base 0.5 to 2 times the manifest's. A storyline starts a minute 1 to 14 off the whole hour (the background's change windows and scans do not begin on one), and one that holds a vulnerability scan's finding keeps it to a weekday. The truth follows: the sentences that name a drawn count, interval or size are rewritten (`TEXTS`), the window's end moves with the series, the answers (verdict, categories, entities, parts) are the default's; the drawn texts are tested undone (`hardenedTexts`). Waf-burst's three bursts run one after another, whatever they draw.

**The detector** (`tests/helpers/stack-tells.ts`). Three judgements for the count and fan-out classes, each justified, none a threshold nudge:
- A column with no more actors than a floor-sized peer set (three or fewer: one resolver, the WAF, the honeypot, one sensor) is a service endpoint, not a population: its count and fan-out are not judged. A fan-out is judged among the actors that write the partner column at all (a column only one host's rows have is that host's).
- An actor the storyline does not move out of its bucket (the sudo target root, a gateway: the background writes it by the hundred) is the background's own and is no tell.
- A storyline's actor that no peer shares a bucket with is still one of the population when it is not the largest of at least three peers (`PEER_UPPER`: the maximum: the brief's "not the maximum"; the generator aims lower, at the median to the 95th percentile). The test is one-sided: fewer rows or partners than its peers is not conspicuous. This loosens the detector, because a bucket needs a peer and the background's servers are a handful; the phase 2a bucket rule still applies to fewer than three peers. Unit tests plant an actor above every peer (a tell) and one below the largest (not).

**Sizes.** On the 30-day, 200-user stack company the default lake is 1,030,582,272 bytes, the hardened lake 1,045,577,728 (1.5 per cent more; 9,147 rows of 496,288); the queue goes from 257 to 691 items (cap 1,000), the build from 72 to 75 s. Decoys by storyline on the 14-day sweep company (archive rows, the storyline's own in brackets): backup-job 225 (15), crypto-miner 649 (39), firewall-beacon 1242 (134), insider-exfil 834 (62), it-admin 510 (34), password-spray 119 (8), phish-chain 1080 (116), smart-tv 1050 (54), ssh-key 90 (6), travel-ssh 84 (6), waf-burst 18 (3; 878 rows in all with the requests).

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

Phase 2a covers all eleven storylines (the value and rule classes are zero on the sweep company). The value and rule classes are asserted in `hardening-sweep.test.ts` for every storyline in `HARDENED_STORYLINES`; the cadence, count, fanout, lag, time and size classes are asserted from phase 2b; the queue, id and join classes are phase 2c.

## Blind red-team check (2026-12-03)

Two blind Codex analysts were given only the lake file of the same company (seed 15, 14 days, 100 users, 60 hosts, stack layout), one on the default build and one on the hardened build, and asked to find the hidden scenarios using queries alone. Their findings were scored against the answer key by distinctive entities.

Default: all 7 attack storylines and 3 of 4 benign storylines found, every attack at 88–99 confidence.

Hardened: 5 of 7 attack storylines found. 3 were called attacks (crypto-miner, phish-chain, waf-burst, behaviours that are inherently suspicious). 2 were found but judged benign (insider-exfil, ssh-key). 2 were not found (firewall-beacon, password-spray). The analyst also flagged decoys as attacks (three C2-looking hosts).

Reading: hardening removes detection by literal values, tool names, ids and cadences; attacks with a distinctive behaviour chain remain detectable, as they should.

Limits: one seed, one run each, verdict parsing approximate. The multi-seed sweep (seeds 3, 7, 11, 15, 21, 42) is the repeatable check.
