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

const field = (canonical_field: string, selector: string, rules: object = {}) => ({
  selector,
  canonical_field,
  context: "billing",
  condition_key: null,
  required: true,
  validation_mode: "suggest",
  validation_trigger: "blur",
  ...rules,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function fixture(
  scriptSource: string,
  markup: string,
  fields: object[],
  answers: Record<string, () => Response> = {},
) {
  const dom = new JSDOM(`<form id="order">${markup}<button id="finish">Objednat</button></form>`, {
    url: "https://shop.test/kosik",
    runScripts: "dangerously",
    pretendToBeVisual: true,
  });
  windows.push(dom);
  const { window } = dom;
  window.HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  const state = { paused: false };
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (state.paused) return json({ title: "Embed unavailable" }, 403);
    if (path === "/v1/integration/config")
      return json({
        state: "shadow",
        config_version: 1,
        forms: [{ id: "checkout", name: "Checkout", root_selector: "body", fields }],
      });
    return answers[path]?.() ?? json({ status: "valid", issues: [] });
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
  const input = (selector: string) => window.document.querySelector<HTMLInputElement>(selector)!;
  const focus = (selector: string) => input(selector).focus();
  // One key at a time, as a customer types; the browser's own value handling stays in charge.
  const type = (selector: string, text: string) => {
    focus(selector);
    for (const key of text) {
      input(selector).value += key;
      input(selector).dispatchEvent(
        new window.InputEvent("input", { bubbles: true, inputType: "insertText" }),
      );
    }
  };
  // Pasted at the caret, which focus leaves behind the prefilled "+420 ".
  const paste = (selector: string, text: string) => {
    focus(selector);
    input(selector).value += text;
    input(selector).dispatchEvent(
      new window.InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }),
    );
  };
  const erase = (selector: string) => {
    input(selector).value = input(selector).value.slice(0, -1);
    input(selector).dispatchEvent(
      new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }),
    );
  };
  // One edit at the caret or over the selection, the way the browser changes the field before the
  // script sees it: a key, Backspace, Delete, a paste or an autofill of the whole field.
  const caret = (selector: string, start: number, end = start) =>
    input(selector).setSelectionRange(start, end);
  const press = (selector: string, inputType: string, text = "") => {
    const control = input(selector);
    let start = control.selectionStart ?? control.value.length;
    let end = control.selectionEnd ?? start;
    if (inputType === "insertReplacementText") [start, end] = [0, control.value.length];
    else if (start === end && inputType === "deleteContentBackward") start = Math.max(0, start - 1);
    else if (start === end && inputType === "deleteContentForward") end += 1;
    control.setRangeText(text, start, end, "end");
    control.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType }));
    return [control.value, control.selectionStart];
  };
  const leave = (selector: string) => {
    input(selector).dispatchEvent(new window.Event("change", { bubbles: true }));
    input(selector).blur();
  };
  const submit = () => {
    const event = new window.SubmitEvent("submit", {
      bubbles: true,
      cancelable: true,
      submitter: input("#finish"),
    });
    window.document.querySelector("#order")!.dispatchEvent(event);
    return event;
  };
  const settle = (milliseconds = 30) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const sent = () => fetch.mock.calls.map(([url, init]) => `${url} ${String(init?.body ?? "")}`);
  return {
    window,
    state,
    fetch,
    input,
    focus,
    type,
    paste,
    erase,
    caret,
    press,
    leave,
    submit,
    settle,
    sent,
  };
}

const country = '<select id="country"><option value="CZ" selected>Česko</option></select>';
const phone = (rules: object = {}) => [
  field("phone", "#phone", rules),
  field("country", "#country", { validation_mode: "shadow" }),
];

