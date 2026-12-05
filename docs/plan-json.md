# The plan JSON: `path-plan` version 1

PATH plans and shows; it never runs a lookup. When the person has assembled a final plan on the explorer page, **copy JSON** gives this
document. CASE's plan stage can import it later (that import is a later CASE slice): it states what to look up, in what order, from what,
and which hops need a person's approval. The shape is fixed, the key order is fixed and there are no timestamps, so the same picks give the
same bytes within one release. `src/plan/finalplan.ts` builds it; `PLAN_JSON_SCHEMA` in `src/plan/plan-schema.ts` states it with
`additionalProperties: false` everywhere (validate it with `validate` from `src/base/schema`).

## Top level

| key | meaning |
|---|---|
| `format` | always `"path-plan"` |
| `version` | always `1`; see the version rule below |
| `path_version` | the PATH release that wrote it (for example `"0.8.0"`) |
| `starts` | what the person has, in the order given |
| `goals` | what the person wants, in the order given |
| `hops` | the lookups, a forest from the starts, in preorder |
| `summary` | the counts the page shows |
| `refused` | optional: present only when a pick could not be attached (see below); absent otherwise, so a plan with nothing refused is the same bytes as before |

## starts

`{ "key", "kind", "type", "column" }`

- A type start: `key` `type:<id>`, `kind` `"type"`, `type` the id, `column` null ("I have a value of this type").
- A column start: `key` `column:<source.table.column>`, `kind` `"column"`, `type` the column's type, `column` the key ("I have this exact field").

## goals

`{ "key", "kind", "type", "column", "inventory", "committed", "reached_by" }`

