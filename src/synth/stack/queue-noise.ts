// SPDX-License-Identifier: Apache-2.0
// The queue's background (slice 18): the dull activity that trips the queue-level rules (level 8 and up) a storyline fires,
// so that no such rule fires only on a storyline. Six lines, each a rule and the routine that trips it (a package build's
// installer run from /tmp, a monitoring job's expired password, an onboarding's group change, the deployment agent's encoded
// command, a deployment key signing in from a build service outside, a backup's upload to outside storage), and a top-up
// that gives each Sysmon custom rule and Suricata's queue-level alert two background alerts a period when the period's own
// background has fewer. Their rows come from the event-kind renderers, as every archive row does.
// Each line draws which days from stream(seed, "stack:noise:queue:<line>:days") and a day's rows from
// stream(seed, "stack:noise:queue:<line>:<day>"), never from a v0.6.2 stream, so the v0.6.2 background is unchanged.
// An event is a burst: BURST_MIN to BURST_MAX alerts on one host within two hours (sizes and offsets from stream(seed,
// "stack:noise:queue:<line>:burst:<day>")), as a storyline's are, so that an item's size does not tell true from false.
// Every value is invented: /tmp/build-<4 hex>/install.sh, C:\Programs\ExampleDeploy\deployagent.exe, deploy.corp.example.
import type { Company, External, Host } from "../company";
import { dayStart } from "../params";
import { backgroundSessions, sessionLagS } from "../evidence/noise";
import { stream, type Rng } from "../rng";
import type { Row } from "../tables";
import { renderKind, type Fields, type KindContext } from "./kinds";
import { QUEUE_LEVEL } from "./queue";
import { baseArchive, FALSE_ALERTS, FALSE_POSITIVES, worldOf } from "./noise";
import { isWindowsHost, serverRole, type StackWorld } from "./world";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;

/** The least number of background alerts a period every queue-level rule has. */
export const QUEUE_MIN_PER_RULE = 2;

/** Who a queue line is counted over. */
export type QueueMembers = "linux_servers" | "windows_servers" | "workstations" | "bak_file_servers" | "once";
export interface QueueLine {
  name: string; rule: string; members: QueueMembers; rate: number; disposition: "fp" | "benign-tp";
  /** Whether a change request covers its rows (the ITSM source writes them): one change a burst, its window round the burst. */
  covered: boolean;
}

/** An event is a burst of this many alerts at least, and at most, on one host within BURST_SPAN. */
export const BURST_MIN = 2;
export const BURST_MAX = 4;
export const BURST_SPAN = 2 * HOUR;

/** The queue's lines (global constraints, the queue-lines table). A line's events a period: max(2, round(rate × members × volume × days)); each event is a burst of BURST_MIN to BURST_MAX alerts. */
export const QUEUE_LINES: readonly QueueLine[] = Object.freeze([
  { name: "q.tmp_exec", rule: "100310", members: "linux_servers", rate: 0.01, disposition: "fp", covered: false },
  { name: "q.ssh_burst", rule: "100402", members: "linux_servers", rate: 0.004, disposition: "fp", covered: false },
  { name: "q.group_add", rule: "100104", members: "windows_servers", rate: 0.05, disposition: "benign-tp", covered: true },
  { name: "q.encoded", rule: "100213", members: "workstations", rate: 0.004, disposition: "benign-tp", covered: true },
  { name: "q.ssh_outside", rule: "100404", members: "once", rate: 0.5, disposition: "benign-tp", covered: true },
  { name: "q.big_upload", rule: "100702", members: "bak_file_servers", rate: 0.1, disposition: "benign-tp", covered: true },
  // the same rule as q.encoded from a user's own tool, no change request: false, so rule 100213 does not mean benign
  { name: "q.encoded_fp", rule: "100213", members: "workstations", rate: 0.003, disposition: "fp", covered: false },
].map((l) => Object.freeze(l as QueueLine)));

/** The rules the top-up holds at QUEUE_MIN_PER_RULE background alerts a period: the Sysmon custom rules and Suricata's alert at level 9 or 12. */
export const TOPUP_RULES: readonly string[] = Object.freeze(["100210", "100211", "100212", "100610"]);
/** The top-up's line for a rule: its rows are origin `q.topup.<rule>`, disposition fp. */
export const topUpLine = (rule: string): string => `q.topup.${rule}`;

