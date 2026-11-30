// SPDX-License-Identifier: Apache-2.0
// The explorer-v2 test root (ruling R18): the scenario of the owner's screenshot. Eight types with their metadata, seven `files`
// sources (one with fourteen tables, no pivot of its own), one inventory and seven pivots. Every value is synthetic. The caller gives
// the folder and removes it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Meta { id: string; title: string; pattern: string; normalise: string; stix: string; tags: string }
const META: Meta[] = [
  { id: "ip", title: "IP address", pattern: "(?:\\d{1,3}\\.){3}\\d{1,3}", normalise: "dotted quad, no leading zeros", stix: "ipv4-addr", tags: "network, time-sensitive" },
  { id: "email", title: "Email address", pattern: "[a-z.]{1,40}@example\\.net", normalise: "lower case", stix: "email-addr", tags: "identity, personal-data" },
  { id: "file_hash", title: "File hash", pattern: "[0-9a-f]{64}", normalise: "lower-case hex, 64 characters (SHA-256)", stix: "file", tags: "file, stable" },
  { id: "domain", title: "Domain", pattern: "[a-z0-9-]{1,63}\\.example\\.com", normalise: "lower case, no trailing dot", stix: "domain-name", tags: "network" },
  { id: "url", title: "URL", pattern: "https?://[a-z0-9.-]{1,60}/[a-z0-9/]{0,40}", normalise: "scheme and host in lower case", stix: "url", tags: "network" },
  { id: "aws_account", title: "Cloud account", pattern: "\\d{12}", normalise: "twelve digits", stix: "user-account", tags: "cloud" },
  { id: "actor", title: "Threat actor", pattern: "actor-[a-z0-9-]{2,30}", normalise: "as the team names it, lower case", stix: "threat-actor", tags: "intel" },
  { id: "retail_customer", title: "Retail customer", pattern: "cust-\\d{6}", normalise: "cust- and six digits", stix: "identity", tags: "personal-data" },
];
const TYPES = `kind: types
types:
${META.map((m) => `  - { id: ${m.id}, title: ${m.title}, pattern: '${m.pattern}', normalise: '${m.normalise}', stix: [${m.stix}], tags: [${m.tags}] }`).join("\n")}
`;

interface Table { name: string; columns: [string, string][] }
interface Src { id: string; title: string; tables: Table[]; weight?: number; unit?: string; confirmed?: boolean }
const zones: Table[] = Array.from({ length: 14 }, (_, i) => ({ name: `zone_${String(i + 1).padStart(2, "0")}`, columns: [["client_ip", "ip"], ["dst_endpoint.ip", "ip"]] }));
const SOURCES: Src[] = [
  { id: "netlog", title: "Network log", tables: zones },
  { id: "cloud", title: "Cloud inventory", weight: 0.5, unit: "USD", tables: [{ name: "ec2_ips", columns: [["public_ip", "ip"], ["account_id", "aws_account"]] }] },
  { id: "dnsdb", title: "Domain database", tables: [{ name: "account_domains", columns: [["account_id", "aws_account"], ["domain", "domain"]] }] },
  { id: "crm", title: "Customer records", tables: [{ name: "customers", columns: [["account_id", "aws_account"], ["customerid", "retail_customer"], ["email", "email"]] }] },
  { id: "intel", title: "Intel feed (unconfirmed)", confirmed: false, tables: [{ name: "indicators", columns: [["email", "email"], ["actor", "actor"], ["url", "url"]] }] },
  { id: "sandbox", title: "Detonation sandbox", tables: [{ name: "detonations", columns: [["sha256", "file_hash"], ["actor", "actor"], ["c2_url", "url"]] }] },
  { id: "actor_kb", title: "Actor knowledge base", weight: 2, unit: "lookups", tables: [{ name: "actor_urls", columns: [["actor", "actor"], ["url", "url"]] }] },
];

