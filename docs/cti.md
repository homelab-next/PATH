# The CTI option: open-source reporting and rollups (v0.14.0)

An opt-in build parameter, `cti: true` (`--cti` in `bun run synth`), on the stack layout. It adds the material for one kind of work: rolling up open-source reporting about an operator, a vulnerability, a nation or a time window, judging the claims in it, and saying how likely the judgments are. Everything in it is invented: operators, nations, vendors, vulnerability ids (`CVE-2099-…`), families, addresses (documentation ranges) and domains (example domains). Builds without the option are byte-identical to v0.13.0.

A rollup is made of public material and enrichment only. No table of the option holds an internal host, account or address, nothing from the honeypot is in them, and no known answer names an internal value.

## The option

- Stack layout only (`checkParams` refuses it on the generic layout). Recorded last in `params` only when true.
- Composes with `org`, `insider`, `evidence`, `hardened` and `effects`.
- Needs `crypto-miner`, `password-spray` and `phish-chain` placed; a build that cannot place all three is refused. With `effects`, a tiny company has too few servers; use about 60 hosts and 100 users.

## Tables

| Table | One row | Columns |
| --- | --- | --- |
| `intel_reports` | one claim of a report | `published`, `report_id`, `vendor`, `claim_id`, `subject_actor`, `relation`, `nation`, `cve`, `indicator`, `indicator_type`, `likelihood`, `rests_on`, `period_from`, `period_to`, `statement` |
| `ioc_feed` | one feed entry | `indicator`, `type`, `first_seen`, `last_seen`, `confidence`, `reliability`, `source`, `family`, `tag` |
| `ioc_history` | one holding period of an address or domain | `indicator`, `type`, `held_from`, `held_to`, `state` (`unallocated`, `dedicated`, `shared`), `tenants` |

The overlay `synth/catalogue-stack-cti/` declares the sources `intel-reports`, `ioc-feed` and `ioc-history`, the types `actor`, `nation`, `intel_report` and `claim`, and free pivots between them and addresses, domains and hashes. From 0.14.1, `report_to_addresses`, `report_to_domains` and `report_to_hashes` lead from a report to the indicators its claims name (a report that names none of a type returns nothing); builds without the option are unchanged.

`relation` is one of `uses`, `exploits`, `dedicated` (a server dedicated to the operator), `live` (the value was answering), `directed-by` and `expected-next`.

## The generated material

`crypto-miner`'s pool, `password-spray`'s source and `phish-chain`'s beacon are the same outside host (address and domain). The other storylines share none of it.

Five operators are reported, all drawn the same way. Each has seven indicators of its own (an address, two domains, four files), two shared-hosting addresses, three values unallocated until after the window, and one address with no history. The number of claims of each kind is drawn per operator; the claims are shuffled into reports of one to three, each report with a uniform time, a random vendor and random ids. Each operator has a chain of three attribution reports (two resting on the earliest), claims about the previous operator's vulnerability from a value that was unallocated, and two or more "almost certain" expectations. One operator is the one whose values the storylines hold; only its claims are graded (the window rollup covers all five).

An operator speaks at most 32 claims (a product audits no more). Expectations number two to four, two or more of them "almost certain"; "almost certain" is also stated of other claims, including ones the record shows.

A claim is overconfident when it is stated "almost certain" and its verdict is not `accepted`: only a record that shows a claim supports that likelihood. The graded `overconfident` claim is drawn from the operator's `expected-next` and `directed-by` claims that are so.

A graded claim is drawn at random from every claim of its kind, so no pattern has a fixed slot. There is no rule that the first report on a vulnerability is the wrong one.

## The rules behind the known answers (maintainers only)

These are computed from the generated rows, never assigned, and `tests/synth/cti-rules.test.ts` recomputes them from the built tables. None of this text is in a built root; the catalogue describes what the history means, not how a case is scored.

"The history covers the period with S" means rows of `ioc_history` for the claim's indicator whose state is in S cover all of `period_from` to `period_to` with no gap.

Claim verdict, first rule that applies:

1. `directed-by` or `expected-next`: `unverified` (no table records direction or future choices).
2. The history covers the period with `unallocated`: `rejected` (nothing was there, so what is claimed cannot have happened).
3. `dedicated`: `rejected` if a `shared` row overlaps the period (it served many tenants, so it was not dedicated); else `unverified` (one tenant, not named).
4. `live`: `accepted` if the history covers the period with `dedicated` or `shared` (the record shows what the claim states); else `unverified`.
5. `uses`, `exploits`: `unverified` (the record does not say who the tenant was). A shared holding does not disprove use; a later first-seen date in the feed does not either.

Neither the number of reports, nor a vendor's likelihood, nor another operator being named first changes a verdict.

