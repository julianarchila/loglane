import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AnyValue, KeyValue } from "effect/observability/OtlpResource";
import * as OtlpSerialization from "effect/observability/OtlpSerialization";

/**
 * Given a text, returns what to send in its place. The value of an attribute comes with the name of it, and a number comes
 * as text. An object is a single text, with everything in it: that is how Effect encodes it.
 */
export type Redact = (text: string, attribute?: string) => string;

/** The fields, of any signal, with a text that the app wrote. Effect names an event of a span after the log it comes from. */
const TEXTS = ["name", "description", "message"];

/** Passes what the app wrote through `redact` before it is encoded. What a metric measured stays as it is. */
export const layer = (redact: Redact) => {
  const value = (given: AnyValue, attribute?: string): AnyValue => {
    if (given.arrayValue) return { arrayValue: { values: given.arrayValue.values.map((item) => value(item, attribute)) } };
    const text = given.stringValue ?? given.intValue ?? given.doubleValue;
    if (typeof text !== "string" && typeof text !== "number") return given;
    const redacted = redact(String(text), attribute);
    return redacted === String(text) ? given : { stringValue: redacted };
  };

  /** Every signal is a tree of plain objects. */
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node !== "object" || node === null) return node;
    return Object.fromEntries(
      Object.entries(node).map(([field, inner]) => {
        if (field === "attributes") return [field, (inner as ReadonlyArray<KeyValue>).map((item) => ({ key: redact(item.key), value: value(item.value, item.key) }))];
        if (field === "body") return [field, value(inner)];
        if (TEXTS.includes(field) && typeof inner === "string") return [field, redact(inner)];
        return [field, walk(inner)];
      }),
    );
  };

  return Layer.effect(
    OtlpSerialization.OtlpSerialization,
    Effect.map(OtlpSerialization.OtlpSerialization, (to) => ({
      ...to,
      traces: (data) => to.traces(walk(data) as typeof data),
      logs: (data) => to.logs(walk(data) as typeof data),
      metrics: (data) => to.metrics(walk(data) as typeof data),
    })),
  );
};