const sourceText = (s: Src): string => `kind: source
id: ${s.id}
title: ${s.title}
connector: files
location: data
marking: "TLP:GREEN"
where: machine
cost: { weight: ${s.weight ?? 0}, unit: ${s.unit ?? "rows"} }
${s.confirmed === false ? "confirmed: false\n" : ""}purpose: "The ${s.id} source of the explorer-v2 fixture."
tables:
${s.tables.map((t) => `  - name: ${t.name}
    about: "One row per ${t.name} entry."
    file: ${t.name}.csv
    format: csv
    time_column: null
    columns:
${t.columns.map(([n, ty]) => `      - { name: ${n}, type: ${ty}, meaning: "The ${n}." }`).join("\n")}`).join("\n")}
`;

const INVENTORY = `kind: inventory
id: actor_kb
title: Actor list
holds: actor
scope: the actors the team tracks
complete: true
basis: every actor the team tracks
derived: false
`;

const pivot = (id: string, title: string, from: string, to: string, source: string, query: string, yields: string, extra = ""): { file: string; text: string } => ({
  file: `${id}.yaml`,
  text: `kind: pivots
pivots:
  - id: ${id}
    title: "${title}"
    from: ${from}
    to: ${to}
    source: ${source}
    query: "${query}"
    weight: null
${extra}    yields: { ${yields} }
`,
});

/** The fixture's pivot files, one per pivot, in the order given. */
export const V2_PIVOTS: { file: string; text: string }[] = [
  pivot("ip_to_aws_account", "The cloud account that holds the address", "ip", "aws_account", "cloud", "select account_id from ec2_ips where public_ip = {value}", "account_id: aws_account"),
  pivot("aws_account_to_domain", "The domains of the account", "aws_account", "domain", "dnsdb", "select domain from account_domains where account_id = {value}", "domain: domain", "    evidence: tool-name\n"),
  pivot("aws_account_to_customer", "The customer of the account", "aws_account", "retail_customer", "crm", "select customerid from customers where account_id = {value}", "customerid: retail_customer"),
  pivot("email_to_customer", "The customer with the email", "email", "retail_customer", "crm", "select customerid from customers where email = {value}", "customerid: retail_customer"),
  pivot("email_to_actor", "The actor and url the email is tied to", "email", "actor", "intel", "select actor, url from indicators where email = {value}", "actor: actor, url: url"),
  pivot("file_hash_to_actor", "The actor that detonated the file", "file_hash", "actor", "sandbox", "select actor from detonations where sha256 = {value}", "actor: actor"),
  pivot("actor_to_urls", "The urls of the actor", "actor", "actor", "actor_kb", "select actor, url from actor_urls where actor = {value}", "actor: actor, url: url", "    inventory: actor_kb\n"),
];

export interface V2FixtureOptions {
  /** Write the pivot files in reverse order, under names that load last-first. */
  reverse?: boolean;
  /** Leave out the data folders (planning must never open a source). */
  noData?: boolean;
  /** Replace a pivot file's text (by pivot id). */
  edit?: Record<string, (text: string) => string>;
}

/** Writes the R18 root into `root` (created if missing) and returns it. */
export function writeExplorerV2Fixture(root: string, opts: V2FixtureOptions = {}): string {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "types.yaml"), TYPES);
  for (const s of SOURCES) {
    const dir = join(root, "sources", s.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "source.yaml"), sourceText(s));
    if (opts.noData !== true) mkdirSync(join(dir, "data"), { recursive: true });
  }
  mkdirSync(join(root, "inventories"), { recursive: true });
  writeFileSync(join(root, "inventories", "actor_kb.yaml"), INVENTORY);
  const pivots = opts.reverse === true ? [...V2_PIVOTS].reverse() : V2_PIVOTS;
  mkdirSync(join(root, "pivots"), { recursive: true });
  pivots.forEach((p, i) => {
    const id = p.file.replace(/\.yaml$/, "");
    writeFileSync(join(root, "pivots", `${String(i).padStart(2, "0")}-${p.file}`), opts.edit?.[id]?.(p.text) ?? p.text);
  });
  return root;
}
