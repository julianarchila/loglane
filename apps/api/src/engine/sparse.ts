import * as logger from "@loglane/core/logger";
import type { QueryRunner } from "./clients";
import { toNumber } from "./mapping";
import { type WaeScope, waeSamplingSql } from "./wae-sql";

// Analytics Engine keeps a sample. Weighting makes a count over many points close to the truth, but a rare
// event is usually not in the sample at all, and its count reads zero. An answer that rests on fewer points
// than this is read from the lake instead, when the window was sampled.
export const SPARSE_POINTS = 100;

type Row = Record<string, unknown>;

export function pointsOf(rows: Row[]): number {
  return rows.reduce((sum, row) => sum + (toNumber(row.r) ?? 0), 0);
}

// One per request: whether the window was sampled is asked once, and only when an answer is sparse.
export class SparseFallback {
  private sampled: Promise<boolean> | undefined;

  constructor(
    private readonly runner: QueryRunner,
    private readonly scope: WaeScope,
  ) {}

  private wasSampled(): Promise<boolean> {
    this.sampled ??= this.runner.runWae(waeSamplingSql(this.scope)).then(([row]) => (toNumber(row?.n) ?? 0) > (toNumber(row?.r) ?? 0));
    return this.sampled;
  }

  // The lake's answer when it is the better one, else null. The lake trails Analytics Engine by minutes, so
  // one that holds fewer events than there are points is behind, and the fast path's answer stands. It also
  // stands when the lake fails: the fast path did answer.
  async read<T>(points: number, readLake: () => Promise<{ answer: T; events: number }>): Promise<T | null> {
    if (this.runner.dry || points >= SPARSE_POINTS) return null;
    try {
      if (!(await this.wasSampled())) return null;
      const { answer, events } = await readLake();
      return events >= points ? answer : null;
    } catch (error) {
      logger.warn("Could not check a sparse fast path answer against the lake", { points }, error);
      return null;
    }
  }
}
