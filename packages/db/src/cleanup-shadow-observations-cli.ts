import { createPool } from "./pool.js";
import { pruneUsageAndCheckoutEvents } from "./retention.js";
import { createPostgresShadowObservationStore } from "./shadow-observation.js";

const connectionString = process.env.CHECKDROP_DATABASE_URL;
if (!connectionString) {
  throw new Error("CHECKDROP_DATABASE_URL is required for shadow observation cleanup.");
}

// Value-free cleanup: deletes by time only, in batches, and never reads stored values.
const now = new Date();
const observations = createPostgresShadowObservationStore(connectionString);
const pool = createPool({ connectionString, max: 1 });

try {
  const deleted = await observations.deleteExpired(now);
  const retention = await pruneUsageAndCheckoutEvents(pool, now);
  process.stdout.write(
    `${JSON.stringify({
      event: "shadow_observations.cleanup.complete",
      deleted,
      usage_events_summarized: retention.usageEventsSummarized,
      usage_daily_deleted: retention.usageDailyDeleted,
      checkout_events_deleted: retention.checkoutEventsDeleted,
    })}\n`,
  );
} finally {
  await Promise.all([observations.close(), pool.end()]);
}
