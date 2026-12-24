// The columns of `events`, the table a SQL query reads, for whatever helps people write one. The api builds the
// table from its own list, and its tests hold the two together.
export type SqlColumnType = "timestamp" | "text" | "number" | "boolean" | "list";

const of = <T extends SqlColumnType>(type: T, names: string) => names.split(" ").map((name) => ({ name, type }));

export const EVENTS_TABLE = "events";
export const EVENTS_TABLE_COLUMNS: ReadonlyArray<{ name: string; type: SqlColumnType }> = [
  ...of("timestamp", "timestamp startTime endTime"),
  ...of("text", "dataset type service level message error source environment version"),
  ...of("text", "traceId spanId parentSpanId requestId insertId issueId fingerprint"),
  ...of("text", "spanName transactionName messageTemplate errorTemplate metricName"),
  ...of("text", "url path method kind route spanMethod targetType target system"),
  ...of("number", "statusCode durationMs traceDurationMs sampleInterval"),
  ...of("boolean", "isError truncated"),
  ...of("list", "attrNames attrValues numAttrNames numAttrValues"),
];
