// @implements REQ-031b REQ-139
// One deadline race, with the timer always cleared. A response released at a
// latency ceiling must not leave a live handle behind for the rest of the
// ceiling, so the timeout is cancelled as soon as either side settles. Pure
// timing helper: no network, no state.

export type DeadlineOutcome<T> =
  | { settled: true; value: T }
  | { settled: false; value?: undefined };

/**
 * REQ-031b/REQ-139: race work against a deadline. The optional `onDeadline`
 * runs when the ceiling is reached and before the outcome resolves, so a caller
 * can abort the work it started. The timer is cleared in `finally`, whether the
 * work won or the deadline did.
 */
export async function raceWithDeadline<T>(
  work: Promise<T>,
  ms: number,
  onDeadline?: () => void,
): Promise<DeadlineOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<DeadlineOutcome<T>>((resolve) => {
    timer = setTimeout(() => {
      onDeadline?.();
      resolve({ settled: false });
    }, ms);
  });
  try {
    return await Promise.race([
      work.then((value): DeadlineOutcome<T> => ({ settled: true, value })),
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
