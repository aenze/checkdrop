import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const html = readFileSync(new URL("../../web/src/pages/index.astro", import.meta.url), "utf8");
const script = readFileSync(new URL("../../web/public/frontpage/novy.js", import.meta.url), "utf8");
let dom: JSDOM;

function setup() {
  vi.useFakeTimers();
  dom = new JSDOM(html.replace(/^---[\s\S]*?---/, ""), {
    url: "https://checkdrop.dev/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  // The visitor asks for less motion: the example then waits filled in and does not play by itself.
  const matchMedia = () => ({ matches: true });
  Object.assign(w, { AbortSignal, AbortController, matchMedia, fetch: vi.fn() });
  w.eval(script);
  const field = (id: string) => w.document.getElementById(id) as HTMLInputElement;
  const click = (id: string) => (w.document.getElementById(id) as HTMLElement).click();
  const type = (id: string, value: string) => {
    field(id).value = value;
    field(id).dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  const status = (row: string) => w.document.querySelector(`#${row} .fstatus`)?.textContent ?? "";
  return { w, field, click, type, status, fetch: vi.mocked(w.fetch) };
}
afterEach(() => {
  dom?.window.close();
  vi.useRealTimers();
});

describe("public demo ownership of user input", () => {
  it("shows the built-in examples without calling the API and applies them only on click", () => {
    const { w, field, click, status, fetch } = setup();
    expect(field("f-email").value).toBe("jan.novak@gmil.com");
    expect(w.document.getElementById("s-email")?.hidden).toBe(false);
    expect(w.document.getElementById("s-email-val")?.textContent).toBe("jan.novak@gmail.com");
    expect(status("row-email")).toBe("Typo in the domain");
    expect(w.document.getElementById("f-count")?.textContent).toBe("2 suggestions to confirm");
    click("s-email-use");
    expect(field("f-email").value).toBe("jan.novak@gmail.com");
    expect(status("row-email")).toBe("Domain accepts mail");
    const option = w.document.querySelector("#s-addr-list button") as HTMLButtonElement;
    expect(option.textContent).toContain("Karlovo náměstí 19/13");
    option.click();
    expect(field("f-street").value).toBe("Karlovo náměstí 19/13");
    expect(field("f-city").value).toBe("Praha 2");
    expect(field("f-zip").value).toBe("120 00");
    expect(w.document.getElementById("f-count")?.textContent).toBe("All confirmed");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps a typo suggestion visible until the customer decides", () => {
    const { w, field, click } = setup();
    click("s-email-keep");
    expect(field("f-email").value).toBe("jan.novak@gmil.com");
    expect(w.document.getElementById("s-email")?.hidden).toBe(true);
  });
  it("asks the demo API for unknown e-mails and only shows the reply", async () => {
    const { w, field, type, click, fetch } = setup();
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "correctable", suggestion: "tester@example.cz" }),
    } as Response);
    type("f-email", "tester@example.com");
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(450);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/public-demo/v1/emails/validate");
    expect(init.credentials).toBe("omit");
    expect(JSON.parse(String(init.body))).toEqual({
      email: "tester@example.com",
      policy: "assist",
    });
    expect(field("f-email").value).toBe("tester@example.com");
    expect(w.document.getElementById("s-email-val")?.textContent).toBe("tester@example.cz");
    click("s-email-use");
    expect(field("f-email").value).toBe("tester@example.cz");
  });
  it("ignores late replies for a value the customer already changed", async () => {
    const { w, field, type, fetch } = setup();
    let finish!: (value: Response) => void;
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    type("f-email", "old@example.com");
    await vi.advanceTimersByTimeAsync(450);
    type("f-email", "new@example.com");
    finish({ ok: true, json: async () => ({ suggestion: "old@example.cz" }) } as Response);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.document.getElementById("s-email")?.hidden).toBe(true);
    expect(field("f-email").value).toBe("new@example.com");
  });
  it("preserves input on failures", async () => {
    const { w, field, type, fetch, status } = setup();
    fetch.mockRejectedValueOnce(new Error("Failed to fetch"));
    type("f-email", "tester@example.com");
    await vi.advanceTimersByTimeAsync(450);
    expect(field("f-email").value).toBe("tester@example.com");
    expect(w.document.getElementById("s-email")?.hidden).toBe(true);
    expect(status("row-email")).toBe("No remarks yet");
  });
  it("formats a valid phone only after blur and never calls the API for it", async () => {
    const { w, field, type, status, fetch } = setup();
    type("f-phone", "+420 777 123 456");
    expect(status("row-phone")).toBe("Valid Czech number");
    type("f-phone", "777123456");
    expect(field("f-phone").value).toBe("777123456");
    expect(status("row-phone")).toBe("Will be normalised automatically");
    field("f-phone").dispatchEvent(new w.Event("blur"));
    expect(field("f-phone").value).toBe("+420 777 123 456");
    expect(status("row-phone")).toBe("Format normalised");
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("renders live address replies as text and requires choosing one", async () => {
    const { w, field, type, fetch } = setup();
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: "matched",
        suggestions: [{ label: "Vodičkova 699/30, 110 00 Praha 1" }, { label: 42 }],
      }),
    } as Response);
    type("f-street", "Vodičkova 30");
    expect(w.document.getElementById("s-addr")?.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(450);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/public-demo/v1/addresses/autocomplete");
    expect(JSON.parse(String(init.body))).toEqual({
      query: "Vodičkova 30 Praha",
      country: "CZ",
      limit: 3,
      components: { street_line: "Vodičkova 30", city: "Praha", postal_code: "" },
    });
    const options = w.document.querySelectorAll("#s-addr-list button");
    expect(options).toHaveLength(1);
    expect(field("f-street").value).toBe("Vodičkova 30");
    (options[0] as HTMLButtonElement).click();
    expect(field("f-street").value).toBe("Vodičkova 699/30, 110 00 Praha 1");
    expect(w.document.getElementById("s-addr")?.hidden).toBe(true);
  });
  it("fills street, town and postal code from a structured address reply", async () => {
    const { w, field, type, fetch } = setup();
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: "matched",
        suggestions: [
          {
            label: "Vodičkova 699/30, 110 00 Praha 1",
            street_line: "Vodičkova 699/30",
            city: "Praha",
            postal_code: "11000",
          },
        ],
      }),
    } as Response);
    type("f-street", "Vodičkova 30");
    await vi.advanceTimersByTimeAsync(450);
    (w.document.querySelector("#s-addr-list button") as HTMLButtonElement).click();
    expect(field("f-street").value).toBe("Vodičkova 699/30");
    expect(field("f-city").value).toBe("Praha");
    expect(field("f-zip").value).toBe("110 00");
  });
});

