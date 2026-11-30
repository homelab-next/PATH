---
kind: readme
id: synth-catalogue-stack
title: The stack layout's catalogue
---
# The stack layout's catalogue

The manifests a stack-layout synthetic setup's module root is made of: six sources over the thirteen tables of one fake
lake, shaped like a Wazuh, Zeek, Suricata, Sysmon, auditd, Caddy, UniFi, SafeLine and OCSF stack; seventeen observable
types and `source`; 53 route pivots and fifteen profile pivots; four inventories and two playbooks. Everything here
describes an invented company. Its outside addresses are in the documentation ranges (192.0.2.0/24, 198.51.100.0/24,
203.0.113.0/24), its names are under `*.example`, `example.com`, `example.net` and `example.org`, and its internal
addresses are computed by the generator and never written down. Table and field names are the standard tools' own.

- `types.yaml`: address, account, domain, host, mac, hash (either case), url, access_point, cve, technique,
  community_id, zeek_uid, process_guid, and four never recognised in text (signature, rule, agent, waf_event).
- `sources/`: `wazuh-archive` (`wazuh_events`, the big table, 0.002 a lookup weight), `wazuh-alerts` (`wazuh_alerts`,
  the OpenSearch alert index, 0.001), `ocsf` (seven `ocsf_*` tables, 0.001), and the free `honeypot`
  (`honeypot_events`), `safeline` (`safeline_attack_events` and the modelled `waf_requests`) and `wazuh-agents`
  (`wazuh_agents`, modelled on Wazuh's agent list). Trino's `<schema>.<table>` is written `<schema>_<table>`, as SQLite
  has no schemas. Every column has a field note.
- `pivots.yaml`: the lookups between types, and the profile pivots a source-health check proposes.
- `inventories/`: the agent list and the gateways' blocks are complete, and so is Zeek's DNS on the corporate networks
  of the sites whose sensor is connected; Zeek's DNS on the guest networks is not.
- `playbooks/`: `address-triage` (the agent list, the UniFi client events only when the list is empty, then the
  blocks) and `host-triage` (the agent, its processes, its logons, its alerts).

Each source reads `../../lake.sqlite` from its own file. The fakeathena connector opens only a file that says it is a
synthetic lake, and a fakeathena source is accepted only from a trusted root. The build appends each source's quality
notes (the declared mess) to its manifest; none is written here.

## Reading the lake

The lake speaks SQLite's SQL. JSON cells (`data_json`, `ocsf_json`, `unmapped_json`, `raw`) are canonical JSON of at
most 4000 characters and are read with `json_extract(data_json, '$.win.eventdata.targetUserName')`; on Trino the same
read is `json_extract_scalar(data_json, '$.win.eventdata.targetUserName')`. `json_each` and every table-valued function
are refused by the plan check. Numbers inside `data_json` are JSON strings (`eventID = '4624'`). Arrays
(`rule_mitre_ids`, `rule_mitre_id`, `rule_groups`) are JSON array text, matched with
`rule_mitre_id like '%"' || {value} || '"%'` or read with `json_extract(rule_mitre_id, '$[0]')`. A CEF extension is
cut out of `full_log` between ` <key>=` and the next space. Sysmon writes hashes in upper case and FIM in lower case,
so the pivots compare `lower(...)`. Every event table is partitioned by the UTC day of its own time column
(`event_timestamp`, `timestamp`, `time`, `event_time`) and has no `dt` column; a lookup is billed for every day its
window touches, by the width of the columns it names, so one that names `data_json` pays most of each day it reads.
The alert index and OCSF answer many questions more cheaply than the archive.

## Field reference: the archive's `data_json` and `full_log`, per decoder

`decoder_name` says which tool wrote a row; filter on it before reading JSON.

- `windows_eventchannel` (location `EventChannel`). `win.system`: providerName, eventID, channel (`Security` or
  `Microsoft-Windows-Sysmon/Operational`), computer (`<host>.corp.example`), systemTime, eventRecordID, level, task,
  keywords, severityValue, message. Security events, `win.eventdata`: 4624 logon and 4625 failure (targetUserName,
  targetDomainName `CORP`, logonType, ipAddress, ipPort, workstationName, logonProcessName,
  authenticationPackageName; 4625 adds status and subStatus), 4634 logoff, 4672 special privileges (subjectUserName,
  privilegeList), 4732 member added (subjectUserName who added, targetUserName the group, memberName as
  `CN=<display name>,...`, memberSid: Windows names the member by display name and SID, not by account). ipAddress,
  ipPort, workstationName, memberName, memberSid, status and subStatus are standard Windows names. Sysmon events,
  `win.eventdata`: 1 process create (image, commandLine, parentImage, parentCommandLine, user as `CORP\<account>`,
  hashes as `SHA256=<UPPER>,MD5=...,IMPHASH=...`, processGuid, parentProcessGuid, processId, integrityLevel,
  currentDirectory, ruleName), 3 network connection (image, processGuid, sourceIp, sourcePort, destinationIp,
  destinationPort, destinationHostname, protocol), 11 file create (targetFilename), 13 registry value set
  (targetObject, details), 22 DNS query (queryName, queryResults). `full_log` is the same event as JSON.
- `auditd` (location `/var/log/audit/audit.log`). `audit`: type, syscall (59 is execve), success, exe, command, cwd,
  uid, auid, euid and the other ids, pid, ppid, session, tty, key, `execve.a0`, `execve.a1`, ... for the arguments,
  `file.name` for a watched file. auditd names numeric ids, not accounts; `full_log` is the audit record's lines.
- `sshd` and `sudo` (location `/var/log/auth.log`): Wazuh's decoded names `srcip`, `srcport`, `dstuser` (the account
  signing in, or sudo's target), `srcuser` (sudo's caller), `command`. `full_log` is the syslog line:
  `Accepted publickey for <account> from <address> port <n> ssh2`.
