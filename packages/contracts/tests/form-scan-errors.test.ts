import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

describe("form scan error contract", () => {
  it("declares the scanner failure codes and transient HTTP status", () => {
    const contract = parse(readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8"));
    const schemas = contract.components.schemas;
    expect(schemas.Problem.properties.scan_code.$ref).toBe(
      "#/components/schemas/FormScanErrorCode",
    );
    expect(schemas.Problem.properties.scan_code.description).toContain("HTTP 503");
    // Compare with the source union so newly introduced failure codes cannot escape the contract.
    const source = readFileSync(
      new URL("../../../apps/server/src/form-scanner-html.ts", import.meta.url),
      "utf8",
    );
    const union = source.split("export type FormScanErrorCode =")[1]?.split(";")[0] ?? "";
    expect(schemas.FormScanErrorCode.enum).toEqual(
      [...union.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]),
    );
  });
});
