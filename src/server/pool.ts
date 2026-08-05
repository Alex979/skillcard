/**
 * Bounded-concurrency map, results in input order.
 *
 * Both places that need it are doing the same thing for the same reason: fan a
 * batch of expensive card jobs out a few at a time. Queueing a fifty-card deck
 * with no limit starts fifty bundlers at once and the server stops answering
 * anything else; building a ten-card deck serially takes long enough that the
 * user gives up, and unbounded parallelism just trades that for a rate limit.
 *
 * `limit` is clamped to at least one worker, and to no more workers than there
 * are items.
 */
export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await run(items[index]!, index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}
