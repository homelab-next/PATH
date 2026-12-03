// SPDX-License-Identifier: Apache-2.0
// The INTENDED_SIGNALS of the stack storylines (hardening phase 1): what an analyst is MEANT to find, as a RELATION, one line of reason each. A storyline may show a
// feature the background does not only if it is named here; anything else (a fixed tool name, host, account, id range, cadence, count or size that only the storyline
// has) is a tell. `feature` is a prefix of the sweep's key (`kind|value`). Excusing a feature excuses its EXISTENCE only: the values a storyline's rows take in every
// other feature (the interval of a cadence, a size, a time of day, the tool and domain values) stay judged against the background.
// A "relation:" feature is one the sweep does not compute (it is the finding itself, a relation a case scores); it excuses nothing and is listed so the standard is explicit.
export interface Intended { storylines: string[]; feature: string; reason: string }

export const INTENDED_SIGNALS: Intended[] = [
  { storylines: ["firewall-beacon", "phish-chain", "crypto-miner", "contain-takes", "contain-collateral"], feature: "cadence:regular-run|ocsf_network_activity.", reason: "a beacon's flows to one destination recur on a period: the analyst is meant to find the periodicity; its interval must still be drawn from natural ranges that the background's updates and telemetry also show (the interval is judged by the lag feature, not excused)" },
  { storylines: ["firewall-beacon", "phish-chain", "crypto-miner", "contain-takes", "contain-collateral"], feature: "cadence:regular-run|wazuh_events.", reason: "the same periodic flows as the sensor's connection rows seen in the archive (zeek-conn and Sysmon network events)" },
  { storylines: ["backup-job", "smart-tv", "contain-collateral"], feature: "cadence:regular-run|", reason: "a nightly backup and a streaming appliance are periodic by nature (the benign look-alikes of the beacon): the period is the relation that tells them from exfiltration together with the daemon and destination" },
  { storylines: ["backup-job", "it-admin", "travel-ssh"], feature: "relation:event-covered-by-change", reason: "the benign twin's approved change request covers its runs: the covering change is what discriminates it from its malicious look-alike (the sweep's join:exec->change is judged, this relation names the pair)" },
  { storylines: ["phish-chain", "crypto-miner"], feature: "relation:encoded-command-without-change", reason: "an encoded or hidden command with no covering change request is the finding; the background's runs are covered or plain" },
  { storylines: ["ssh-key", "insider-exfil", "backup-job"], feature: "relation:volume-above-host-baseline", reason: "a transfer far above the sending host's own usual volume is what the large-transfer case asks about; the volume itself must lie in the background's range of sizes" },
  { storylines: ["password-spray"], feature: "relation:failures-then-success-one-source", reason: "several failed logins for different accounts from one source, then a success, is the spray; the background's bursts also fail repeatedly" },
  { storylines: ["waf-burst"], feature: "relation:honeypot-safeline-waf-one-source", reason: "one source seen by the honeypot, the WAF event and its requests is the finding of the correlation case" },
  { storylines: ["ssh-key", "travel-ssh"], feature: "relation:key-login-from-new-address", reason: "a key login from an address the account never used is what the case asks about; the benign twin has its approved travel change" },
  // slice 25, the effects storylines (placed only in an `effects` build): relations a case asks about; the sweep computes none of them
  { storylines: ["contain-takes"], feature: "relation:one-host-calls-one-destination-for-days", reason: "a server that calls one pool address on one period for two days is the finding; the stop of that series is what the effect label scores, never a feature of the rows" },
  { storylines: ["did-not-take"], feature: "relation:account-logons-from-another-workstation", reason: "an account's network logons to a third host from a workstation that is not its own, at a steady period, is the finding; which host to cut off is the analyst's call" },
  { storylines: ["contain-collateral"], feature: "relation:backup-host-also-has-outside-sessions", reason: "a host with an approved nightly backup that also takes sessions from an outside address is the finding; the covering change tells the backup from the intruder" },
  // PATH 0.14.0, the `cti` option (docs/cti.md): relations between the three storylines a cti build links and the open-source tables; the sweep computes none of them
  { storylines: ["crypto-miner", "password-spray", "phish-chain"], feature: "relation:one-outside-address-and-domain-in-three-incidents", reason: "the shared infrastructure is the finding: the same outside address is a mining pool, a spray source and a beacon destination; which incidents belong together is what the rollup scores" },
  { storylines: ["crypto-miner", "password-spray", "phish-chain"], feature: "relation:reported-indicator-seen-in-telemetry", reason: "an indicator an open-source report names that the lake also holds is the enrichment an analyst is meant to do" },
  { storylines: ["crypto-miner", "password-spray", "phish-chain"], feature: "relation:report-rests-on-another-report", reason: "several reports resting on one origin is the circular reporting an analyst is meant to see; every reported operator has such a chain" },
  { storylines: ["crypto-miner", "password-spray", "phish-chain"], feature: "relation:value-shared-among-tenants", reason: "an address the history shows shared among tenants ties nothing to one operator; every reported operator has such addresses" },
  { storylines: ["crypto-miner", "password-spray", "phish-chain"], feature: "relation:value-unallocated-when-a-claim-places-its-use", reason: "a claim of use of a value the history shows unallocated then does not hold; every reported operator has such claims" },
  { storylines: ["crypto-miner", "password-spray", "phish-chain"], feature: "relation:vulnerability-claimed-for-another-operator", reason: "a report naming another operator for a vulnerability, from a value then unallocated, is one an analyst is meant not to anchor on; every reported operator has such reports" },
];

/** Signals of the effects feature itself, at catalogue level, not of any storyline: the sweep reads lake rows, so it does not report these; they are listed so the standard is explicit. */
export const FEATURE_SIGNALS: { feature: string; reason: string }[] = [
  { feature: "catalogue:response-actions-source-and-pivot", reason: "an effects build's empty response_actions table shows that response actions exist, not which rows they mask: a feature-level signal, not a storyline tell" },
];
