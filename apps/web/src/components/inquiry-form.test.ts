// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inquiryCopy, inquiryMessages, SUPPORT_EMAIL } from "./inquiry-copy";

// Runs the real inline script of InquiryForm.astro against its own markup. The gateway is a mock:
// nothing leaves the test.
const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "InquiryForm.astro"),
  "utf8",
);
const template = source.slice(source.indexOf("---", 3) + 3);
const script = template.slice(
  template.indexOf("<script is:inline>") + "<script is:inline>".length,
  template.indexOf("</script>"),
);
const attribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function markup(lang: "cs" | "en") {
  const copy = inquiryCopy[lang] as Record<string, string>;
  return template
    .slice(0, template.indexOf("<script is:inline>"))
    .replace(
      "data-messages={messages}",
      `data-messages="${attribute(JSON.stringify(inquiryMessages(lang)))}"`,
    )
    .replace(/<Fragment set:html=\{'([^']*)'\} \/>/g, "$1")
    .replace(/=\{copy\.(\w+)\}/g, (_, key: string) => `="${attribute(copy[key] ?? "")}"`)
    .replace(/\{copy\.(\w+)\}/g, (_, key: string) => attribute(copy[key] ?? ""))
    .replaceAll("={lang}", `="${lang}"`)
    .replace(/\s[\w-]+=\{[^}]*\}/g, "");
}

type Gateway = (url: string, init: RequestInit) => Promise<Response>;
let gateway: ReturnType<typeof vi.fn<Gateway>>;

function setup(lang: "cs" | "en") {
  document.body.innerHTML = markup(lang);
  new Function(script)();
  const form = document.getElementById("inquiry") as HTMLFormElement;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const button = form.querySelector("button[type=submit]") as HTMLButtonElement;
  const status = form.querySelector(".inquiry-foot .inquiry-status") as HTMLElement;
  const fill = () => {
    field("name").value = "TEST Tester";
    field("email").value = "test@example.com";
    field("message").value = "TEST zpráva";
  };
  const submit = async () => {
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);
  };
  const sentId = (call: number) =>
    JSON.parse(String(gateway.mock.calls[call]?.[1]?.body ?? "{}")).id as string;
  return { form, field, button, status, fill, submit, sentId };
}

const answer = (status: number, body: unknown) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as Response;

beforeEach(() => {
  vi.useFakeTimers();
  gateway = vi.fn<Gateway>();
  vi.stubGlobal("fetch", gateway);
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe.each(["cs", "en"] as const)("inquiry form (%s)", (lang) => {
  const text = inquiryMessages(lang);

  it("gives up after 15 s, keeps the typed data and points to the support e-mail", async () => {
    let signal: AbortSignal | undefined;
    gateway.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const { field, button, status, fill, submit } = setup(lang);
    fill();
    await submit();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe(text.sending);
    await vi.advanceTimersByTimeAsync(14_900);
    expect(button.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(signal?.aborted).toBe(true);
    expect(status.textContent).toBe(text.timeout);
    expect(status.dataset.state).toBe("error");
    expect(status.querySelector("a")?.getAttribute("href")).toBe(`mailto:${SUPPORT_EMAIL}`);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe(text.submit);
    expect(field("email").value).toBe("test@example.com");
    expect(field("message").value).toBe("TEST zpráva");
  });

  it("tells a rate limit (429) apart from invalid input", async () => {
    gateway.mockResolvedValueOnce(answer(429, { chyba: "limit" }));
    gateway.mockResolvedValueOnce(answer(400, { chyba: "pole" }));
    const { field, button, status, fill, submit } = setup(lang);
    fill();
    await submit();
    expect(status.textContent).toBe(text.limit);
    expect(text.limit).not.toBe(text.invalid);
    expect(button.disabled).toBe(false);
    expect(field("email").value).toBe("test@example.com");
    await submit();
    expect(status.textContent).toBe(text.invalid);
    expect(status.textContent).toContain(SUPPORT_EMAIL);
    expect(field("email").value).toBe("test@example.com");
  });

  it("keeps the data on a network error or a gateway outage and retries with the same ID", async () => {
    gateway.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    gateway.mockResolvedValueOnce(answer(503, {}));
    const { field, button, status, fill, submit, sentId } = setup(lang);
    fill();
    await submit();
    expect(status.textContent).toBe(text.error);
    expect(status.textContent).toContain(SUPPORT_EMAIL);
    expect(button.disabled).toBe(false);
    expect(field("name").value).toBe("TEST Tester");
    await submit();
    expect(status.textContent).toBe(text.error);
    expect(sentId(1)).toBe(sentId(0));
  });

  it("confirms a stored inquiry, clears the form and starts a new submission ID", async () => {
    gateway.mockResolvedValue(answer(200, { potvrzenka: "TEST-1" }));
    const { field, button, status, fill, submit, sentId } = setup(lang);
    fill();
    await submit();
    expect(gateway).toHaveBeenCalledTimes(1);
    const [url, init] = gateway.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://forms.aenze.com/s/checkdrop/poptavka");
    expect(JSON.parse(String(init.body)).pole).toMatchObject({
      email: "test@example.com",
      lang,
    });
    expect(status.textContent).toBe(text.ok);
    expect(status.dataset.state).toBe("ok");
    expect(status.querySelector("a")).toBeNull();
    expect(button.disabled).toBe(false);
    expect(field("email").value).toBe("");
    fill();
    await submit();
    expect(sentId(1)).not.toBe(sentId(0));
  });

  it("never stores the typed personal data in the browser", async () => {
    gateway.mockRejectedValue(new TypeError("Failed to fetch"));
    const { form, fill, submit } = setup(lang);
    fill();
    form.dispatchEvent(new Event("input", { bubbles: true }));
    await submit();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(script).not.toMatch(/(localStorage|sessionStorage)\.(setItem|getItem)/);
  });
});