// ---- the test seam: a build without the queue --------------------------------------------------------------------------

const LEFT_OUT = new WeakSet<Company>();
/** Test-only (buildSynth's `{ queue: false }`): this company's archive gets no queue line and no top-up, as v0.6.2's did. */
export function leaveOutQueue(c: Company): void { LEFT_OUT.add(c); }
/** Whether the company's lake is built with the queue's background. */
export const hasQueue = (c: Company): boolean => !LEFT_OUT.has(c);

// ---- the storylines' quiet ------------------------------------------------------------------------------------------------

const QUIET = new WeakMap<Company, (row: Row, day: number) => boolean>();
/**
 * The storylines' quiet, as placeStorylines knows it: whether it takes an archive row of a day out of the lake. The top-up counts
 * only the background alerts the quiet leaves (ruling K5) and writes none it would take out, so it must be told before it counts.
 */
export function quietQueue(c: Company, drops: (row: Row, day: number) => boolean): void {
  if (TOPUPS.has(c)) throw new Error("the queue's top-up was counted before the storylines' quiet was known");
  QUIET.set(c, drops);
}
const quieted = (c: Company, row: Row, day: number): boolean => QUIET.get(c)?.(row, day) ?? false;

// ---- members and quotas ---------------------------------------------------------------------------------------------------

function membersOf(w: StackWorld, m: QueueMembers): Host[] {
  switch (m) {
    case "linux_servers": return w.hosts.filter((h) => h.role === "server" && !isWindowsHost(h));
    case "windows_servers": return w.hosts.filter((h) => h.role === "server" && isWindowsHost(h));
    case "workstations": return w.hosts.filter((h) => h.role === "workstation");
    case "bak_file_servers": return w.hosts.filter((h) => ["bak", "file"].includes(serverRole(h) ?? ""));
    case "once": return [];
  }
}
const memberCount = (c: Company, l: QueueLine): number => (l.members === "once" ? 1 : membersOf(worldOf(c), l.members).length);

/** A line's events in the company's period: max(QUEUE_MIN_PER_RULE, round(rate × members × volume × days)), none when it has no member. */
export function queueQuota(c: Company, l: QueueLine): number {
  const m = memberCount(c, l);
  const rate = c.params.evidence === true && l.name === "q.encoded" ? l.rate * EVIDENCE_ENCODED_FACTOR : l.rate;
  return m === 0 ? 0 : Math.max(QUEUE_MIN_PER_RULE, Math.round(rate * m * c.params.volume * c.params.days));
}
/** An evidence build runs the deployment tooling (script runs, the line q.encoded) this many times as often as the plain build's rate, so its background has runs enough that no storyline run is the only one of its host, hour or lag. */
export const EVIDENCE_ENCODED_FACTOR = 5;
/** The share of an evidence build's script-run events that follow a remote desktop logon of an administrator on the host (a storyline's runs always do). */
export const LINKED_RUN_SHARE = 0.6;

const daysStream = (c: Company, line: string): Rng => stream(c.params.seed, `stack:noise:queue:${line}:days`);
const dayStream = (c: Company, line: string, day: number): Rng => stream(c.params.seed, `stack:noise:queue:${line}:${day}`);

const burstStream = (c: Company, line: string, day: number): Rng => stream(c.params.seed, `stack:noise:queue:${line}:burst:${day}`);
/** The alerts of each of a line's events on a day (BURST_MIN to BURST_MAX), in the order of the day's events. */
export function queueBurstSizes(c: Company, l: QueueLine, day: number): number[] {
  const n = queueLineDays(c, l).filter((d) => d === day).length;
  const r = burstStream(c, l.name, day);
  return Array.from({ length: n }, () => r.int(BURST_MIN, BURST_MAX));
}
/** A line's alerts in the whole period: its events' burst sizes added up. */
export function queueLineAlerts(c: Company, l: QueueLine): number {
  let n = 0;
  for (let d = 0; d < c.params.days; d++) n += queueBurstSizes(c, l, d).reduce((a, b) => a + b, 0);
  return n;
}

