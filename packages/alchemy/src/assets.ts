import { fileURLToPath } from "node:url";
import * as Command from "alchemy/Command";
import type { Input } from "alchemy/Input";
import * as Namespace from "alchemy/Namespace";
import * as Effect from "effect/Effect";

/**
 * Where what gets deployed is. In this repository, the sources: Alchemy bundles the Workers and builds the console. In
 * the npm package, the only place where this file is compiled, all of it is already built, under the same paths.
 */
const packed = import.meta.url.endsWith(".js");
const root = new URL(packed ? "../deploy/" : "../../../", import.meta.url);
const at = (path: string) => fileURLToPath(new URL(path, root));

/** What the Workers are written for. The same as the installer's (packages/cli/src/config.ts). */
export const compatibility = { date: "2026-11-01", flags: ["nodejs_compat"] };

export const WORKERS = ["apps/api", "apps/ingest", "apps/durable-object-proxies/workspace", "apps/durable-object-proxies/user", "apps/durable-object-proxies/alert"] as const;
/** Deployed as they are. */
export const FILES = ["packages/cli/schemas/telemetry.json", "packages/store/drizzle", "packages/store/drizzle-index", "apps/api/container"] as const;
/** Nitro already bundles the console's Worker. */
export const CONSOLE = { server: "apps/web/.output/server", public: "apps/web/.output/public" } as const;

export const file = (path: (typeof FILES)[number]) => at(path);

export const worker = (app: (typeof WORKERS)[number]) => (packed ? { main: at(`${app}/index.js`), bundle: false } : { main: at(`${app}/src/index.ts`) });

/**
 * The console's Worker and its static files. It is not a `StaticSite` because that one always runs a command, and
 * deletes the files when it is destroyed: they would be missing from the package on the next deploy.
 */
export const console = Effect.gen(function* () {
  // The id that `StaticSite` gives it.
  const build = packed ? undefined : yield* Command.Build("Build", { cwd: at("apps/web"), command: "bun run build", outdir: ".output/public" }).pipe(Namespace.push("Web"));
  const assets: { directory: Input<string>; hash?: Input<string> } = build ? { directory: build.outdir, hash: build.hash.output.as<string>() } : { directory: at(CONSOLE.public) };
  return { main: at(`${CONSOLE.server}/index.mjs`), bundle: false, assets };
});
