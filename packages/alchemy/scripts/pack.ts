/**
 * Makes the npm package: `bun run pack`. It leaves `dist/loglane-alchemy.tgz`, which installs in any project.
 *
 * The package has the compiled code in `dist` and, in `deploy`, what `src/assets.ts` asks for: the Workers and the
 * console, already built.
 */
import { cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { $ } from "bun";
import pkg from "../package.json";
import { CONSOLE, compatibility, FILES, WORKERS } from "../src/assets.ts";

const here = fileURLToPath(new URL("..", import.meta.url));
const repo = join(here, "../..");
const dist = join(here, "dist");
const stage = join(dist, "package");
const deploy = join(stage, "deploy");

await rm(dist, { recursive: true, force: true });
await mkdir(deploy, { recursive: true });

/** With the installer's bundler. The config has only what bundling needs, so it reads nothing of an account. */
async function bundle(app: string) {
  const outdir = join(deploy, app);
  await mkdir(outdir, { recursive: true });
  const config = join(outdir, "wrangler.json");
  await writeFile(
    config,
    JSON.stringify({ name: "loglane", main: join(repo, app, "src/index.ts"), compatibility_date: compatibility.date, compatibility_flags: compatibility.flags }),
  );
  await $`bunx wrangler deploy --dry-run --minify --outdir ${outdir} --config ${config}`
    .cwd(repo)
    .env({ ...process.env, WRANGLER_SEND_METRICS: "false" })
    .quiet();
  for (const file of await readdir(outdir)) if (/\.map$|^README\.md$|^wrangler\.json$/.test(file)) await rm(join(outdir, file));
}

async function buildConsole() {
  await $`bun run build`.cwd(join(repo, "apps/web")).quiet();
  for (const path of Object.values(CONSOLE)) await cp(join(repo, path), join(deploy, path), { recursive: true, filter: (from) => !from.endsWith(".map") });
}

async function copy(path: string) {
  await mkdir(dirname(join(deploy, path)), { recursive: true });
  // Next to the migrations there is drizzle-kit's own history, which deploying them does not need.
  await cp(join(repo, path), join(deploy, path), { recursive: true, filter: (from) => !/\/(meta|__pycache__)$/.test(from) });
}

const { name, version, private: unpublished, description, license, type, sideEffects, dependencies, peerDependencies } = pkg;
await Promise.all([
  $`bunx tsc -p tsconfig.pack.json`.cwd(here),
  buildConsole(),
  ...WORKERS.map(bundle),
  ...FILES.map(copy),
  cp(join(repo, "LICENSE"), join(stage, "LICENSE")),
  cp(join(here, "README.md"), join(stage, "README.md")),
  writeFile(
    join(stage, "package.json"),
    JSON.stringify(
      {
        name,
        version,
        private: unpublished,
        description,
        license,
        type,
        sideEffects,
        exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
        dependencies,
        peerDependencies,
      },
      null,
      2,
    ),
  ),
]);

const [tarball] = (await $`npm pack --silent --pack-destination ${dist}`.cwd(stage).text()).trim().split("\n");
await rename(join(dist, tarball as string), join(dist, "loglane-alchemy.tgz"));
await $`ls -lh dist/loglane-alchemy.tgz`.cwd(here);