/** The day of each of a line's events in the period, in the order drawn. */
export function queueLineDays(c: Company, l: QueueLine): number[] {
  const r = daysStream(c, l.name);
  return Array.from({ length: queueQuota(c, l) }, () => r.int(0, c.params.days - 1));
}

/** A line's one counterpart outside for the period, drawn after its days: a benign build service, a benign storage site. */
function standingExternal(c: Company, l: QueueLine): External {
  const r = daysStream(c, l.name);
  for (let i = queueQuota(c, l); i > 0; i--) r.int(0, c.params.days - 1);
  const kind = l.name === "q.big_upload" ? "storage" : "saas";
  const benign = c.externals.filter((e) => e.verdict === "benign");
  const fit = benign.filter((e) => e.kind === kind);
  return r.pick(fit.length > 0 ? fit : benign.length > 0 ? benign : c.externals);
}

// ---- the lines' rows -----------------------------------------------------------------------------------------------------

const workHours = (r: Rng, base: number): number => base + r.int(7 * HOUR, 19 * HOUR - 1);
const anyTime = (r: Rng, base: number): number => base + r.int(0, DAY - 1);
/** The deployment agent's encoded command: a fixed synthetic text, base64. */
const DEPLOY_COMMAND = btoa("inventory --from https://deploy.corp.example/agents/inventory --report");
const DEPLOY_AGENT = "C:\\Programs\\ExampleDeploy\\deployagent.exe";
/** The deployment tooling of an evidence build: the run the evidence storylines plant, as the background shows it too (same image, parent, command shape and payload). */
const SCRIPT_RUN = "C:\\Programs\\ExampleDeploy\\scriptrun.exe";
const SCRIPT_RUN_PARENT = "C:\\Programs\\ExampleDeploy\\deploy-agent.exe";
const SCRIPT_RUN_COMMAND = `scriptrun.exe -nop -e ${btoa("deploy.corp.example/agents/patch-check")} --from https://deploy.corp.example/agents/patch-check`;
/** A user's own reporting tool and its encoded command: a fixed synthetic text, base64. */
const REPORT_TOOL = "C:\\Programs\\ExampleTools\\reportgen.exe";
const REPORT_COMMAND = btoa("report --format csv --out C:\\Temp\\report.csv");
/** The account a package build and a deployment run as, and the one a monitoring job signs in with. */
const BUILD_ACCOUNT = "s.deploy";
const MONITOR_ACCOUNT = "s.scanner";

/** The day's background sessions a script run may follow: an administrator's successful remote desktop session on a Windows workstation (its logon event is in the archive). */
function daySessionsToLink(c: Company, day: number, workstations: Host[]): Row[] {
  const win = new Set(workstations.filter(isWindowsHost).map((h) => h.name));
  const admins = new Set(c.users.filter((u) => u.role === "admin").map((u) => u.account));
  return backgroundSessions(c, day).filter((s) => s.protocol === "rdp" && s.auth_result === "success" && win.has(String(s.dst_host)) && admins.has(String(s.src_account)));
}

