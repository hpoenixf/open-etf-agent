// This is diversity, not determining if two memories agree or supersede each
// other. Keep the best match, then penalize only very similar neighbours.
// Rows are already relevant, bounded and deterministically ordered by PG.
const resultLimit = 5;
const closeNeighbours = 0.06; // cosine similarity above 0.94
const maxPenalty = 0.27;

const distance = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2;

export function diversifyConversationRecall<
  Row extends { query_distance?: unknown; candidate_distances?: unknown }
>(rows: readonly Row[]): readonly Row[] {
  const metrics = rows.map(({ query_distance, candidate_distances }) =>
    distance(query_distance) &&
    Array.isArray(candidate_distances) &&
    candidate_distances.length === rows.length &&
    candidate_distances.every(distance)
      ? { query: query_distance, paired: candidate_distances as number[] }
      : null
  );
  // A custom PG adapter's missing numeric metadata cannot make a less
  // relevant row eligible. Preserve the original order, with no second query.
  if (!metrics.every((row) => row !== null)) return rows.slice(0, resultLimit);
  const selected: number[] = [];
  const remaining = new Set(rows.keys());
  while (remaining.size && selected.length < resultLimit) {
    let winner = -1,
      best = Infinity;
    for (const index of remaining) {
      const { query, paired } = metrics[index];
      const overlap = selected.reduce(
        (worst, prior) => Math.max(worst, 1 - paired[prior] / closeNeighbours),
        0
      );
      const score = query + maxPenalty * overlap;
      if (score < best) {
        best = score;
        winner = index;
      }
    }
    remaining.delete(winner);
    selected.push(winner);
  }
  return selected.map((index) => rows[index]);
}
