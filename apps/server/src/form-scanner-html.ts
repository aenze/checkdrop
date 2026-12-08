import { isMainThread, parentPort, workerData } from "node:worker_threads";
import type {
  CanonicalFormField,
  FieldValidationMode,
  FieldValidationTrigger,
  FormFieldContext,
} from "@checkdrop/db";
import { type DefaultTreeAdapterTypes, parse } from "parse5";
import type { Locale } from "./i18n.js";

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;
const MAX_SCAN_RESULT_BYTES = 2 * 1_024 * 1_024;

export interface DetectedFormField {
  readonly selector: string;
  readonly rootSelector?: string;
  readonly label: string;
  readonly name: string | null;
  readonly inputType: string;
  readonly canonicalField: CanonicalFormField;
  readonly context: FormFieldContext;
  readonly required: boolean;
  readonly validationMode: FieldValidationMode;
  readonly validationTrigger: FieldValidationTrigger;
  readonly confidence: number;
  readonly autocomplete: string | null;
}

export interface FormScanResult {
  readonly sanitizedUrl: string;
  readonly pageTitle: string | null;
  readonly formCount: number;
  readonly fields: readonly DetectedFormField[];
}

export type FormScanErrorCode =
  | "invalid_url"
  | "private_target"
  | "fetch_failed"
  | "not_html"
  | "body_too_large"
  | "no_form_fields"
  | "html_too_complex"
  | "scan_timeout"
  | "scan_busy";

/** Thrown outside a request, so it carries both texts; the route picks one with msg(). */
export class FormScanError extends Error {
  readonly code: FormScanErrorCode;
  /** Czech text, also kept as `message`. */
  readonly cs: string;
  readonly en: string;

  constructor(code: FormScanErrorCode, cs: string, en: string) {
    super(cs);
    this.name = "FormScanError";
    this.code = code;
    this.cs = cs;
    this.en = en;
  }
}

export function detectFormFields(
  html: string,
  sourceUrl: URL,
  locale: Locale = "cs",
): FormScanResult {
  const document = parse(html);
  const elements = collectElements(document);
  const labels = collectLabels(elements);
  const elementsById = new Map<string, HtmlElement>();
  for (const element of elements) {
    const id = attribute(element, "id");
    // Match the former find(): the first duplicate id wins.
    if (id && !elementsById.has(id)) elementsById.set(id, element);
  }
  const forms = elements.filter((element) => element.tagName === "form");
  const seenRadioNames = new Set<string>();
  const fields: DetectedFormField[] = [];
  let fieldBytes = 0;

  for (const element of elements) {
    if (!isSupportedControl(element)) continue;
    const type = attribute(element, "type")?.toLowerCase() ?? defaultInputType(element);
    if (["hidden", "password", "file", "submit", "button", "reset", "image"].includes(type)) {
      continue;
    }
    const name = attribute(element, "name");
    if ((type === "radio" || type === "checkbox") && name) {
      if (seenRadioNames.has(name)) continue;
      seenRadioNames.add(name);
    }
    const autocomplete = attribute(element, "autocomplete")?.toLowerCase() ?? null;
    const label = fieldLabel(element, labels, elementsById, locale);
    const contextText = normalizeDetectionText(`${label} ${ancestorContext(element)}`);
    const detected = classifyField({ element, label, name, type, autocomplete, contextText });
    const field: DetectedFormField = {
      selector: stableSelector(element),
      rootSelector: rootSelectorFor(element),
      label,
      name,
      inputType: type,
      canonicalField: detected.field,
      context: detected.context,
      required: hasAttribute(element, "required") || attribute(element, "aria-required") === "true",
      validationMode: detected.field === "unmapped" ? "off" : "shadow",
      validationTrigger: [
        "customer_type",
        "profile_details_enabled",
        "alternate_shipping_enabled",
        "company_name",
        "company_id",
        "street_line",
      ].includes(detected.field)
        ? "input"
        : "blur",
      confidence: detected.confidence,
      autocomplete,
    };
    // Many controls can reference the same long label. Bound the expanded worker message too.
    fieldBytes += Buffer.byteLength(JSON.stringify(field));
    if (fieldBytes > MAX_SCAN_RESULT_BYTES) tooComplex();
    fields.push(field);
  }

  const result: FormScanResult = {
    sanitizedUrl: sanitizedUrlForStorage(sourceUrl),
    pageTitle: textContent(elements.find((element) => element.tagName === "title") ?? null) || null,
    formCount: forms.length,
    fields,
  };
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_SCAN_RESULT_BYTES) tooComplex();
  return result;
}

function tooComplex(): never {
  throw new FormScanError(
    "html_too_complex",
    "HTML stránky je příliš složité pro bezpečný sken. Použijte mapovací režim.",
    "The page HTML is too complex to scan safely. Use mapping mode.",
  );
}

