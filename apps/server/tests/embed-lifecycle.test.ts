import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { minifyEmbedScript } from "../scripts/minify-embed.mjs";
import { CHECKDROP_EMBED_SCRIPT } from "../src/embed-script.js";

const variants = [
  ["source", CHECKDROP_EMBED_SCRIPT],
  ["minified", await minifyEmbedScript(CHECKDROP_EMBED_SCRIPT)],
] as const;

const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

const email = (trigger: "blur" | "input") => ({
  selector: "#email",
  canonical_field: "email",
  context: "billing",
  condition_key: null,
  required: false,
  require_complete_name: false,
  validation_mode: "suggest",
  validation_trigger: trigger,
});
// An older configuration: the checkout form's root is the whole page, as are other forms in it.
const html =
  '<form id="checkout"><input id="email"><button id="order" type="submit">Objednat</button></form>' +
  '<form id="search"><input id="query"><button id="find" type="submit">Hledat</button></form>';

async function fixture(
  scriptSource: string,
  trigger: "blur" | "input" = "blur",
  url = "https://shop.test/kosik",
  beforeScript: (window: JSDOM["window"]) => void = () => {},
) {
  const dom = new JSDOM(html, { url, runScripts: "dangerously", pretendToBeVisual: true });
  windows.push(dom);
  const { window } = dom;
  window.HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  const fetch = vi.fn(async (requestUrl: string, _options?: RequestInit) => {
    const path = new URL(requestUrl).pathname;
    if (path === "/v1/integration/config")
      return {
        ok: true,
        json: async () => ({
          state: "shadow",
          forms: [
            { id: "checkout", name: "Košík", root_selector: "body", fields: [email(trigger)] },
          ],
        }),
      };
    return { ok: true, json: async () => ({ status: "valid", issues: [] }) };
  });
  Object.assign(window, { fetch });
  beforeScript(window);
  const ready = () =>
    new Promise<void>((resolve) =>
      window.document.addEventListener("checkdrop:ready", () => resolve(), { once: true }),
    );
  const first = ready();
  const script = window.document.createElement("script");
  script.dataset.checkdropSite = "test-site";
  script.dataset.checkdropApi = "https://api.test";
  script.textContent = scriptSource;
  window.document.body.append(script);
  await first;
  const input = (selector: string) => {
    const found = window.document.querySelector<HTMLInputElement>(selector);
    if (!found) throw new Error(`Missing ${selector}`);
    return found;
  };
  const type = (selector: string, value: string) => {
    input(selector).focus();
    input(selector).value = value;
    input(selector).dispatchEvent(new window.InputEvent("input", { bubbles: true }));
  };
  const leave = (selector: string) => {
    input(selector).dispatchEvent(new window.Event("change", { bubbles: true }));
    input(selector).dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
  };
  const submit = (form: string, button: string) => {
    const event = new window.SubmitEvent("submit", {
      bubbles: true,
      cancelable: true,
      submitter: input(button),
    });
    window.document.querySelector(form)?.dispatchEvent(event);
    return event;
  };
  const calls = (path: string) =>
    fetch.mock.calls.filter(([requestUrl]) => String(requestUrl).includes(path));
  const wait = (milliseconds: number) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));
  const pageTransition = (type: "pagehide" | "pageshow", persisted: boolean) => {
    const event = new window.Event(type);
    Object.defineProperty(event, "persisted", { value: persisted });
    window.dispatchEvent(event);
  };
  return { window, input, type, leave, submit, calls, wait, pageTransition, ready };
}

describe.each(variants)("hosted script lifecycle (%s script)", (_variant, scriptSource) => {
  it("does not check the checkout when another form on the page is sent", async () => {
    const f = await fixture(scriptSource);
    f.input("#email").value = "jana@seznam.cz";
    expect(f.submit("#search", "#find").defaultPrevented).toBe(false);
    await f.wait(20);
    expect(f.calls("/v1/emails/validate")).toHaveLength(0);

    f.submit("#checkout", "#order");
    await f.wait(20);
    expect(f.calls("/v1/emails/validate")).toHaveLength(1);
  });

  it("never sends a value the customer erased before its check started", async () => {
    const f = await fixture(scriptSource, "input");
    f.type("#email", "jana@sezn");
    f.type("#email", "");
    await f.wait(600);
    expect(f.calls("/v1/emails/validate")).toHaveLength(0);
  });

  it("works again after the page comes back from the browser's back-forward cache", async () => {
    const f = await fixture(scriptSource);
    f.pageTransition("pagehide", true);
    const ready = f.ready();
    f.pageTransition("pageshow", true);
    await ready;
    f.type("#email", "jana@seznam.cz");
    f.leave("#email");
    await f.wait(20);
    expect(f.calls("/v1/emails/validate")).toHaveLength(1);
  });

  it("reports the checkout on a plain HTTP page without crypto.randomUUID", async () => {
    const f = await fixture(scriptSource, "blur", "http://shop.test/kosik", (window) => {
      Object.defineProperty(window.crypto, "randomUUID", { value: undefined, configurable: true });
    });
    f.type("#email", "jana@seznam.cz");
    await f.wait(20);
    const events = f.calls("/v1/checkout/events");
    expect(events.length).toBeGreaterThan(0);
    const body = JSON.parse(String(events[0]?.[1]?.body)) as { event_id: string };
    expect(body.event_id).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
  });
});
