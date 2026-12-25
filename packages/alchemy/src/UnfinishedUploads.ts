import * as Credentials from "@distilled.cloud/aws/Credentials";
import * as Endpoint from "@distilled.cloud/aws/Endpoint";
import type { RegionName } from "@distilled.cloud/aws/Region";
import * as s3 from "@distilled.cloud/aws/s3";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

interface Props {
  readonly accountId: string;
  readonly bucketName: string;
  /** An API token that can write to the bucket. */
  readonly token: Redacted.Redacted<string>;
}

/**
 * Lets a bucket that a Basin sink writes to be deleted. The file the sink was writing stays as an unfinished multipart
 * upload, and R2 keeps the bucket until it expires, 7 days later. Alchemy aborts them only when it is signed in with an
 * API token, so with an OAuth login `destroy` fails.
 *
 * Creating it does nothing. Deleting it aborts those uploads, and never touches a finished object. What writes to the
 * bucket takes `bucketName` from here, so that it is gone by then.
 */
export type UnfinishedUploads = Resource<"Loglane.UnfinishedUploads", Props, { bucketName: string }>;
export const UnfinishedUploads = Resource<UnfinishedUploads>("Loglane.UnfinishedUploads");

/** R2's S3 credentials come from an API token: its id, and the hash of its value. */
const s3Access = Effect.fn(function* ({ accountId, token }: Props) {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const verify = (owner: string) =>
    HttpClientRequest.get(`https://api.cloudflare.com/client/v4/${owner}/tokens/verify`).pipe(
      HttpClientRequest.bearerToken(token),
      client.execute,
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ result: Schema.Struct({ id: Schema.String }) }))),
    );
  const { result } = yield* verify(`accounts/${accountId}`).pipe(Effect.catch(() => verify("user")));
  const secretAccessKey = Redacted.make(yield* sha256(Redacted.value(token)));
  return Layer.mergeAll(
    Layer.succeed(Credentials.Credentials, Effect.succeed({ accessKeyId: Redacted.make(result.id), secretAccessKey, sessionToken: undefined, region: "auto" as RegionName })),
    Endpoint.of(`https://${accountId}.r2.cloudflarestorage.com`),
  );
});

/** Aborts a page of uploads, and says how many there were. */
const abortPage = Effect.fn(function* (Bucket: string) {
  const { Uploads = [] } = yield* s3.listMultipartUploads({ Bucket });
  yield* Effect.forEach(Uploads, ({ Key = "", UploadId = "" }) => s3.abortMultipartUpload({ Bucket, Key, UploadId }).pipe(Effect.catchTag("NoSuchUpload", () => Effect.void)), {
    concurrency: 10,
  });
  return Uploads.length;
});

export const UnfinishedUploadsProvider = () =>
  Provider.succeed(
    UnfinishedUploads,
    UnfinishedUploads.Provider.of({
      reconcile: ({ news }) => Effect.succeed({ bucketName: news.bucketName }),
      delete: Effect.fn(function* ({ olds, session }) {
        const access = yield* s3Access(olds);
        let aborted = 0;
        // A sink that was just deleted can still start one, so it goes on until a while passes with none.
        yield* abortPage(olds.bucketName).pipe(
          Effect.tap((found) =>
            Effect.sync(() => {
              aborted += found;
            }),
          ),
          Effect.repeat({ schedule: Schedule.spaced("3 seconds"), until: quietFor(3), times: 100 }),
          Effect.catchTag("NoSuchBucket", () => Effect.void),
          Effect.provide(access),
        );
        if (aborted > 0) yield* session.note(`Aborted ${aborted} unfinished uploads`);
      }),
      list: () => Effect.succeed([]),
    }),
  );

/** True once it has been given 0 that many times in a row. */
function quietFor(times: number) {
  let quiet = 0;
  return (found: number) => {
    quiet = found === 0 ? quiet + 1 : 0;
    return quiet >= times;
  };
}
