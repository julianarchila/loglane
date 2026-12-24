import { createHash } from "node:crypto";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

/** Creates the workspace, its owner and its keys (apps/api/src/setup.ts). Runs on a deploy that changes any of these. */
export const Setup = Alchemy.Action(
  "Setup",
  Effect.fn(function* (input: {
    url: string;
    apiKey: Redacted.Redacted<string>;
    ingestToken: Redacted.Redacted<string>;
    owner: { email: string; password: Redacted.Redacted<string> };
  }) {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const configuration = [Redacted.value(input.ingestToken), Redacted.value(input.apiKey), input.owner.email, Redacted.value(input.owner.password)].join("\n");
    return yield* HttpClientRequest.post(`${input.url}/api/setup`).pipe(
      HttpClientRequest.bearerToken(input.apiKey),
      HttpClientRequest.setHeader("x-loglane-setup", createHash("sha256").update(configuration).digest("hex")),
      client.execute,
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ workspaceId: Schema.String }))),
      // A new url takes a while to answer, and after a change the previous version still can.
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
    );
  }),
);
