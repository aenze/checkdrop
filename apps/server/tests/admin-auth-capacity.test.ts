import type { scrypt as nodeScrypt } from "node:crypto";
import { createMemoryAdminAccountStore } from "@checkdrop/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { hashAdminPassword, registerAdminAuthRoutes } from "../src/admin-auth.js";

const pending = vi.hoisted(() => [] as Array<() => void>);
vi.mock("node:crypto", async (original) => ({
  ...(await original<typeof import("node:crypto")>()),
  scrypt: ((...args: Parameters<typeof nodeScrypt>) => {
    const callback = args[args.length - 1] as (error: Error | null, key: Buffer) => void;
    pending.push(() => callback(null, Buffer.alloc(64, 1)));
  }) as typeof nodeScrypt,
}));

describe("administrator password admission", () => {
  it("shares the client attempt budget across one IPv6 /64", async () => {
    const app = new Hono();
    registerAdminAuthRoutes(app, {
      store: createMemoryAdminAccountStore(),
      adminOrigin: "https://admin.example",
      setupCode: null,
      now: () => new Date(0),
      clientAddress: (context) => context.req.header("X-Test-Peer") ?? "unknown",
    });
    const request = (ip: string) =>
      app.request("/v1/admin/auth/setup", {
        method: "POST",
        headers: {
          Origin: "https://admin.example",
          "Content-Type": "application/json",
          "X-Test-Peer": ip,
        },
        body: "{}",
      });
    for (let index = 1; index <= 20; index += 1)
      expect((await request(`2001:db8:1:2::${index}`)).status).toBe(403);
    expect((await request("2001:db8:1:2:ffff::1")).status).toBe(429);
    expect((await request("2001:db8:1:3::1")).status).toBe(403);
  });

  it("returns 429 for sign-in and setup at capacity and recovers without a queue", async () => {
    const app = new Hono();
    const store = createMemoryAdminAccountStore();
    const origin = "https://admin.example";
    registerAdminAuthRoutes(app, {
      store,
      adminOrigin: origin,
      setupCode: "development-setup-code",
    });
    const post = (path: string, body: object) =>
      app.request(`/v1/admin/auth/${path}`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const hashes = Array.from({ length: 8 }, () => hashAdminPassword("development password"));
    expect(pending).toHaveLength(8);
    const signIn = await post("sign-in", { email: "unknown@example.com", password: "a guess" });
    expect(signIn.status).toBe(429);
    expect(await signIn.json()).toEqual({ error: "too_many_attempts" });
    const setupBody = {
      setup_code: "development-setup-code",
      email: "admin@example.com",
      password: "development password",
    };
    expect((await post("setup", setupBody)).status).toBe(429);
    expect(pending).toHaveLength(8);
    expect(store.users).toHaveLength(0);
    for (const finish of pending.splice(0)) finish();
    await Promise.all(hashes);

    const setup = post("setup", setupBody);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()?.();
    expect((await setup).status).toBe(201);
    expect(store.users).toHaveLength(1);
  });

  it("does not count a sign-in refused for capacity against the account", async () => {
    const app = new Hono();
    registerAdminAuthRoutes(app, {
      store: createMemoryAdminAccountStore(),
      adminOrigin: "https://admin.example",
      setupCode: null,
      now: () => new Date(0),
      clientAddress: () => "192.0.2.10",
    });
    const signIn = () =>
      app.request("/v1/admin/auth/sign-in", {
        method: "POST",
        headers: { Origin: "https://admin.example", "Content-Type": "application/json" },
        body: JSON.stringify({ email: "someone@example.com", password: "a guess" }),
      });
    const busy = Array.from({ length: 8 }, () => hashAdminPassword("development password"));
    for (let attempt = 0; attempt < 3; attempt += 1) expect((await signIn()).status).toBe(429);
    for (const finish of pending.splice(0)) finish();
    await Promise.all(busy);
    // Five checked attempts per account and client remain, as if the refused ones never happened.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      let settled = false;
      const response = Promise.resolve(signIn()).finally(() => {
        settled = true;
      });
      // The first unknown account also creates the shared dummy hash: keep finishing scrypt jobs.
      await vi.waitFor(() => {
        for (const finish of pending.splice(0)) finish();
        expect(settled).toBe(true);
      });
      expect((await response).status).toBe(401);
    }
    expect((await signIn()).status).toBe(429);
  });
});
