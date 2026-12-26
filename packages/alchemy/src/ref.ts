import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { ID, INGEST_PREFIX, NAMESPACE } from "./ids.ts";

/** Where a Loglane is. What is left out is the stack, or the stage, being deployed. */
export interface From {
  readonly stack?: string;
  readonly stage?: string;
}

/** A Loglane of this or another stack, deployed to the same account: what sends telemetry to it needs. */
export const ref = (from: From = {}) =>
  Effect.all({
    ingest: Cloudflare.Worker.ref(`${NAMESPACE}/${ID.ingest}`, from),
    ingestToken: Effect.map(Alchemy.Random.ref(`${NAMESPACE}/${ID.ingestToken}`, from), prefixed(INGEST_PREFIX)),
  });

/** Loglane tells its secrets apart by how they start. */
export const prefixed =
  (prefix: string) =>
  ({ text }: Pick<Alchemy.Random, "text">) =>
    text.pipe(Output.map((value) => Redacted.make(prefix + Redacted.value(value))));
