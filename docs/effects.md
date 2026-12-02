# Effects: simulated response actions (v0.13.0)

An opt-in build parameter, `effects: true` (`--effects` in `bun run synth`), on the stack layout. An effects build adds the world a simulated response needs: a lake whose storyline beats can stop when an analyst acts, a truth-side table that says which rows belong to which beat and what stops each beat, an empty `response_actions` table, and three storylines that exercise the rule. Builds without the option are unchanged (plain, org, insider, evidence and hardened digests are the same as v0.12.0).

## Why

An analyst who isolates a host or disables an account expects the lake to change afterwards: the coin miner's calls stop, the stolen token's sign-ins stop or do not, the backup host's nightly flows stop. A simulated response is only worth practising if the world can respond.

PATH generates the whole lake up front, as it always has, and it generates the worst case: every storyline beat happens. It does not know what the analyst will do, and a lake built per action script could not serve someone who acts interactively. So PATH writes the worst-case lake plus a truth-side effect table, and the layer that applies actions (CASE, in a setup-level world lake) decides what stops. CASE applies actions to a copy of the lake; PATH does not change when an action is taken.

Effects are for synthetic setups only. Nothing in this option performs an action on a real system.

## The option

- `effects: true` is a stack-layout parameter. `checkParams` refuses it on the generic layout with a sentence. It is recorded last in `params` only when true, so every build without it is byte-identical to a build without the option.
- It composes with `org`, `insider`, `evidence` and `hardened`. With `hardened`, the effects storylines keep their beat tags, and the tags are not carried onto decoy rows.
- The lake is copied by whoever applies actions, so the disk it takes doubles. A build whose projected lake is over 1.2 GB (`EFFECTS_MAX_LAKE_BYTES` in `src/synth/effects/limits.ts`) is refused with a sentence. Take fewer days, hosts, users or less volume.

## The response_actions table

An effects build adds one table, `response_actions`, with the columns `ts`, `action`, `target`, `actor`, `ticket` and `result`. It is built empty: no row is generated, so the pristine lake holds zero rows in it. Its rows are written only by whatever executes an action, one row per executed action. The table is modelled; the owner's stack does not hold response actions in a lake table, and the names and columns are PATH's.

Its catalogue overlay is `synth/catalogue-stack-effects/`: the source `response-actions` (in `sources/`) and the pivot `host_to_response_actions`. An effects build copies that folder beside the stack catalogue.

## The storyline effects block

A storyline of an effects build may declare an `effects:` block:

```yaml
effects:
  beats:
    - name: calls
      role: harm            # harm, collateral or response
      stops:                # harm and collateral beats only, at least one; at most 4
        - { action: isolate_host, target: { type: host, value: "{{srv.name}}" }, until: "+23:00:00" }
    - { name: refused, role: response, revealed_by: calls }   # a response names the harm beat that reveals it
```

- Each beat has a `name`, a `role`, and `stops`. A stop is an `action` (`isolate_host` takes a host target, `disable_account` takes an account target), a `target` (the cast value the storyline renders, written as `{ type, value }`), and an `until` offset after the storyline's start.
- A `response` beat has no stops; it is revealed by a harm beat (`revealed_by`), and its rows appear after a stop of that harm beat.
- An event names its beat with `beat:`. A beat's rows are the events with that name, repeated as the event's `repeat` says.
- A storyline may have at most 8 beats; `EFFECTS_LIMITS` in `src/synth/effects/limits.ts` holds the caps (8 beats per storyline, 4 stops per beat, 32 storylines, 2000 rows per beat).

## Row tagging

A tagged row is found by its object identity while the lake is built, and then by a canonical key, so a later transform that rewrites values still finds it. Rules:

