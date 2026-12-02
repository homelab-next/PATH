// SPDX-License-Identifier: Apache-2.0
// The INTENDED_SIGNALS of the stack storylines (hardening phase 1): what an analyst is MEANT to find, as a RELATION, one line of reason each. A storyline may show a
// feature the background does not only if it is named here; anything else (a fixed tool name, host, account, id range, cadence, count or size that only the storyline
// has) is a tell. `feature` is a prefix of the sweep's key (`kind|value`). Excusing a feature excuses its EXISTENCE only: the values a storyline's rows take in every
// other feature (the interval of a cadence, a size, a time of day, the tool and domain values) stay judged against the background.
// A "relation:" feature is one the sweep does not compute (it is the finding itself, a relation a case scores); it excuses nothing and is listed so the standard is explicit.
export interface Intended { storylines: string[]; feature: string; reason: string }

export const INTENDED_SIGNALS: Intended[] = [
  { storylines: ["firewall-beacon", "phish-chain", "crypto-miner"], feature: "cadence:regular-run|ocsf_network_activity.", reason: "a beacon's flows to one destination recur on a period: the analyst is meant to find the periodicity; its interval must still be drawn from natural ranges that the background's updates and telemetry also show (the interval is judged by the lag feature, not excused)" },
  { storylines: ["firewall-beacon", "phish-chain", "crypto-miner"], feature: "cadence:regular-run|wazuh_events.", reason: "the same periodic flows as the sensor's connection rows seen in the archive (zeek-conn and Sysmon network events)" },
  { storylines: ["backup-job", "smart-tv"], feature: "cadence:regular-run|", reason: "a nightly backup and a streaming appliance are periodic by nature (the benign look-alikes of the beacon): the period is the relation that tells them from exfiltration together with the daemon and destination" },
  { storylines: ["backup-job", "it-admin", "travel-ssh"], feature: "relation:event-covered-by-change", reason: "the benign twin's approved change request covers its runs: the covering change is what discriminates it from its malicious look-alike (the sweep's join:exec->change is judged, this relation names the pair)" },
  { storylines: ["phish-chain", "crypto-miner"], feature: "relation:encoded-command-without-change", reason: "an encoded or hidden command with no covering change request is the finding; the background's runs are covered or plain" },
  { storylines: ["ssh-key", "insider-exfil", "backup-job"], feature: "relation:volume-above-host-baseline", reason: "a transfer far above the sending host's own usual volume is what the large-transfer case asks about; the volume itself must lie in the background's range of sizes" },
  { storylines: ["password-spray"], feature: "relation:failures-then-success-one-source", reason: "several failed logins for different accounts from one source, then a success, is the spray; the background's bursts also fail repeatedly" },
  { storylines: ["waf-burst"], feature: "relation:honeypot-safeline-waf-one-source", reason: "one source seen by the honeypot, the WAF event and its requests is the finding of the correlation case" },
  { storylines: ["ssh-key", "travel-ssh"], feature: "relation:key-login-from-new-address", reason: "a key login from an address the account never used is what the case asks about; the benign twin has its approved travel change" },
];
