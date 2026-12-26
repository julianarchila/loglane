import { expect, test } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { resources } from "./Loglane.ts";
import { UnfinishedUploads, UnfinishedUploadsProvider } from "./UnfinishedUploads.ts";

/** The removal policy of each resource that Loglane declares. */
async function policies(loglane: Effect.Effect<unknown, unknown, unknown>) {
  const stack = { name: "Test", stage: "test", resources: {} as Record<string, { RemovalPolicy?: string }>, bindings: {}, actions: {} };
  await Effect.runPromise(
    loglane.pipe(
      Effect.provideService(Stack, stack as never),
      Effect.provideService(Cloudflare.CloudflareEnvironment, Effect.succeed({ accountId: "a" }) as never),
      Effect.provide(Layer.provideMerge(AlchemyContextLive, PlatformServices)),
      Effect.scoped,
    ) as Effect.Effect<unknown>,
  );
  return Object.entries(stack.resources).map(([id, resource]) => [id.replace(/^.*\//, ""), resource.RemovalPolicy] as const);
}

test("what holds data is protected by default", async () => {
  const kept = (await policies(resources({ ownerEmail: "owner@example.com" }))).filter(([, policy]) => policy === "protect").map(([id]) => id);
  expect(kept.sort()).toEqual([
    "AiContent",
    "AlertObjects",
    "Catalog",
    "Db",
    "Index",
    "Lake",
    "LakeUploads",
    "Pipeline",
    "Session",
    "Sink",
    "Snapshots",
    "SourceMaps",
    "Stream",
    "Token",
    "UserObjects",
    "WorkspaceObjects",
  ]);
});

test("the app's removal policy counts for everything", async () => {
  const declared = await policies(resources({ ownerEmail: "owner@example.com" }).pipe(RemovalPolicy.destroy()));
  expect(declared.length).toBeGreaterThan(15);
  expect(declared.filter(([, policy]) => policy !== "destroy")).toEqual([]);
});

/** Deletes an `UnfinishedUploads`, with a bucket that answers each listing with the next of `pages`. */
async function abort(pages: string[][]) {
  const requests: string[] = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const answer = (body: string, status = 200) => HttpClientResponse.fromWeb(request, new Response(body, { status }));
      if (url.pathname.endsWith("/tokens/verify")) return answer(JSON.stringify({ result: { id: "id" } }));
      requests.push(`${request.method} ${url.pathname}`);
      if (request.method === "DELETE") return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
      const page = pages.shift();
      if (!page) return answer("<Error><Code>NoSuchBucket</Code><Message>gone</Message></Error>", 404);
      const uploads = page.map((id) => `<Upload><Key>${id}.parquet</Key><UploadId>${id}</UploadId></Upload>`).join("");
      return answer(`<ListMultipartUploadsResult>${uploads}</ListMultipartUploadsResult>`);
    }),
  );
  const notes: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      const provider = yield* UnfinishedUploads.Provider;
      const deleting = yield* provider
        .delete({
          olds: { accountId: "a", bucketName: "lake", token: Redacted.make("secret") },
          session: { note: (note: string) => Effect.sync(() => void notes.push(note)) },
        } as never)
        .pipe(Effect.forkChild);
      // Let the requests of each pass finish before the clock moves to the next.
      for (let pass = 0; pass < 10; pass++) {
        yield* Effect.promise(() => Bun.sleep(5));
        yield* TestClock.adjust("3 seconds");
      }
      yield* Fiber.join(deleting);
    }).pipe(
      Effect.provide(UnfinishedUploadsProvider()),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provide(TestClock.layer()),
      Effect.scoped,
    ) as Effect.Effect<void>,
  );
  return { requests, notes, left: pages.length };
}

test("aborts the unfinished uploads until a while passes with none", async () => {
  const { requests, notes, left } = await abort([["one", "two"], [], ["late"], [], [], [], ["never asked"]]);
  expect(requests.filter((request) => request.startsWith("DELETE")).map((request) => request.replace(/^.*\//, ""))).toEqual(["one.parquet", "two.parquet", "late.parquet"]);
  expect(notes).toEqual(["Aborted 3 unfinished uploads"]);
  expect(left).toBe(1);
});

test("a bucket that is already gone is fine", async () => {
  const { notes } = await abort([]);
  expect(notes).toEqual([]);
});
