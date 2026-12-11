import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { minifyEmbedScript } from "../scripts/minify-embed.mjs";
import { CHECKDROP_EMBED_SCRIPT } from "../src/embed-script.js";

const variants = [
  ["source", CHECKDROP_EMBED_SCRIPT],
  ["minified", await minifyEmbedScript(CHECKDROP_EMBED_SCRIPT)],
] as const;

const REQUEST_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

const field = (selector: string, canonical: string, overrides: object = {}) => ({
  selector,
  canonical_field: canonical,
  context: "billing",
  condition_key: null,
  required: false,
  require_complete_name: false,
  validation_mode: "suggest",
  validation_trigger: "blur",
  ...overrides,
});
const inquiry = [
  field("#name", "full_name", {
    required: true,
    require_complete_name: true,
    validation_mode: "shadow",
  }),
  field("#email", "email"),
  field("#phone", "phone", { required: true, require_valid_phone: true }),
];
const newsletter = [field("#news-email", "email")];
const html =
  '<form id="inquiry"><input id="name"><input id="email"><input id="phone">' +
  '<button id="send" type="submit">Odeslat</button><button id="clear" type="reset">Vymazat</button></form>' +
  '<form id="newsletter"><input id="news-email"><button type="submit">Odebírat</button></form>';

const correctable = (suggestion: string) => ({
  request_id: REQUEST_ID,
  status: "correctable",
  action: "suggest",
  suggestion,
  issues: [{ code: "email.domain_typo" }],
});

async function fixture(
  scriptSource: string,
  reply: () => object | Promise<object> = () => correctable("jana@gmail.com"),
  markup = html,
) {
  const dom = new JSDOM(markup, {
    url: "https://shop.test/poptavka",
    runScripts: "dangerously",
    pretendToBeVisual: true,
  });
  windows.push(dom);
  const { window } = dom;
  window.HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  const fetch = vi.fn(async (url: string, _options?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/v1/integration/config")
      return {
        ok: true,
        json: async () => ({
          state: "shadow",
          forms: [
            { id: "inquiry", name: "Poptávka", root_selector: "#inquiry", fields: inquiry },
            { id: "news", name: "Newsletter", root_selector: "#newsletter", fields: newsletter },
          ],
        }),
      };
    if (path !== "/v1/emails/validate") return { ok: true, json: async () => ({}) };
    const body = await reply();
    return { ok: true, json: async () => body };
  });
  Object.assign(window, { fetch });
  const ready = new Promise<void>((resolve) =>
    window.document.addEventListener("checkdrop:ready", () => resolve(), { once: true }),
  );
  const script = window.document.createElement("script");
  script.dataset.checkdropSite = "test-site";
  script.dataset.checkdropApi = "https://api.test";
  script.textContent = scriptSource;
  window.document.body.append(script);
  await ready;
  const element = <T extends Element>(selector: string) => {
    const found = window.document.querySelector<T>(selector);
    if (!found) throw new Error(`Missing ${selector}`);
    return found;
  };
  const input = (selector: string) => element<HTMLInputElement>(selector);
  const form = (selector = "#inquiry") => element<HTMLFormElement>(selector);
  const type = (selector: string, value: string) => {
    input(selector).focus();
    input(selector).value = value;
    input(selector).dispatchEvent(new window.InputEvent("input", { bubbles: true }));
  };
  const leave = (selector: string) => {
    input(selector).dispatchEvent(new window.Event("change", { bubbles: true }));
    input(selector).dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    input(selector).blur();
  };
  const submit = () => {
    const event = new window.SubmitEvent("submit", {
      bubbles: true,
      cancelable: true,
      submitter: input("#send"),
    });
    form().dispatchEvent(event);
    return event;
  };
  // Everything Checkdrop puts next to a field: prompts, warnings, option lists and the name tick.
  const marks = (root = "body") =>
    window.document.querySelectorAll(
      `${root} .checkdrop-field-assist, ${root} .checkdrop-address-assist, ${root} .checkdrop-name-ok`,
    ).length;
  const validations = () =>
    fetch.mock.calls.filter(([url]) => String(url).includes("/v1/emails/validate")).length;
  // The browser restores the values only after the reset event; Checkdrop tidies up right after.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  return { window, input, form, type, leave, submit, marks, validations, settle };
}