function lineRows(c: Company, l: QueueLine, day: number, events: number): Row[] {
  if (events === 0) return [];
  const w = worldOf(c);
  const r = dayStream(c, l.name, day);
  const ctx: KindContext = { world: w, company: c, rng: r };
  const base = dayStart(c.params, day);
  const out: Row[] = [];
  const emit = (kind: string, at: number, agent: string, f: Fields): void => { out.push(...renderKind(kind, at, agent, f, ctx)); };
  const people = c.users.filter((u) => u.role !== "service");
  const admins = c.users.filter((u) => u.role === "admin");
  const staff = c.users.filter((u) => u.role === "staff");
  const hosts = membersOf(w, l.members);
  const workstations = membersOf(w, "workstations");
  // each event is a burst: its alerts' times, the first as the line draws it, the rest within the burst's span (a fresh stream)
  const sizes = queueBurstSizes(c, l, day);
  const b = burstStream(c, l.name, day);
  for (let k = 0; k < sizes.length; k++) b.int(BURST_MIN, BURST_MAX);
  const burst = (first: number, n: number): number[] =>
    [first, ...Array.from({ length: n - 1 }, () => first + b.int(MINUTE, BURST_SPAN - 15 * MINUTE)).sort((x, y) => x - y)];
  for (let i = 0; i < events; i++) {
    const n = sizes[i]!;
    switch (l.name) {
      case "q.tmp_exec": {
        // a package build unpacks its installer under /tmp and runs it, a few times in a row
        const h = r.pick(hosts);
        for (const at of burst(base + r.int(0, DAY - BURST_SPAN - 1), n)) {
          const dir = `/tmp/build-${r.hex(4)}`;
          emit("auditd.execve", at, h.name, { user: BUILD_ACCOUNT, exe: `${dir}/install.sh`, argv: `${dir}/install.sh --prefix /opt/example`, cwd: dir, rule: 100310 });
        }
        break;
      }
      case "q.ssh_burst": {
        // a monitoring job whose password expired: eight failures from one internal host within ten minutes, then the burst rule; it retries
        const h = r.pick(hosts);
        const from = r.pick([w.manager.ip, ...hosts.filter((x) => x.name !== h.name).map((x) => x.ip)]);
        for (let at of burst(base + r.int(0, DAY - BURST_SPAN - 1), n)) {
          for (let k = 0; k < 8; k++) {
            emit("sshd.failed", at, h.name, { user: MONITOR_ACCOUNT, ip: from, method: "password" });
            at += r.int(55_000, 70_000);
          }
          emit("sshd.failed", at, h.name, { user: MONITOR_ACCOUNT, ip: from, method: "password", rule: 100402 });
        }
        break;
      }
      case "q.group_add": {
        // an administrator onboards members of staff to a share's read group, one after another
        const h = r.pick(hosts);
        const by = r.pick(admins.length > 0 ? admins : people);
        for (const at of burst(workHours(r, base), n)) {
          const member = r.pick(staff.length > 0 ? staff : people);
          const dept = member.groups.find((g) => g !== "all-staff" && g !== "admins") ?? "staff";
          emit("winsec.group_member_added", at, h.name, { subject_user: by.account, member: member.account, group: `fs-${dept}-read` });
        }
        break;
      }
      case "q.encoded": {
        // the deployment agent runs its inventory with an encoded command line, again as it retries
        const h = r.pick(hosts);
        if (c.params.evidence === true) {
          // an evidence build: the deployment tooling the evidence storylines show (scriptrun, launched by deploy-agent, an encoded command that fetches a report) runs
          // as ordinary background, by an administrator or a service account at any hour (own stream, so nothing else moves)
          const e = stream(c.params.seed, `stack:evidence:deploy-runs:${day}`);
          const who = [...admins, ...c.users.filter((u) => u.role === "service")];
          const user = e.pick(who.length > 0 ? who : people).account;
          let first = e.chance(0.6) ? workHours(e, base) : base + e.int(0, DAY - BURST_SPAN - 1);
          let host = h.name, runAs = user;
          // some events follow the logon of an administrator on a Windows workstation (as a storyline's do), after a lag from the storylines' own distribution (own stream)
          const link = stream(c.params.seed, `stack:evidence:deploy-links:${day}:${i}`);
          const logons = daySessionsToLink(c, day, workstations);
          if (logons.length > 0 && link.chance(LINKED_RUN_SHARE)) {
            const s0 = link.pick(logons);
            const start = Date.parse(String(s0.start));
            const lag = sessionLagS(link, Math.floor((base + DAY - BURST_SPAN - 1 - start) / 1000));
            if (lag !== null) { first = start + lag * 1000 + link.int(0, 999); host = String(s0.dst_host); runAs = String(s0.src_account); }
          }
          for (const at of burst(first, n)) {
            emit("sysmon.process_create", at, host, { image: SCRIPT_RUN, command_line: SCRIPT_RUN_COMMAND, parent_image: SCRIPT_RUN_PARENT, user: runAs });
          }
          break;
        }
        for (const at of burst(workHours(r, base), n)) {
          emit("sysmon.process_create", at, h.name, {
            image: DEPLOY_AGENT, command_line: `"${DEPLOY_AGENT}" -enc ${DEPLOY_COMMAND}`, parent_image: "C:\\System\\services.exe", user: h.owner,
          });
        }
        break;
      }
      case "q.encoded_fp": {
        // a user's own reporting tool runs with an encoded command line, a few times while they work: no change request authorises it
        const h = r.pick(hosts);
        for (const at of burst(workHours(r, base), n)) {
          emit("sysmon.process_create", at, h.name, {
            image: REPORT_TOOL, command_line: `"${REPORT_TOOL}" -enc ${REPORT_COMMAND}`, parent_image: "C:\\System\\explorer.exe", user: h.owner,
          });
        }
        break;
      }
      case "q.ssh_outside": {
        // the deployment key signs in to the web front from the build service outside, in working hours, a few times in a row
        const e = standingExternal(c, l);
        for (const at of burst(workHours(r, base), n)) emit("sshd.accepted", at, w.dmz.web.name, { user: BUILD_ACCOUNT, ip: e.address, method: "publickey" });
        break;
      }
      case "q.big_upload": {
        // a night's backup upload to the storage service outside, from a backup or file server or, now and then, a workstation's own sync
        const e = standingExternal(c, l);
        const h = workstations.length > 0 && r.next() < 0.4 ? r.pick(workstations) : r.pick(hosts);
        for (const at of burst(base + r.int(0, 5 * HOUR - 1), n)) {
          const out_ = r.int(2_000, 60_000) * 1_000_000 + r.int(0, 999_999), in_ = r.int(1_000_000, 5_000_000);
          emit("sensor.connection", at, h.name, {
            src_ip: h.ip, dst_ip: e.address, dst_port: 443, bytes_out: out_, bytes_in: in_, pkts_out: Math.ceil(out_ / 1200), pkts_in: Math.ceil(in_ / 1200),
            duration_s: r.int(1800, 7200), conn_state: "SF",
          });
        }
        break;
      }
      default: throw new Error(`no rows are made for queue line ${l.name}`);
    }
  }
  return out;
}

