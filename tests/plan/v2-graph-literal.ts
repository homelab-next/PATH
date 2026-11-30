// SPDX-License-Identifier: Apache-2.0
// The ExplorerGraph of the explorer-v2 fixture (tests/helpers/explorer-v2-fixture.ts), written out by hand so the pure modules (layers,
// suggest) are tested without the registry. Task 7 asserts that the real builder gives these fields. Pivot hashes are placeholders:
// no pure module reads them.
import type { ExplorerColumn, ExplorerGraph, ExplorerPivot, ExplorerSource, ExplorerType } from "../../src/plan/explorer-types";

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const col = (source: string, table: string, column: string, type: string): ExplorerColumn =>
  ({ key: `${source}.${table}.${column}`, source, table, column, type, derived: false, via: null, meaning: `The ${column}.` });

const zones = Array.from({ length: 14 }, (_, i) => `zone_${String(i + 1).padStart(2, "0")}`);
const TABLES: [string, string, [string, string][]][] = [
  ...zones.map((z): [string, string, [string, string][]] => ["netlog", z, [["client_ip", "ip"], ["dst_endpoint.ip", "ip"]]]),
  ["cloud", "ec2_ips", [["public_ip", "ip"], ["account_id", "aws_account"]]],
  ["dnsdb", "account_domains", [["account_id", "aws_account"], ["domain", "domain"]]],
  ["crm", "customers", [["account_id", "aws_account"], ["customerid", "retail_customer"], ["email", "email"]]],
  ["intel", "indicators", [["email", "email"], ["actor", "actor"], ["url", "url"]]],
  ["sandbox", "detonations", [["sha256", "file_hash"], ["actor", "actor"], ["c2_url", "url"]]],
  ["actor_kb", "actor_urls", [["actor", "actor"], ["url", "url"]]],
];
const columns: ExplorerColumn[] = TABLES.flatMap(([s, t, cs]) => cs.map(([c, ty]) => col(s, t, c, ty))).sort((a, b) => byCode(a.key, b.key));
const keysOf = (pred: (c: ExplorerColumn) => boolean): string[] => columns.filter(pred).map((c) => c.key).sort(byCode);

const META: [string, string, string, string[], string[]][] = [
  ["actor", "Threat actor", "as the team names it, lower case", ["threat-actor"], ["intel"]],
  ["aws_account", "Cloud account", "twelve digits", ["user-account"], ["cloud"]],
  ["domain", "Domain", "lower case, no trailing dot", ["domain-name"], ["network"]],
  ["email", "Email address", "lower case", ["email-addr"], ["identity", "personal-data"]],
  ["file_hash", "File hash", "lower-case hex, 64 characters (SHA-256)", ["file"], ["file", "stable"]],
  ["ip", "IP address", "dotted quad, no leading zeros", ["ipv4-addr"], ["network", "time-sensitive"]],
  ["retail_customer", "Retail customer", "cust- and six digits", ["identity"], ["personal-data"]],
  ["url", "URL", "scheme and host in lower case", ["url"], ["network"]],
];
const types: ExplorerType[] = META.map(([id, title, normalise, stix, tags]) => ({ id, title, normalise, stix, tags, columns: keysOf((c) => c.type === id) }));

const SOURCES: [string, string, boolean][] = [
  ["actor_kb", "Actor knowledge base", true], ["cloud", "Cloud inventory", true], ["crm", "Customer records", true], ["dnsdb", "Domain database", true],
  ["intel", "Intel feed (unconfirmed)", false], ["netlog", "Network log", true], ["sandbox", "Detonation sandbox", true],
];
const sources: ExplorerSource[] = SOURCES.map(([id, title, confirmed]) => ({ id, title, confirmed, where: "machine", columns: keysOf((c) => c.source === id) }));

const HASH = "0".repeat(64);
const piv = (id: string, from: string, to: string, source: string, reaches: string[], inCol: string, outCols: string[], rest: Partial<ExplorerPivot>): ExplorerPivot => ({
  id, title: id, hash: HASH, from, to, source, inventory: null, reaches, in_columns: [inCol], out_columns: outCols,
  evidence: "api-model", evidence_basis: "confirmed-source", cost_class: "free", weight: 0, unit: "rows", gate: [], confirmed: true, needs_window: false, ...rest,
});
const pivots: ExplorerPivot[] = [
  piv("actor_to_urls", "actor", "actor", "actor_kb", ["actor", "url"], "actor_kb.actor_urls.actor", ["actor_kb.actor_urls.actor", "actor_kb.actor_urls.url"],
    { inventory: "actor_kb", evidence: "verified", evidence_basis: "complete-inventory", cost_class: "L", weight: 2, unit: "lookups", gate: ["costly"] }),
  piv("aws_account_to_customer", "aws_account", "retail_customer", "crm", ["retail_customer"], "crm.customers.account_id", ["crm.customers.customerid"], {}),
  piv("aws_account_to_domain", "aws_account", "domain", "dnsdb", ["domain"], "dnsdb.account_domains.account_id", ["dnsdb.account_domains.domain"],
    { evidence: "tool-name", evidence_basis: "declared" }),
  piv("email_to_actor", "email", "actor", "intel", ["actor", "url"], "intel.indicators.email", ["intel.indicators.actor", "intel.indicators.url"],
    { evidence: "weak", evidence_basis: "unconfirmed-source", gate: ["unconfirmed"], confirmed: false }),
  piv("email_to_customer", "email", "retail_customer", "crm", ["retail_customer"], "crm.customers.email", ["crm.customers.customerid"], {}),
  piv("file_hash_to_actor", "file_hash", "actor", "sandbox", ["actor"], "sandbox.detonations.sha256", ["sandbox.detonations.actor"], {}),
  piv("ip_to_aws_account", "ip", "aws_account", "cloud", ["aws_account"], "cloud.ec2_ips.public_ip", ["cloud.ec2_ips.account_id"],
    { cost_class: "M", weight: 0.5, unit: "USD", gate: ["costly"] }),
];

export const V2_GRAPH: ExplorerGraph = { format: "path-graph", version: 1, types, columns, sources, pivots, notes: [] };
