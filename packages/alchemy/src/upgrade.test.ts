import { expect, test } from "bun:test";
import { declared } from "./declared.fixture.ts";

// What a deployed Loglane cannot change. Its table is created with the first stream, and Cloudflare does not write to it
// from one with other fields: the ingest keeps answering 200, and everything that arrives is lost.
//
// If a change from upstream fails here, do not update the test: every Loglane already deployed would refuse to upgrade, or
// lose its telemetry without `RemovalPolicy.protect()`. Keep the previous values for those, or release it as a version that
// takes a new deployment, and say so in the README.

type Field = { name: string; type: string; required: boolean; items?: { type: string } };
test("the stream has the fields of the tables already deployed", async () => {
  const { schema, format } = (await declared()).props("Stream") as { schema: { fields: Field[] }; format?: unknown };
  const fields = schema.fields.map(({ name, type, required, items, ...rest }) => {
    expect(rest).toEqual({});
    return `${name}: ${type}${items ? `<${items.type}>` : ""}${required ? "!" : ""}`;
  });
  expect(format).toBeUndefined();
  expect(fields).toEqual([
    ...["workspaceId: string!", "dataset: string!", "type: string!", "timestamp: timestamp!", "service: string", "level: string", "message: string"],
    ...["error: string", "messageTemplate: string", "errorTemplate: string", "fingerprint: string", "issueId: string", "traceId: string"],
    ...["spanId: string", "parentSpanId: string", "spanName: string", "transactionName: string", "requestId: string", "url: string", "path: string"],
    ...["method: string", "metricName: string", "source: string", "insertId: string", "statusCode: int32", "durationMs: float64"],
    ...["traceDurationMs: float64", "kind: string", "route: string", "spanMethod: string", "targetType: string", "target: string", "system: string"],
    ...["environment: string", "version: string", "isError: bool", "sampleInterval: int32", "startTime: timestamp", "endTime: timestamp"],
    ...["attrNames: list<string>", "attrValues: list<string>", "numAttrNames: list<string>", "numAttrValues: list<float64>", "truncated: bool"],
  ]);
});

test("the sink is the one already deployed", async () => {
  const { catalog: _, token: __, ...options } = (await declared()).props("Sink");
  expect(options).toEqual({
    type: "basin_catalog",
    table: { namespace: "loglane", name: "events" },
    format: { type: "parquet", compression: "zstd" },
    rollingPolicy: { intervalSeconds: 10 },
  });
});

test("the domain can be taken off", async () => {
  const { props } = await declared();
  expect([props("Web").domain, props("LoglaneIngest").domain]).toEqual([null, null]);
});

test("retention can be turned off, and on again", async () => {
  const { bindings } = await declared({ retention: false });
  expect(bindings("Api")).toContain("LAKE_OPS");
  expect(bindings("Api")).not.toContain("LAKE_CATALOG_TOKEN");
});
