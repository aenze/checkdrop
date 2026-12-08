import { type RequestOptions, request } from "node:https";
import type { LookupFunction } from "node:net";
import { PassThrough, pipeline, Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { PROJECT_URL } from "./instance-config.js";

export interface ResolvedFormAddress {
  readonly address: string;
  readonly family: number;
}

/** No second DNS lookup: every connection candidate comes from the validated answer. */
export function createPinnedLookup(
  hostname: string,
  addresses: readonly ResolvedFormAddress[],
): LookupFunction {
  const pinned = addresses.map(({ address, family }) => ({ address, family }));
  return (requestedHostname, options, callback) => {
    const candidates = pinned.filter(({ family }) => !options.family || options.family === family);
    const first = candidates[0];
    if (requestedHostname !== hostname || !first) {
      callback(new Error("No validated form address for this hostname"), "");
    } else if (options.all) {
      callback(null, candidates);
    } else {
      callback(null, first.address, first.family);
    }
  };
}

export function fetchPinnedFormPage(
  url: URL,
  addresses: readonly ResolvedFormAddress[],
  signal: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const options: RequestOptions & { autoSelectFamily: boolean } = {
      method: "GET",
      // Do not share a pooled connection or use an environment proxy around the pinned lookup.
      agent: false,
      lookup: createPinnedLookup(url.hostname, addresses),
      autoSelectFamily: true,
      servername: url.hostname,
      rejectUnauthorized: true,
      signal,
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Encoding": "gzip, deflate, br",
        "User-Agent": `Checkdrop-Form-Scanner/0.1 (+${PROJECT_URL})`,
      },
    };
    const outgoing = request(url, options, (incoming) => {
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const status = incoming.statusCode ?? 502;
        if ([204, 205, 304].includes(status)) {
          incoming.destroy();
          resolve(new Response(null, { status, headers }));
          return;
        }
        const encoding = headers.get("content-encoding")?.toLowerCase();
        const decoder =
          encoding === "gzip"
            ? createGunzip()
            : encoding === "deflate"
              ? createInflate()
              : encoding === "br"
                ? createBrotliDecompress()
                : null;
        const body = new PassThrough();
        // pipeline propagates response/decoder errors and cancellation in both directions.
        if (decoder) pipeline(incoming, decoder, body, () => {});
        else pipeline(incoming, body, () => {});
        resolve(
          new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { status, headers }),
        );
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    outgoing.once("error", reject);
    outgoing.end();
  });
}
