import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { Stack } from "alchemy/Stack";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type Options, resources } from "./Loglane.ts";

type Bound = { data: { bindings?: Array<{ name: string }>; env?: object } };

/** What Loglane declares, without deploying it: the properties of a resource, and what is bound to it later. */
export async function declared(options?: Partial<Options>) {
  const stack = { name: "Test", stage: "test", resources: {} as Record<string, { Props: Record<string, unknown> }>, bindings: {} as Record<string, Bound[]>, actions: {} };
  await Effect.runPromise(
    resources({ ownerEmail: "owner@example.com", ...options }).pipe(
      Effect.provideService(Stack, stack as never),
      Effect.provideService(Cloudflare.CloudflareEnvironment, Effect.succeed({ accountId: "a" }) as never),
      Effect.provide(Layer.provideMerge(AlchemyContextLive, PlatformServices)),
      Effect.scoped,
    ) as Effect.Effect<unknown>,
  );
  const props = (id: string) => stack.resources[`Loglane/${id}`]?.Props ?? {};
  const bindings = (id: string) => [
    ...Object.keys((props(id).env as object | undefined) ?? {}),
    ...(stack.bindings[`Loglane/${id}`] ?? []).flatMap(({ data }) => [...(data.bindings ?? []).map(({ name }) => name), ...Object.keys(data.env ?? {})]),
  ];
  return { props, bindings };
}
