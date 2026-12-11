import { describe, expect, it, vi } from "vitest";
import { createPilotRateLimiter } from "../src/rate-limit.js";

describe("bounded pilot rate limits", () => {
  it("reserves concurrent lookup capacity for other connection IPs", () => {
    const limiter = createPilotRateLimiter({ now: () => 0 });
    const busy = Array.from({ length: 32 }, () => limiter.beginAuthentication("192.0.2.1"));
    expect(busy.filter((attempt) => attempt.allowed)).toHaveLength(8);
    const other = limiter.beginAuthentication("192.0.2.2");
    expect(other.allowed).toBe(true);
    other.release();
    for (const attempt of busy) attempt.release();
    expect(limiter.beginAuthentication("192.0.2.1").allowed).toBe(true);
  });

  it("keeps other sites available when two public sites fill the session pool", () => {
    let clock = 0;
    const limiter = createPilotRateLimiter({ now: () => clock });
    for (const bucket of ["validation", "assist", "checkout"] as const) {
      for (let index = 0; index < 3_000; index += 1)
        expect(limiter.consumeEmbed("first-site", `session-${index}`, bucket).allowed).toBe(true);
    }
    // More than 10,000 distinct sessions across two sites, below each site's ceiling.
    for (let index = 0; index < 1_500; index += 1)
      expect(limiter.consumeEmbed("second-site", `session-${index}`, "validation").allowed).toBe(
        true,
      );
    expect(limiter.consumeEmbed("third-site", "session", "validation").allowed).toBe(true);
    expect(limiter.consumeAuthentication("private-client").allowed).toBe(true);
    clock = 60_000;
    expect(limiter.consumeEmbed("third-site", "session", "validation").allowed).toBe(true);
  });

  it("does not charge the shared budget for a throttled authenticated prefix", () => {
    const limiter = createPilotRateLimiter({
      now: () => 0,
      globalAuthenticationLimit: 2,
      prefixAuthenticationLimit: 1,
    });
    expect(limiter.consumeAuthentication("first").allowed).toBe(true);
    for (let index = 0; index < 10; index += 1)
      expect(limiter.consumeAuthentication("first").allowed).toBe(false);
    expect(limiter.consumeAuthentication("second").allowed).toBe(true);
    expect(limiter.consumeAuthentication("third").allowed).toBe(false);
  });

  it("does not allocate sessions once the site's budget is exhausted", () => {
    const limiter = createPilotRateLimiter({ now: () => 0, embedSiteLimit: 1 });
    expect(limiter.consumeEmbed("site", "first", "validation").allowed).toBe(true);
    const writes = vi.spyOn(Map.prototype, "set");
    try {
      for (let index = 0; index < 100; index += 1)
        expect(limiter.consumeEmbed("site", `session-${index}`, "validation").allowed).toBe(false);
      expect(writes).not.toHaveBeenCalled();
    } finally {
      writes.mockRestore();
    }
  });

  it("falls back to the site budget at session capacity without resetting live limits", () => {
    let clock = 0;
    const limiter = createPilotRateLimiter({
      now: () => clock,
      maxCounters: 3,
      embedSessionLimit: 1,
      embedSiteLimit: 5,
    });
    expect(limiter.consumeEmbed("site", "first", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "second", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "third", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "first", "validation").allowed).toBe(false);
    expect(limiter.consumeEmbed("site", "fourth", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "fifth", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "sixth", "validation").allowed).toBe(false);
    expect(limiter.consumeEmbed("another-site", "new", "validation").allowed).toBe(true);
    expect(limiter.consumeAuthentication("verified-client").allowed).toBe(true);
    clock = 60_000;
    expect(limiter.consumeEmbed("another-site", "new", "validation").allowed).toBe(true);
  });

  it("keeps enforcing a site's ceiling when new sessions cannot be tracked", () => {
    const limiter = createPilotRateLimiter({ now: () => 0, maxCounters: 1, embedSiteLimit: 2 });
    expect(limiter.consumeEmbed("site", "first", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "second", "validation").allowed).toBe(true);
    for (let index = 0; index < 10; index += 1)
      expect(limiter.consumeEmbed("site", `new-${index}`, "validation").allowed).toBe(false);
  });

  it("uses a bounded aggregate ceiling when even the site pool is full", () => {
    const limiter = createPilotRateLimiter({ now: () => 0, maxCounters: 1, embedSiteLimit: 2 });
    expect(limiter.consumeEmbed("first", "new", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("second", "new", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("third", "new", "validation").allowed).toBe(true);
    expect(limiter.consumeEmbed("fourth", "new", "validation").allowed).toBe(false);
  });

  it("keeps unknown-client counter capacity separate from verified keys and embeds", () => {
    const limiter = createPilotRateLimiter({ now: () => 0, maxCounters: 2 });
    limiter.beginAuthentication("192.0.2.1").release();
    limiter.beginAuthentication("192.0.2.2").release();
    const other = limiter.beginAuthentication("192.0.2.3");
    expect(other.allowed).toBe(true);
    other.release();
    expect(limiter.consumeAuthentication("verified").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "session", "validation").allowed).toBe(true);
  });

  it.each(["beginAuthentication", "beginEmbedAuthentication"] as const)(
    "groups 10,001 IPv6 identities by /64 and preserves IPv4 access (%s)",
    (method) => {
      const limiter = createPilotRateLimiter({ now: () => 0 });
      let allowed = 0;
      for (let index = 0; index < 10_001; index += 1) {
        const attempt = limiter[method](`2001:db8:abcd:1234::${index.toString(16)}`);
        if (attempt.allowed) allowed += 1;
        attempt.release();
      }
      expect(allowed).toBe(600);
      const other = limiter[method]("192.0.2.1");
      expect(other.allowed).toBe(true);
      other.release();
      const nextPrefix = limiter[method]("2001:db8:abcd:1235::1");
      expect(nextPrefix.allowed).toBe(true);
      nextPrefix.release();
    },
  );

  it.each(["beginAuthentication", "beginEmbedAuthentication"] as const)(
    "shares concurrency across IPv6 interface addresses in one /64 (%s)",
    (method) => {
      const limiter = createPilotRateLimiter({
        now: () => 0,
        maxConcurrentClientAuthentication: 1,
      });
      const first = limiter[method]("2001:0db8:0:0::1");
      expect(first.allowed).toBe(true);
      expect(limiter[method]("2001:db8::2").allowed).toBe(false);
      first.release();
      const next = limiter[method]("2001:db8::2");
      expect(next.allowed).toBe(true);
      next.release();
    },
  );

  it("reports the earliest expiry when verified counter capacity is full", () => {
    let clock = 0;
    const limiter = createPilotRateLimiter({ now: () => clock, maxCounters: 2 });
    expect(limiter.consumeAuthentication("first").allowed).toBe(true);
    clock = 1_500;
    expect(limiter.consumeAuthentication("second")).toMatchObject({
      allowed: false,
      retryAfterSeconds: 59,
    });
    clock = 60_000;
    expect(limiter.consumeAuthentication("second").allowed).toBe(true);
  });

  it.each(["beginAuthentication", "beginEmbedAuthentication"] as const)(
    "keeps concurrency and existing IP limits at admission capacity (%s)",
    (method) => {
      const limiter = createPilotRateLimiter({
        now: () => 0,
        maxCounters: 1,
        clientAuthenticationLimit: 1,
        maxConcurrentAuthentication: 1,
      });
      limiter[method]("192.0.2.1").release();
      expect(limiter[method]("192.0.2.1").allowed).toBe(false);
      const other = limiter[method]("192.0.2.2");
      expect(other.allowed).toBe(true);
      expect(limiter[method]("192.0.2.3").allowed).toBe(false);
      other.release();
    },
  );

  it.each(["beginAuthentication", "beginEmbedAuthentication"] as const)(
    "%s admits new IPs at capacity under the concurrency limits only",
    (method) => {
      const limiter = createPilotRateLimiter({
        now: () => 0,
        maxCounters: 1,
        globalAuthenticationLimit: 2,
        clientAuthenticationLimit: 1,
      });
      limiter[method]("192.0.2.1").release();
      // A sprayer of fresh addresses cannot use up a budget that new legitimate clients need.
      for (let index = 2; index < 20; index += 1) {
        const attempt = limiter[method](`192.0.2.${index}`);
        expect(attempt.allowed).toBe(true);
        attempt.release();
      }
      // The tracked client keeps its own limit.
      expect(limiter[method]("192.0.2.1").allowed).toBe(false);
    },
  );

  it("resets IP budgets at expiry and releases each concurrency slot only once", () => {
    let clock = 0;
    const limiter = createPilotRateLimiter({
      now: () => clock,
      maxConcurrentAuthentication: 1,
      clientAuthenticationLimit: 1,
    });
    const first = limiter.beginAuthentication("192.0.2.1");
    expect(first.allowed).toBe(true);
    expect(limiter.beginAuthentication("192.0.2.2").allowed).toBe(false);
    first.release();
    expect(limiter.beginAuthentication("192.0.2.1")).toMatchObject({
      allowed: false,
      retryAfterSeconds: 60,
    });
    const second = limiter.beginAuthentication("192.0.2.2");
    expect(second.allowed).toBe(true);
    first.release();
    expect(limiter.beginAuthentication("192.0.2.3").allowed).toBe(false);
    second.release();
    clock = 60_000;
    const renewed = limiter.beginAuthentication("192.0.2.1");
    expect(renewed.allowed).toBe(true);
    renewed.release();
  });

  it("budgets each public address per site without charging the site for denied requests", () => {
    const limiter = createPilotRateLimiter({
      now: () => 0,
      embedClientLimit: 2,
      embedSiteLimit: 4,
    });
    const consume = (session: string, address: string, site = "site") =>
      limiter.consumeEmbed(site, session, "validation", address).allowed;
    expect(consume("a", "203.0.113.7")).toBe(true);
    expect(consume("b", "203.0.113.7")).toBe(true);
    for (let index = 0; index < 5; index += 1)
      expect(consume(`x-${index}`, "203.0.113.7")).toBe(false);
    // The denied requests did not use the site's ceiling of four.
    expect(consume("c", "198.51.100.1")).toBe(true);
    expect(consume("d", "198.51.100.2")).toBe(true);
    expect(consume("e", "198.51.100.3")).toBe(false);
    // Another site has its own budget for the same address.
    expect(consume("a", "203.0.113.7", "other-site")).toBe(true);
  });

  it("groups an IPv6 subscriber's /64 into one address budget", () => {
    const limiter = createPilotRateLimiter({ now: () => 0, embedClientLimit: 1 });
    expect(limiter.consumeEmbed("site", "a", "validation", "2001:db8:1:2::1").allowed).toBe(true);
    expect(limiter.consumeEmbed("site", "b", "validation", "2001:db8:1:2::ffff").allowed).toBe(
      false,
    );
    expect(limiter.consumeEmbed("site", "c", "validation", "2001:db8:1:3::1").allowed).toBe(true);
  });

  it.each([
    "10.0.0.1",
    "127.0.0.1",
    "172.16.0.1",
    "172.31.255.1",
    "192.168.1.1",
    "100.64.0.1",
    "169.254.1.1",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:192.168.1.1",
    "unknown",
  ])("gives no address budget to %s, which hides the shopper", (address) => {
    const limiter = createPilotRateLimiter({ now: () => 0, embedClientLimit: 1 });
    for (let index = 0; index < 3; index += 1)
      expect(limiter.consumeEmbed("site", `s-${index}`, "validation", address).allowed).toBe(true);
  });

  it("turns the address budget off with 0", () => {
    const limiter = createPilotRateLimiter({ now: () => 0, embedClientLimit: 0 });
    for (let index = 0; index < 3; index += 1)
      expect(limiter.consumeEmbed("site", `s-${index}`, "validation", "203.0.113.7").allowed).toBe(
        true,
      );
    expect(() => createPilotRateLimiter({ embedClientLimit: -1 })).toThrow();
  });
});
