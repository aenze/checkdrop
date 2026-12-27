import type { ScryptOptions, scrypt as nodeScrypt } from "node:crypto";
import { createMemoryAdminAccountStore } from "@checkdrop/db";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";

// One hundred sign-ins at the real password cost took nine seconds. The limit does not depend on
// that cost, so only this file uses a cheap one; admin-auth.test.ts keeps the real one.
vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof import("node:crypto")>();
  return {
    ...crypto,
    scrypt: ((password, salt, length, options, callback) =>
      crypto.scrypt(
        password,
        salt,
        length,
        { ...(options as ScryptOptions), N: 2 },
        callback,
      )) as typeof nodeScrypt,
  };
});

const origin = "https://checks.example.com";

describe("administrator sign-in total", () => {
  it("applies the per-account total to known and unknown e-mails alike", async () => {
    const app = createApp({
      pilotStore: null,
      shadowObservationStore: null,
      integrationStore: null,
      checkoutEventStore: null,
      addressSearcher: null,
      adminAccountStore: createMemoryAdminAccountStore(),
      adminSetupCode: "setup-code-1234567890",
      instanceConfig: { publicApiUrl: origin, publicAdminUrl: origin, adminAuthMode: "password" },
      now: () => new Date("2026-11-12T10:00:00.000Z"),
      trustedProxyAddresses: [],
    });
    const post = (path: string, body: unknown, peer: string) =>
      app.request(
        path,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: origin },
          body: JSON.stringify(body),
        },
        { incoming: { socket: { remoteAddress: peer } } },
      );
    const created = await post(
      "/v1/admin/auth/setup",
      {
        setup_code: "setup-code-1234567890",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
      "192.0.2.1",
    );
    expect(created.status).toBe(201);
    const statuses = async (email: string) => {
      const seen: number[] = [];
      for (let attempt = 0; attempt < 51; attempt += 1) {
        const peer = `203.0.113.${Math.floor(attempt / 5) + 1}`;
        const response = await post(
          "/v1/admin/auth/sign-in",
          { email, password: "wrong password" },
          peer,
        );
        seen.push(response.status);
      }
      return seen;
    };
    const known = await statuses("admin@example.com");
    const unknown = await statuses("nobody@example.com");
    expect(known).toEqual(unknown);
    expect(known.at(-1)).toBe(429);
    expect(known.slice(0, 50).every((status) => status === 401)).toBe(true);
  });
});
