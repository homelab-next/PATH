---
kind: readme
id: synth-catalogue
title: The synthetic company's catalogue
---
# The synthetic company's catalogue

The manifests a synthetic setup's module root is made of: thirteen sources over one fake lake, the observable types,
the pivots between them, four inventories and one playbook. Everything here describes an invented company. Its outside
addresses are in the documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24), its names are under
`*.example`, `example.com`, `example.net` and `example.org`, and its own internal addresses are computed by the
generator and never written down.

- `types.yaml`: ten observable types (address, account, domain, host, mac, hash, url, access_point, vendor, verdict).
- `sources/`: one `fakeathena` source a table of the lake, each with field notes on every column (what it means and
  what else it reveals) and extract rules where a column's text holds a typed value of another kind.
- `pivots.yaml`: the lookups from one type to another. A pivot on a free source says `weight: 0`; one on a costly
  source takes the source's cost.
- `inventories/`: the asset list and the corporate DNS log are complete (with their basis); the DHCP leases and the
  guest DNS log are not.
- `playbooks/address-triage.yaml`: the asset list, the lease only when the asset list is empty, then the WiFi log.

Each source reads `../../lake.sqlite` from its own file, so in a setup built at `<synth>` the root is `<synth>/root`
and the lake is `<synth>/lake.sqlite`. The fakeathena connector opens only a file that says it is a synthetic lake, and
a fakeathena source is accepted only from a trusted root. The lake speaks SQLite's SQL. The build appends each source's
quality notes (the declared mess) to its manifest; none is written here.
