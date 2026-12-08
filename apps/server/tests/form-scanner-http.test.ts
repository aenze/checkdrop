import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { type RequestOptions, request } from "node:https";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scanFormUrl } from "../src/form-scanner.js";
import { createPinnedLookup } from "../src/form-scanner-http.js";

vi.mock("node:https", () => ({ request: vi.fn() }));

const publicAddress = { address: "93.184.216.34", family: 4 };
const html = '<label>E-mail <input type="email"></label>';

function respond(body: string | Buffer, status = 200, headers: Record<string, string> = {}) {
  vi.mocked(request).mockImplementationOnce(((
    _url: URL,
    _options: RequestOptions,
    receive: (response: IncomingMessage) => void,
  ) => {
    const outgoing = new EventEmitter();
    return Object.assign(outgoing, {
      end() {
        const incoming = Object.assign(Readable.from([body]), {
          statusCode: status,
          headers: { "content-type": "text/html", ...headers },
        });
        receive(incoming as unknown as IncomingMessage);
      },
    });
  }) as typeof request);
}

describe("pinned form transport", () => {
  beforeEach(() => vi.mocked(request).mockReset());

  it("connects using only the checked DNS answer and preserves TLS hostname checks", async () => {
    respond(html);
    const resolveHostname = vi
      .fn()
      .mockResolvedValueOnce([publicAddress])
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const result = await scanFormUrl("https://shop.example/checkout", { resolveHostname });
    expect(result.fields[0]?.canonicalField).toBe("email");
    expect(resolveHostname).toHaveBeenCalledTimes(1);
    const [url, options] = vi.mocked(request).mock.calls[0] as unknown as [URL, RequestOptions];
    expect(url.hostname).toBe("shop.example");
    expect(options).toMatchObject({
      servername: "shop.example",
      rejectUnauthorized: true,
      agent: false,
    });
    expect(options.checkServerIdentity).toBeUndefined();
    const callback = vi.fn();
    options.lookup?.("shop.example", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [publicAddress]);
  });

  it("pins each redirect independently and never connects to a private redirected target", async () => {
    respond("redirect body", 302, { location: "https://internal.example/" });
    const resolveHostname = vi
      .fn()
      .mockResolvedValueOnce([publicAddress])
      .mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }]);
    await expect(scanFormUrl("https://shop.example/", { resolveHostname })).rejects.toMatchObject({
      code: "private_target",
    });
    expect(resolveHostname.mock.calls.map(([hostname]) => hostname)).toEqual([
      "shop.example",
      "internal.example",
    ]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("uses the new pinned IP and TLS hostname after a public redirect", async () => {
    respond("", 302, { location: "https://forms.example/checkout" });
    respond(html);
    const redirected = { address: "2606:4700:4700::1111", family: 6 };
    const resolveHostname = vi
      .fn()
      .mockResolvedValueOnce([publicAddress])
      .mockResolvedValueOnce([redirected]);
    const result = await scanFormUrl("https://shop.example/", { resolveHostname });
    expect(result.sanitizedUrl).toBe("https://forms.example/checkout");
    const [, options] = vi.mocked(request).mock.calls[1] as unknown as [URL, RequestOptions];
    expect(options.servername).toBe("forms.example");
    const callback = vi.fn();
    options.lookup?.("forms.example", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [redirected]);
  });

  it("turns invalid upstream responses into a safe fetch failure", async () => {
    respond(html, 700);
    await expect(
      scanFormUrl("https://shop.example/", {
        resolveHostname: async () => [publicAddress],
      }),
    ).rejects.toMatchObject({ code: "fetch_failed" });
  });

  it("decompresses HTML before applying the existing body size limit", async () => {
    respond(gzipSync(html), 200, { "content-encoding": "gzip" });
    expect(
      (
        await scanFormUrl("https://shop.example/", {
          resolveHostname: async () => [publicAddress],
        })
      ).fields[0]?.canonicalField,
    ).toBe("email");

    respond(gzipSync("x".repeat(2 * 1_024 * 1_024 + 1)), 200, { "content-encoding": "gzip" });
    await expect(
      scanFormUrl("https://shop.example/", {
        resolveHostname: async () => [publicAddress],
      }),
    ).rejects.toMatchObject({ code: "body_too_large" });
  });

  it.each([
    [404, "text/html", "fetch_failed"],
    [200, "text/plain", "not_html"],
  ] as const)(
    "keeps its own error when a %i %s body fails to decompress",
    async (status, contentType, code) => {
      respond(Buffer.from("not gzip at all"), status, {
        "content-encoding": "gzip",
        "content-type": contentType,
      });
      await expect(
        scanFormUrl("https://shop.example/", {
          resolveHostname: async () => [publicAddress],
        }),
      ).rejects.toMatchObject({ code });
    },
  );

  it("does not fall back to DNS for a different hostname or address family", () => {
    const lookup = createPinnedLookup("shop.example", [publicAddress]);
    const callback = vi.fn();
    lookup("shop.example", { family: 4 }, callback);
    expect(callback).toHaveBeenLastCalledWith(null, publicAddress.address, 4);
    lookup("shop.example", { family: 6 }, callback);
    expect(callback).toHaveBeenLastCalledWith(expect.any(Error), "");
    lookup("other.example", { all: true }, callback);
    expect(callback).toHaveBeenLastCalledWith(expect.any(Error), "");
  });
});
