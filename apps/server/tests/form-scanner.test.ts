import { describe, expect, it } from "vitest";
import {
  detectFormFields,
  detectFormFieldsInWorker,
  type FormScanError,
  sanitizeFormUrl,
  scanFormUrl,
} from "../src/form-scanner.js";

const checkoutHtml = `<!doctype html>
<html><head><title>Objednávka</title></head><body>
  <form id="checkout">
    <fieldset><legend>Nakupuji</legend>
      <label><input type="radio" name="customer_type" value="private"> soukromě</label>
      <label><input type="radio" name="customer_type" value="company"> na firmu</label>
    </fieldset>
    <label for="billing-name">Jméno a příjmení</label><input id="billing-name" name="billing_name" required>
    <label>Email <input type="email" name="email" required></label>
    <label>Tel. číslo <input type="tel" name="phone"></label>
    <label>Ulice a č. p. <input name="street" autocomplete="street-address"></label>
    <label>Město <input name="city" autocomplete="address-level2"></label>
    <label>PSČ <input name="zip" autocomplete="postal-code"></label>
    <label>Země <select name="country" autocomplete="country-name"></select></label>
    <section><h2>Doručovací adresa</h2>
      <label>Jméno a příjmení <input name="shipping_name"></label>
      <label>Ulice a č. p. <input name="shipping_street"></label>
    </section>
    <input type="password" name="password"><input type="hidden" name="csrf" value="secret">
  </form>
</body></html>`;

