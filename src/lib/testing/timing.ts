/*
 * Time budgets for tests that pin an algorithm's shape (linear, not quadratic), not a machine's speed. A budget is a
 * multiple of a reference measured now, on this machine, under the same instrumentation: a runner three or four times
 * slower, or coverage, slows the reference and the work alike, while quadratic work on hostile input stays hundreds of
 * times over.
 */

/** How long `fn` takes, in milliseconds. */
export function msOf(fn: () => unknown): number {
  const started = performance.now();
  fn();
  return performance.now() - started;
}

/** The same for asynchronous work. */
export async function msOfAsync(fn: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await fn();
  return performance.now() - started;
}

/**
 * A budget of `factor` times what `reference` takes (the best of three runs, so one slow run does not inflate it) plus
 * `slackMs` for timer resolution and garbage collection.
 */
export function budgetFrom(
  reference: () => unknown,
  factor: number,
  slackMs = 50,
): number {
  const best = Math.min(msOf(reference), msOf(reference), msOf(reference));
  return best * factor + slackMs;
}