- `syscheck_integrity_changed` and `syscheck_new_entry` (location `syscheck`): `syscheck` path, sha256_after,
  sha1_after, md5_after, mode, event.
- `zeek-conn` (location the sensor's `conn.log`): uid, community_id, srcip, srcport, dstip, dstport, protocol,
  conn_state. `zeek-dns` (`dns.log`): uid, srcip, srcport, dstip, dstport, query, qtype. `full_log` is Zeek's JSON line.
- `json` from a sensor (location `eve.json`), Suricata EVE: timestamp, flow_id, in_iface, event_type (flow, dns, tls,
  http, alert), src_ip, src_port, dest_ip, dest_port, proto, app_proto, community_id, and per event type `flow`
  (bytes_toserver, bytes_toclient, pkts_toserver, pkts_toclient, start, end, state, reason), `dns` (rrname, rrtype),
  `tls` (sni, version, ja3.hash, ja3s.hash), `http` (hostname, url, http_method, status, http_user_agent), `alert`
  (signature, signature_id, category, severity, action). A Zeek row and a Suricata row of one connection share its
  Community ID.
- `json` from the web front (location `access.log`), Caddy's access log: ts, level, logger, msg, `request` (remote_ip,
  remote_port, host, method, uri, proto, `headers.User-Agent`), status, size, bytes_read, duration, resp_headers.
