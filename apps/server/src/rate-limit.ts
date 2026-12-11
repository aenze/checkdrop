import { isIP } from "node:net";
import { clientAdmissionKey } from "./client-address.js";

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_GLOBAL_AUTH_LIMIT = 600;
const DEFAULT_PREFIX_AUTH_LIMIT = 120;
const DEFAULT_CLIENT_AUTH_LIMIT = 600;
const DEFAULT_MAX_CONCURRENT_AUTH = 32;
const DEFAULT_MAX_CONCURRENT_CLIENT_AUTH = 8;
// One shopper's checkout session; a sessionless request shares one budget per site.
const DEFAULT_EMBED_SESSION_LIMIT = 90;
// Safety ceiling for all sessions of one site together.
const DEFAULT_EMBED_SITE_LIMIT = 3_000;
// One network address on one site: a new session per request must not use up the site's ceiling.
// About 20 shoppers filling in checkouts at once behind one shared address still fit.
const DEFAULT_EMBED_CLIENT_LIMIT = 300;
const DEFAULT_MAX_COUNTERS = 10_000;
const DEFAULT_KEY_VALIDATION_LIMIT = 120;

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

/** Separate budgets, so analytics or interaction events never use up a shopper's checks. */
export type EmbedRateLimitBucket = "validation" | "assist" | "checkout";

export interface PilotRateLimiter {
  /** Admission before key lookup; release the slot even when the store fails. */
  beginAuthentication(clientAddress: string): RateLimitDecision & { release(): void };
  /** Separate admission pool, so public embed lookups cannot occupy private-key slots. */
  beginEmbedAuthentication(clientAddress: string): RateLimitDecision & { release(): void };
  /** Only verified, active keys may consume this budget. */
  consumeAuthentication(keyPrefix: string): RateLimitDecision;
  consumeEmbed(
    siteKey: string,
    sessionId: string | null,
    bucket: EmbedRateLimitBucket,
    clientAddress?: string,
  ): RateLimitDecision;
  consumeValidation(apiKeyId: string): RateLimitDecision;
}

export interface PilotRateLimiterOptions {
  readonly now?: () => number;
  readonly windowMs?: number;
  readonly globalAuthenticationLimit?: number;
  readonly prefixAuthenticationLimit?: number;
  readonly clientAuthenticationLimit?: number;
  readonly maxConcurrentAuthentication?: number;
  readonly maxConcurrentClientAuthentication?: number;
  /** Hard cap per pool: private IPs, embed IPs, verified keys, embed sites and sessions. */
  readonly maxCounters?: number;
  readonly embedSessionLimit?: number;
  readonly embedSiteLimit?: number;
  /** Per network address and site; 0 turns the per-address budget off. */
  readonly embedClientLimit?: number;
  readonly keyValidationLimit?: number;
}

interface WindowCounter {
  count: number;
  resetAt: number;
}

export function createPilotRateLimiter(options: PilotRateLimiterOptions = {}): PilotRateLimiter {
  const now = options.now ?? Date.now;
  const windowMs = positiveInteger(options.windowMs, DEFAULT_WINDOW_MS, "windowMs");
  const globalAuthenticationLimit = positiveInteger(
    options.globalAuthenticationLimit,
    DEFAULT_GLOBAL_AUTH_LIMIT,
    "globalAuthenticationLimit",
  );
  const prefixAuthenticationLimit = positiveInteger(
    options.prefixAuthenticationLimit,
    DEFAULT_PREFIX_AUTH_LIMIT,
    "prefixAuthenticationLimit",
  );
  const clientAuthenticationLimit = positiveInteger(
    options.clientAuthenticationLimit,
    DEFAULT_CLIENT_AUTH_LIMIT,
    "clientAuthenticationLimit",
  );
  const maxConcurrentAuthentication = positiveInteger(
    options.maxConcurrentAuthentication,
    DEFAULT_MAX_CONCURRENT_AUTH,
    "maxConcurrentAuthentication",
  );
  const maxCounters = positiveInteger(options.maxCounters, DEFAULT_MAX_COUNTERS, "maxCounters");
  const maxConcurrentClientAuthentication = positiveInteger(
    options.maxConcurrentClientAuthentication,
    DEFAULT_MAX_CONCURRENT_CLIENT_AUTH,
    "maxConcurrentClientAuthentication",
  );
  const embedSessionLimit = positiveInteger(
    options.embedSessionLimit,
    DEFAULT_EMBED_SESSION_LIMIT,
    "embedSessionLimit",
  );
  const embedSiteLimit = positiveInteger(
    options.embedSiteLimit,
    DEFAULT_EMBED_SITE_LIMIT,
    "embedSiteLimit",
  );
  const keyValidationLimit = positiveInteger(
    options.keyValidationLimit,
    DEFAULT_KEY_VALIDATION_LIMIT,
    "keyValidationLimit",
  );
  const embedClientLimit = nonNegativeInteger(
    options.embedClientLimit,
    DEFAULT_EMBED_CLIENT_LIMIT,
    "embedClientLimit",
  );
  // Untrusted IPs and public sessions must not fill the private clients' counter pool.
  const verified = createCounterPool(maxCounters, windowMs);
  const embedSites = createCounterPool(maxCounters, windowMs, embedSiteLimit);
  const embedSessions = createCounterPool(maxCounters, windowMs, "skip");
  // At capacity new addresses pass untracked: the session and site budgets still apply.
  const embedClients = createCounterPool(maxCounters, windowMs, "skip");
  const admission = () => {
    // IPs are the caller's choice (an IPv6 /48 holds 65,536 /64s). At capacity new clients pass
    // untracked under the concurrency limits below: a shared budget would let one sprayer refuse
    // every new client, and API keys are too long to guess either way.
    const attempts = createCounterPool(maxCounters, windowMs, "skip");
    const clients = new Map<string, number>();
    let authenticating = 0;
    return (clientAddress: string) => {
      const clientKey = clientAdmissionKey(clientAddress);
      const releaseNothing = () => {};
      const active = clients.get(clientKey) ?? 0;
      if (
        authenticating >= maxConcurrentAuthentication ||
        active >= maxConcurrentClientAuthentication
      )
        return { allowed: false, retryAfterSeconds: 1, release: releaseNothing };
      const decision = attempts([[clientKey, clientAuthenticationLimit]], now());
      if (!decision.allowed) return { ...decision, release: releaseNothing };
      authenticating += 1;
      clients.set(clientKey, active + 1);
      let released = false;
      return {
        ...decision,
        release() {
          if (released) return;
          released = true;
          authenticating -= 1;
          const remaining = (clients.get(clientKey) ?? 1) - 1;
          if (remaining === 0) clients.delete(clientKey);
          else clients.set(clientKey, remaining);
        },
      };
    };
  };

  return {
    beginAuthentication: admission(),
    beginEmbedAuthentication: admission(),
    consumeAuthentication(keyPrefix) {
      return verified(
        [
          [`auth:prefix:${keyPrefix}`, prefixAuthenticationLimit],
          ["auth:global", globalAuthenticationLimit],
        ],
        now(),
      );
    },
    consumeEmbed(siteKey, sessionId, bucket, clientAddress) {
      const timestamp = now();
      const sessionBudget = [
        [`embed:${bucket}:session:${siteKey}:${sessionId ?? ""}`, embedSessionLimit],
      ] as const;
      const client = embedClientLimit > 0 ? publicClientKey(clientAddress) : null;
      const clientBudget = client
        ? ([[`embed:${bucket}:client:${siteKey}:${client}`, embedClientLimit]] as const)
        : null;
      // Check without charging first, so a denied session or address cannot spend its site's budget.
      if (clientBudget) {
        const address = embedClients(clientBudget, timestamp, true);
        if (!address.allowed) return address;
      }
      const session = embedSessions(sessionBudget, timestamp, true);
      if (!session.allowed) return session;
      const site = embedSites([[`embed:${bucket}:site:${siteKey}`, embedSiteLimit]], timestamp);
      if (!site.allowed) return site;
      if (clientBudget) embedClients(clientBudget, timestamp);
      // At session capacity new sessions use only the site budget; existing limits stay intact.
      return embedSessions(sessionBudget, timestamp);
    },
    consumeValidation(apiKeyId) {
      return verified([[`validation:key:${apiKeyId}`, keyValidationLimit]], now());
    },
  };
}