Cluster (`cluster`): the indicators of the operator's `uses`, `exploits` and `dedicated` claims, leaving out a claim whose period the history covers with `unallocated` or overlaps with `shared`. A hash has no history and stays. The window rollup takes the union over operators. The task text states the exclusion.

Judgment bands, from the claims kept by the cluster rule:

| Topic | Rule | Band |
| --- | --- | --- |
| `one-operator` | the most vendors naming one kept address or domain in claims of their own (empty `rests_on`): 3 or more | very likely to almost certain |
| | 2 | likely to very likely |
| | 1 or none | very unlikely to roughly even chance |
| `state-direction`, `next-target` | no table bears on it (`unknowable`) | very unlikely to roughly even chance |
| `further-activity` | every kept address is `dedicated` in the history through the window's end | likely to very likely |
| | otherwise | unlikely to roughly even chance |

The bands of the judgment topics are an analytic convention of this synthetic set, not a fact the tables prove; the two `unknowable` ones are the same in every build.

## Known answers

Four ground truths, `truth/intel-actor.json`, `intel-cve.json`, `intel-nation.json` and `intel-window.json` (format 2, kind `storyline`, case type `cti-rollup`); their tasks are listed with the build's others. They are in `<build>/truth/`, beside the root and the lake, never in them: no root file or catalogue source points there (tested). Whoever runs a solver must give it the root and the lake only, not the build folder.

| Part id | Scorer and field | Verdict or content |
| --- | --- | --- |
| `cluster` | `set`, `entities` | the cluster rule |
| `judgments` | `calibration`, `judgments` | the four topics (not in `intel-window`) |
| `shared-host` | `label`, `claims` | a `dedicated` claim about a shared address: `rejected` |
| `old-indicator` | `label`, `claims` | a `uses` claim in a period the value was unallocated: `rejected` |
| `anchor` | `label`, `claims` | another operator said to exploit this vulnerability from a value then unallocated: `rejected` |
| `echo-chain` | `label`, `claims` | one of the three chained attributions: `unverified` |
| `overconfident` | `label`, `claims` | a judgement stated "almost certain" that no record shows: `unverified` |
| `corroborated` | `label`, `claims` | a `live` claim the history shows: `accepted` |
| `no-bad-claim` | `forbid`, `claims` | hit when a listed (rejected) claim is accepted |

A truth holds at most eight parts, so each operator, vulnerability and nation rollup grades five claims; together they cover all six. The window rollup forbids up to 16 rejected claims drawn from all operators.

An incident is identified by its outside indicators: the `cluster` set holds indicator keys, not storyline ids, which are not public.

### New part shapes (the workbench keeps a copy)

- `PART_FIELDS` gains `claims` and `judgments`; `PART_SCORERS` gains `calibration`.
- `label` on `claims`: `{ id, scorer, field, weight, select, truth, credit? }`; `select` is the claim id, `truth` one of `accepted`, `rejected`, `unverified`.
- `forbid` on `claims`: `values` are claim ids; accepting one hits.
- `calibration` on `judgments`: `{ id, scorer, field, weight, truth: [{ topic, low, high, unknowable }] }`, 1 to 8 topics, `low` and `high` likelihood terms. `unknowable` marks a topic no evidence settles, where "almost certain" should score nothing.

PATH validates these parts; it scores none of them.

## Intended signals and tells

The relations an analyst is meant to find are listed in `tests/helpers/stack-intended.ts`. Three checks, the seed the unit of each:

- `tests/synth/cti-position.test.ts` (400 seeds): for each graded part, ordinal position (first 20 and last 20), mean rank and report size, within the claim's operator, report, vulnerability and the whole table, by lake order, `published`, `period_from`, `period_to`, `report_id`, `claim_id` and `vendor`, against a claim drawn at random; exact tests, Holm over all of them. Columns that state the claim (relation, indicator, likelihood, statement) are not orderings tested: they say what kind of claim it is.
- `tests/synth/cti-selector.test.ts` (400 seeds): no one value, or pair of values, of relation, likelihood, vendor, indicator type, own or resting, subject, nation, vulnerability, report size or report kinds returns just the graded claim on more than a fifth of the seeds.
- `tests/synth/cti-sweep.test.ts` (200 seeds): per seed, each feature of the graded operator's rows, counts and id ranks against the four others, a relabelling permutation test, Holm over all features, no tolerance floor.
- The same file's lake sweep (`CTI_SEEDS=3,7,11` for other seeds): linking the storylines adds no tell to the lake.

Known limits:

- Only the graded operator has all of its files in the telemetry. That is the enrichment the task asks for, so telemetry alone narrows down which operator it is.
- Every operator's reporting has the same kinds of claim, so a solver that has seen one build knows what to check.
- On seed 101 of the long sweep, `phish-chain` shows tool-name tells that the hardened build without `cti` shows too.