describe.each(variants)("form reset in the hosted script (%s script)", (_variant, scriptSource) => {
  it("removes every prompt and field mark when the page empties the form after sending", async () => {
    const f = await fixture(scriptSource);
    f.input("#name").value = "Jana";
    f.type("#email", "jana@gmial.com");
    f.leave("#email");
    f.input("#phone").value = "777 123";
    expect(f.submit().defaultPrevented).toBe(true);
    expect(f.input("#name").getAttribute("aria-invalid")).toBe("true");
    expect(f.input("#phone").getAttribute("aria-invalid")).toBe("true");
    expect(f.marks()).toBe(3);

    // What a page does after its AJAX request succeeds.
    f.form().reset();
    await f.settle();

    expect(f.input("#email").value).toBe("");
    expect(f.marks()).toBe(0);
    expect(f.input("#name").hasAttribute("aria-invalid")).toBe(false);
    expect(f.input("#phone").hasAttribute("aria-invalid")).toBe(false);
  });

  it("does the same for the form's own reset button", async () => {
    const f = await fixture(scriptSource);
    f.type("#email", "jana@gmial.com");
    expect(f.marks()).toBe(1);
    f.input("#clear").click();
    await f.settle();
    expect(f.input("#email").value).toBe("");
    expect(f.marks()).toBe(0);
  });

  it("checks the same value again after a reset", async () => {
    const f = await fixture(scriptSource);
    f.type("#email", "jana@gmeil.com");
    f.leave("#email");
    await vi.waitFor(() => expect(f.marks()).toBe(1));
    expect(f.validations()).toBe(1);

    f.form().reset();
    await f.settle();
    expect(f.marks()).toBe(0);

    // A value set by the page or a password manager arrives without an input event.
    f.input("#email").value = "jana@gmeil.com";
    f.leave("#email");
    await vi.waitFor(() => expect(f.marks()).toBe(1));
    expect(f.validations()).toBe(2);
  });

  it("does not show an answer that arrives after the reset", async () => {
    let release!: (body: object) => void;
    const pending = new Promise<object>((resolve) => {
      release = resolve;
    });
    // A prefilled contact: the reset brings back the very value the request was sent for.
    const f = await fixture(
      scriptSource,
      () => pending,
      html.replace('<input id="email">', '<input id="email" value="jana@gmeil.com">'),
    );
    f.leave("#email");
    expect(f.validations()).toBe(1);
    f.form().reset();
    await f.settle();
    release(correctable("jana@gmail.com"));
    await f.settle();
    expect(f.input("#email").value).toBe("jana@gmeil.com");
    expect(f.marks()).toBe(0);

    // Nothing was remembered as checked: leaving the field asks again and shows the offer.
    f.leave("#email");
    await vi.waitFor(() => expect(f.marks()).toBe(1));
    expect(f.validations()).toBe(2);
  });

  it("keeps the prompts when the page cancels the reset", async () => {
    const f = await fixture(scriptSource);
    f.form().addEventListener("reset", (event) => event.preventDefault());
    f.type("#email", "jana@gmial.com");
    f.form().reset();
    await f.settle();
    expect(f.input("#email").value).toBe("jana@gmial.com");
    expect(f.marks()).toBe(1);
  });

  it("leaves the other forms on the page alone", async () => {
    const f = await fixture(scriptSource);
    f.type("#email", "jana@gmial.com");
    f.type("#news-email", "petr@gmial.com");
    expect(f.marks()).toBe(2);
    f.form("#newsletter").reset();
    await f.settle();
    expect(f.marks("#inquiry")).toBe(1);
    expect(f.marks("#newsletter")).toBe(0);
    expect(f.input("#email").value).toBe("jana@gmial.com");
  });
});
