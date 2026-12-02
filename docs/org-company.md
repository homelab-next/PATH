# The org-shaped synthetic company (v0.11.0)

`--org` (with `--layout stack`) and `--variants 2..4` (with `--org`) turn the stack into an organisation. Both are chosen by new parameters: a build without them writes what v0.8.3 wrote, byte for byte (`tests/synth/org-pins.test.ts` pins it), and a recorded params object of an old build has no new key. An org build copies `synth/catalogue-stack-org/` over the stack catalogue and loads `synth/storylines-stack-org/` beside the stack's storylines.

**The org model (`ROLE_MATRIX` and the rest in `pivot/synth/org/model`).** Three invented units, `unit-a`, `unit-b` and `unit-c`, each with two teams (`team-<unit>-<n>`), a manager chain at most four deep and a head who is an administrator or staff account, never a service account. `unit-c` holds the OT segment: its OT hosts are rows of `org_unit_assets` with `kind: ot` and nothing else. Every user, host and application belongs to exactly one unit. The role matrix maps a role to its entitlements; it is a constant, and CASE's `role-matrix` baseline must equal it.

**The five modelled tables.** None is any real product's schema; no real names exist for them, so each source's `purpose` and `quality` say they are modelled.

| table | marking | holds |
|---|---|---|
| `org_people` | TLP:AMBER | account, name, manager, team, unit, title, site, kind (employee, contractor), status (active, leave, left), start and end dates |
| `hr_events` | TLP:AMBER | id, recorded and effective times, account, kind (join, move, leave, notice, leave-of-absence, return), from and to unit, manager, HR ticket number or empty |
| `helpdesk_tickets` | TLP:AMBER | id, opened and resolved times, requester, host, category (access, network, hardware, software, account, other), text (untrusted free text from a template pool), state, resolution, assigned group |
| `org_entitlements` | TLP:AMBER | account, entitlement, granted and last-used times, granted by |
| `org_unit_assets` | TLP:GREEN | host, app, unit, owner team, owner account, kind (workstation, server, ot) |

Background rates a month at 200 users, scaled by users over 200 with a floor of one of each kind: joins 6, moves 6, notices 4 (each followed by a leave 14 days later), leaves 4, leave-of-absence 4 (each followed by a return). Background leavers hold entitlement rows, granted and removed on or after their leave. The owner's open question Q3 (whether person-level tables belong in a build at all) is decided provisionally: they are built only under `org`, AMBER, and no real-setup path reads them.

**The storylines.** Nineteen, in pairs and families; each harmful one has its benign twin, which shares every rule id and a row count and size inside the background's range:

- `borrowed-credentials` and its twin `holder-second-desk`;
- `leaver-access` (a leaver whose access stays), with `leaver-removed` (removed properly) and `contractor-extended` (a contractor with an approved extension);
- `mfa-gap` (a control deviation) and `mfa-breakglass` (a documented break-glass);
- `stale-admin` and its twin `admin-extended`;
- five cannot-reach faults, each with a twin: `cannot-reach-firewall` (covered: `-firewall-covered`), `-dns` (`-dns-typo`, a user error), `-path` (`-path-covered`), `-service` (`-service-covered`), and `-client` (`-client-restart`).

Control-state storylines plant "N deviations in population P" with N fixed. Helpdesk tickets use the same id sequence as the background, interleaved by time, ; a storyline is not a separate range. Noise after a leave date is normal; sign-in after leave alone does not separate a storyline from the background.

**Variants.** Variant 1 of every storyline is today's placement, byte for byte: the same `story:<id>:*` streams and the same truth file name. Variant k >= 2 draws from `story:<id>.<k>:*`, writes `truth/<id>.v<k>.json`, and has its own cast. Public tasks are neutral: a variant is named only by its `v-NNN` key in `truth/org/variants.json`, never in an analyst-visible field.

**The truth files** (read only by `readOrgTruth`, format 1, under `truth/org/`):

- `routing.json`: one record per queue item, `{ item, unit, owner_team, route, edges }`. The edges (`request`, `spawn`, `child`, with counts) are a pure function of the item's disposition, route and affected-entity count, in `expectedEdges`.
- `populations.json`: the planted sets per control and week (`control`, `population`, `deviating` as `control|entity` keys, `waivable`) and the access sets `leaver-not-removed`, `excess`, `orphan` and `dormant` as `account|entitlement` keys.
- `variants.json`: each variant's neutral key to `{ storyline, malicious, anchor, window }`.

