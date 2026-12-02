// SPDX-License-Identifier: Apache-2.0
// How many rows the evidence tables hold at most (a pure function of the parameters) and the caps on them (slice 24, rulings R4 and R13). The counts are UPPER
// BOUNDS the background's real rows never pass; a build over a cap is refused before anything is made.
import type { SynthParams } from "../params";

/** Each table's cap per build. */
export const EVIDENCE_LIMITS = { remote_sessions: 40000, host_artifacts: 20000, exhibits: 64 } as const;
/** The three tables together hold at most this many rows (less than the sum of their caps). */
export const EVIDENCE_TOTAL_MAX = 50_000;
/** Every exhibit has exactly this many copies (two rows). */
export const COPIES_PER_EXHIBIT = 2;
/** A host has at most this many exhibits (an original and, after a re-imaging, a newer one), each with its copies. */
export const EXHIBITS_PER_HOST_MAX = 2;
/** Room the exhibit table keeps for the storylines' own rows (a few exhibits with their copies, a twin, a tampered copy). */
export const STORY_EXHIBIT_ROWS = 32;
/** An evidence storyline writes at most this many exhibits (each with its two copies); a host holds at most EXHIBITS_PER_HOST_MAX of them. */
export const EXHIBITS_PER_STORYLINE_MAX = 4;
/** The hosts the background has examined: a handful of admin machines, more on a larger company, at most eight. */
export const BACKGROUND_EXHIBIT_HOSTS = (p: SynthParams): number => Math.min(8, Math.max(3, Math.floor(p.hosts / 8)));
/** The share of people who work from outside (their own remote sessions), and the sessions a day each makes at volume 1 (a weekday). */
export const REMOTE_WORKER_SHARE = 0.3;
export const REMOTE_RATE = 0.6;
/** A worker's own rate is REMOTE_RATE times one of these (occasional to heavy), so people's session counts are spread, never alike. */
export const REMOTE_MULTIPLIERS: readonly number[] = Object.freeze([0.04, 0.08, 0.13, 0.25, 1, 2]);
/** Administrators (one a twenty users, rounded up) and the sessions a day each makes at volume 1 (a weekday). */
export const ADMIN_RATE = 2.5;
/** The artifacts a server and a workstation make a day at volume 1 (a server also clears its logs once a week). */
export const SERVER_ARTIFACT_RATE = 1.2;
export const WORKSTATION_ARTIFACT_RATE = 0.12;
/** A server's own artifact rate is SERVER_ARTIFACT_RATE times one of these (a quiet host to a busy one; their mean is 1), and its share of the administrators' sessions is one of them too. */
export const SERVER_MULTIPLIERS: readonly number[] = Object.freeze([0.15, 0.4, 0.8, 1, 1.45, 2.2]);
/** The artifacts around each examined exhibit the generator adds (so a host has work before and after its imaging). */
export const EXHIBIT_EXTRAS = 18;

export interface EvidenceCounts { remote_sessions: number; host_artifacts: number; exhibits: number }

export const serverCount = (p: SynthParams): number => Math.max(3, Math.floor(p.hosts / 10));
export const adminCount = (p: SynthParams): number => Math.ceil(p.users / 20);

/** The most rows each evidence table holds. */
export function evidenceCounts(p: SynthParams): EvidenceCounts {
  const workers = Math.ceil(REMOTE_WORKER_SHARE * p.users);
  const perDay = workers * Math.ceil(REMOTE_RATE * Math.max(...REMOTE_MULTIPLIERS) * p.volume) + adminCount(p) * Math.ceil(ADMIN_RATE * p.volume);
  const servers = serverCount(p), workstations = p.hosts - servers;
  const artifactsPerDay = servers * (Math.ceil(SERVER_ARTIFACT_RATE * Math.max(...SERVER_MULTIPLIERS) * p.volume) + 1) + workstations * Math.ceil(WORKSTATION_ARTIFACT_RATE * p.volume);
  const examined = BACKGROUND_EXHIBIT_HOSTS(p);
  return {
    remote_sessions: perDay * p.days,
    host_artifacts: artifactsPerDay * p.days + examined * EXHIBITS_PER_HOST_MAX * EXHIBIT_EXTRAS,
    exhibits: examined * EXHIBITS_PER_HOST_MAX * COPIES_PER_EXHIBIT + STORY_EXHIBIT_ROWS,
  };
}

/** The refusal sentence for counts over a cap (a table's, then the three together), or null. */
export function evidenceCapProblem(c: EvidenceCounts): string | null {
  for (const k of Object.keys(EVIDENCE_LIMITS) as (keyof typeof EVIDENCE_LIMITS)[]) {
    if (c[k] > EVIDENCE_LIMITS[k]) return `the evidence build would hold ${c[k]} ${k}, over the limit of ${EVIDENCE_LIMITS[k]}; take fewer days, users or hosts, or less volume`;
  }
  const total = c.remote_sessions + c.host_artifacts + c.exhibits;
  if (total > EVIDENCE_TOTAL_MAX) return `the evidence build would hold ${total} rows in its three tables, over the total limit of ${EVIDENCE_TOTAL_MAX}; take fewer days, users or hosts, or less volume`;
  return null;
}

/** The refusal for parameters whose evidence tables would pass a cap, or null (also null for a build without evidence). */
export function evidenceRefusal(p: SynthParams): string | null {
  return p.evidence === true ? evidenceCapProblem(evidenceCounts(p)) : null;
}
