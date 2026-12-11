import { describe, expect, it, vi } from "vitest";
import { createEmbedWriteQuota, environmentLimit } from "../src/embed-write-quota.js";

describe("daily storing quota of hosted sites", () => {
  it("counts each site separately and reports the first request over the quota once", () => {
    const exceeded = vi.fn();
    const quota = createEmbedWriteQuota({ dailyLimit: 2, onExceeded: exceeded });
    const noon = new Date("2026-12-10T11:00:00Z");
    expect(quota.consume("a", noon)).toBe(true);
    expect(quota.consume("a", noon)).toBe(true);
    expect(quota.consume("a", noon)).toBe(false);
    expect(quota.consume("a", noon)).toBe(false);
    expect(quota.consume("b", noon)).toBe(true);
    expect(exceeded).toHaveBeenCalledTimes(1);
    expect(exceeded).toHaveBeenCalledWith({ integrationId: "a", day: "2026-12-10", limit: 2 });
  });

  it("starts a new day at midnight in Prague, not in UTC", () => {
    const quota = createEmbedWriteQuota({ dailyLimit: 1, onExceeded: () => {} });
    // 23:30 and 23:59 in Prague: still 10 December, so the second request is over the quota.
    expect(quota.consume("a", new Date("2026-12-10T22:30:00Z"))).toBe(true);
    expect(quota.consume("a", new Date("2026-12-10T22:59:00Z"))).toBe(false);
    // 23:30 UTC is still 10 December in UTC, but already 00:30 on 11 December in Prague.
    expect(quota.consume("a", new Date("2026-12-10T23:30:00Z"))).toBe(true);
  });

  it("can be turned off and does not track sites past its cap", () => {
    const off = createEmbedWriteQuota({ dailyLimit: 0 });
    const now = new Date("2026-12-10T11:00:00Z");
    for (let index = 0; index < 5; index += 1) expect(off.consume("a", now)).toBe(true);
    const capped = createEmbedWriteQuota({ dailyLimit: 1, maxSites: 1, onExceeded: () => {} });
    expect(capped.consume("a", now)).toBe(true);
    expect(capped.consume("b", now)).toBe(true);
    expect(capped.consume("b", now)).toBe(true);
    expect(capped.consume("a", now)).toBe(false);
  });

  it("reads limits from the environment strictly", () => {
    expect(environmentLimit(undefined)).toBeUndefined();
    expect(environmentLimit("")).toBeUndefined();
    expect(environmentLimit("0")).toBe(0);
    expect(environmentLimit("250000")).toBe(250_000);
    expect(() => environmentLimit("-1")).toThrow();
    expect(() => environmentLimit("1e3x")).toThrow();
  });
});