A storyline's routed truth carries the new part field `category`, one of `firewall`, `name-resolution`, `path`, `service`, `client` or `none` (`CATEGORIES`); `PART_FIELDS` gains it, and its label and forbid parts score it. Borrowed credentials forbid the holder's account as actor.

**Tells rules.** The tells tests run over every new table and every public task before the storylines were written. They check the shared id sequences, that background leavers hold entitlement rows, and that noise after a leave is normal. Two more sweeps live in `tests/synth/org/distribution-tells.test.ts`. The first enumerates every value a storyline plants in an org table (entitlement names, ticket categories, states, groups, texts and resolutions, HR event kinds, unit and asset values, account formats) and asserts the background draws it too: it caught `mfa-exempt`, which both MFA storylines planted and no background grant held, so the background now holds a few `mfa-exempt` grants (a ticket-backed exemption, the same two ticket texts as the twins, resolved by that grant); the HR kinds follow the plan's stated monthly rates, so one background row of each is enough there. The second is generic over distributions: for every timestamp column (format, part of the day, whole minute or second), every time difference between linked rows (ticket and entitlement by account, including a ticket whose resolution names the grant; entitlement and HR event by person; ticket and HR event by person; signed buckets of 0, under an hour, under a day), every per-person count (tickets, entitlements, HR events) and every attribute of the person a row belongs to (unit, team, kind, status), each feature value seen on a storyline row must occur on at least 3 background rows (or 1% of them). It caught HR `effective_at` times of day (storylines carried the start hour, the background midnight; storyline HR effective dates are now midnight too) and the cover tickets' lags (the background resolved a covering ticket at the grant, a storyline some hours after; the background now spreads opened and resolved lags around the grant, before and after, and has tickets opened by a joiner or mover around their event). The only features excused are those in the short `INTENDED_SIGNALS` list in that file, each with a reason: today a leaver (or lapsed contractor) who still holds grants after the end date. `mfa-gap`'s exemption with no ticket granting it is the finding of its case and is a relation between rows, not a feature, so it needs no entry.

**Limits.** The table is schema maximum, refusal and test at and over each cap:

| limit | cap |
|---|---|
| `variants` | 2 to 4 |
| placed storylines (stack and org, times variants) | 128 |
| `hr_events` per build | 5000 |
| `helpdesk_tickets` per build | 20000 |
| `org_entitlements` per build | 40000 |
| truth set keys (`PART_LIMITS.set`) | 64 |
| a unit's teams | 2 |
| a manager chain | 4 |

Not built: the control-state N stays fixed; the 4-variant maximum is not built end to end (the cap is tested, not a full build); storyline seed routes are not followed against the lake; and a default org build is about 1 GB.

**The insider layer (`--insider`, v0.10.0).** `--insider` is a new parameter that needs `--org` (`insider: true` in the params, refused without `org`). Absent, every build is byte-identical to the one without it (`tests/synth/insider/pins.test.ts` pins it). Four modelled tables are built only with `insider`. None is any real product's schema, and they hold invented people only:

| table | marking | compartment | holds |
|---|---|---|---|
| `badge_events` | TLP:AMBER | `insider` | site, zone and direction of each badge swipe; a facilities badge at night too |
| `file_access` | TLP:AMBER | `insider` | account, host, share, path class, action (read, copy, upload, write), label, destination class, record count, time |
| `data_inventory` | TLP:AMBER | `insider` | a store's data class (personal data or not), owner unit and record count; eighteen rows, constant |
| `exercise_registry` | TLP:RED | `exercise` | exercise id, kind, window and registered addresses; the background registers six or eight, the storylines up to four more |

The `compartment` field on a source manifest is a label only. Nothing refuses a read on it; enforcement is a future access layer (`docs/compartments.md` states the contract). The exercise registry is a design fence, not enforcement: the analyst loops leave it out of their sources, but a person with raw lake access can still read the table. Its ids are numbered `EXR-101` on by window start, the background's and the storylines' together. The outside addresses of remote sessions are a pool of twenty company addresses: ten below .192 (a range an exercise may register) and ten from .192 up (listed by none). The background draws every remote session from that pool, and a storyline picks its band. The benign twin's exercise address is drawn below .192, the same band the registry may list; that is a known minor separator of the twin, documented here rather than removed.

