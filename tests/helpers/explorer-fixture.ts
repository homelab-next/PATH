// SPDX-License-Identifier: Apache-2.0
// The route explorer's test root (ruling R17): five types, one `files` source per table, and pivots whose rows yield several types at
// once. Every value is synthetic. The caller gives the folder and removes it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TYPES = `kind: types
types:
  - { id: address, title: Address, pattern: '(?:\\d{1,3}\\.){3}\\d{1,3}' }
  - { id: email, title: Email, pattern: '[a-z.]{1,40}@example\\.net' }
  - { id: host, title: Host, pattern: 'ws-\\d{1,4}' }
  - { id: account, title: Account, pattern: '[a-z]\\.[a-z]{2,20}' }
  - { id: name, title: Name, pattern: '[A-Z][a-z]{1,20} [A-Z][a-z]{1,20}' }
`;

const source = (id: string, title: string, table: string, columns: [string, string][], confirmed = true): string => `kind: source
id: ${id}
title: ${title}
connector: files
location: data
marking: "TLP:GREEN"
where: machine
cost: { weight: 0, unit: rows }
${confirmed ? "" : "confirmed: false\n"}purpose: "The ${table} table of the explorer fixture."
tables:
  - name: ${table}
    about: "One row per ${table.replace(/s$/, "")}."
    file: ${table}.csv
    format: csv
    time_column: null
    columns:
${columns.map(([n, t]) => `      - { name: ${n}, type: ${t}, meaning: "The ${n}." }`).join("\n")}
`;

/** The fixture's pivot files, one per pivot, in the order given (a test may reverse it to load them in another order). */
export const FIXTURE_PIVOTS: { file: string; text: string }[] = [
  { file: "address_to_host.yaml", text: `kind: pivots
pivots:
  - id: address_to_host
    title: "The host and its user, by address"
    from: address
    to: host
    source: hosts
    query: "select hostname, user from hosts where ip = {value}"
    weight: 0
    empty_means: not-seen
    yields: { hostname: host, user: account }
` },
  { file: "email_to_user.yaml", text: `kind: pivots
pivots:
  - id: email_to_user
    title: "The account and display name, by email"
    from: email
    to: account
    source: users
    query: "select user, display from users where mail = {value}"
    weight: 0
    empty_means: not-seen
    yields: { user: account, display: name }
` },
  { file: "host_to_users.yaml", text: `kind: pivots
pivots:
  - id: host_to_users
    title: "The accounts that signed in to the host"
    from: host
    to: account
    source: hosts
    query: "select user from hosts where hostname = {value}"
    weight: 3
    empty_means: not-seen
    yields: { user: account }
` },
  { file: "account_to_email.yaml", text: `kind: pivots
pivots:
  - id: account_to_email
    title: "The account's mail address"
    from: account
    to: email
    source: mail
    query: "select mail from mail where user = {value}"
    weight: 0
    empty_means: not-seen
    yields: { mail: email }
` },
  { file: "name_to_account.yaml", text: `kind: pivots
pivots:
  - id: name_to_account
    title: "The account with the display name"
    from: name
    to: account
    source: names
    query: "select user from names where display = {value}"
    weight: 0
    empty_means: not-seen
    yields: { user: account }
` },
];

export interface FixtureOptions {
  /** Write the pivot files in reverse order, under names that load last-first. */
  reverse?: boolean;
  /** Leave out the data folders (planning must never open a source). */
  noData?: boolean;
}

/** Writes the R17 root into `root` (created if missing) and returns it. */
export function writeExplorerFixture(root: string, opts: FixtureOptions = {}): string {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "types.yaml"), TYPES);
  const sources: [string, string][] = [
    ["hosts", source("hosts", "Host table", "hosts", [["ip", "address"], ["hostname", "host"], ["user", "account"]])],
    ["users", source("users", "User table", "users", [["user", "account"], ["mail", "email"], ["display", "name"]])],
    ["mail", source("mail", "Mail table", "mail", [["user", "account"], ["mail", "email"]])],
    ["names", source("names", "Name table (unconfirmed)", "names", [["display", "name"], ["user", "account"]], false)],
  ];
  for (const [id, text] of sources) {
    const dir = join(root, "sources", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "source.yaml"), text);
    if (opts.noData !== true) mkdirSync(join(dir, "data"), { recursive: true });
  }
  const pivots = opts.reverse === true ? [...FIXTURE_PIVOTS].reverse() : FIXTURE_PIVOTS;
  mkdirSync(join(root, "pivots"), { recursive: true });
  // a numeric prefix sets the load order (the registry walks names sorted)
  pivots.forEach((p, i) => writeFileSync(join(root, "pivots", `${String(i).padStart(2, "0")}-${p.file}`), p.text));
  return root;
}
