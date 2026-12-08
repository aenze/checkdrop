import { describe, expect, it, vi } from "vitest";
import {
  AdminPasswordCapacityError,
  createAdminWindowCounter,
  createPasswordWorkLimiter,
} from "../src/admin-auth-limits.js";

describe("administrator resource limits", () => {
  it("refuses excess password work immediately and releases successful and failed work", async () => {
    const run = createPasswordWorkLimiter(2);
    let finish: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const first = run(() => pending);
    const second = run(() => pending);
    const refused = vi.fn(async () => true);
    await expect(run(refused)).rejects.toBeInstanceOf(AdminPasswordCapacityError);
    expect(refused).not.toHaveBeenCalled();
    finish?.();
    await Promise.all([first, second]);
    await expect(
      run(async () => {
        throw new Error("scrypt failed");
      }),
    ).rejects.toThrow("scrypt failed");
    await expect(run(async () => true)).resolves.toBe(true);
  });

  it("bounds distinct counters without removing active limits and recovers after expiry", () => {
    const counters = createAdminWindowCounter(2, 3);
    for (const key of ["a", "b", "c"]) {
      expect(counters.blocked(key, 1_000)).toBe(false);
      expect(counters.add(key, 1_000)).toBe(true);
    }
    expect(counters.blocked("d", 1_000)).toBe(false);
    expect(counters.add("d", 1_000)).toBe(true);
    expect(counters.blocked("a", 1_000)).toBe(false);
    counters.add("a", 1_000);
    expect(counters.blocked("a", 1_000)).toBe(true);
    counters.clear("b");
    expect(counters.blocked("d", 1_000)).toBe(false);
    counters.add("d", 1_000);
    expect(counters.blocked("e", 61_001)).toBe(false);
    expect(counters.add("e", 61_001)).toBe(true);
    expect(counters.blocked("a", 61_001)).toBe(false);
  });

  it("bounds untracked accounts with an aggregate overflow budget instead of rejecting on size", () => {
    const counters = createAdminWindowCounter(2, 1);
    counters.add("known", 0);
    for (let index = 0; index < 600; index += 1) {
      expect(counters.blocked(`spray-${index}`, 0)).toBe(false);
      expect(counters.add(`spray-${index}`, 0)).toBe(true);
    }
    expect(counters.blocked("new", 0)).toBe(true);
    expect(counters.add("new", 0)).toBe(false);
    expect(counters.blocked("known", 0)).toBe(false);
    counters.add("known", 0);
    expect(counters.blocked("known", 0)).toBe(true);
    expect(counters.blocked("new", 60_000)).toBe(false);
  });
  it("lets new keys through untracked at capacity in skip mode, keeping live limits", () => {
    const counters = createAdminWindowCounter(2, 1, "skip");
    counters.add("known", 0);
    for (let index = 0; index < 1_000; index += 1) {
      expect(counters.blocked(`spray-${index}`, 0)).toBe(false);
      expect(counters.add(`spray-${index}`, 0)).toBe(true);
    }
    expect(counters.blocked("owner", 0)).toBe(false);
    counters.add("known", 0);
    expect(counters.blocked("known", 0)).toBe(true);
  });

  it("returns an attempt that never reached the password check", () => {
    const counters = createAdminWindowCounter(2);
    counters.add("account", 0);
    counters.add("account", 0);
    expect(counters.blocked("account", 0)).toBe(true);
    counters.undo("account", 0);
    expect(counters.blocked("account", 0)).toBe(false);
    counters.undo("missing", 0);
    expect(counters.blocked("missing", 0)).toBe(false);
  });

  it("does not undo into a window that started after the attempt", () => {
    const counters = createAdminWindowCounter(1);
    counters.add("account", 0);
    counters.add("account", 60_000);
    expect(counters.blocked("account", 60_000)).toBe(true);
    counters.undo("account", 0);
    expect(counters.blocked("account", 60_000)).toBe(true);
    counters.undo("account", 60_000);
    expect(counters.blocked("account", 60_000)).toBe(false);
  });

  it("keeps tracking forced keys at capacity in skip mode", () => {
    const counters = createAdminWindowCounter(1, 1, "skip");
    counters.add("spray", 0);
    counters.add("guess", 0);
    expect(counters.blocked("guess", 0)).toBe(false);
    counters.add("existing", 0, true);
    expect(counters.blocked("existing", 0)).toBe(true);
  });
});