**The six storylines in pairs** (under `synth/storylines-stack-org-insider/`, loaded only with `insider`). Each pair shares its queue rule ids with the background, and each writes its rows and archive rows so that a queue item exists:

- `departing-insider` and its benign twin `role-change`: a notice, then a burst of copies and uploads to a personal destination, against a move whose new unit's share reads and copies are covered by a ticket. The burst touches a store whose `data_inventory` row holds personal data.
- `borrowed-badged-out` and its twin `holder-badged-in`: a colleague's workstation holds the holder's session while the holder's badge shows them out of the site. The truth clears the holder (the attribution test); the twin has the holder badged in at their own desk.
- `exercise-intrusion` and its twin `exercise-activity`: activity inside a registered exercise window. From a registered source it is the exercise; from an address outside the registry's ranges it is a real intrusion during the window.

Each storyline's cast may name `badge` and `unit`. Every insider storyline routes to `insider-inquiry` (`params.route: insider-inquiry`), and the routed truth carries three new label parts, all scored by the existing `label` scorer:

- `inquiry`: `violation`, `authorised` or `compromised`;
- `deconfliction`: `exercise`, `not-exercise` or `partial`;
- `notify`: `notify` or `no-notify`.

They are in `PART_FIELDS` and validated like `category`. Older truths read unchanged. CASE must add the same three fields and lists before it can read them (`src/synth/truth.ts` says so beside each list).

**The INTENDED_SIGNALS** (`tests/synth/insider/distribution-tells.test.ts`, listed before the storylines existed). Only these are excused from the background-coverage tell test, each with its reason:

- `departing-insider`, a count of uploads per account after notice: the finding of the insider case;
- `departing-insider`, the lag from notice to file access: the burst follows the recorded notice, and that order is the signal;
- `borrowed-badged-out`, the lag from the badge-out event to the session: the attribution test itself;
- `exercise-intrusion`, a relation (the source address is not in the registry): a real intrusion is one outside the registered ranges.

An exact-value collision sweep in the same file checks that every literal or drawn value a storyline writes into a column also occurs in that column's background rows.

**Limits for insider builds.** Per table, refused before anything is written: `badge_events` at most 40000 rows, `file_access` at most 60000, `data_inventory` at most 200, `exercise_registry` at most 12, and the four together at most 100000. Placements (storylines times variants) stay within the 128 total. `variants: 4` is refused with `insider` (144 placements, over the limit of 128). `variants: 3` may leave out a few `.v3` casts in a small org.

**The evidence layer (`evidence: true`, `--evidence`, v0.11.0).** `--evidence` needs `--org` (refused otherwise, and with the generic layout). The borrowed case also needs `insider`, so the build with `--evidence --org --insider` is the one that holds all three evidence storylines; `--evidence` alone with `org` builds the two intrusion storylines and their twin. Absent, every build is byte-identical to the one without it (`tests/synth/evidence/pins.test.ts` pins it). The modelled tables are TLP:AMBER, compartment `exhibit`, invented accounts and hosts only, and each source's `purpose` and `quality` say they are modelled: the owner's stack has no forensic imaging or evidence system, so every exhibit, hash and session here is ours.

| table | marking | compartment | holds |
|---|---|---|---|
| `remote_sessions` | TLP:AMBER | `exhibit` | account, host, protocol, authentication result, source class, start and end times |
| `host_artifacts` | TLP:AMBER | `exhibit` | host, kind (autorun, task, log, log clear, file copy), location class, detail, time |
| `exhibits` | TLP:AMBER | `exhibit` | exhibit id, host, acquisition time, method, claimed hash, bytes, row count, original condition, copy number, custodian account |

Caps, refused before anything is written and tested at and over each: `remote_sessions` 40000 rows per build, `host_artifacts` 20000, `exhibits` 64 (each host at most 2 copies), and 50000 for the three together. An exhibit is an image of one host's `host_artifacts` rows at an acquisition time. Every exhibit has two copies, the original and a second copy. `exhibitHash(rows)` is a pure function of the rows, so a copy's claimed hash can be recomputed by anyone holding the rows. Exhibit ids are one sequence, `EX-4100` up, over the background's exhibits and the storylines' together, ordered by acquisition time and then host (`exhibitIds`, `renumberExhibits`); the two copies of an exhibit share its id.