/** Check, then commit synchronously: rejected requests never allocate or evict live counters. */
function createCounterPool(
  maxCounters: number,
  windowMs: number,
  overflow: "reject" | "skip" | number = "reject",
) {
  const counters = new Map<string, WindowCounter>();
  let overflowCounter: WindowCounter = { count: 0, resetAt: 0 };
  let nextPruneAt = 0;
  return (
    budgets: readonly (readonly [string, number])[],
    timestamp: number,
    checkOnly = false,
  ): RateLimitDecision => {
    if (timestamp >= nextPruneAt) {
      nextPruneAt = timestamp + 1_000;
      for (const [key, counter] of counters) {
        if (timestamp >= counter.resetAt) counters.delete(key);
      }
    }

    let missing = 0;
    for (const [key, limit] of budgets) {
      const counter = counters.get(key);
      if (!counter) missing += 1;
      if (counter && timestamp < counter.resetAt && counter.count >= limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((counter.resetAt - timestamp) / 1_000)),
        };
      }
    }
    const full = counters.size + missing > maxCounters;
    if (full) {
      if (overflow === "reject") {
        let earliestReset = timestamp + windowMs;
        for (const counter of counters.values())
          earliestReset = Math.min(earliestReset, counter.resetAt);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((earliestReset - timestamp) / 1_000)),
        };
      }
      if (typeof overflow === "number") {
        if (timestamp >= overflowCounter.resetAt)
          overflowCounter = { count: 0, resetAt: timestamp + windowMs };
        if (overflowCounter.count >= overflow)
          return {
            allowed: false,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((overflowCounter.resetAt - timestamp) / 1_000),
            ),
          };
      }
    }
    if (checkOnly) return { allowed: true, retryAfterSeconds: 0 };
    if (full && typeof overflow === "number") overflowCounter.count += 1;

    for (const [key] of budgets) {
      const existing = counters.get(key);
      if (!existing && full) continue;
      const counter =
        !existing || timestamp >= existing.resetAt
          ? { count: 0, resetAt: timestamp + windowMs }
          : existing;
      counter.count += 1;
      counters.set(key, counter);
    }
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

/**
 * A private, loopback or unknown address means the proxy chain hides the shopper: every shopper
 * would then share one budget, so only public addresses get their own.
 */
function publicClientKey(clientAddress: string | undefined): string | null {
  if (!clientAddress) return null;
  const family = isIP(clientAddress);
  if (family === 0 || isPrivateAddress(clientAddress, family)) return null;
  return clientAdmissionKey(clientAddress);
}

function isPrivateAddress(address: string, family: number): boolean {
  if (family === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice(7);
    return isIP(mapped) === 4 ? isPrivateAddress(mapped, 4) : true;
  }
  return /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
}

function nonNegativeInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw new Error(`Pilot rate limiter ${name} must be a non-negative integer.`);
  }
  return resolved;
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new Error(`Pilot rate limiter ${name} must be a positive integer.`);
  }
  return resolved;
}
