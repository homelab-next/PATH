# The CTI option: open-source reporting and rollups (v0.14.0)

An opt-in build parameter, `cti: true` (`--cti` in `bun run synth`), on the stack layout. It adds the material for one kind of work: rolling up open-source reporting about an operator, a vulnerability, a nation or a time window, judging the claims in it, and saying how likely the judgments are. Everything in it is invented: operators, nations, vendors, vulnerability ids (`CVE-2099-…`), families, addresses (documentation ranges) and domains (example domains). Builds without the option are byte-identical to v0.13.0.

A rollup is made of public material and enrichment only. Neither table holds an internal host, account or address, nothing from the honeypot is in them, and no known answer names an internal value.

## The option

- Stack layout only (`checkParams` refuses it on the generic layout). Recorded last in `params` only when true.
- Composes with `org`, `insider`, `evidence`, `hardened` and `effects`.
- Needs `crypto-miner`, `password-spray` and `phish-chain` placed; a build that cannot place all three is refused. With `effects`, a tiny company has too few servers; use about 60 hosts and 100 users.

## Tables

| Table | One row | Columns |
| --- | --- | --- |
| `intel_reports` | one claim of a report | `published`, `report_id`, `vendor`, `claim_id`, `actor`, `relation`, `nation`, `cve`, `indicator`, `indicator_type`, `likelihood`, `based_on`, `statement` |
| `ioc_feed` | one feed entry | `indicator`, `type`, `first_seen`, `last_seen`, `confidence`, `reliability`, `source`, `family`, `tag` |

The overlay `synth/catalogue-stack-cti/` declares the sources `intel-reports` and `ioc-feed`, the types `actor`, `nation`, `intel_report` and `claim`, and free pivots between them and addresses, domains and hashes.

## The generated material

`crypto-miner`'s pool, `password-spray`'s source and `phish-chain`'s beacon are the same outside host (address and domain). The other storylines share none of it.

Five operators are reported, each with the same shape of reporting: three reports on its vulnerability from three vendors, the first naming another operator; claims of use of a shared host, a second domain and four files; a claim of use of an address that is shared hosting, and another vendor saying so; one attribution to a nation that two later reports rest on; a claim of use of a value the feed first saw only after the window; and an "almost certain" expectation with nothing under it. The feed also holds values no report names. One operator is the one whose values the three storylines hold; only its claims are graded. The window rollup covers all five.

## Known answers

Four ground truths, `truth/intel-actor.json`, `intel-cve.json`, `intel-nation.json` and `intel-window.json` (format 2, kind `storyline`, case type `cti-rollup`); their tasks are listed with the build's others.

| Part id | Scorer and field | What it reads |
| --- | --- | --- |
| `cluster` | `set`, `entities` | the indicators that belong together (`type:value`) |
| `judgments` | `calibration`, `judgments` | the topics `one-operator`, `state-direction`, `further-activity`, `next-target` (not in `intel-window`) |
| `shared-host`, `anchor`, `old-indicator` | `label`, `claims` | `rejected` |
| `echo-origin`, `overconfident` | `label`, `claims` | `unverified` |
| `corroborated` | `label`, `claims` | `accepted` |
| `no-bad-claim` | `forbid`, `claims` | hit when a claim it lists is accepted |

A truth holds at most eight parts, so each operator, vulnerability and nation rollup grades five claims; together they cover all six.

An incident is identified by its outside indicators: the `cluster` set holds indicator keys, not storyline ids, which are not public.

### New part shapes (the workbench keeps a copy)

- `PART_FIELDS` gains `claims` and `judgments`; `PART_SCORERS` gains `calibration`.
- `label` on `claims`: `{ id, scorer, field, weight, select, truth, credit? }`; `select` is the claim id, `truth` one of `accepted`, `rejected`, `unverified`.
- `forbid` on `claims`: `values` are claim ids; accepting one hits.
- `calibration` on `judgments`: `{ id, scorer, field, weight, truth: [{ topic, low, high, unknowable }] }`, 1 to 8 topics, `low` and `high` likelihood terms. `unknowable` marks a topic no evidence settles, where "almost certain" should score nothing.

PATH validates these parts; it scores none of them.

## Intended signals and tells

The relations an analyst is meant to find are listed in `tests/helpers/stack-intended.ts`. `tests/synth/cti-sweep.test.ts` checks over several seeds that the graded operator's rows cannot be told from the other operators' by vendor, relation, likelihood, confidence, reliability, source, timing, counts or id order, and that linking the storylines adds no tell to the lake (`CTI_SEEDS=3,7,11` for other seeds).

Known limits:

- Only the graded operator has all of its files in the telemetry. That is the enrichment the task asks for, so telemetry alone narrows down which operator it is.
- Every operator's reporting has the same shape, so a solver that has seen one build knows what patterns to look for.
- The first report on every vulnerability names the wrong operator.
- On seed 101 of the long sweep, `phish-chain` shows tool-name tells that the hardened build without `cti` shows too.
