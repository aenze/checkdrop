// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(here, path), "utf8");
const pages = {
  en: read("../pages/index.astro"),
  cs: read("../pages/cs/index.astro"),
};
const script = read("../../public/frontpage/novy.js");
const css = read("../../public/frontpage/novy.css");

let observe: ((entries: { isIntersecting: boolean }[]) => void) | undefined;

function load(page: string) {
  document.documentElement.lang = "en";
  document.body.innerHTML = page.replace(/^---[\s\S]*?---/, "");
  new Function(script)();
}

beforeEach(() => {
  vi.useFakeTimers();
  observe = undefined;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof observe) {
        observe = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("public front page", () => {
  it("follows AGENTS.md: no glass, gradients or glows in the shared stylesheet", () => {
    expect(css).not.toMatch(/backdrop-filter|gradient\(|text-shadow/);
  });

  it.each(Object.entries(pages))(
    "makes the example cards keyboard toggle buttons (%s)",
    (_, page) => {
      expect(page).not.toContain('<article class="fix"');
      load(page);
      const cards = [...document.querySelectorAll<HTMLElement>(".fix")];
      expect(cards).toHaveLength(6);
      for (const card of cards) {
        expect(card.getAttribute("role")).toBe("button");
        expect(card.tabIndex).toBe(0);
        expect(card.getAttribute("aria-pressed")).toBe("false");
      }
      const [first] = cards;
      first?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
      expect(first?.classList.contains("is-on")).toBe(true);
      expect(first?.getAttribute("aria-pressed")).toBe("true");
      const space = new KeyboardEvent("keydown", { key: " ", cancelable: true });
      first?.dispatchEvent(space);
      expect(space.defaultPrevented).toBe(true);
      expect(first?.getAttribute("aria-pressed")).toBe("false");
      first?.click();
      expect(first?.getAttribute("aria-pressed")).toBe("true");
    },
  );

  it("runs the demo timers only while the card is on screen", async () => {
    load(pages.en);
    const email = document.getElementById("f-email") as HTMLInputElement;
    expect(email.value).toBe("");
    // Off screen: no timer at all, nothing types.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(email.value).toBe("");
    observe?.([{ isIntersecting: true }]);
    await vi.advanceTimersByTimeAsync(900 + 5 * 100);
    expect(email.value.length).toBeGreaterThan(0);
    // Touching the card stops the demo for good and shows the built-in example.
    document.querySelector(".review")?.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(email.value).toBe("jan.novak@gmil.com");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("marks the Czech footer on the English not-found page", () => {
    const notFound = read("../pages/404.astro");
    expect(notFound).toContain('<html lang="en">');
    expect(notFound).toContain('<MarketingFooter lang="cs" />');
    expect(read("./MarketingFooter.astro")).toContain('<footer class="wrap footer" lang={lang}>');
  });
});
