import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** Answers, or fails in the two ways that matter here: `/die` is a defect, and `/cpu` is killed by Cloudflare. */
export const answer = Effect.gen(function* () {
  const { url } = yield* HttpServerRequest;
  yield* Effect.logInfo("both log").pipe(Effect.withSpan("both.work"));
  if (url.includes("/die")) return yield* Effect.die(new Error("a defect of the app"));
  if (url.includes("/cpu")) for (;;) Math.random();
  return HttpServerResponse.text("ok\n");
});