describe("form scanner", () => {
  it("keeps the first matching id and the order of aria-labelledby references", () => {
    const result = detectFormFields(
      '<span id="first">E-mail</span><span id="first">Other</span><span id="second">address</span><input aria-labelledby="first missing second">',
      new URL("https://shop.example/"),
    );
    expect(result.fields[0]?.label).toBe("E-mail address");
  });

  it.each([
    ["nodes", "<span></span>".repeat(20_001)],
    ["depth", `${"<div>".repeat(130)}<input>${"</div>".repeat(130)}`],
    ["fields", '<input name="email">'.repeat(501)],
    ["duplicate controls", '<input type="radio" name="same">'.repeat(501)],
    [
      "expanded labels",
      `<span id="label">${"E-mail ".repeat(1_000)}</span>${'<input aria-labelledby="label">'.repeat(500)}`,
    ],
  ])("rejects HTML exceeding the %s limit without returning a partial scan", (_name, html) => {
    expect(() => detectFormFields(html, new URL("https://shop.example/"))).toThrow(
      expect.objectContaining({ code: "html_too_complex" }),
    );
  });

  it("runs normal detection in a worker with the same result", async () => {
    const url = new URL("https://shop.example/checkout?token=x");
    expect(await detectFormFieldsInWorker(checkoutHtml, url)).toEqual(
      detectFormFields(checkoutHtml, url),
    );
  });

  it("terminates timed-out workers and allows a later scan", async () => {
    await expect(
      detectFormFieldsInWorker(
        "<span></span>".repeat(100_000),
        new URL("https://shop.example/"),
        "cs",
        1,
      ),
    ).rejects.toMatchObject({ code: "scan_timeout" });
    expect(
      (await detectFormFieldsInWorker(checkoutHtml, new URL("https://shop.example/"))).fields,
    ).toHaveLength(10);
  });

  it("refuses excess worker concurrency without queuing", async () => {
    const url = new URL("https://shop.example/");
    const scans = [
      detectFormFieldsInWorker(checkoutHtml, url),
      detectFormFieldsInWorker(checkoutHtml, url),
    ];
    await expect(detectFormFieldsInWorker(checkoutHtml, url)).rejects.toMatchObject({
      code: "scan_busy",
    });
    await Promise.all(scans);
  });

  it.each(["https://[::1]/", "https://[::ffff:7f00:1]/", "https://127.1/", "https://2130706433/"])(
    "rejects literal IP URL %s",
    (url) =>
      expect(() => sanitizeFormUrl(url)).toThrow(expect.objectContaining({ code: "invalid_url" })),
  );

  it.each([
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:127.0.0.1",
    "fe80::1",
    "fd00::1",
    "::127.0.0.1",
    "not-an-ip",
    "2001::1",
    "2001:0:0:0:0:0:0:1",
    "64:ff9b::a00:1",
    "2002:7f00:1::",
  ])("refuses private or invalid DNS address %s", async (address) => {
    let calls = 0;
    await expect(
      scanFormUrl("https://shop.example/", {
        resolveHostname: async () => [{ address, family: 6 }],
        fetch: async () => {
          calls += 1;
          return new Response(checkoutHtml);
        },
      }),
    ).rejects.toMatchObject({ code: "private_target" });
    expect(calls).toBe(0);
  });

  it("detects structural checkout fields without reading field values", () => {
    const result = detectFormFields(checkoutHtml, new URL("https://shop.example/checkout?token=x"));
    expect(result.sanitizedUrl).toBe("https://shop.example/checkout");
    expect(result.pageTitle).toBe("Objednávka");
    expect(result.formCount).toBe(1);
    expect(result.fields.map((field) => field.canonicalField)).toEqual([
      "customer_type",
      "full_name",
      "email",
      "phone",
      "street_line",
      "city",
      "postal_code",
      "country",
      "full_name",
      "street_line",
    ]);
    expect(result.fields.filter((field) => field.context === "shipping")).toHaveLength(2);
    expect(new Set(result.fields.map((field) => field.rootSelector))).toEqual(
      new Set(["#checkout"]),
    );
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("groups registration controls and detects split names, company and conditional sections", () => {
    const html = `<!doctype html><html><body>
      <form id="registration">
        <label>E-mail <input type="email" name="email"></label>
        <label><input type="checkbox" name="profile_details"> Chci vyplnit všechny údaje</label>
        <label>Jméno <input name="first_name" autocomplete="given-name"></label>
        <label>Příjmení <input name="last_name" autocomplete="family-name"></label>
        <label>Název firmy <input name="company_name"></label>
        <label>IČO <input name="ico"></label>
        <label>DIČ <input name="dic"></label>
        <label><input type="checkbox" name="different_shipping"> Doručit na jinou adresu</label>
      </form>
      <form id="checkout"><label>Telefon <input type="tel" name="phone"></label></form>
    </body></html>`;
    const result = detectFormFields(html, new URL("https://shop.example/account"));
    const registration = result.fields.filter((field) => field.rootSelector === "#registration");
    expect(registration.map((field) => field.canonicalField)).toEqual([
      "email",
      "profile_details_enabled",
      "first_name",
      "last_name",
      "company_name",
      "company_id",
      "vat_id",
      "alternate_shipping_enabled",
    ]);
    expect(
      result.fields.find((field) => field.canonicalField === "company_id")?.validationTrigger,
    ).toBe("input");
  });

  it("rejects private targets before fetching", async () => {
    let calls = 0;
    await expect(
      scanFormUrl("https://shop.example/checkout", {
        resolveHostname: async () => [{ address: "127.0.0.1", family: 4 }],
        fetch: async () => {
          calls += 1;
          return new Response(checkoutHtml, { headers: { "Content-Type": "text/html" } });
        },
      }),
    ).rejects.toMatchObject({ code: "private_target" } satisfies Partial<FormScanError>);
    expect(calls).toBe(0);
  });

  it("rejects HTTP input explicitly before DNS or fetching", async () => {
    let calls = 0;
    await expect(
      scanFormUrl("http://shop.example/checkout", {
        resolveHostname: async () => {
          calls += 1;
          return [];
        },
        fetch: async () => {
          calls += 1;
          throw new Error("must not fetch");
        },
      }),
    ).rejects.toMatchObject({ code: "invalid_url" });
    expect(calls).toBe(0);
  });

  it("rejects an HTTPS to HTTP redirect explicitly before connecting to its target", async () => {
    let calls = 0;
    await expect(
      scanFormUrl("https://shop.example/checkout", {
        resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
        fetch: async () => {
          calls += 1;
          return new Response(null, {
            status: 302,
            headers: { Location: "http://other.example/" },
          });
        },
      }),
    ).rejects.toMatchObject({ code: "invalid_url" });
    expect(calls).toBe(1);
  });

  it("rejects a mixed public/private DNS answer before fetching", async () => {
    await expect(
      scanFormUrl("https://shop.example/", {
        resolveHostname: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "::ffff:10.0.0.1", family: 6 },
        ],
        fetch: async () => {
          throw new Error("must not connect");
        },
      }),
    ).rejects.toMatchObject({ code: "private_target" });
  });

  it.each([
    { address: "2606:4700:4700::1111", family: 6 },
    { address: "2001:4860:4860::8888", family: 6 },
    { address: "::ffff:93.184.216.34", family: 6 },
  ])("accepts a public IPv6 answer $address", async (address) => {
    const result = await scanFormUrl("https://shop.example/", {
      resolveHostname: async () => [address],
      fetch: async () => new Response(checkoutHtml, { headers: { "Content-Type": "text/html" } }),
    });
    expect(result.fields).toHaveLength(10);
  });

  it("scans public HTML with a bounded injected fetch", async () => {
    const result = await scanFormUrl("https://shop.example/checkout?session=secret", {
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetch: async () =>
        new Response(checkoutHtml, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    });
    expect(result.fields.some((field) => field.canonicalField === "email")).toBe(true);
    expect(result.sanitizedUrl).toBe("https://shop.example/checkout");
  });
});
