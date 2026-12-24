import type { SqlSuggestion } from "~/utils/telemetry/sql";
import type { SuggestedQuery } from "~/utils/telemetry/suggested-queries";
import { DEFAULT_RANGE, type ExplorerQuery } from "./query";

// The drawings on suggested-query cards. Each kind keeps its story (latency dense and low with a burst, errors
// quiet with spikes, one outgoing call slowing down…), but where the burst lands, how the bars rank and how the
// lines wander comes from a generator seeded with the query's hash: every card looks different, and the same
// card looks the same on every visit.

// The query without its time range, keys sorted: the same query hashes the same whatever range it is run over.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

// FNV-1a, 32 bits.
export function queryHash(query: ExplorerQuery): number {
  const { range: _range, ...rest } = query;
  return textHash(canonical(rest));
}

function textHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

// mulberry32: small, fast, and the same sequence for the same seed everywhere.
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Random = () => number;
const between = (random: Random, from: number, to: number) => from + random() * (to - from);
const integer = (random: Random, from: number, to: number) => Math.floor(between(random, from, to + 1));
// A smooth wave in 0..1, shifted by a phase so no two cards share it.
const wave = (index: number, phase: number) => (Math.sin(index * 1.7 + phase) + Math.sin(index * 0.6 + phase * 2.3) + 2) / 4;
// A ranked list: the first at 100, each next a fraction of the one before.
const decreasing = (random: Random, length: number, from = 0.55, to = 0.85) => {
  const values = [100];
  while (values.length < length) values.push((values.at(-1) ?? 100) * between(random, from, to));
  return values;
};

export const HEATMAP_COLUMNS = 26;
export const HEATMAP_ROWS = 7;

// Latency: most requests low and dense, a few slow ones scattered high, a burst somewhere in the window.
function heatmap(random: Random) {
  const phase = between(random, 0, 10);
  const burstAt = integer(random, 8, HEATMAP_COLUMNS - 4);
  const burstRow = between(random, 2.5, 4);
  const outliers = new Set(Array.from({ length: integer(random, 3, 6) }, () => `${integer(random, 0, HEATMAP_COLUMNS - 1)}:${integer(random, 4, HEATMAP_ROWS - 1)}`));
  return Array.from({ length: HEATMAP_COLUMNS }, (_, x) =>
    Array.from({ length: HEATMAP_ROWS }, (_, y) => {
      const base = Math.max(0, 1 - y / 2.4) ** 1.5 * (0.2 + wave(x, phase) * 0.8);
      const burst = Math.abs(x - burstAt) <= 1 ? Math.max(0, 0.8 - Math.abs(y - burstRow) * 0.25) : 0;
      const outlier = outliers.has(`${x}:${y}`) ? 0.5 : 0;
      return Math.min(1, base + burst + outlier);
    }),
  ).flatMap((column, x) => column.map((strength, y) => ({ x, y, strength })).filter((cell) => cell.strength > 0.06));
}

// Errors: a quiet floor, two spikes, each with a smaller bar after it.
function spikes(random: Random) {
  const phase = between(random, 0, 10);
  const first = integer(random, 3, 14);
  const second = integer(random, first + 6, 29);
  const peaks = new Map([
    [first, between(random, 0.6, 0.95)],
    [first + 1, between(random, 0.3, 0.6)],
    [second, between(random, 0.75, 1)],
    [second + 1, between(random, 0.25, 0.5)],
  ]);
  return Array.from({ length: 32 }, (_, index) => {
    const spike = peaks.get(index) ?? 0;
    return { height: spike || 0.08 + wave(index, phase) * 0.14, accent: spike > 0 };
  });
}

