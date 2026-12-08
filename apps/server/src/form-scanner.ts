import { lookup } from "node:dns/promises";
import { isIP, SocketAddress } from "node:net";
import { Worker } from "node:worker_threads";
import { FormScanError, type FormScanResult } from "./form-scanner-html.js";
import { fetchPinnedFormPage } from "./form-scanner-http.js";
import type { Locale } from "./i18n.js";
import { PROJECT_URL } from "./instance-config.js";

export {
  type DetectedFormField,
  detectFormFields,
  FormScanError,
  type FormScanErrorCode,
  type FormScanResult,
} from "./form-scanner-html.js";

const MAX_FORM_HTML_BYTES = 2 * 1_024 * 1_024;
const MAX_REDIRECTS = 3;
const SCAN_TIMEOUT_MS = 5_000;
const PARSE_TIMEOUT_MS = 2_000;
const MAX_SCAN_WORKERS = 2;
let scanWorkers = 0;

export interface FormScannerOptions {
  /** Trusted test seam; production always uses the pinned HTTPS transport. */
  readonly fetch?: typeof globalThis.fetch;
  readonly resolveHostname?: (
    hostname: string,
  ) => Promise<readonly { readonly address: string; readonly family: number }[]>;
  readonly timeoutMs?: number;
  /** Language of generated text such as the label of an unnamed field. */
  readonly locale?: Locale;
}

export function sanitizeFormUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new FormScanError(
      "invalid_url",
      "Zadejte úplnou HTTPS adresu formuláře.",
      "Enter the full HTTPS address of the form.",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !url.hostname ||
    url.hostname.endsWith(".local") ||
    url.hostname.toLowerCase() === "localhost" ||
    isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0
  ) {
    throw new FormScanError(
      "invalid_url",
      "Formulář musí být na veřejné HTTPS doméně.",
      "The form must be on a public HTTPS domain.",
    );
  }
  url.hash = "";
  return url;
}

export async function scanFormUrl(
  input: string,
  options: FormScannerOptions = {},
): Promise<FormScanResult> {
  const resolveHostname =
    options.resolveHostname ??
    (async (hostname: string) => lookup(hostname, { all: true, verbatim: true }));
  const timeoutMs = options.timeoutMs ?? SCAN_TIMEOUT_MS;
  let url = sanitizeFormUrl(input);
  let response: Response | null = null;

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const addresses = await assertPublicHostname(url.hostname, resolveHostname, timeoutMs);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      response = options.fetch
        ? await options.fetch(url, {
            method: "GET",
            redirect: "manual",
            headers: {
              Accept: "text/html,application/xhtml+xml",
              "User-Agent": `Checkdrop-Form-Scanner/0.1 (+${PROJECT_URL})`,
            },
            signal: controller.signal,
          })
        : await fetchPinnedFormPage(url, addresses, controller.signal);
    } catch {
      throw new FormScanError(
        "fetch_failed",
        "Stránku formuláře se nepodařilo bezpečně načíst.",
        "The form page could not be loaded safely.",
      );
    } finally {
      clearTimeout(timeout);
    }

    if (response.status >= 300 && response.status < 400) {
      await discardBody(response);
      const location = response.headers.get("Location");
      if (!location || redirect === MAX_REDIRECTS) {
        throw new FormScanError(
          "fetch_failed",
          "Stránka obsahuje příliš mnoho přesměrování.",
          "The page has too many redirects.",
        );
      }
      url = sanitizeFormUrl(new URL(location, url).toString());
      continue;
    }
    break;
  }

  if (!response?.ok) {
    await discardBody(response);
    throw new FormScanError(
      "fetch_failed",
      "Stránka formuláře nevrátila úspěšnou odpověď.",
      "The form page did not return a successful response.",
    );
  }
  const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
    await discardBody(response);
    throw new FormScanError(
      "not_html",
      "Zadaná URL nevrací HTML stránku.",
      "The URL does not return an HTML page.",
    );
  }
  const html = await readBoundedText(response, MAX_FORM_HTML_BYTES, timeoutMs);
  const result = await detectFormFieldsInWorker(html, url, options.locale);
  if (result.fields.length === 0) {
    throw new FormScanError(
      "no_form_fields",
      "Na stránce nebyla nalezena formulářová pole. Použijte mapovací režim pro dynamický formulář.",
      "No form fields were found on the page. Use mapping mode for a dynamic form.",
    );
  }
  return result;
}

