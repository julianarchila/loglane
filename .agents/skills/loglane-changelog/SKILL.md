---

name: loglane-changelog
description: Write entries for loglane.dev/changelog from what actually shipped. Use for a new entry or a backfill. Covers finding what shipped, how to write an entry and the copy rules.
---

# Loglane changelog

An entry is one file in `apps/site/src/content/changelog/`: a factual record of what someone using Loglane can now do. The schema is in `apps/site/src/content.config.ts`, and `apps/site/src/data/changelog-entries.test.ts` checks the rest. Copy a recent entry.

This is not `CHANGELOG.md`, which release-please generates. Never edit that one by hand.

## Find what shipped

The truth is `origin/main`:

```sh
git fetch -q origin main
git log origin/main --since=<from> --until=<to> --format='%h %ad %s' --date=short | grep -E ' (feat|fix)'
git show -s --format=%b <sha>   # the pull request's description
```

- Read the description of every headline, and its docs page in `apps/docs/docs`. If they disagree, read the code.
- Leave out anything reverted or since removed. Check that it still exists on today's `origin/main`.
- Only what people who use or self-host Loglane notice: skip the site, CI, refactors, tests and dependency updates.
- Never invent a setup step that the docs don't describe.

## Write the entry

The biggest feature is the title and opens the body. Other features follow under `###`, and the rest goes in the Improvements and Fixes lists. Date it the day it goes live, never later.

Name the file `<date>-<slug>.md`. Never rename it once it is live, because the name is its address. Change the title instead.

Show each headline feature in a screenshot from a workspace with demo data, never a real one. Crop it to the part that matters, and save it at 2962 by 1410 as `<name>-light.webp` and `<name>-dark.webp` in `apps/site/public/changelog`. The entry names the light one, `![what it shows](/changelog/<name>-light.webp)`, and the page picks the one for its theme.

Link to docs as `/docs/...`, without a trailing slash.

## Copy

Plain and factual, in British spelling and short sentences. No hype, no "X, not Y" contrasts, no em dashes, and no internals such as table, worker or class names. When you are not sure something shipped, leave it out.

## Check it

```sh
cd apps/site && bun test && bun run typecheck && bun run build
```

Then run `bun run dev` and read the entry at `http://localhost:4400/changelog/`.
