// SPDX-License-Identifier: Apache-2.0
// How many rows the org tables hold (a pure function of the parameters) and the caps on them (slice 22, R9). A build over a cap is refused
// before anything is made.
import type { SynthParams } from "../params";

/** Each table's cap per build. */
export const ORG_LIMITS = { hr_events: 5000, helpdesk_tickets: 20000, org_entitlements: 40000 } as const;
/** The HR events a month at 200 users, each scaled by users/200, by volume and by days/30, with a floor of one of each kind. */
export const HR_RATES = { join: 6, move: 6, notice: 4, leave: 4, leave_of_absence: 4 } as const;
/** Helpdesk tickets a user a month at volume 1. */
export const TICKETS_PER_USER_MONTH = 1.5;
/** A person holds at most this many entitlements by the role matrix. */
export const MAX_ROLE_ENTITLEMENTS = 8;
/** Excess and dormant grants, as a share of users (at least one each). */
export const EXCESS_SHARE = 0.015;
export const DORMANT_SHARE = 0.02;
/** Background holders of the `mfa-exempt` grant (a ticket-backed exemption from the sign-in code prompt), as a share of users (at least one). */
export const MFA_EXEMPT_SHARE = 0.02;

export interface OrgCounts {
  join: number; move: number; notice: number; leave: number; leave_of_absence: number;
  /** The most rows hr_events holds: each notice and each leave of absence is followed by a row (a leave or a return). */
  hr_events: number;
  tickets_a_day: number;
  /** The tickets of the period, with one covering ticket for each excess grant. */
  helpdesk_tickets: number;
  /** The most rows org_entitlements holds. */
  org_entitlements: number;
  excess: number; dormant: number; mfa_exempt: number;
}

const scale = (p: SynthParams): number => (p.users / 200) * p.volume * (p.days / 30);
const rated = (rate: number, p: SynthParams): number => Math.max(1, Math.round(rate * scale(p)));

/** The counts of an org build's tables. */
export function orgCounts(p: SynthParams): OrgCounts {
  const join = rated(HR_RATES.join, p), move = rated(HR_RATES.move, p), notice = rated(HR_RATES.notice, p), leave = rated(HR_RATES.leave, p), loa = rated(HR_RATES.leave_of_absence, p);
  const excess = Math.max(1, Math.round(EXCESS_SHARE * p.users)), dormant = Math.max(1, Math.round(DORMANT_SHARE * p.users));
  const mfa_exempt = Math.max(1, Math.round(MFA_EXEMPT_SHARE * p.users));
  const tickets_a_day = Math.max(1, Math.round((TICKETS_PER_USER_MONTH * p.users / 30) * p.volume));
  return {
    join, move, notice, leave, leave_of_absence: loa,
    hr_events: join + move + 2 * notice + leave + 2 * loa,
    tickets_a_day, helpdesk_tickets: tickets_a_day * p.days + excess + mfa_exempt,
    org_entitlements: p.users * MAX_ROLE_ENTITLEMENTS + excess + mfa_exempt, excess, dormant, mfa_exempt,
  };
}

/** The refusal sentence for counts over a cap, or null. */
export function orgCapProblem(c: { hr_events: number; helpdesk_tickets: number; org_entitlements: number }): string | null {
  for (const k of ["hr_events", "helpdesk_tickets", "org_entitlements"] as const) {
    if (c[k] > ORG_LIMITS[k]) return `the org build would hold ${c[k]} ${k}, over the limit of ${ORG_LIMITS[k]}; take fewer days or users, or less volume`;
  }
  return null;
}

/** The refusal for parameters whose org tables would pass a cap, or null (also null for a build without org). */
export function orgRefusal(p: SynthParams): string | null {
  return p.org === true ? orgCapProblem(orgCounts(p)) : null;
}