// The values a visitor typed into the public demo on 22 December 2026. The demo used to answer
// "No remarks yet" to all three.
describe("public demo rejects values the service rejects", () => {
  it("marks an e-mail the service calls invalid", async () => {
    const { w, type, status, fetch } = setup();
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: "invalid",
        suggestion: null,
        issues: [{ code: "email.syntax_invalid", severity: "error", message: "x" }],
      }),
    } as Response);
    type("f-email", "indfo@brek....com.cz");
    await vi.advanceTimersByTimeAsync(450);
    expect(status("row-email")).toBe("Invalid e-mail format");
    expect(w.document.getElementById("row-email")?.className).toContain("is-error");
    expect(w.document.getElementById("s-email")?.hidden).toBe(true);
  });
  it("names a domain that does not exist and confirms one that accepts mail", async () => {
    const { type, status, fetch } = setup();
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: "invalid", issues: [{ code: "email.domain_no_dns" }] }),
    } as Response);
    type("f-email", "tester@nothing-here.example");
    await vi.advanceTimersByTimeAsync(450);
    expect(status("row-email")).toBe("Domain does not exist");
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: "valid", suggestion: null, issues: [] }),
    } as Response);
    type("f-email", "tester@example.com");
    await vi.advanceTimersByTimeAsync(450);
    expect(status("row-email")).toBe("Domain accepts mail");
  });
  it("marks an e-mail without a domain once the field is left", () => {
    const { w, field, type, status } = setup();
    type("f-email", "tester");
    expect(status("row-email")).toBe("No remarks yet");
    field("f-email").dispatchEvent(new w.Event("blur"));
    expect(status("row-email")).toBe("Invalid e-mail format");
  });
  it("marks a phone that is not a Czech number", () => {
    const { w, field, type, status } = setup();
    type("f-phone", "777123456324213542135213 5+125");
    expect(status("row-phone")).toBe("The phone number must have 9 digits");
    expect(w.document.getElementById("row-phone")?.className).toContain("is-error");
    type("f-phone", "+421 905 123 456");
    expect(status("row-phone")).toBe("Use a Czech number with +420");
    type("f-phone", "77712");
    expect(status("row-phone")).toBe("No remarks yet");
    field("f-phone").dispatchEvent(new w.Event("blur"));
    expect(status("row-phone")).toBe("The phone number must have 9 digits");
    type("f-phone", "00420 777 123 456");
    expect(status("row-phone")).toBe("Will be normalised automatically");
  });
  it("marks a postal code that cannot exist and does not look the address up", async () => {
    const { w, type, status, fetch } = setup();
    type("f-street", "hlavni nadrazi");
    type("f-city", "teplsice😁🤔😈");
    type("f-zip", "999999999");
    await vi.advanceTimersByTimeAsync(1000);
    expect(status("row-addr")).toBe("The postal code must have 5 digits");
    expect(w.document.getElementById("s-addr")?.hidden).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("looks the street up in the typed town and says when nothing matches", async () => {
    const { w, type, status, fetch } = setup();
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "no_match", suggestions: [] }),
    } as Response);
    type("f-street", "qwertz asdfgh 12");
    type("f-city", "Xyzov");
    await vi.advanceTimersByTimeAsync(450);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      query: "qwertz asdfgh 12 Xyzov",
      country: "CZ",
      limit: 3,
      components: { street_line: "qwertz asdfgh 12", city: "Xyzov", postal_code: "" },
    });
    expect(status("row-addr")).toBe("Address not found");
    expect(w.document.getElementById("f-count")?.textContent).toBe("1 field to fix");
  });
  it("marks a town with characters no address has, without a lookup", async () => {
    const { type, status, fetch } = setup();
    type("f-street", "hlavni nadrazi");
    type("f-city", "teplsice😁🤔😈");
    await vi.advanceTimersByTimeAsync(1000);
    expect(status("row-addr")).toBe("The address contains invalid characters");
    expect(fetch).not.toHaveBeenCalled();
    type("f-city", "Ústí nad Labem-město");
    expect(status("row-addr")).toBe("No remarks yet");
  });
  it("says when the lookup is unavailable and does not hold the order", async () => {
    const { w, type, status, fetch } = setup();
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "unavailable", suggestions: [] }),
    } as Response);
    type("f-street", "hlavni nadrazi");
    type("f-city", "teplsice");
    await vi.advanceTimersByTimeAsync(450);
    expect(status("row-addr")).toBe("The address cannot be checked right now");
    expect(w.document.getElementById("row-addr")?.className).not.toContain("is-error");
  });
  it("keeps a built-in example only for the town it belongs to", () => {
    const { w, type } = setup();
    type("f-city", "Brno");
    expect(w.document.getElementById("s-addr")?.hidden).toBe(true);
    type("f-city", "Praha");
    expect(w.document.querySelectorAll("#s-addr-list button")).toHaveLength(2);
  });
  it("keeps the suggestions when the postal code field is left for one of them", () => {
    const { w, field, type, status } = setup();
    type("f-zip", "12");
    const option = w.document.querySelector("#s-addr-list button") as HTMLButtonElement;
    field("f-zip").dispatchEvent(new w.Event("blur"));
    expect(w.document.querySelector("#s-addr-list button")).toBe(option);
    option.click();
    expect(field("f-zip").value).toBe("120 00");
    expect(status("row-addr")).toBe("Address point exists");
  });
  it("marks a half-typed postal code once the field is left", () => {
    const { w, field, type, status } = setup();
    type("f-street", "Nová 5");
    type("f-zip", "12");
    expect(status("row-addr")).toBe("No remarks yet");
    field("f-zip").dispatchEvent(new w.Event("blur"));
    expect(status("row-addr")).toBe("The postal code must have 5 digits");
  });
  it("does not continue to payment while a value is rejected", () => {
    const { w, field, type, click } = setup();
    type("f-phone", "12345678901234567890");
    click("f-reset");
    expect(field("f-phone").value).toBe("12345678901234567890");
    expect(w.document.activeElement).toBe(field("f-phone"));
    type("f-phone", "777123456");
    click("f-reset");
    expect(field("f-email").value).toBe("jan.novak@gmil.com");
  });
});