describe.each(variants)(
  "fields the hosted script must leave alone (%s script)",
  (_name, source) => {
    it("keeps the digits of a phone typed into a number field and lets the order go", async () => {
      const errors = vi.fn();
      const f = await fixture(
        source,
        `<input id="phone" type="number" required>${country}`,
        phone({ require_valid_phone: true }),
        {
          "/v1/phones/validate": () =>
            json({
              status: "correctable",
              action: "normalize",
              normalized: "+420 777 123 456",
              suggestion: "+420 777 123 456",
              issues: [],
            }),
        },
      );
      f.window.addEventListener("error", errors);
      f.type("#phone", "777123456");
      expect(f.input("#phone").value).toBe("777123456");
      f.leave("#phone");
      await f.settle();
      expect(f.sent().some((call) => call.includes("/v1/phones/validate"))).toBe(true);
      expect(f.input("#phone").value).toBe("777123456");
      expect(f.input("#phone").hasAttribute("placeholder")).toBe(false);
      expect(f.submit().defaultPrevented).toBe(false);
      expect(errors).not.toHaveBeenCalled();
    });

    it("still stops an incomplete phone in a number field", async () => {
      const f = await fixture(
        source,
        `<input id="phone" type="number">${country}`,
        phone({ require_valid_phone: true }),
      );
      f.type("#phone", "777123");
      f.leave("#phone");
      expect(f.submit().defaultPrevented).toBe(true);
      expect(f.input("#phone").value).toBe("777123");
    });

    it.each(["tel", "text"])("still formats a phone in a %s field", async (type) => {
      const f = await fixture(source, `<input id="phone" type="${type}">${country}`, phone());
      f.focus("#phone");
      expect(f.input("#phone").value).toBe("+420 ");
      f.type("#phone", "777123456");
      expect(f.input("#phone").value).toBe("+420 777 123 456");
    });

    // The number a customer enters behind the prefilled "+420 " => what the order gets.
    const entered: [string, string][] = [
      ["777123456", "+420 777 123 456"],
      ["777 123 456", "+420 777 123 456"],
      ["420123456", "+420 420 123 456"],
      ["+420777123456", "+420 777 123 456"],
      ["+420 777 123 456", "+420 777 123 456"],
      ["00420 777 123 456", "+420 777 123 456"],
      ["420777123456", "+420 777 123 456"],
      ["+421905123456", "+421905123456"],
      ["+421 905 123 456", "+421 905 123 456"],
      ["00421905123456", "+421905123456"],
      ["421905123456", "+421905123456"],
      ["+49 30 901820", "+49 30 901820"],
      ["0905123456", "+421 905 123 456"],
      ["0905 123 456", "+421 905 123 456"],
      ["0905/123 456", "+421 905 123 456"],
    ];
    it.each(["tel", "text"])("never repeats the dialling code in a %s field", async (type) => {
      for (const how of ["type", "paste"] as const)
        for (const [number, expected] of entered) {
          const f = await fixture(
            source,
            `<input id="phone" type="${type}">${country}`,
            phone({ require_valid_phone: true }),
          );
          f[how]("#phone", number);
          expect(f.input("#phone").value, `${how} ${number}`).toBe(expected);
          f.leave("#phone");
          expect(f.submit().defaultPrevented, `${how} ${number}`).toBe(false);
        }
    });

    it("reads a pasted number in brackets or with invisible marks", async () => {
      for (const [number, expected] of [
        ["(+420) 777 123 456", "+420 777 123 456"],
        ["\u202a+420 777 123 456\u202c", "+420 777 123 456"],
        ["\u202a+421 905 123 456\u202c", "+421 905 123 456"],
        ["(+421) 905 123 456", "+421 905 123 456"],
      ] as const) {
        const f = await fixture(source, `<input id="phone" type="tel">${country}`, phone());
        f.paste("#phone", number);
        expect(f.input("#phone").value, number).toBe(expected);
      }
    });

    it("still empties the prefill when the customer deletes it or leaves only a plus", async () => {
      const f = await fixture(source, `<input id="phone" type="tel">${country}`, phone());
      f.focus("#phone");
      f.erase("#phone");
      expect(f.input("#phone").value).toBe("");
      f.type("#phone", "+");
      expect(f.input("#phone").value).toBe("+");
      f.leave("#phone");
      expect(f.input("#phone").value).toBe("");
    });

    it("keeps the caret where the customer edits the middle of the number", async () => {
      const f = await fixture(source, `<input id="phone" type="tel">${country}`, phone());
      f.type("#phone", "777123456");
      // The wrong digit goes and the right one comes in its place: +420 777 1|23 456.
      f.caret("#phone", 10);
      expect(f.press("#phone", "deleteContentBackward")).toEqual(["+420 777 234 56", 8]);
      expect(f.press("#phone", "insertText", "9")).toEqual(["+420 777 923 456", 10]);
      // Backspace takes one digit a press and is not held up by a space: +420 777 |923 456.
      f.caret("#phone", 9);
      expect(f.press("#phone", "deleteContentBackward")).toEqual(["+420 777 923 456", 8]);
      expect(f.press("#phone", "deleteContentBackward")).toEqual(["+420 779 234 56", 7]);
      // Neither is Delete: +420 779| 234 56.
      f.caret("#phone", 8);
      expect(f.press("#phone", "deleteContentForward")).toEqual(["+420 779 234 56", 9]);
      expect(f.press("#phone", "deleteContentForward")).toEqual(["+420 779 345 6", 9]);
      // Typing over a selection, here the 779.
      f.caret("#phone", 5, 8);
      expect(f.press("#phone", "insertText", "6")).toEqual(["+420 634 56", 6]);
      // A paste into the middle and at the end.
      f.caret("#phone", 6);
      expect(f.press("#phone", "insertFromPaste", "02 1")).toEqual(["+420 602 134 56", 10]);
      f.caret("#phone", 15);
      expect(f.press("#phone", "insertFromPaste", "7")).toEqual(["+420 602 134 567", 16]);
      // The browser filling in a saved number replaces the whole field.
      expect(f.press("#phone", "insertReplacementText", "777123456")).toEqual([
        "+420 777 123 456",
        16,
      ]);
    });

    it("keeps the caret when the number gets its dialling code with the edit", async () => {
      // A number the shop filled in for a customer it knows, with a digit missing.
      const f = await fixture(
        source,
        `<input id="phone" type="tel" value="77712345">${country}`,
        phone(),
      );
      f.caret("#phone", 3);
      expect(f.press("#phone", "insertText", "6")).toEqual(["+420 777 612 345", 10]);
    });

    it("never reads a dialling code out of what a deletion leaves", async () => {
      for (const [key, at] of [
        ["deleteContentBackward", 6],
        ["deleteContentForward", 5],
      ] as const) {
        const f = await fixture(source, `<input id="phone" type="tel">${country}`, phone());
        f.type("#phone", "700123456");
        f.caret("#phone", at);
        // Before, +420 700 123 456 without its 7 became +123 456.
        expect(f.press("#phone", key)[0], key).toBe("+420 001 234 56");
        // The two zeros are still not a code of the customer's own when a digit comes elsewhere.
        f.caret("#phone", 15);
        expect(f.press("#phone", "insertText", "9")[0], key).toBe("+420 001 234 569");
        f.caret("#phone", 5);
        expect(f.press("#phone", "insertText", "6")[0], key).toBe("+420 6001 234 569");
        f.caret("#phone", 16, 17);
        expect(f.press("#phone", "deleteByCut")[0], key).toBe("+420 600 123 456");
      }
      // Typed or pasted behind the prefill, the customer's own code still replaces it.
      const f = await fixture(source, `<input id="phone" type="tel">${country}`, phone());
      f.type("#phone", "700123456");
      f.caret("#phone", 6);
      f.press("#phone", "deleteContentBackward");
      f.caret("#phone", 5, 15);
      f.press("#phone", "deleteContentBackward");
      expect(f.input("#phone").value).toBe("");
      f.type("#phone", "00421905123456");
      expect(f.input("#phone").value).toBe("+421905123456");
    });

    it("reads 0905 123 456 as Slovak only in an order for Czechia or Slovakia", async () => {
      const select = (value: string, name: string) =>
        `<select id="country"><option value="${value}" selected>${name}</option></select>`;
      for (const [markup, fields, expected] of [
        [select("CZ", "Česko"), phone(), "+421 911 234 567"],
        [select("SK", "Slovensko"), phone(), "+421 911 234 567"],
        // A shop without a choice of country delivers only within Czechia.
        ["", [field("phone", "#phone")], "+421 911 234 567"],
        // 091 is also a Croatian and a Ukrainian mobile code.
        [select("HR", "Chorvatsko"), phone(), "0911 234567"],
        [select("UA", "Ukrajina"), phone(), "0911 234567"],
      ] as const) {
        const f = await fixture(source, `<input id="phone" type="tel">${markup}`, [...fields]);
        f.focus("#phone");
        f.press("#phone", "insertReplacementText", "0911 234567");
        expect(f.input("#phone").value, markup).toBe(expected);
      }
    });

    it.each(['maxlength="9"', 'pattern="[0-9]{9}"', 'pattern="\\+?[0-9]{9,12}"'])(
      "leaves the digits alone in a field that cannot hold the format (%s)",
      async (limit) => {
        const f = await fixture(
          source,
          `<input id="phone" type="tel" ${limit}>${country}`,
          phone({ require_valid_phone: true }),
        );
        f.focus("#phone");
        expect(f.input("#phone").value).toBe("");
        f.type("#phone", "777123456");
        f.leave("#phone");
        expect(f.input("#phone").value).toBe("777123456");
        expect(f.submit().defaultPrevented).toBe(false);
      },
    );

    it.each(['maxlength="16"', 'pattern="[+0-9 ]{9,16}"'])(
      "still formats where the format fits (%s)",
      async (limit) => {
        const f = await fixture(
          source,
          `<input id="phone" type="tel" ${limit}>${country}`,
          phone(),
        );
        f.type("#phone", "777123456");
        expect(f.input("#phone").value).toBe("+420 777 123 456");
      },
    );

    // Such a field shows no prefill, so the number comes without anything in front of it.
    it.each(["16", "17", "20", "21"])(
      "reads every way to write a phone in a field limited to %s characters",
      async (limit) => {
        const markup = `<input id="phone" type="tel" maxlength="${limit}">${country}`;
        for (const [number, expected] of [
          ["777123456", "+420 777 123 456"],
          ["420777123456", "+420 777 123 456"],
          ["+420777123456", "+420 777 123 456"],
          ["00420777123456", "+420 777 123 456"],
          ["420123456", "420123456"],
          ["420 123 456", "420 123 456"],
          ["421905123456", "421905123456"],
          ["412345678", "+420 412 345 678"],
          ["+421905123456", "+421905123456"],
          ["0905123456", "+421 905 123 456"],
          ["0905 123 456", "+421 905 123 456"],
          ["+4930901820", "+4930901820"],
        ] as const)
          for (const how of ["type", "paste"] as const) {
            const f = await fixture(source, markup, phone({ require_valid_phone: true }));
            f.focus("#phone");
            expect(f.input("#phone").value).toBe("");
            // The browser cuts what does not fit; jsdom does not, so the test does.
            f.window.document.addEventListener(
              "input",
              () => {
                const control = f.input("#phone");
                if (control.value.length > Number(limit))
                  control.value = control.value.slice(0, Number(limit));
              },
              true,
            );
            f[how]("#phone", number);
            expect(f.input("#phone").value, `${how} ${number}`).toBe(expected);
            f.leave("#phone");
            expect(f.submit().defaultPrevented, `${how} ${number}`).toBe(false);
          }
      },
    );

    it("does not read a Slovak number out of an e-mail address", async () => {
      const f = await fixture(
        source,
        `<input id="phone" type="tel">${country}`,
        phone({ require_valid_phone: true }),
      );
      f.paste("#phone", "0905123456@example.com");
      expect(f.input("#phone").value).toContain("0905123456@example.com");
      f.leave("#phone");
      expect(f.submit().defaultPrevented).toBe(true);
    });

    it("fills the PSČ of a picked address into a number field and undoes it", async () => {
      const f = await fixture(
        source,
        `<input id="street"><input id="city"><input id="zip" type="number">${country}`,
        [
          field("street_line", "#street"),
          field("city", "#city"),
          field("postal_code", "#zip"),
          field("country", "#country", { validation_mode: "shadow" }),
        ],
        {
          "/v1/addresses/autocomplete": () =>
            json({
              object: "address_suggestion_list",
              request_id: "0f8fad5b-d9cb-469f-a165-70867728950e",
              status: "matched",
              suggestions: [
                {
                  id: "1",
                  label: "Testovací 19/13, 120 00 Praha 2",
                  street_line: "Testovací 19/13",
                  street: "Testovací",
                  house_number: "19",
                  orientation_number: "13",
                  city: "Praha",
                  city_part: "Praha 2",
                  postal_code: "12000",
                },
              ],
            }),
        },
      );
      f.type("#zip", "11000");
      f.type("#street", "Testovací 19");
      f.leave("#street");
      const option = await vi.waitFor(() => {
        const found = f.window.document.querySelector<HTMLButtonElement>(
          ".checkdrop-address-assist-option",
        );
        if (!found) throw new Error("No suggestion yet");
        return found;
      });
      option.click();
      expect(f.input("#zip").value).toBe("12000");
      f.window.document.querySelector<HTMLButtonElement>(".checkdrop-field-assist-undo")?.click();
      expect(f.input("#zip").value).toBe("11000");
    });

    it("never reads a password that took over the selector of a mapped field", async () => {
      const secret = "TEST-tajne-heslo-1";
      const f = await fixture(source, '<input class="f1"><input id="other">', [
        field("full_name", ".f1", { require_complete_name: true }),
      ]);
      const replacement = f.window.document.createElement("input");
      replacement.type = "password";
      replacement.className = "f1";
      f.input(".f1").replaceWith(replacement);
      f.type(".f1", secret);
      f.leave(".f1");
      expect(f.submit().defaultPrevented).toBe(false);
      // The shop's "show password" button makes it a text field.
      f.input(".f1").type = "text";
      f.type(".f1", "2");
      f.leave(".f1");
      f.submit();
      await f.settle();
      expect(f.sent().filter((call) => call.includes("TEST-tajne"))).toEqual([]);
      expect(f.sent().filter((call) => call.includes("/v1/names/validate"))).toEqual([]);
      expect(f.input(".f1").value).toBe(`${secret}2`);
    });

    // A wrong or hostile configuration points a mapped field at the shop's payment or login data.
    it.each([
      ["a card number", 'autocomplete="cc-number"'],
      ["a card security code", 'autocomplete="section-pay CC-CSC"'],
      ["a one-time code", 'autocomplete="one-time-code"'],
      ["a password shown as text", 'autocomplete="current-password"'],
    ])("never reads %s, whatever the configuration maps", async (_what, attribute) => {
      const secret = "TEST-4111-1111";
      const f = await fixture(source, `<input id="pay" ${attribute}><input id="other">`, [
        field("full_name", "#pay", { require_complete_name: true }),
        field("street_line", "#pay", { context: "shipping" }),
      ]);
      f.type("#pay", secret);
      f.leave("#pay");
      // The field is treated as if it were not on the page, so its rule cannot hold the order.
      expect(f.submit().defaultPrevented).toBe(false);
      // The shop dropping the marker later does not hand the value over either.
      f.input("#pay").removeAttribute("autocomplete");
      f.type("#pay", "1");
      f.leave("#pay");
      f.submit();
      await f.settle();
      expect(f.sent().filter((call) => call.includes("TEST-4111"))).toEqual([]);
      expect(f.sent().filter((call) => call.includes("/validate"))).toEqual([]);
      expect(f.sent().filter((call) => call.includes("/autocomplete"))).toEqual([]);
      expect(f.input("#pay").value).toBe(`${secret}1`);
    });

    it("still checks fields with an ordinary autocomplete purpose", async () => {
      const f = await fixture(source, '<input id="name" autocomplete="section-ship name">', [
        field("full_name", "#name"),
      ]);
      f.type("#name", "TEST Jana Nováková");
      f.leave("#name");
      await f.settle();
      expect(f.sent().some((call) => call.includes("/v1/names/validate"))).toBe(true);
    });

    it("stops blocking on an open page as soon as the shop pauses Checkdrop", async () => {
      const f = await fixture(source, `<input id="phone">${country}`, [
        field("phone", "#phone", { require_valid_phone: true }),
      ]);
      f.input("#phone").value = "777";
      expect(f.submit().defaultPrevented).toBe(true);
      await f.settle();
      f.state.paused = true;
      // This click still meets the old rule; its answer says that Checkdrop is off.
      await f.settle(1_050);
      f.submit();
      await vi.waitFor(() =>
        expect(f.window.document.querySelector(".checkdrop-field-assist")).toBeNull(),
      );
      expect(f.submit().defaultPrevented).toBe(false);
      expect(f.input("#phone").hasAttribute("aria-invalid")).toBe(false);
      expect(
        Object.keys(f.window.sessionStorage).filter((key) => key.startsWith("checkdrop:config:")),
      ).toEqual([]);
    });

    it("drops the rules after a refusal even when the stored copy is too old to use", async () => {
      const f = await fixture(source, `<input id="phone">${country}`, [
        field("phone", "#phone", { require_valid_phone: true }),
      ]);
      f.window.sessionStorage.clear();
      f.state.paused = true;
      f.type("#phone", "777");
      await f.settle();
      expect(f.submit().defaultPrevented).toBe(false);
    });
  },
);
