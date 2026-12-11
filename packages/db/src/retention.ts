import type { Pool } from "pg";

/** Individual usage events and checkout events: technical records, kept for 90 days. */
export const EVENT_RETENTION_DAYS = 90;
/** Daily usage totals: kept for three years. */
export const USAGE_DAILY_RETENTION_YEARS = 3;
const DEFAULT_BATCH = 5_000;

export interface RetentionResult {
  readonly usageEventsSummarized: number;
  readonly usageDailyDeleted: number;
  readonly checkoutEventsDeleted: number;
}

/**
 * Moves old usage events into daily totals and deletes old checkout events, in bounded batches so
 * a missed run never holds long locks. Each usage batch is summed and deleted in one statement.
 */
export async function pruneUsageAndCheckoutEvents(
  pool: Pool,
  now: Date,
  options: { readonly batchSize?: number } = {},
): Promise<RetentionResult> {
  const batch = options.batchSize ?? DEFAULT_BATCH;
  if (!Number.isInteger(batch) || batch < 1)
    throw new Error("batchSize must be a positive integer.");
  const eventCutoff = new Date(now.getTime() - EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1_000);
  let usageEventsSummarized = 0;
  for (;;) {
    const result = await pool.query<{ moved: string }>(
      `WITH expired AS (
         SELECT id FROM app.usage_events WHERE created_at < $1
         ORDER BY created_at, id LIMIT $2 FOR UPDATE SKIP LOCKED
       ), deleted AS (
         DELETE FROM app.usage_events AS event USING expired WHERE event.id = expired.id
         RETURNING event.created_at, event.project_ref, event.api_key_id, event.operation,
           event.integration_mode, event.result_class, event.units
       ), summed AS (
         INSERT INTO app.usage_daily AS daily (
           day, project_ref, api_key_id, operation, integration_mode, result_class, requests, units
         )
         SELECT (created_at AT TIME ZONE 'Europe/Prague')::date, project_ref, api_key_id,
           operation, integration_mode, result_class, count(*), sum(units)
         FROM deleted
         GROUP BY 1, 2, 3, 4, 5, 6
         ON CONFLICT (day, project_ref, api_key_id, operation, integration_mode, result_class)
         DO UPDATE SET requests = daily.requests + EXCLUDED.requests,
           units = daily.units + EXCLUDED.units
         RETURNING 1
       )
       SELECT count(*) AS moved FROM deleted`,
      [eventCutoff, batch],
    );
    const moved = Number(result.rows[0]?.moved ?? 0);
    usageEventsSummarized += moved;
    if (moved < batch) break;
  }

  const dailyResult = await pool.query(
    `DELETE FROM app.usage_daily
     WHERE day < (($1::timestamptz AT TIME ZONE 'Europe/Prague')::date
       - make_interval(years => ${USAGE_DAILY_RETENTION_YEARS}))::date`,
    [now],
  );

  let checkoutEventsDeleted = 0;
  for (;;) {
    const result = await pool.query(
      `WITH expired AS (
         SELECT integration_id, event_id FROM app.checkout_events WHERE created_at < $1
         ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED
       ) DELETE FROM app.checkout_events AS event USING expired
       WHERE event.integration_id = expired.integration_id AND event.event_id = expired.event_id`,
      [eventCutoff, batch],
    );
    const deleted = result.rowCount ?? 0;
    checkoutEventsDeleted += deleted;
    if (deleted < batch) break;
  }

  return {
    usageEventsSummarized,
    usageDailyDeleted: dailyResult.rowCount ?? 0,
    checkoutEventsDeleted,
  };
}
