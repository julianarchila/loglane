# Working on this fork

This is a fork of [Loglane](https://github.com/coreplanelabs/loglane) that adds first-class support for [Alchemy](https://alchemy.run) and Effect, and makes its parts replaceable. The layout is Loglane's; [CONTRIBUTING.md](CONTRIBUTING.md) explains it, with the commands and conventions. What this fork adds:

| Path                    | What                                                                            |
| ----------------------- | ------------------------------------------------------------------------------- |
| `packages/alchemy`      | `@loglane/alchemy`: deploys Loglane as Alchemy resources, and the Effect layers |
| `examples/demo`         | Two Workers with traffic, and the Loglane that observes them                    |
| `examples/compose`      | Telemetry from a page, Cloudflare's own exports, and Access                     |
| `apps/api/src/setup.ts` | Creates the workspace, its owner and its keys on a deploy made as code          |

## Keep updates from upstream easy

- Put new code in new files, and touch Loglane's own with as few lines as possible.
- Do not move, rename or reformat its files. Its packages stay `@loglane/*`.
- The CLI and its installer keep working: Alchemy is one more way to deploy.
- Code, comments and commit titles are in English, in Loglane's style (`bun run lint`, conventional commits).

Bring in upstream with a merge. On a conflict in `bun.lock`, take theirs and run `bun install`:

```sh
git fetch upstream main && git merge upstream/main
bun install && bun run typecheck && bun run test
```

When upstream adds a binding, a test in `packages/alchemy` fails until `src/Loglane.ts` has it. When it changes the schema of the telemetry, `src/upgrade.test.ts` fails: do not update that test, read why at its top.

`bun run pack` in `packages/alchemy` makes the package that other projects install. What it takes from the rest of the repository is listed in `src/assets.ts`.

To release it, raise `version` in its `package.json` and the URL in its README, commit and push, and then, from that commit:

```sh
bun run --cwd packages/alchemy pack
gh release create alchemy-v<version> packages/alchemy/dist/loglane-alchemy.tgz -R julianarchila/loglane --target <commit> --title "@loglane/alchemy <version>" --notes "..."
```

The tags start with `alchemy-v` because `v*` are Loglane's. Never replace the file of a release: the projects that use it have its hash.

## Before building something

Check that Effect does not have it already (`node_modules/effect/ai-docs` and `src`, in the installed version), then Alchemy. Only then add a dependency or your own code, and write down why.

## Deploy

```sh
cd examples/demo && bunx alchemy deploy --profile default --stage <stage> --yes
```

- Cloudflare: only the `default` profile of Alchemy and `personal` of `cf`.
- Use a stage of your own and destroy it when you finish. Do not touch one you did not create. In the demo, only the `demo` stage is protected.
- `.alchemy/` holds the state, with secrets in the clear. Never commit it or print a token.
- The profile needs the OAuth scopes `account_api_tokens:create` and `r2-catalog.write`.

## Learned the hard way

- Cloudflare does not connect a new sink to a Basin table that already exists, so a sink's options and the stream's schema cannot change in place.
- A sink leaves unfinished multipart uploads that keep its bucket from being deleted, and Alchemy cannot abort them with an OAuth login. `UnfinishedUploads` does, with Alchemy's own S3 client (`@distilled.cloud/aws`), as Alchemy does not expose it.
- `alchemy destroy` does not run the stack's program, only its providers: what has to happen then goes in a resource.
- A Worker cannot call another one of the account through `workers.dev` (error 1042). Use a service binding.
- Right after a deploy the previous version of a Worker can still answer.
- A resource declared with the same id inside and outside a namespace is two resources.
- An Effect layer is built once and shared, also by Alchemy between the Worker and its Durable Objects. A layer that must be ours, such as an HTTP client with its own `fetch`, goes in `Layer.fresh`.
- A Durable Object class that is exported needs its binding forever: without it, Cloudflare refuses that deploy and all the next ones.
- Cloudflare applies a new cron some minutes after the deploy.