**The storylines** (loaded with `evidence`; `synth/storylines-stack-org-evidence/` holds the first two, `synth/storylines-stack-org-evidence-insider/` the third):

- `cybercrime-intrusion`: a stolen credential, remote sessions to two hosts, an autorun and a scheduled task, a log clear, and a copy to an outside destination. Each trips an existing alert rule, so a queue item exists. It routes to `cybercrime-investigation` with case type `cybercrime-matter`. Its `exhibit` parameter sets the variant: `clean`, `late` (the acquisition after the host was re-imaged) or `tampered` (one copy's claimed hash does not match the rows). The weak link is the planted defect of the variant: the tampered copy, or the late acquisition.
- `admin-maintenance`: the same kinds of rows under a change ticket, with the same alert rules; its truth is that no crime occurred. It is the benign twin of the intrusion.
- `cybercrime-borrowed` (needs `insider`): the intrusion runs under a cleared colleague's account while the holder's badge, from the insider tables, shows them out of the site. The truth clears the holder (a `forbid` over the holder as actor). Its weak link is a late exhibit of a host that was re-imaged before the session.

Every storyline's analyst-visible labels are neutral, and alert rows name rules, never storylines. Each storyline's truth carries one weak link, scored as a `set` over `items` with the key `weak-link:<exhibit>`.

**The truth parts** (read only by `readGroundTruth`; the lists are in `src/synth/truth.ts`):

- scorer `timeline`, field `timeline`: items `{key, at}`, at most 64 with keys unique. The truth's timeline is derived from the storyline's events, with neutral keys and times in lake time. `skew_ms` is 0 to 3600000: the stack's own clock skew (the mess's +7 minutes) is why it exists. Score = 1000 × recall × order agreement, where a key matches when its time is within `skew_ms` of the truth's, recall is over matched keys, and order agreement is the share of matched pairs in the truth's order (1000 when fewer than two match).
- label field `referral`: `refer`, `hold` or `decline`.
- `statements` (optional, at most 32): `{id, text, contradicts}`, where `text` is an invented first-person line of at most 300 characters and `contradicts` is a timeline key or null. They are read only by the truth reader, for the simulated witness.

CASE must add the same lists before it can read these: `REFERRALS`, `TIMELINE_LIMITS`, `STATEMENT_LIMITS`, `PART_SCORERS` and `PART_FIELDS` (order matters). The CASE equality test compares them.

**The tells tests** (`tests/helpers/evidence-tells.ts`, `tests/synth/evidence/`). Written before the storylines existed. The generic sweep runs over every new table and the three storylines: value, time of day, minute and second, signed lags, per-actor counts, sizes, and exact-value collisions. The planted exhibit's hash must be indistinguishable from the background's (same length, same character set, same spread of the first bit), and the benign twin must have the same artifact kinds with counts within 25 percent of the intrusion's, its change ticket being its only extra. Only the features in `INTENDED_SIGNALS` are excused, each with its reason:

- `relation:copy-hash-mismatch` (the intrusion): the tampered copy's claimed hash differs from the hash of the host's rows; that is the finding of the custody case;
- `lag:session-artifact` (intrusion and borrowed): a new autorun or task within minutes of a session by an account that never used that host;
- `count:artifacts_per_host|kind=log_clear` (intrusion and borrowed): a log clear soon after the work, where the background clears logs by rotation.

The change ticket of the twin is not covered by a tells test (it is the twin's one extra and is documented here, not tested).

**Process tells** (`tests/synth/evidence/process-tells.test.ts`, over the built lake; found by an independent review). A storyline's Sysmon process create must show no value the background never shows: for every image, parent image, command-line template (host names, addresses and the encoded payload after `-e` stripped), user kind (admin, service, staff, system) and the image, parent and user-kind tuple that an evidence storyline plants, the same value occurs in the background's process creates at least 3 times or 1 percent of them, the background being the lake less every placed storyline's rows (the older stack storylines included). It first caught `scriptrun.exe` run by `deploy-agent.exe` with `-nop -e <payload> --from https://deploy.corp.example/agents/patch-check`, which only storylines wrote. An evidence build therefore turns the events of the queue line `q.encoded` (the deployment tooling's encoded runs) into that same shape, run by an administrator or a service account, from its own stream (`stack:evidence:deploy-runs:<day>`), on workstations, 60 percent in working hours and the rest at any hour. They fire rule 100213 as the storylines' runs do and stay one covered, benign line, so the queue holds more items of that one line: its rate is five times the plain build's (`EVIDENCE_ENCODED_FACTOR`; at 200 users, 150 hosts, 30 days, volume 0.25: 20 events of 59 alerts instead of 4 of 10, so 16 items and 49 alerts added; at 300 hosts 41 events instead of 8), still covered and benign, its row caps untouched; the older `deployagent.exe` runs of that line are not made in an evidence build. Builds without `evidence` are byte for byte what they were.

