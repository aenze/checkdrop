import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

async function config(operator = "", pilot = "") {
  vi.resetModules();
  vi.stubEnv("CHECKDROP_OPERATOR_TOKEN", operator);
  vi.stubEnv("CHECKDROP_PILOT_API_KEY", pilot);
  return (await import("../astro.config.mjs")).default;
}

afterEach(() => vi.unstubAllEnvs());

describe("development credential proxy", () => {
  it("binds to loopback by default", async () => {
    expect((await config()).server.host).toBe("127.0.0.1");
  });

  it.each([
    ["development-operator", ""],
    ["", "development-pilot"],
  ])("protects either kind of injected credential in dev", async (operator, pilot) => {
    const configuration = await config(operator, pilot);
    const plugin = configuration.vite.plugins.find(
      (candidate) => candidate.name === "checkdrop-local-development-proxy",
    );
    expect(plugin).toBeDefined();
    let middleware;
    plugin.configureServer({
      middlewares: {
        use: (handler) => {
          middleware = handler;
        },
      },
    });
    for (const remoteAddress of ["192.0.2.10", "2001:db8::1", undefined]) {
      const next = vi.fn();
      const response = { end: vi.fn(), statusCode: 200 };
      middleware(
        {
          socket: { remoteAddress },
          headers: {
            host: "localhost:4321",
            "x-forwarded-for": "127.0.0.1",
          },
        },
        response,
        next,
      );
      expect(response.statusCode).toBe(403);
      expect(next).not.toHaveBeenCalled();
      expect(response.end).toHaveBeenCalled();
    }
    for (const remoteAddress of ["127.0.0.1", "127.0.0.2", "::1", "::ffff:127.0.0.1"]) {
      const next = vi.fn();
      middleware({ socket: { remoteAddress } }, { end: vi.fn() }, next);
      expect(next).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["development-operator", ""],
    ["", "development-pilot"],
  ])("refuses network-bound Astro preview with either credential", async (operator, pilot) => {
    const configuration = await config(operator, pilot);
    const integration = configuration.integrations.find(
      (candidate) => candidate.name === "checkdrop-local-credential-preview",
    );
    expect(integration).toBeDefined();
    integration.hooks["astro:config:setup"]({ command: "preview" });
    for (const host of [true, "0.0.0.0", "::", "192.0.2.10", "2001:db8::1"]) {
      expect(() =>
        integration.hooks["astro:config:done"]({ config: { server: { host } } }),
      ).toThrow("only on loopback");
    }
    for (const host of [false, "localhost", "127.0.0.1", "127.0.0.2", "::1"]) {
      expect(() =>
        integration.hooks["astro:config:done"]({ config: { server: { host } } }),
      ).not.toThrow();
    }
    for (const command of ["dev", "build"]) {
      integration.hooks["astro:config:setup"]({ command });
      expect(() =>
        integration.hooks["astro:config:done"]({ config: { server: { host: true } } }),
      ).not.toThrow();
    }

    vi.stubEnv("ASTRO_TELEMETRY_DISABLED", "1");
    const { preview } = await import("astro");
    await expect(
      preview({
        root: fileURLToPath(new URL("../", import.meta.url)),
        server: { host: true },
        logLevel: "silent",
      }),
    ).rejects.toThrow("only on loopback");
  });

  it("does not restrict preview when no credential proxy is configured", async () => {
    const configuration = await config();
    expect(configuration.integrations.map((candidate) => candidate.name)).not.toContain(
      "checkdrop-local-credential-preview",
    );
  });
});
