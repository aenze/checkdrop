import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clientAdmissionKey, createClientAddressResolver } from "../src/client-address.js";

function addressRequest(peer: string | null, forwarded?: string, trusted: readonly string[] = []) {
  const app = new Hono();
  const resolve = createClientAddressResolver(trusted);
  app.get("/", (context) => context.text(resolve(context)));
  return app.request(
    "/",
    { headers: forwarded ? { "X-Forwarded-For": forwarded } : {} },
    peer ? { incoming: { socket: { remoteAddress: peer } } } : {},
  );
}

describe("authentication client addresses", () => {
  it.each([
    ["::ffff:192.0.2.1", "192.0.2.1"],
    ["::ffff:c000:201", "192.0.2.1"],
    ["192.0.2.1", "192.0.2.1"],
    ["2001:DB8::1", "2001:db8:0:0::/64"],
    ["2001:db8:0:0:ffff:ffff:ffff:ffff", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["unknown", "unknown"],
  ])("uses one rate-limit key for equivalent client address %s", (address, key) => {
    expect(clientAdmissionKey(address)).toBe(key);
  });

  it("ignores forged forwarding headers over a real untrusted TCP connection", async () => {
    const app = new Hono();
    const resolve = createClientAddressResolver();
    app.get("/", (context) => context.text(resolve(context)));
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing TCP listener");
      const response = await fetch(`http://127.0.0.1:${address.port}/`, {
        headers: { "X-Forwarded-For": "198.51.100.1", "CF-Connecting-IP": "198.51.100.2" },
      });
      expect(await response.text()).toBe("127.0.0.1");
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("ignores forged forwarding headers from untrusted or missing peers", async () => {
    expect(await (await addressRequest("192.0.2.1", "198.51.100.1")).text()).toBe("192.0.2.1");
    expect(await (await addressRequest(null, "198.51.100.1")).text()).toBe("unknown");
  });

  it("accepts a trusted proxy's client and stops at the first untrusted hop", async () => {
    const trusted = ["127.0.0.1", "192.0.2.1"];
    expect(
      await (await addressRequest("127.0.0.1", "198.51.100.2, 192.0.2.1", trusted)).text(),
    ).toBe("198.51.100.2");
    expect(
      await (await addressRequest("127.0.0.1", "forged, 198.51.100.2, 192.0.2.1", trusted)).text(),
    ).toBe("198.51.100.2");
    expect(await (await addressRequest("127.0.0.1", "forged", trusted)).text()).toBe("127.0.0.1");
    expect(await (await addressRequest("127.0.0.1", undefined, trusted)).text()).toBe("127.0.0.1");
  });

  it("canonicalizes IPv6 and IPv4-mapped forms so alternate spellings share a budget", async () => {
    for (const input of ["::ffff:192.0.2.1", "::ffff:c000:201", "192.0.2.1"])
      expect(await (await addressRequest(input)).text()).toBe("192.0.2.1");
    expect(await (await addressRequest("2001:0db8:0:0:0:0:0:1")).text()).toBe("2001:db8::1");
    expect(
      await (
        await addressRequest("::ffff:c000:201", "2001:0DB8:0:0:0:0:0:1", ["192.0.2.1"])
      ).text(),
    ).toBe("2001:db8::1");
  });

  it("rejects ambiguous proxy configuration", () => {
    for (const input of ["proxy.internal", "192.0.2.0/24", "*", "fe80::1%eth0"])
      expect(() => createClientAddressResolver([input])).toThrow("literal IP addresses");
  });
});
