import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = fileURLToPath(new URL("../src/", import.meta.url));
const repo = new URL("../../../", import.meta.url);

describe("Checkdrop operator details", () => {
  it("omits the former operator from web sources and licences", () => {
    const sources = readdirSync(source, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    const licences = [
      "integrations/wordpress",
      "packages/contracts",
      "packages/core",
      "packages/pack-cz",
    ].map((directory) => fileURLToPath(new URL(`${directory}/LICENSE`, repo)));

    for (const file of [...sources, ...licences]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/ECOZZ|28371003/i);
    }
  });

  it.each(["podminky", "soukromi", "zpracovani", "kontakt"])(
    "%s gives the current company ID",
    (page) => {
      expect(readFileSync(join(source, "pages", `${page}.astro`), "utf8")).toMatch(/\b28534395\b/);
    },
  );
});