function collectElements(root: HtmlNode): HtmlElement[] {
  const output: HtmlElement[] = [];
  const pending = [{ node: root, depth: 0 }];
  let nodes = 0;
  let controls = 0;
  while (pending.length > 0) {
    const entry = pending.pop();
    if (!entry) break;
    const { node, depth } = entry;
    if (++nodes > 20_000 || depth > 128) tooComplex();
    if ("tagName" in node) {
      const element = node as HtmlElement;
      if (isSupportedControl(element) && ++controls > 500) tooComplex();
      output.push(element);
    }
    if ("childNodes" in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
        const child = node.childNodes[index];
        if (child) pending.push({ node: child, depth: depth + 1 });
      }
    }
  }
  return output;
}

function collectLabels(elements: readonly HtmlElement[]): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const element of elements) {
    if (element.tagName !== "label") continue;
    const target = attribute(element, "for");
    if (target) labels.set(target, textContent(element));
  }
  return labels;
}

function isSupportedControl(element: HtmlElement) {
  return ["input", "select", "textarea"].includes(element.tagName);
}

function defaultInputType(element: HtmlElement) {
  return element.tagName === "select"
    ? "select"
    : element.tagName === "textarea"
      ? "textarea"
      : "text";
}

function fieldLabel(
  element: HtmlElement,
  labels: ReadonlyMap<string, string>,
  elementsById: ReadonlyMap<string, HtmlElement>,
  locale: Locale,
) {
  const id = attribute(element, "id");
  const explicit = id ? labels.get(id) : null;
  const wrapping = closestAncestor(element, "label");
  const labelledBy = attribute(element, "aria-labelledby")
    ?.split(/\s+/)
    .map((target) => textContent(elementsById.get(target) ?? null))
    .filter(Boolean)
    .join(" ");
  return compactText(
    explicit ||
      labelledBy ||
      attribute(element, "aria-label") ||
      (wrapping ? textContent(wrapping) : "") ||
      attribute(element, "placeholder") ||
      attribute(element, "name") ||
      attribute(element, "id") ||
      (locale === "en" ? "Unnamed field" : "Nepojmenované pole"),
  );
}

function classifyField(input: {
  readonly element: HtmlElement;
  readonly label: string;
  readonly name: string | null;
  readonly type: string;
  readonly autocomplete: string | null;
  readonly contextText: string;
}): { field: CanonicalFormField; context: FormFieldContext; confidence: number } {
  const haystack = normalizeDetectionText(
    `${input.label} ${input.name ?? ""} ${attribute(input.element, "id") ?? ""} ${input.autocomplete ?? ""}`,
  );
  const context: FormFieldContext = /doruc|delivery|shipping/.test(input.contextText)
    ? "shipping"
    : /ico|company|firma|firmn/.test(haystack)
      ? "company"
      : /email|telefon|phone|tel\b/.test(haystack)
        ? "shared"
        : "billing";
  const match = (pattern: RegExp, field: CanonicalFormField, confidence = 92) =>
    pattern.test(haystack) ? { field, context, confidence } : null;

  return (
    (input.type === "email"
      ? { field: "email" as const, context: "shared" as const, confidence: 99 }
      : null) ??
    (input.type === "tel"
      ? { field: "phone" as const, context: "shared" as const, confidence: 99 }
      : null) ??
    match(/customer[_ -]?type|nakupuji|soukrom|na firmu|business[_ -]?type/, "customer_type") ??
    match(
      /chci vyplnit vsechny udaje|vyplnit vsechny udaje|profile[_ -]?details|extended[_ -]?details/,
      "profile_details_enabled",
      96,
    ) ??
    match(
      /dorucit na jinou adresu|jina dorucovaci adresa|alternate[_ -]?shipping|different[_ -]?shipping/,
      "alternate_shipping_enabled",
      96,
    ) ??
    match(
      /full name|name and surname|jmeno a prijmeni|kontaktni osoba|contact name/,
      "full_name",
    ) ??
    match(/first[_ -]?name|given[_ -]?name|krestni jmeno|jmeno$/, "first_name") ??
    match(/last[_ -]?name|family[_ -]?name|surname|prijmeni/, "last_name") ??
    match(/e-?mail|email/, "email") ??
    match(/telefon|phone|tel cislo|mobile/, "phone") ??
    match(/street-address|address-line1|ulice|street|adresa/, "street_line") ??
    match(/address-level2|mesto|obec|city|town/, "city") ??
    match(/postal-code|psc|zip|post code/, "postal_code") ??
    match(/country-name|zeme|stat|country/, "country") ??
    match(/\bdic\b|vat[_ -]?id|vat number|danove identifikacni cislo/, "vat_id") ??
    match(/\bico\b|company id|company number/, "company_id") ?? {
      field: /company[_ -]?name|nazev firmy|firma|obchodni jmeno/.test(haystack)
        ? "company_name"
        : "unmapped",
      context: /company[_ -]?name|nazev firmy|firma|obchodni jmeno/.test(haystack)
        ? "company"
        : context,
      confidence: /company[_ -]?name|nazev firmy|firma|obchodni jmeno/.test(haystack) ? 92 : 20,
    }
  );
}