// A trace: the root, two children, each with a child of its own.
function waterfall(random: Random) {
  const firstLeft = between(random, 2, 8);
  const firstWidth = between(random, 25, 42);
  const nestedLeft = firstLeft + between(random, 3, 8);
  const nestedWidth = firstWidth * between(random, 0.35, 0.65);
  const secondLeft = firstLeft + firstWidth + between(random, 2, 6);
  const secondWidth = between(random, 0.5, 0.95) * (98 - secondLeft);
  const lastLeft = secondLeft + between(random, 3, 10);
  const lastWidth = Math.min(secondWidth * between(random, 0.3, 0.6), 98 - lastLeft);
  return [
    { left: 0, width: 100 },
    { left: firstLeft, width: firstWidth },
    { left: nestedLeft, width: nestedWidth },
    { left: secondLeft, width: secondWidth },
    { left: lastLeft, width: lastWidth },
  ];
}

// Status codes: a tall 2xx stack, a thin 4xx band, a 5xx burst somewhere.
function stacked(random: Random) {
  const okPhase = between(random, 0, 10);
  const clientPhase = between(random, 0, 10);
  const burstAt = integer(random, 6, 18);
  // At most 0.7 + 0.11 + 0.18: the stack never leaves the frame.
  const burst = between(random, 0.12, 0.18);
  return Array.from({ length: 22 }, (_, index) => ({
    ok: 0.4 + wave(index, okPhase) * 0.3,
    client: 0.06 + wave(index, clientPhase) * 0.05,
    server: Math.abs(index - burstAt) <= 1 ? burst - Math.abs(index - burstAt) * 0.05 : 0.015,
  }));
}

// Outgoing calls: one call slowing down, the others flat.
const linePath = (values: number[]) =>
  values.map((value, index) => `${index === 0 ? "M" : "L"}${((index / (values.length - 1)) * 100).toFixed(1)} ${(40 - value * 40).toFixed(1)}`).join(" ");
function lines(random: Random) {
  const curve = between(random, 1.5, 3);
  const start = between(random, 0.15, 0.35);
  const rise = between(random, 0.45, 0.65);
  const phases = [between(random, 0, 10), between(random, 0, 10), between(random, 0, 10)];
  const levels = [between(random, 0.25, 0.4), between(random, 0.08, 0.2)];
  return [
    { d: linePath(Array.from({ length: 24 }, (_, index) => start + (index / 23) ** curve * rise + wave(index, phases[0] ?? 0) * 0.08)), accent: true },
    { d: linePath(Array.from({ length: 24 }, (_, index) => (levels[0] ?? 0.3) + wave(index, phases[1] ?? 0) * 0.12)), accent: false },
    { d: linePath(Array.from({ length: 24 }, (_, index) => (levels[1] ?? 0.12) + wave(index, phases[2] ?? 0) * 0.08)), accent: false },
  ];
}

// Patterns: log messages, each with a little trend; one of them rising.
function patterns(random: Random) {
  const rising = integer(random, 0, 3);
  return Array.from({ length: 4 }, (_, index) => ({
    text: between(random, 45, 80),
    accent: index === rising,
    trend: index === rising ? Array.from({ length: 7 }, (_, step) => Math.min(8, 1 + step * between(random, 0.8, 1.2))) : Array.from({ length: 7 }, () => between(random, 1, 5)),
  }));
}

export type CardSketch = ReturnType<typeof cardSketch>;

export function cardSketch(seed: number) {
  const random = seededRandom(seed);
  return {
    heatmap: heatmap(random),
    ranked: decreasing(random, 5),
    spikes: spikes(random),
    table: Array.from({ length: 4 }, () => ({ label: between(random, 35, 65), values: [between(random, 20, 75), between(random, 20, 75), between(random, 20, 75)] })),
    patterns: patterns(random),
    waterfall: waterfall(random),
    stacked: stacked(random),
    lines: lines(random),
    common: decreasing(random, 5, 0.5, 0.8).map((count) => ({ text: between(random, 45, 80), count })),
  };
}

// The seed of a suggestion's drawing: its query's hash, the time range left out.
export function suggestionSeed(suggestion: Pick<SuggestedQuery, "query"> | Pick<SqlSuggestion, "sql">): number {
  return "sql" in suggestion ? textHash(suggestion.sql) : queryHash(suggestion.query(DEFAULT_RANGE));
}
