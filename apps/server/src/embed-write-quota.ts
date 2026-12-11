const DEFAULT_DAILY_WRITE_LIMIT = 200_000;
const DEFAULT_MAX_SITES = 10_000;

const pragueDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export interface EmbedWriteQuota {
  /** Counts one storing request of a hosted site; false once the site used up today's quota. */
  consume(integrationId: string, now: Date): boolean;
}

export interface EmbedWriteQuotaOptions {
  /** Storing requests per site and Prague calendar day; 0 turns the quota off. */
  readonly dailyLimit?: number;
  readonly maxSites?: number;
  /** Called once per site and day, when the first request over the quota arrives. */
  readonly onExceeded?: (event: { integrationId: string; day: string; limit: number }) => void;
}

/**
 * Above the quota the checks still answer shoppers; only usage, observations and events are no
 * longer stored, so a flood of requests cannot grow the database without bound.
 */
export function createEmbedWriteQuota(options: EmbedWriteQuotaOptions = {}): EmbedWriteQuota {
  const dailyLimit = options.dailyLimit ?? DEFAULT_DAILY_WRITE_LIMIT;
  const maxSites = options.maxSites ?? DEFAULT_MAX_SITES;
  if (!Number.isInteger(dailyLimit) || dailyLimit < 0)
    throw new Error("Embed write quota dailyLimit must be a non-negative integer.");
  if (!Number.isInteger(maxSites) || maxSites < 1)
    throw new Error("Embed write quota maxSites must be a positive integer.");
  const onExceeded = options.onExceeded ?? logExceeded;
  let day = "";
  const counts = new Map<string, number>();

  return {
    consume(integrationId, now) {
      if (dailyLimit === 0) return true;
      const today = pragueDay.format(now);
      if (today !== day) {
        day = today;
        counts.clear();
      }
      const used = counts.get(integrationId);
      // Only verified integrations reach this point; past the cap a new site is not tracked.
      if (used === undefined && counts.size >= maxSites) return true;
      const next = (used ?? 0) + 1;
      if (next > dailyLimit + 1) return false;
      counts.set(integrationId, next);
      if (next === dailyLimit + 1) {
        onExceeded({ integrationId, day: today, limit: dailyLimit });
        return false;
      }
      return true;
    },
  };
}

function logExceeded(event: { integrationId: string; day: string; limit: number }): void {
  process.stdout.write(
    `${JSON.stringify({
      event: "embed_write_quota.exceeded",
      integration_id: event.integrationId,
      day: event.day,
      limit: event.limit,
    })}\n`,
  );
}

/** Reads a non-negative whole number from the environment; anything else keeps the default. */
export function environmentLimit(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Expected a non-negative whole number, got "${value}".`);
  }
  return parsed;
}
