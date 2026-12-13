# Writing an adapter

An adapter is a source manifest plus the pivots and inventories that use it. Put them in a root folder (`sources/*.yaml`, `pivots.yaml`, `types.yaml`, `inventories/*.yaml`) and name that folder under `roots`. The sample's `sources/assets.yaml`:

```yaml
kind: source
id: assets
title: Asset list
connector: files            # files, sql, http or trino
location: ../data
marking: "TLP:GREEN"
where: machine
purpose: Says whether a host or address is one the organisation owns.   # at most 400 characters
answers:                                                                # at most 8 lines of 200
  - is this address one of ours
tables:
  - name: assets
    about: One row per internal host.
    file: assets.csv
    format: csv
    columns:
      - { name: asset, type: asset, meaning: The host's registered name. }
      - { name: address, type: address, meaning: The address it was issued. }
```

A pivot is one lookup over it, in `pivots.yaml`. `{value}` is bound, never pasted into the text; a window is `{window.from}` and `{window.to}`:

```yaml
kind: pivots
pivots:
  - id: address_to_asset
    title: Asset with the address, by asset list
    answers: which asset holds this address
    from: address
    to: asset
    source: assets
    query: "select asset from assets where address = {value}"
    inventory: assets
    empty_means: proven-negative
    yields: { asset: asset }
```

## Field notes: what a field reveals, and the values in its text

A free-text field often holds more than its name says: a wireless controller's message names the device and the access point it joined, but a planner that sees only `message` cannot know that, and nothing pulls the values out. A column (or endpoint field) can say so with `reveals`, and carry `extract` rules that pull typed values out of its text. The sample's `sources/wifi.yaml`:

```yaml
    columns:
      - name: message
        meaning: The controller's message, as free text.
        reveals: >-                                   # at most 300 characters
          A connection message names the device's host name, the last two bytes of its hardware address, and the access point it
          joined, as "<host> <xx:xx> connected to <access point>. Connection Info: ...". A disconnection message names neither.
        extract:                                      # at most 8 rules
          - { id: device, type: asset, pattern: '^(\S+) [0-9a-f]{2}:[0-9a-f]{2} connected to ' }
          - { id: access_point, type: host, pattern: ' connected to (\S+?)\. Connection Info:' }
```

A rule's `type` must be a loaded observable type. Its `pattern` is a JavaScript regular expression of at most 200 characters with exactly one capture group, compiled with no flags. A pattern that does not compile, has no group or two, holds a control character, has a backreference (`\1`, `\k<name>`), or has a nested quantifier (a quantified group that holds a quantifier or an alternation: `(a+)+`, `(a*)*`, `(a|aa)+`) is refused when the catalogue loads, with a message naming the source, the field and the rule. Extract rules are accepted only from a trusted root, as types are, because a rule's pattern runs on every result.

A pivot can note its own result columns under `columns: { <name>: { means?, reveals?, extract? } }`. A column the pivot selects under the source column's own name (`select message from wifi ...`, not `select address as message ...`) inherits that column's meaning, reveals and rules; what the pivot states replaces what it inherits. The registry fills the result into the pivot's `columns`.

`extractObservables(columns, rows, notes, observables)` runs the rules over a result. For each column, each rule and each row in order, the rule runs once on the string cell, cut to 4096 characters; its capture, trimmed, is kept when it matches the rule's type. A value is given once per column and rule, at the first row it is in, and a rule gives at most 200. It returns `{ type, value, column, rule, row }[]`, and it is pure. The catalogue view shows each field's `reveals` and its rules as `{ id, type, leads }`, where `leads` names the pivots that take that type, so a planner sees that the WiFi message leads to `asset_to_accounts`. Each pivot's view lists its noted `columns`.

An inventory says what a list holds and whether it is complete:

```yaml
kind: inventory
id: assets
title: Asset list
holds: asset
scope: internal hosts
complete: true
basis: Every internal host is entered by hand before it is given an address.
derived: false
```

An empty answer is a proven negative only when the pivot's `empty_means` is `proven-negative`, the inventory it names is complete, and the source reported full coverage. Anything else is "not seen". Run `pivot check` after editing; it lists every manifest that does not load, and warns about adapters with no `purpose`, which a planner needs in order to match a question to them. Text from a root that is not trusted is withheld from any model.