// ---- the top-up ---------------------------------------------------------------------------------------------------------

/**
 * The days on which the mess may cut a sensor's rows (its six-hour gap starts between 07:00 and 13:00 of a day of the
 * middle third: mess.ts), so a Suricata alert there may not reach the lake.
 */
function gapDays(c: Company): { lo: number; hi: number } {
  const lo = Math.floor(c.params.days / 3);
  return { lo, hi: Math.max(lo, Math.ceil((2 * c.params.days) / 3) - 1) };
}
/** The sites whose sensor's rows reach the lake: every site but the last, whose sensor never connected. */
const sensedSites = (c: Company): Set<string> => new Set(c.sites.slice(0, -1).map((s) => s.id));

/** Whether a background archive row of a day is a queue alert of a top-up rule that neither the mess nor the storylines' quiet drops. */
function counts(c: Company, row: Row, day: number): string | null {
  const rule = String(row.rule_id);
  if (!TOPUP_RULES.includes(rule) || Number(row.rule_level) < QUEUE_LEVEL) return null;
  if (quieted(c, row, day)) return null;
  if (rule !== "100610") return rule;
  const w = worldOf(c);
  const sensor = w.sensors.find((s) => s.name === row.agent_name);
  if (sensor === undefined || !sensedSites(c).has(sensor.site)) return null;
  const hour = (Date.parse(String(row.event_timestamp)) - dayStart(c.params, day)) / HOUR;
  const { lo, hi } = gapDays(c);
  return day >= lo && day <= hi && hour >= 7 && hour < 19 ? null : rule;
}

export interface TopUp { background: number; added: number }
const TOPUPS = new WeakMap<Company, Record<string, TopUp>>();
/**
 * For each top-up rule, the background alerts the v0.6.2 lines give it in the period (those the mess cannot drop; counted day by
 * day until every rule has QUEUE_MIN_PER_RULE, so a large company reads a day or two) and how many the top-up adds.
 */
