---

name: loglane-cli
description: Use the loglane CLI to query telemetry and manage a Loglane deployment from a terminal or CI. Use when the user mentions the loglane command, wants to query logs, events, traces or metrics from the shell, script Loglane, create deploy markers from CI, manage alerts, issues, dashboards, datasets or tokens from the command line, or install and deploy a self-hosted Loglane. Run `loglane <command> --help` for the installed version's flags instead of guessing.
---

# The loglane CLI

The CLI talks to one Loglane deployment's REST API with an API key. Install it with `bun install -g loglane` or `npm install -g loglane`, then run `loglane …`. In a checkout of the Loglane repository, `bun run loglane …` runs that checkout's version.

Always check the installed version's surface: `loglane --help`, `loglane <command> --help`. Every command has examples there.

## Signing in

```sh
loglane login --url https://logs.example.com   # device login: approve a code and pick a workspace in the browser, saves a new API key
loglane login --url https://logs.example.com --api-key llk_...   # without a browser
loglane whoami
loglane status
loglane workspaces   # the key's workspace
```

Profiles live in `~/.config/loglane/config.json` (mode 0600). Flags win over env vars, which win over the profile: `--url` / `LOGLANE_URL`, `--api-key` / `LOGLANE_API_KEY`, `--profile` / `LOGLANE_PROFILE`, `--workspace <id|slug>` / `LOGLANE_WORKSPACE`. In CI, set `LOGLANE_URL` and `LOGLANE_API_KEY` (from the CI's secrets), optionally `LOGLANE_WORKSPACE`, and skip `login`.

Everything belongs to a workspace, and an API key reaches only the workspace it was made in: every command acts there. To work in another workspace, log in to it with another profile (`--profile`). The CLI can't create or revoke API keys; that's done in the app, Settings → API keys.

## Querying

```sh
loglane query --calc count --group-by '$metadata.service' --last 24h
loglane query --calc 'p90($metadata.duration)' --group-by '$metadata.path' --service api --last 1h
loglane query --filter '$metadata.statusCode >= 500' --service api --last 15m
loglane events --service api --level error --last 30m
loglane search "connection refused" --last 6h
loglane traces get <traceId>
loglane keys --last 1h
loglane values '$metadata.service' --last 1h
loglane sql "SELECT service, COUNT(*) AS n FROM events GROUP BY service" --last 1h
loglane query --file query.json      # a JSON API request, or - for stdin
loglane services list --last 1h
loglane service-map --last 1h
loglane metrics list
loglane queries run <id> --last 7d
```

Learn key names with `keys` and values with `values` before filtering on them. Keep windows short.

## Managing

```sh
loglane issues list --status open --sort count
loglane alerts incidents list --status open
loglane alerts rules list
loglane dashboards list
loglane markers create --name "deploy v42" --type deployment --service api --environment production
loglane datasets list
loglane api GET '/api/v1/settings/{workspaceId}'   # any route of the API; {workspaceId} is filled in
```

Commands: `login`, `logout`, `whoami`, `status`, `workspaces`; `query`, `sql`, `events`, `search`, `traces`, `keys`, `values`; `services`, `service-map`, `metrics`; `queries`, `dashboards` (with `widgets` and `share`), `markers`; `alerts` (`rules`, `incidents`, `destinations`, `heartbeats`), `issues`; `datasets` (with `rules`), `ingest send`, `source-maps upload <dir>` (after a browser build, before its deploy), `tokens` (ingest tokens), `settings`, `health`, `api <method> <path>`. Self-hosting: `install`, `deploy`, `auth github`, `auth google`.

Ask the user before running a command that creates, changes or deletes something (markers, rules, dashboards, datasets, tokens), and before `deploy`.

## Output and errors

Text in a terminal, JSON when piped; `--json` forces JSON. Parse JSON, not text, in scripts. Exit codes: 1 general, 2 usage, 3 auth (log in again or check the key), 4 rate limited, 5 timeout, 6 network.

## Deploy markers from CI

```sh
LOGLANE_URL=https://logs.example.com LOGLANE_API_KEY=llk_... \
  loglane markers create --name "deploy $GITHUB_SHA" --type deployment --service api
```

In GitHub Actions, GitLab CI, CircleCI, Buildkite and Vercel the marker gets the run's link, commit, ref, repository and actor; `source` names the CI. `--commit`, `--environment`, `--release`, `--status` and `--tag` override them; `--no-ci` turns it off.

## Self-hosting

`bunx loglane install` downloads Loglane into `./loglane` and sets up a deployment on the user's Cloudflare account (D1, KV, an R2 bucket with Basin Catalog, Basin Pipelines, three workers) and `bun run loglane deploy` in that folder ships a new version (`--only api,web` limits it). Both change a real account: run them only when the user asks, and let them answer the installer's prompts.
