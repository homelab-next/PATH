# The org-shaped synthetic company (v0.10.0)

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