- A mess transform that changes a tagged row is refused (`EffectTagError`, a sentence naming the storyline, beat and table).
- Tagged rows are held to tables with no per-day sequence, so a mask cannot leave a hole in a numbering the analyst can see. The rule is enforced, not only tested: a table that numbers its rows per day carries `sequenced: true` in its `TableSpec` (`src/synth/tables.ts`), and a tagged row that would land in one is refused at build with a sentence: `storyline X: beat Y writes table T, which has a per-day id sequence; an effects storyline may not tag rows there`. The sequenced tables are `wazuh_alerts` (id = seconds and the row's place in its day), `safeline_attack_events` (ids by day and rank), `itsm_change_request` (change numbers over the period), `exercise_registry` (EXR numbers) and `exhibits` (EX numbers).
- Derived rows follow the same rule, found by the derivation itself and not by a list of names: when a tagged event's derivation (`TableSpec.derive`) produces a row in a sequenced table, the build refuses it the same way. In practice a tagged beat must use event kinds that raise no alert (level under 3: the sensor kinds, for example); an `sshd`, `sudo` or `auditd.execve` event always raises one and cannot carry a beat. Derived rows in the other tables (the OCSF classes, which have no id sequence) inherit their base row's beat.
## Notes

- After `isolate_host` the host keeps its local execution rows (for example the nightly backup's `auditd.execve`) while its network rows (sensor dns and connection) vanish. This is by design: an isolation cuts the network, not the process.
- The pristine effects build exposes the feature at catalogue level: the `response-actions` source and its pivot (an empty table) reveal that response actions exist, not which rows they mask. It is a feature-level signal, not a storyline tell (`FEATURE_SIGNALS` in `tests/helpers/stack-intended.ts`).
- The per-day-sequence rule above is the reason a beat cannot sit on an alert-raising event: masking its alert would leave a numbering hole an analyst could see.

## truth/effects.json

The effect table is `<synth>/truth/effects.json`, format 1, written only by an effects build. Beats are numbered `b1`, `b2` and so on in placement order. Each beat records its storyline, role, stops, `revealed_by` and rows (table, rowid, ts), with `lake_digest` tying it to the lake. The reader is strict: exact key sets, canonical spellings, no duplicate key, and every cap. The file is at most 256 KiB.

The file is read only by the effect layer that applies actions and by the Judge. No stage, tool, model context or verify code reads it. The truth it holds depends on what is done, so it is not part of the analyst's inputs.

## The effect rule

An action takes effect on a beat only when its kind and its target match the stop's kind and target exactly (type and value), and its instant is within the stop's `until`. Only rows strictly after the action's instant are affected. The rule is one pure function, so the same store of actions always gives the same world. A wrong entity does not stop a beat: disabling an account that was not the one used leaves a token-based beat running. Acting after `until` does not stop it either. Effects are monotone; there is no undo in this release.

## The storylines

Three storylines are in `synth/storylines-stack-effects/`. Each is a stack storyline manifest with an `effects:` block and ordinary truth parts, and each has `malicious: true`. Their public tasks and events are neutral; the analyst sees a host or account to look at, not a label saying what it is for.

- `contain-takes`: a Linux server runs a coin miner from a staged file and calls its pool every 30 minutes for two days. The stop is `isolate_host` on the server until day two, 23:00. A response beat shows the server's refused connections to the same pool, after the stop.
- `did-not-take`: a phished account's session token is used from a relay host for three days (one sign-in every 30 minutes), and the account's own interactive logons continue on its workstation. The token beat is stopped by `isolate_host` on the relay only; the interactive beat is stopped by `disable_account` on the account. Disabling the account does not stop the token, so the wrong action does not take; the analyst must find the relay.
- `contain-collateral`: a backup host that also carries an intrusion. The intruder's outside-session flows (every 3 hours for three days) are stopped by `disable_account` on the owner or by `isolate_host` on the server. The collateral beat is the host's nightly backup DNS and flow rows, stopped by `isolate_host` on the server, so isolating the host also cuts the backup. The right containment is the account disable, or accepting the backup loss.

Deviations from the first design, and why:

- The coin miner's calls are every 30 minutes, not every 10, because the effect table is capped at 2000 rows per beat.
- There are no firewall-deny or Suricata rows for the refused connections of `contain-takes`, because the UniFi rows are changed by the clock-skew mess and the rows would be wrong.
- `contain-takes` and `contain-collateral` declare `mess: [gap]`.
- The collateral flow is about 30 MB, under the 100 MB alert threshold, so it raises no alert.

Every harm beat keeps producing rows for at least 24 hours after its earliest possible stop, so "did it take" is observable later in simulated time and a beat that ended naturally cannot be mistaken for a contained one. The tests assert this per storyline and per seed.

## Tells

Each storyline's rows must be indistinguishable from the background by any analyst query, except for the features its case is meant to find. `INTENDED_SIGNALS` (`tests/helpers/stack-intended.ts`) lists those, each with a reason:

- cadence entries extended to `contain-takes` and `contain-collateral`, for the periodic flows;
- `relation:one-host-calls-one-destination-for-days` (`contain-takes`): a server that calls one pool address on one period for days is the finding;
- `relation:account-logons-from-another-workstation` (`did-not-take`): an account's logons to a third host from a workstation that is not its own, at a steady period;
- `relation:backup-host-also-has-outside-sessions` (`contain-collateral`): a host with an approved nightly backup that also takes outside sessions.

The sweep (`tests/synth/effects-sweep.test.ts`) builds each seed in four worlds: pristine (no actions), no action taken, the right actions taken early, and the other actions taken. It checks the tells, that rows are tagged and not decoys, and that the response and collateral rows follow the rule. Its default seeds are 15, 21 and 42. `EFFECTS_SEEDS=3,7,11,15,17,21,33,42,99` runs the release's nine-seed sweep (the tests read the variable as a comma-separated list).

## Limits

- Stack layout only; refused with a sentence otherwise.
- 1.2 GB projected lake; the world copy doubles the disk.
- 2000 rows per beat, 256 KiB for the effect table, 8 beats per storyline, 4 stops per beat, 32 storylines (`src/synth/effects/limits.ts`).
- Actions are the two kinds in `EFFECT_ACTIONS` (`isolate_host`, `disable_account`), and the target must be the cast value exactly.
- No undo or rollback. A rollback is prose in an action's request.
- This option performs no action. It only builds the worlds an action can change.
