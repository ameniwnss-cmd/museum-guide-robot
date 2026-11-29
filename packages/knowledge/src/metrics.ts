export function distinct<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

export function firstHitRank(
  ranked: readonly number[],
  expected: readonly number[],
): number | null {
  const wanted = new Set(expected);
  const index = distinct(ranked).findIndex((id) => wanted.has(id));
  return index === -1 ? null : index + 1;
}

export interface RankSummary {
  count: number;
  hitAt1: number;
  recallAt5: number;
  mrrAt10: number;
}

export function summarizeRanks(ranks: readonly (number | null)[]): RankSummary {
  const count = ranks.length;
  if (count === 0) return { count, hitAt1: 0, recallAt5: 0, mrrAt10: 0 };
  const share = (test: (rank: number) => boolean) =>
    ranks.filter((rank) => rank !== null && test(rank)).length / count;
  const reciprocal = ranks.reduce<number>(
    (sum, rank) => sum + (rank !== null && rank <= 10 ? 1 / rank : 0),
    0,
  );
  return {
    count,
    hitAt1: share((rank) => rank === 1),
    recallAt5: share((rank) => rank <= 5),
    mrrAt10: reciprocal / count,
  };
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}
