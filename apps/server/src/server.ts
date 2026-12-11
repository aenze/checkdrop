import { createPostgresPilotStore } from "@checkdrop/db";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { configuredCustomerAuthorization } from "./customer-auth-config.js";
import { createEmbedWriteQuota, environmentLimit } from "./embed-write-quota.js";
import { assertInstanceSecrets, ensureConfiguredPilotKey } from "./instance-bootstrap.js";
import { readInstanceConfig } from "./instance-config.js";
import { createPilotRateLimiter } from "./rate-limit.js";

assertInstanceSecrets();
const instanceConfig = readInstanceConfig();
if (process.env.CHECKDROP_DATABASE_URL && process.env.CHECKDROP_PILOT_API_KEY) {
  const pilotStore = createPostgresPilotStore(process.env.CHECKDROP_DATABASE_URL);
  const result = await ensureConfiguredPilotKey(process.env, pilotStore).finally(() =>
    pilotStore.close(),
  );
  process.stdout.write(`${JSON.stringify({ event: "pilot_key", result })}\n`);
}
const port = Number(process.env.PORT ?? "8787");
const customerAuthorizer = configuredCustomerAuthorization(process.env);
// Both are on by default; 0 turns one off without a new release.
const embedClientLimit = environmentLimit(process.env.CHECKDROP_EMBED_CLIENT_LIMIT);
const embedDailyWrites = environmentLimit(process.env.CHECKDROP_EMBED_DAILY_WRITES);
serve(
  {
    fetch: createApp({
      instanceConfig,
      rateLimiter: createPilotRateLimiter(
        embedClientLimit === undefined ? {} : { embedClientLimit },
      ),
      embedWriteQuota: createEmbedWriteQuota(
        embedDailyWrites === undefined ? {} : { dailyLimit: embedDailyWrites },
      ),
      trustedProxyAddresses: (process.env.CHECKDROP_TRUSTED_PROXY_IPS ?? "")
        .split(",")
        .map((address) => address.trim())
        .filter(Boolean),
      ...(customerAuthorizer ? { customerAuthorizer } : {}),
      onRequestTiming: (timing) => {
        process.stdout.write(`${JSON.stringify({ event: "request_timing", ...timing })}\n`);
      },
    }).fetch,
    hostname: "0.0.0.0",
    port,
  },
  ({ port: activePort }) => {
    process.stdout.write(`Checkdrop server listening on port ${activePort}\n`);
  },
);