function ancestorContext(element: HtmlElement) {
  const chunks: string[] = [];
  let current = element.parentNode as HtmlNode | null;
  for (let depth = 0; current && depth < 3; depth += 1) {
    if ("tagName" in current) {
      const candidate = current as HtmlElement;
      if (["section", "fieldset"].includes(candidate.tagName)) {
        chunks.push(textContent(candidate).slice(0, 500));
      }
    }
    current = "parentNode" in current ? (current.parentNode as HtmlNode | null) : null;
  }
  return chunks.join(" ");
}

function stableSelector(element: HtmlElement) {
  const id = attribute(element, "id");
  if (id) return `#${cssEscape(id)}`;
  const name = attribute(element, "name");
  if (name) return `${element.tagName}[name="${cssAttributeEscape(name)}"]`;
  const autocomplete = attribute(element, "autocomplete");
  if (autocomplete) {
    return `${element.tagName}[autocomplete="${cssAttributeEscape(autocomplete)}"]`;
  }
  const type = attribute(element, "type");
  return `${element.tagName}${type ? `[type="${cssAttributeEscape(type)}"]` : ""}`;
}

function rootSelectorFor(element: HtmlElement) {
  const form = closestAncestor(element, "form");
  const formSelector = form ? stableRootSelector(form) : null;
  if (formSelector) return formSelector;
  let current = element.parentNode as HtmlNode | null;
  while (current) {
    if ("tagName" in current) {
      const candidate = current as HtmlElement;
      if (attribute(candidate, "role") === "dialog") {
        return stableRootSelector(candidate) ?? "body";
      }
    }
    current = "parentNode" in current ? (current.parentNode as HtmlNode | null) : null;
  }
  return "body";
}

function stableRootSelector(element: HtmlElement): string | null {
  const id = attribute(element, "id");
  if (id) return `#${cssEscape(id)}`;
  const name = attribute(element, "name");
  if (name) return `${element.tagName}[name="${cssAttributeEscape(name)}"]`;
  const ariaLabel = attribute(element, "aria-label");
  if (ariaLabel) {
    return `${element.tagName}[aria-label="${cssAttributeEscape(ariaLabel)}"]`;
  }
  return null;
}

function attribute(element: HtmlElement, name: string): string | null {
  return element.attrs.find((attributeValue) => attributeValue.name === name)?.value ?? null;
}

function hasAttribute(element: HtmlElement, name: string): boolean {
  return element.attrs.some((attributeValue) => attributeValue.name === name);
}

function closestAncestor(element: HtmlElement, tagName: string): HtmlElement | null {
  let current = element.parentNode as HtmlNode | null;
  while (current) {
    if ("tagName" in current && (current as HtmlElement).tagName === tagName) {
      return current as HtmlElement;
    }
    current = "parentNode" in current ? (current.parentNode as HtmlNode | null) : null;
  }
  return null;
}

function textContent(node: HtmlNode | null): string {
  if (!node) return "";
  if ("value" in node && typeof node.value === "string") return node.value;
  if (!("childNodes" in node)) return "";
  return compactText(node.childNodes.map((child) => textContent(child)).join(" "));
}

function compactText(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeDetectionText(value: string) {
  return compactText(value)
    .toLocaleLowerCase("cs-CZ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function sanitizedUrlForStorage(url: URL) {
  const sanitized = new URL(url);
  sanitized.search = "";
  sanitized.hash = "";
  return sanitized.toString();
}

function cssEscape(value: string) {
  return value.replace(
    /[^A-Za-z0-9_-]/g,
    (character) => `\\${character.codePointAt(0)?.toString(16)} `,
  );
}

function cssAttributeEscape(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

// No relative runtime imports: Node 24 can also execute this .ts entry point in development.
// Production uses the same worker compiled to .js by tsc.
if (!isMainThread && parentPort && workerData?.checkdropFormScan === true) {
  try {
    parentPort.postMessage({
      result: detectFormFields(workerData.html, new URL(workerData.url), workerData.locale),
    });
  } catch (error) {
    parentPort.postMessage({
      error:
        error instanceof FormScanError
          ? { code: error.code, cs: error.cs, en: error.en }
          : { code: "fetch_failed", cs: "Sken formuláře selhal.", en: "The form scan failed." },
    });
  }
}
