# Configuration

One YAML file. It is `--config <path>`, else `$PIVOT_CONFIG`, else `~/.config/pivot/config.yaml`, else the defaults below. A key that is not listed is refused by name. A relative path is relative to the file; `~` is the home folder.

```yaml
data_dir: ~/.local/share/pivot     # default: $XDG_DATA_HOME/pivot. Holds run-log.sqlite and results/
roots:                             # default: the repository's sample, trusted
  - path: ./my-adapters
    trusted: false                 # default false. Only a trusted root may add playbooks and inventories
    credentials: []                # names of credentials this root's sources may use
secrets_file: ~/.config/pivot/secrets.yaml   # default: that file if it exists, else none
server:
  bind: 127.0.0.1                  # default
  port: 4750                       # default; 0 picks a free port
  allow_lan: false                 # a bind off loopback needs this, a token and hosts
  hosts: []                        # the host:port names the service answers to on a LAN
  tokens: []                       # [{ name: ci, env: PIVOT_TOKEN_CI, run: false }]
run:
  enabled: false                   # default: plan only
  keep_results: true               # false keeps only each result's hash
  budgets: {}                      # a ceiling per cost unit, e.g. { lookups: 10 }; see "What a ceiling caps" below
  parallel: 2                      # run and follow requests at once; plan-goals has its own count of the same size
model:                             # default: none (plan-goals answers 501)
  base_url: http://127.0.0.1:1234/v1
  model: a-model-name
  credential: null                 # a name in the secrets file
  timeout_ms: 30000
  allow_remote: false              # a model off this machine is refused unless true
```

**What a ceiling caps.** A lookup whose pivot costs something (weight above zero) runs only when its cost fits under `run.budgets[unit]`; a unit with no ceiling runs nothing. The cost is the larger of the pivot's declared weight and the source's estimate. One `run` call is capped at the ceiling (or at its `--budget`/`budget`, if lower). One `follow` call is capped at the ceiling **in total**: its lookups share one tally per unit, and once the next would pass the ceiling it answers "needs a budget" for that hop. The ceiling does not limit separate calls: each `run` and each `follow` starts again from zero, and so does each process. Asking a source for an estimate (a Trino `EXPLAIN`) is logged but not counted. Lookups that cost nothing are limited only by the follow's 50-lookup cap.

Tokens are read from the environment variable named by `env`, must be at least 32 characters, and a token with `run: false` may plan but not run.
