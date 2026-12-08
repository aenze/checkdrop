const WINDOW_MS = 60_000;

export class AdminPasswordCapacityError extends Error {
  constructor() {
    super("Administrator password work capacity exhausted");
    this.name = "AdminPasswordCapacityError";
  }
}

/** Process-local admission, without a waiting queue. Also covers setup and password resets. */
export function createPasswordWorkLimiter(capacity: number) {
  let active = 0;
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= capacity) throw new AdminPasswordCapacityError();
    active += 1;
    try {
      return await work();
    } finally {
      active -= 1;
    }
  };
}

/**
 * At capacity live limits stay intact and are never evicted. New keys then either share one bounded
 * overflow budget ("shared") or pass untracked ("skip"). Use "skip" where an attacker could fill the
 * pool with keys of their choosing (client IPs, e-mail spellings): a shared budget would let them lock
 * out everyone new, including the owner. "skip" pools must sit behind a limit the attacker cannot
 * fill, such as the per-account total for existing accounts and the scrypt work limit. Keys added with
 * `force` are tracked even at capacity; use it only for keys the attacker cannot mint (existing accounts).
 */
export function createAdminWindowCounter(
  limit: number,
  maxEntries = 10_000,
  atCapacity: "shared" | "skip" = "shared",
) {
  const entries = new Map<string, { count: number; resetAt: number }>();
  let overflow = { count: 0, resetAt: 0 };
  let nextSweepAt = 0;
  function sweep(now: number) {
    if (overflow.resetAt <= now) overflow = { count: 0, resetAt: now + WINDOW_MS };
    if (now < nextSweepAt) return;
    for (const [key, entry] of entries) if (entry.resetAt <= now) entries.delete(key);
    nextSweepAt = now + 1_000;
  }
  return {
    blocked(key: string, now: number) {
      sweep(now);
      const entry = entries.get(key);
      if (entry) return entry.resetAt > now && entry.count >= limit;
      return atCapacity === "shared" && entries.size >= maxEntries && overflow.count >= 600;
    },
    add(key: string, now: number, force = false) {
      sweep(now);
      const entry = entries.get(key);
      if (!entry) {
        if (entries.size >= maxEntries && !force) {
          if (atCapacity === "skip") return true;
          if (overflow.count >= 600) return false;
          overflow.count += 1;
          return true;
        }
        entries.set(key, { count: 1, resetAt: now + WINDOW_MS });
      } else if (entry.resetAt <= now) {
        entry.count = 1;
        entry.resetAt = now + WINDOW_MS;
      } else entry.count += 1;
      return true;
    },
    /**
     * Return one attempt that never reached the password check. `addedAt` is the time passed to
     * `add`; a window that started later is left alone, so an undo never lowers a newer count.
     */
    undo(key: string, addedAt: number) {
      const entry = entries.get(key);
      if (entry && entry.resetAt - WINDOW_MS <= addedAt && entry.count > 0) entry.count -= 1;
    },
    clear(key: string) {
      entries.delete(key);
    },
  };
}