- `key` is `type:<id>`, `column:<source.table.column>` or `inventory:<id>`; `kind` says which, and exactly the matching one of `type`, `column`, `inventory` is set (the others null).
- `committed` is true only when the person added a pick for this goal and that pick arrives at it. A goal reached on the way by another pick is not committed.
- `reached_by` lists the ids of every hop in the plan that arrives at the goal (a type: the hop reaches it; a column: the hop yields that exact column; an inventory: the hop's pivot looks in it), in hop order.

## hops

| key | meaning |
|---|---|
| `id` | `h1`, `h2`, ... in preorder over the starts in order, children sorted by pivot id |
| `parent` | the id of the hop whose result feeds this one; null for a hop that takes a start |
| `start` | the key of the start this hop's tree hangs from |
| `pivot`, `pivot_hash` | the pivot's id and the SHA-256 of its own item's canonical JSON (of its whole file before 0.17.0), so a changed pivot is noticed |
| `title`, `source` | the pivot's title and the source it asks |
| `from_type` | the type of the value it takes |
| `in_columns` | the `source.table.column` fields the value is compared with (read from the query text: a heuristic) |
| `reaches` | every type one lookup yields, sorted |
| `out_columns` | the `source.table.column` fields it returns, sorted |
| `goals` | the plan goals this hop arrives at, in plan goal order |
| `evidence` | `verified`, `api-model`, `tool-name` or `weak`, strongest first |
| `cost_class` | `free`, `S`, `M`, `L` or `XL`, from the pivot's weight (0, up to 0.01, up to 1, up to 10, above) |
| `weight`, `unit` | the weight itself and its unit; classes compare weights, not money |
| `needs_window` | the lookup needs a time window |
| `gate`, `gate_reasons` | true when the hop needs a person's approval in CASE; the reasons are `costly` (a cost class above free, or a source that bills) and `unconfirmed` (an unconfirmed source) |

## summary

`goals_committed`, `lookups` (the number of hops, each a distinct lookup), `weakest_evidence` and `highest_cost` (null when there is no hop) and `gated_hops`.

## refused

`[ { "pick", "reason" } ]`, written last and only when it is not empty. A pick whose first hop takes a type no node of the plan reaches and no start has
cannot be placed; it is refused alone and the other picks still make the plan. `pick` is the pick's number (1 is the first pick the person added) and `reason`
is the sentence the page shows (`pick 2: actor_to_urls takes an actor, which the plan does not have`). Refused picks commit no goal and add no hop. It is an
optional key, so the version stays 1; an importer should treat a plan with `refused` as one the person has not finished.

## The version rule

`version` is 1. Adding an optional key later keeps 1 only if an importer that ignores unknown keys still reads the plan correctly; any change that would make an
importer misread the plan (a key's meaning, a removed key, a new required key) means `version: 2`. An importer checks `format` and `version` first and refuses
a version it does not know.

## Example

Starts `ip`, `email` and `file_hash`; goals `domain`, `url`, `aws_account`, `actor` and `retail_customer`, one pick each (synthetic catalogue; `tests/helpers/explorer-v2-fixture.ts`). The example is generated by `tests/plan/finalplan.test.ts`, which fails if this block changes.

```json
{
  "format": "path-plan",
  "version": 1,
  "path_version": "0.14.0",
  "starts": [
    {
      "key": "type:ip",
      "kind": "type",
      "type": "ip",
      "column": null
    },
    {
      "key": "type:email",
      "kind": "type",
      "type": "email",
      "column": null
    },
    {
      "key": "type:file_hash",
      "kind": "type",
      "type": "file_hash",
      "column": null
    }
  ],
  "goals": [
    {
      "key": "type:domain",
      "kind": "type",
      "type": "domain",
      "column": null,
      "inventory": null,
      "committed": true,
      "reached_by": [
        "h2"
      ]
    },
    {
      "key": "type:url",
      "kind": "type",
      "type": "url",
      "column": null,
      "inventory": null,
      "committed": true,
      "reached_by": [
        "h3"
      ]
    },
    {
      "key": "type:aws_account",
      "kind": "type",
      "type": "aws_account",
      "column": null,
      "inventory": null,
      "committed": true,
      "reached_by": [
        "h1"
      ]
    },
    {
      "key": "type:actor",
      "kind": "type",
      "type": "actor",
      "column": null,
      "inventory": null,
      "committed": true,
      "reached_by": [
        "h3"
      ]
    },
    {
      "key": "type:retail_customer",
      "kind": "type",
      "type": "retail_customer",
      "column": null,
      "inventory": null,
      "committed": true,
      "reached_by": [
        "h4"
      ]
    }
  ],
  "hops": [
    {
      "id": "h1",
      "parent": null,
      "start": "type:ip",
      "pivot": "ip_to_aws_account",
      "pivot_hash": "e956c92edeef36da702d26fc4ce3488be4586a790a310ca667c53192a5439c89",
      "title": "ip_to_aws_account",
      "source": "cloud",
      "from_type": "ip",
      "in_columns": [
        "cloud.ec2_ips.public_ip"
      ],
      "reaches": [
        "aws_account"
      ],
      "out_columns": [
        "cloud.ec2_ips.account_id"
      ],
      "goals": [
        "type:aws_account"
      ],
      "evidence": "api-model",
      "cost_class": "M",
      "weight": 0.5,
      "unit": "USD",
      "needs_window": false,
      "gate": true,
      "gate_reasons": [
        "costly"
      ]
    },
    {
      "id": "h2",
      "parent": "h1",
      "start": "type:ip",
      "pivot": "aws_account_to_domain",
      "pivot_hash": "a79d79d6b4552c04d940cdd9ee4856bb2cf57389c1210174701a376d52322d6a",
      "title": "aws_account_to_domain",
      "source": "dnsdb",
      "from_type": "aws_account",
      "in_columns": [
        "dnsdb.account_domains.account_id"
      ],
      "reaches": [
        "domain"
      ],
      "out_columns": [
        "dnsdb.account_domains.domain"
      ],
      "goals": [
        "type:domain"
      ],
      "evidence": "tool-name",
      "cost_class": "free",
      "weight": 0,
      "unit": "rows",
      "needs_window": false,
      "gate": false,
      "gate_reasons": []
    },
    {
      "id": "h3",
      "parent": null,
      "start": "type:email",
      "pivot": "email_to_actor",
      "pivot_hash": "7e396d2c1053dac7e98de929a89bbf8347781a05c6a999f9c07a61be966a3051",
      "title": "email_to_actor",
      "source": "intel",
      "from_type": "email",
      "in_columns": [
        "intel.indicators.email"
      ],
      "reaches": [
        "actor",
        "url"
      ],
      "out_columns": [
        "intel.indicators.actor",
        "intel.indicators.url"
      ],
      "goals": [
        "type:url",
        "type:actor"
      ],
      "evidence": "weak",
      "cost_class": "free",
      "weight": 0,
      "unit": "rows",
      "needs_window": false,
      "gate": true,
      "gate_reasons": [
        "unconfirmed"
      ]
    },
    {
      "id": "h4",
      "parent": null,
      "start": "type:email",
      "pivot": "email_to_customer",
      "pivot_hash": "9147e85f53343ee687feecdef30258bbb1a38203e75172d8895b658eb680e7bf",
      "title": "email_to_customer",
      "source": "crm",
      "from_type": "email",
      "in_columns": [
        "crm.customers.email"
      ],
      "reaches": [
        "retail_customer"
      ],
      "out_columns": [
        "crm.customers.customerid"
      ],
      "goals": [
        "type:retail_customer"
      ],
      "evidence": "api-model",
      "cost_class": "free",
      "weight": 0,
      "unit": "rows",
      "needs_window": false,
      "gate": false,
      "gate_reasons": []
    }
  ],
  "summary": {
    "goals_committed": 5,
    "lookups": 4,
    "weakest_evidence": "weak",
    "highest_cost": "M",
    "gated_hops": 2
  }
}
```

The page shows the same plan as text:

```
ip (have)
  → aws_account [ip_to_aws_account, api-model, cost M] ⚠ gate
    → domain [aws_account_to_domain, tool-name, cost free]
email (have)
  → actor, url [email_to_actor, weak, cost free] ⚠ gate
  → retail_customer [email_to_customer, api-model, cost free]
file_hash (have)
5 goal(s) committed · 4 distinct lookup(s) to run · weakest evidence weak · highest cost M · 2 gated hop(s)
```