export function topUp(c: Company): Record<string, TopUp> {
  let t = TOPUPS.get(c);
  if (t !== undefined) return t;
  const seen: Record<string, number> = Object.fromEntries(TOPUP_RULES.map((r) => [r, 0]));
  for (let d = 0; d < c.params.days && TOPUP_RULES.some((r) => seen[r]! < QUEUE_MIN_PER_RULE); d++) {
    for (const row of baseArchive(c, d)) { const r = counts(c, row, d); if (r !== null) seen[r]!++; }
  }
  t = Object.fromEntries(TOPUP_RULES.map((r) => [r, { background: seen[r]!, added: Math.max(0, QUEUE_MIN_PER_RULE - seen[r]!) }]));
  TOPUPS.set(c, t);
  return t;
}

/** The day of each of a top-up's rows: any day for Sysmon, a day the sensor gap cannot fall on for Suricata. */
function topUpDays(c: Company, rule: string): number[] {
  const n = topUp(c)[rule]!.added;
  if (n === 0) return [];
  const r = daysStream(c, topUpLine(rule));
  const { lo, hi } = gapDays(c);
  const all = Array.from({ length: c.params.days }, (_, d) => d);
  const days = rule === "100610" ? all.filter((d) => d < lo || d > hi) : all;
  return Array.from({ length: n }, () => r.pick(days));
}

function topUpRows(c: Company, rule: string, day: number, events: number): Row[] {
  if (events === 0) return [];
  const r = dayStream(c, topUpLine(rule), day);
  const ctx: KindContext = { world: worldOf(c), company: c, rng: r };
  const base = dayStart(c.params, day);
  const out: Row[] = [];
  for (let i = 0; i < events; i++) {
    // a row the storylines' quiet would take out is drawn again (a few times at most), so the top-up's rows reach the lake
    const before = out.length;
    for (let tries = 0; tries < 8 && (tries === 0 || quieted(c, out[out.length - 1]!, day)); tries++) {
      out.length = before;
      topUpRow(c, rule, r, ctx, base, out);
    }
  }
  return out;
}

/** One top-up row of a rule, drawn from `r`, pushed to `out`. */
function topUpRow(c: Company, rule: string, r: Rng, ctx: KindContext, base: number, out: Row[]): void {
  const w = ctx.world;
  if (rule === "100610") {
      // a Suricata false alert of severity 2 (level 9), as the net.alert line writes one, from a host whose sensor is connected
      const sensed = sensedSites(c);
      const net = w.hosts.filter((h) => sensed.has(h.site));
      const h = r.pick(net);
      const e = r.pick(c.externals);
      const a = FALSE_ALERTS.find((x) => x.severity === 2)!;
      const at = h.role === "server" ? anyTime(r, base) : workHours(r, base);
      out.push(...renderKind("suricata.alert", at, h.name, { src_ip: h.ip, dst_ip: e.address, dst_port: 80, signature: a.signature, category: a.category, severity: a.severity }, ctx));
    } else {
      // a Sysmon custom rule's false positive, as the archive's own are written
      const windows = w.hosts.filter((h) => h.role === "workstation" || (h.role === "server" && isWindowsHost(h)));
      const h = r.pick(windows);
      const b = FALSE_POSITIVES.find((x) => String(x.rule) === rule)!.bin(h.owner);
      const ws = h.role === "workstation";
      out.push(...renderKind("sysmon.process_create", ws ? workHours(r, base) : anyTime(r, base), h.name,
        { image: b.image, command_line: b.command_line, parent_image: b.parent_image, rule: Number(rule), ...(ws ? { user: h.owner } : {}) }, ctx));
  }
}

/**
 * The queue's archive rows of one day, each with its line (the origin a triage truth reads): every line's events of the day in
 * QUEUE_LINES order, then the top-ups'. None for a company built without the queue. A pure function of its arguments.
 */
export function queueLineRows(c: Company, day: number): { line: string; row: Row }[] {
  if (!hasQueue(c)) return [];
  const out: { line: string; row: Row }[] = [];
  for (const l of QUEUE_LINES) {
    const n = queueLineDays(c, l).filter((d) => d === day).length;
    for (const row of lineRows(c, l, day, n)) out.push({ line: l.name, row });
  }
  for (const rule of TOPUP_RULES) {
    const n = topUpDays(c, rule).filter((d) => d === day).length;
    for (const row of topUpRows(c, rule, day, n)) out.push({ line: topUpLine(rule), row });
  }
  return out;
}
