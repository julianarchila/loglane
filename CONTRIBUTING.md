# Contributing to Loglane

## Set up

[Hermit](https://cashapp.github.io/hermit/) pins bun, Node, [Task](https://taskfile.dev), uv and cosign in `bin/`, and downloads them the first time you use them. CI uses the same versions.

```sh
source bin/activate-hermit
task init                                    # installs the dependencies
cd apps/api && bun run migrate && cd ../..   # once, and after a schema change
bun run dev                                  # every worker and the app
```

Open `http://localhost:3000` and sign up with an email and password. No email is sent locally: the verification code is printed in the api worker's output.

Queries need a real Basin SQL and Analytics Engine, so point your local api at a deployed lake to see data. [Local development](https://loglane.dev/docs/self-host/local-development) covers that, GitHub and Google sign-in, and how the workers run together.

## Report a bug or ask for a feature

Search the [issues](https://github.com/coreplanelabs/loglane/issues) first, then open a new one. Report a vulnerability [privately](SECURITY.md) instead.

## Before you open a pull request

A new feature comes with tests, and a bug fix comes with a test that fails without it. Tests sit next to the code as `*.test.ts`. For parsers and other code that takes input from outside, prefer a property test with [Hegel](https://github.com/hegeldev/hegel).

`task do` runs what CI runs on every pull request:

```sh
task lint           # `task format` fixes formatting
task typecheck
task test           # CI runs `task test:coverage`, the same tests with a coverage table
task build
```

Each task calls the bun script of the same name, so `bun run lint` works too. `task lake-ops:test` runs the retention container's Python tests without Docker.

Give the pull request a [conventional commit](https://www.conventionalcommits.org) title, such as `fix(ingest): accept empty batches`. Pull requests are squashed, and the titles become `CHANGELOG.md`.

## Releases

Each merge to `main` updates a release pull request with the next version and changelog. Merging that pull request tags the version, publishes the GitHub release with signed copies of the packages ([how to verify them](SECURITY.md#verify-a-release)) and publishes the CLI to npm as [`loglane`](https://www.npmjs.com/package/loglane) and, with the same contents, [`@coreplane/loglane`](https://www.npmjs.com/package/@coreplane/loglane).

## Changelog

[loglane.dev/changelog](https://loglane.dev/changelog/) is written by hand, for the people who use Loglane. Each release is a markdown file in `apps/site/src/content/changelog`, and [the changelog skill](.agents/skills/loglane-changelog/SKILL.md) says what goes in one. `CHANGELOG.md` and the GitHub releases are generated from the pull request titles.

## Where things are

| Path                          | What                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `apps/ingest`                 | Ingest worker: JSON events, OTLP over HTTP and gRPC, heartbeat pings                       |
| `apps/api`                    | API worker: query engine, auth, workspaces, alerts, issues, MCP, retention                 |
| `apps/durable-object-proxies` | The workers that host the Durable Objects: `workspace`, `user` and `alert`                 |
| `apps/web`                    | The app (Nuxt)                                                                             |
| `apps/docs`                   | [loglane.dev/docs](https://loglane.dev/docs)                                               |
| `apps/site`                   | [loglane.dev](https://loglane.dev)                                                         |
| `packages/telemetry`          | Event model, query types, and redaction of credential-looking attributes                   |
| `packages/otel`               | OTLP protobuf bindings and the OTLP to event processors                                    |
| `packages/receptors`          | Shared ingest pipeline: source parsers, lake rows, fast-path points, token checks          |
| `packages/store`              | D1 schemas (Drizzle), migrations and permissions                                           |
| `packages/internal-events`    | The events behind the audit trail                                                          |
| `packages/durable-workspaces` | A workspace's Durable Object: saved queries, dashboards, datasets, alerts, issues, markers |
| `packages/durable-users`      | A person's Durable Object: preferences and recent workspaces                               |
| `packages/durable-alerts`     | One Durable Object per alert rule or heartbeat, which owns its schedule                    |
| `packages/neuron`             | The base class of the Durable Objects                                                      |
| `packages/basin-sql`          | Basin SQL client                                                                           |
| `packages/logos`              | Product logos used in the trace view                                                       |
| `packages/cli`                | The `loglane` CLI and the installer                                                        |
| `skills`                      | Agent skills; the Claude Code plugin manifest is in `.claude-plugin`                       |

## Database changes

The core D1 schema is in `packages/store/schemas`, and the Durable Object index's in `packages/store/index-schemas`. After changing one, generate a migration and commit it:

```sh
cd packages/store && bun run drizzle:generate
```

Read the generated migration before committing it: drizzle-kit 0.31 quotes expression indexes wrongly (the `coalesce` in `dashboard_shares_live_unq` was fixed by hand). `loglane deploy` applies migrations on every deploy.