/** The deadline runs on the API thread and can terminate even a stuck HTML parser. */
export async function detectFormFieldsInWorker(
  html: string,
  sourceUrl: URL,
  locale: Locale = "cs",
  timeoutMs = PARSE_TIMEOUT_MS,
): Promise<FormScanResult> {
  if (scanWorkers >= MAX_SCAN_WORKERS) {
    throw new FormScanError(
      "scan_busy",
      "Právě probíhají jiné skeny. Zkuste to za chvíli.",
      "Other scans are running. Try again shortly.",
    );
  }
  scanWorkers += 1;
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    worker = new Worker(
      new URL(
        import.meta.url.endsWith(".ts") ? "./form-scanner-html.ts" : "./form-scanner-html.js",
        import.meta.url,
      ),
      {
        workerData: { checkdropFormScan: true, html, url: sourceUrl.toString(), locale },
        resourceLimits: {
          maxOldGenerationSizeMb: 128,
          maxYoungGenerationSizeMb: 16,
          stackSizeMb: 4,
        },
      },
    );
    const activeWorker = worker;
    return await new Promise<FormScanResult>((resolve, reject) => {
      timeout = setTimeout(
        () =>
          reject(
            new FormScanError(
              "scan_timeout",
              "Zpracování HTML překročilo časový limit. Použijte mapovací režim.",
              "Processing the HTML timed out. Use mapping mode.",
            ),
          ),
        timeoutMs,
      );
      activeWorker.once(
        "message",
        (message: {
          result?: FormScanResult;
          error?: { code: FormScanError["code"]; cs: string; en: string };
        }) => {
          if (message.error)
            reject(new FormScanError(message.error.code, message.error.cs, message.error.en));
          else if (message.result) resolve(message.result);
          else reject(new Error("Invalid form scanner worker response"));
        },
      );
      activeWorker.once("error", (error: Error & { code?: string }) => {
        reject(
          error.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? new FormScanError(
                "html_too_complex",
                "HTML stránky je příliš složité pro bezpečný sken. Použijte mapovací režim.",
                "The page HTML is too complex to scan safely. Use mapping mode.",
              )
            : new FormScanError("fetch_failed", "Sken formuláře selhal.", "The form scan failed."),
        );
      });
      activeWorker.once("exit", () =>
        reject(
          new FormScanError("fetch_failed", "Sken formuláře selhal.", "The form scan failed."),
        ),
      );
    });
  } finally {
    if (timeout) clearTimeout(timeout);
    try {
      if (worker) await worker.terminate();
    } finally {
      scanWorkers -= 1;
    }
  }
}

async function assertPublicHostname(
  hostname: string,
  resolveHostname: (
    hostname: string,
  ) => Promise<readonly { readonly address: string; readonly family: number }[]>,
  timeoutMs: number,
) {
  let addresses: readonly { readonly address: string; readonly family: number }[];
  try {
    addresses = await withDeadline(resolveHostname(hostname), timeoutMs);
  } catch {
    throw new FormScanError(
      "fetch_failed",
      "Doménu formuláře se nepodařilo přeložit.",
      "The form domain could not be resolved.",
    );
  }
  if (
    addresses.length === 0 ||
    addresses.some(({ address, family }) => isIP(address) !== family || !isPublicAddress(address))
  ) {
    throw new FormScanError(
      "private_target",
      "URL formuláře nesmí směřovat do privátní sítě.",
      "The form URL must not point to a private network.",
    );
  }
  return addresses;
}

async function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  if (family === 6) {
    const value = new SocketAddress({ address, family: "ipv6" }).address;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value)?.[1];
    if (mapped) return isPublicAddress(mapped);
    const [first, second] = value.split(":");
    const prefix = Number.parseInt(first ?? "0", 16);
    const subnet = Number.parseInt(second || "0", 16);
    // Only global unicast; also exclude special-purpose, documentation and 6to4 ranges.
    return (
      prefix >= 0x2000 &&
      prefix <= 0x3fff &&
      !(prefix === 0x2001 && (subnet <= 0x1ff || subnet === 0xdb8)) &&
      prefix !== 0x2002 &&
      !(prefix === 0x3fff && subnet <= 0xfff)
    );
  }
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const [a = 0, b = 0] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0)
  );
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  timeoutMs: number,
): Promise<string> {
  const declaredLength = Number(response.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await discardBody(response);
    throw new FormScanError(
      "body_too_large",
      "HTML stránky překračuje bezpečný limit 2 MiB.",
      "The page HTML exceeds the safe limit of 2 MiB.",
    );
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, timeoutMs);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new FormScanError(
          "body_too_large",
          "HTML stránky překračuje bezpečný limit 2 MiB.",
          "The page HTML exceeds the safe limit of 2 MiB.",
        );
      }
      chunks.push(value);
    }
  } catch (error) {
    if (!timedOut) throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (timedOut) {
    throw new FormScanError(
      "fetch_failed",
      "Načítání formuláře překročilo časový limit.",
      "Loading the form timed out.",
    );
  }
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

/** Closing a body whose decompression already failed must not replace the scan error. */
async function discardBody(response: Response | null | undefined): Promise<void> {
  try {
    await response?.body?.cancel();
  } catch {
    // The scan already fails with its own FormScanError.
  }
}