- `unifi-cef` (location the sending gateway's address; agent `000`, the manager): `data_json` holds Wazuh's decoded
  names action, srcip, srcuser, id (the UniFi event id), unifi_sig_id, extra_data, data, status. `full_log` is the CEF
  line `CEF:0|Ubiquiti|UniFi Network|<version>|<id>|<name>|<severity>|<extensions>`. A Blocked by Firewall (id 203)
  line's extensions: act, app, proto, src, dst, spt, dpt, msg, deviceInboundInterface, deviceOutboundInterface,
  UNIFIcategory, UNIFIhost, UNIFIutcTime (the gateway's own clock), UNIFIfirewallPolicy, UNIFIpolicyName,
  UNIFIpolicyType, UNIFIdirection, UNIFIsrcZone, UNIFIdstZone, UNIFIrisk, UNIFIflowId, UNIFIflowCount,
  UNIFIflowStartTime, UNIFIflowEndTime, UNIFIflowDuration, UNIFIbytesReceived, UNIFIpacketsReceived,
  UNIFIsrcClientMac, UNIFIsrcClientIp, UNIFIsrcClientAlias, UNIFIsrcClientHostname, UNIFIsrcClientModel,
  UNIFIsrcDeviceMac, UNIFIsrcDeviceIp, UNIFIsrcDeviceName, UNIFIsrcDeviceModel, UNIFIsrcDeviceVersion,
  UNIFIdstDomain, UNIFIdstRegion: one row ties a MAC, an address, a hostname and a destination. The client events
  (WiFi connected 400, disconnected 401, roamed 402, wired connected and disconnected) carry UNIFIclientMac,
  UNIFIclientIp, UNIFIclientHostname, UNIFIclientAlias and, on WiFi, UNIFIaccessPointName, UNIFIwifiName and
  UNIFIchannel; these client extensions are modelled, not read from the owner's stack.

The alert index's `data_json` and `full_log` are the archive's, for the rows at level 3 or more. OCSF's `ocsf_json` is
the whole OCSF event; its columns already hold what pivots need, and `ocsf_network_activity.unmapped_json` holds
`community_id` and `conn_state`.

## Where to look

- Windows logons are in the archive only: `ocsf_authentication` maps Linux PAM, SSH and sudo (as in the owner's stack).
- auditd names uids; sudo names accounts. A Linux account's commands are found through sudo, a host's through auditd.
- Zeek HTTP is not modelled; `ocsf_http_activity` is the web front's Caddy log only, so a request the WAF denied is in
  `waf_requests`, not there.
- Not modelled: `ocsf.compliance_finding`, syscollector, rootcheck, clamd, email and cloud audit, and a real OpenSearch
  connector (the alert index is a table here).

## The explorer

The explorer is not changed in v0.6.0, so the catalogue is held to what it can plan. Over the 53 route pivots, every
single-goal plan between two distinct types completes at five hops, and each stack storyline's start with its truth
entities' types completes at five; the worst single-goal plan at five hops takes 84,805 steps (the cap is 100,000).
At the default six hops every pair still returns routes, but at six hops 5 of 272 single-goal plans stop at the step cap
(a goal with few minimal routes makes the search exhaustive); such a plan says it is incomplete. Merging pivots of
one source or dropping a yield is how the catalogue is kept inside the gate; the caps are never raised.

From v0.7.0 the explorer walks chains only (a minimal route is a chain: each hop starts from a type its predecessor
reached first) and leaves a chain that can no longer arrive within the hops left, so its cost follows the catalogue's
type graph, not the number of paths; its plans are those of the old walk, byte for byte but for their steps.

## The ITSM source (v0.7.0)

`sources/itsm.yaml` adds a seventh source, `itsm`, free (weight 0), over two tables named as an ITSM exports its change
and CI tables. Both are modelled: the owner's stack has no ITSM, and none of its tools holds them. They are here so that
an approved change that authorises an alerted activity, and a host's criticality, are in the data.

- `itsm_change_request` (partitioned on `opened_at`): one row per change and affected CI, numbered `CHG0010001` onward
  by time over the period. Every day a night's server patching (standard, approved, requested by an administrator and
  carried out by another; 5 in 100 are emergency changes, opened after their work began), and a change covering every
  burst of a queue line's rows that a change authorises: opened one to three days before it, on its host, its window
  round the burst only (no change covers a stretch the activity was not in, so a change covers an alert only when it
  authorises it). A change
  is found by its planned window (`start_date` to `end_date`) overlapping the case's window, not by when it was opened,
  so the change that covers an event is found from the event's own window; the table is therefore not guarded (it is
  small, and partitioned on `opened_at`, which the change pivots do not filter on).
- `itsm_cmdb_ci` (not partitioned): one row per host and infrastructure agent, with its class, criticality (`1 - most
  critical` to `4 - not critical`: domain, database, file and backup servers 1 or 2; the DMZ, the manager and the
  sensors 2; other servers 2 or 3; workstations 3 or 4), owner, support group, internet exposure (the DMZ only) and data
  class. A host renamed since is under its old name.

`types-queue.yaml` adds two types: `alert` (a Wazuh alert id, `\d{10}\.\d{6}`, never recognised in text, since it is
digits) and `change` (a change request's number, `CHG\d{7}`).

`pivots-queue.yaml` adds six route pivots. Over the alert index (costly): `alert_to_details` (an alert's host, source
address, rule and first ATT&CK technique; for a sensor's alert the addresses, not the agent, name the host) and
`host_to_alert_ids` (a host's alerts at the queue's level, 8 or more, with their rules). Over the ITSM (free):
`host_to_changes` (a host's changes and who requested them), `account_to_changes` (the changes an account requested or
carries out, and their hosts), `change_to_details` (a change's hosts and the account that carries it out), and
`host_to_ci` (host to the CI's owner; criticality, exposure and data class are noted columns). The three change pivots
filter on the planned window overlapping the case's, as above. With them the catalogue has 59 route pivots and
nineteen types. Every single-goal plan between two distinct types completes at five hops; with the v0.7.0 chain search
the worst single-goal plan at five hops takes 2,925 steps (the cap is 100,000; the old walk stopped at the cap on 5 of
342 plans), and at six hops 0 of 342 single-goal plans stop at the step cap (the old walk: 45; the worst now takes
6,001 steps).