**Known tells of the older stack layout.** The storylines of slices 15 to 18 (the plain stack layout) do NOT meet this stricter standard; org, insider and evidence storylines do. For instance the `it-admin` storyline (and its org twins) run `scriptrun.exe` and `patch-check.exe` from `C:\Programs\ExampleDeploy\` as the deployment agent, and no background row of the plain stack layout runs them, so a query for `scriptrun.exe` in `wazuh_events` returns storyline rows only. Treat any plain-layout storyline value the background lacks as a possible tell until it is covered.

**Cross-table tells** (`tests/synth/evidence/join-tells.test.ts`, over the built lake). A storyline writes rows of several tables that belong together, so a join of one table to another could tell its rows from the background's. An evidence build therefore makes the background keep the same relations: every remote desktop session that succeeded on a Windows host, background or storyline, has its logon event (4624, logon type 10, same host, account and source address, three seconds after the start), and a storyline's logon is one per session, with no repeats. The reverse join also holds: every type 10 logon the evidence build adds has its session. Failed, ssh, vnc and winrm sessions leave none. The script run of a storyline sits several minutes from the artifacts it follows, so no storyline artifact has a process create beside it beyond the background's own rate. Two relations are intended and stay: the borrowed storyline's holder is badged in across the sessions (the case's finding, in the truth), and the twin's change ticket covers its alerts. This changes evidence builds only: with `evidence` off the archive and every pin are the 0.10.0 bytes; with it on, the archive gains these logons, so the alert ids of the triage truth shift with them.

**Limits and caveats.** A company with fewer than about 13 administrators who hold a workstation leaves a storyline out; the build lists it in `left_out` and does not fail. With `evidence` and `insider`, 3 variants fit (117 of the 128 placements); 4 variants do not fit, and the build refuses them. All evidence data is modelled: no exhibit is a real image, no hash is a real one, and no session or artifact came from a real host.

**Session-to-process tells and change coverage** (found by the second independent review; `tests/synth/evidence/join-tells.test.ts` (4), `process-tells.test.ts`). The storylines once placed their three `scriptrun` events a constant 22 minutes after the successful remote desktop logon, while the background's runs were timed alone, so a same host and account join within about 25 minutes of a type 10 logon could separate them. Now an evidence build's background runs by administrators follow a logon of that administrator on the host (a Windows workstation, their own successful remote desktop session) for 60 percent of the events (`LINKED_RUN_SHARE`), after a lag from one distribution, `SESSION_LAGS` (bands of 1 to 5, 5 to 15, 15 to 30, 30 to 60 minutes and 1 to 6 hours, from the stream `stack:evidence:deploy-links:<day>:<event>`); the storylines' lag is drawn at placement from that same distribution (stream `stack:evidence:lag:<id>`, a storyline event's `lag: { after, until }`), bounded so that the order logon, script run, later artifact holds and kept three minutes clear of the storyline's artifacts on that host. The tests compute, for every script run, the lag since the latest successful type 10 logon of the same host and account (none within 24 hours, under 5 minutes, 5 to 15, 15 to 30, 30 to 60, 1 to 6 hours, over 6 hours): each bucket a storyline run occupies must hold at least 3 background runs or 1 percent; they also compare host, account kind, hour of day, weekday and the queue items (bursts) per host, account and size, over a build with at least 30 background runs. The older constant lag fell in the 1 to 6 hour bucket for its third run, which the background did not occupy.

Change coverage is an intended signal (`relation:encoded-command-without-change`, intrusion and borrowed): the background's encoded runs are always covered by an approved change request, the intrusion's have none, and its benign twin has one. An encoded deployment command with no covering change is the finding, so no uncovered background run is added.
