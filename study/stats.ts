// The numbers of the evaluation's analysis (#132), apart from reading the results: a paired comparison of the two
// conditions by Wilcoxon's signed-rank test (exact, for the few people a study like this has), its effect size, and
// how many people a study needs to find an effect that large.

export const mean = (list: number[]) => list.reduce((sum, value) => sum + value, 0) / list.length;

export function sd(list: number[]): number {
  const average = mean(list);
  return Math.sqrt(list.reduce((sum, value) => sum + (value - average) ** 2, 0) / (list.length - 1));
}

/** Wilcoxon's signed-rank test of paired differences, two-sided, with the exact distribution: a difference of 0 is
 *  left out, and tied sizes share their ranks. w: the sum of the ranks of the positive differences. */
export function wilcoxon(differences: number[]): { n: number; w: number; p: number } {
  const kept = differences.filter((value) => value !== 0);
  const n = kept.length;
  if (!n) return { n, w: 0, p: 1 };
  const order = kept.map((value, at) => ({ size: Math.abs(value), at })).sort((one, other) => one.size - other.size);
  const ranks = new Array<number>(n);
  for (let from = 0; from < n; ) {
    let to = from;
    while (to + 1 < n && order[to + 1].size === order[from].size) to += 1;
    for (let at = from; at <= to; at += 1) ranks[order[at].at] = (from + to) / 2 + 1; // shared ranks are halves at most
    from = to + 1;
  }
  const w = kept.reduce((sum, value, at) => sum + (value > 0 ? ranks[at] : 0), 0);
  // how many of the 2^n ways of giving the differences their signs give each sum, counted in half ranks
  let ways = new Map<number, number>([[0, 1]]);
  for (const rank of ranks) {
    const next = new Map(ways);
    for (const [sum, count] of ways) next.set(sum + rank * 2, (next.get(sum + rank * 2) ?? 0) + count);
    ways = next;
  }
  const all = 2 ** n;
  let below = 0;
  let above = 0;
  for (const [sum, count] of ways) {
    if (sum <= w * 2) below += count;
    if (sum >= w * 2) above += count;
  }
  return { n, w, p: Math.min(1, (2 * Math.min(below, above)) / all) };
}

/** Cohen's dz: the mean of the paired differences in their own standard deviations. */
export const cohenDz = (differences: number[]) => mean(differences) / sd(differences);

/** How many people a paired study needs to find an effect of dz (two-sided, alpha 0.05, power 0.8), by the normal
 *  approximation with one added for the t distribution. */
export const peopleFor = (dz: number) => Math.ceil(((1.959964 + 0.841621) / Math.abs(dz)) ** 2) + 1;
