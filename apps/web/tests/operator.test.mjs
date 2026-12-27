import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = fileURLToPath(new URL("../src/", import.meta.url));

describe("Checkdrop operator details", () => {
  it.each(["podminky", "soukromi", "zpracovani", "kontakt"])(
    "%s gives the current company ID",
    (page) => {
      expect(readFileSync(join(source, "pages", `${page}.astro`), "utf8")).toMatch(/\b28534395\b/);
    },
  );
});
