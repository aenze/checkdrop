import type { PilotApiKeyRecord, PilotStore, UsageEventInput } from "@checkdrop/db";
import { describe, expect, it } from "vitest";
import { hashApiKey } from "../src/api-key.js";
import { createApp } from "../src/app.js";
import type { AresCompany } from "../src/providers/ares.js";

const shopA = `cdp_aaaaaaaaaaaa_${"a".repeat(43)}`;
const shopB = `cdp_bbbbbbbbbbbb_${"b".repeat(43)}`;
const keys: PilotApiKeyRecord[] = [
  {
    id: "key-a",
    projectRef: "project-a",
    name: "Shop A",
    keyPrefix: "cdp_aaaaaaaaaaaa",
    verifier: hashApiKey(shopA),
    state: "active",
  },
  {
    id: "key-b",
    projectRef: "project-b",
    name: "Shop B",
    keyPrefix: "cdp_bbbbbbbbbbbb",
    verifier: hashApiKey(shopB),
    state: "active",
  },
];

function store(records = keys): PilotStore & { events: UsageEventInput[] } {
  const events: UsageEventInput[] = [];
  return {
    events,
    async findApiKeyByPrefix(prefix) {
      return records.find((key) => key.keyPrefix === prefix) ?? null;
    },
    async createApiKey() {},
    async recordUsage(input) {
      if (
        events.some(
          (event) =>
            event.apiKeyId === input.apiKeyId &&
            event.operation === input.operation &&
            event.idempotencyKeyHash === input.idempotencyKeyHash,
        )
      ) {
        return false;
      }
      events.push(input);
      return true;
    },
    async close() {},
  };
}

const company = {
  ico: "27082440",
  name: "Alza.cz a.s.",
  vat_id: "CZ27082440",
  address: "Jankovcova 1522/53, Praha",
  address_standardized: true,
  updated_at: "2026-08-16",
  primary_source: "res",
  registered_office: {
    street_line: "Jankovcova 1522/53",
    city: "Praha",
    postal_code: "17000",
    country: "CZ",
  },
} as AresCompany;

function app(pilotStore = store()) {
  return createApp({
    pilotStore,
    searchAres: async (input) => ({
      object: "company_suggestion_list",
      provider: "ares",
      input,
      status: "matched",
      companies: [company],
      issues: [],
      evidence: [],
    }),
  });
}

async function search(target: ReturnType<typeof createApp>, key: string, query: string) {
  const response = await target.request("/v1/companies/autocomplete", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Checkdrop-Key": key },
    body: JSON.stringify({ query, country: "CZ" }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { status: string; suggestions: AresCompany[] };
}

describe("company autocomplete", () => {
  it("suggests IČO prefixes only from the asking project's own lookups", async () => {
    const target = app();
    expect((await search(target, shopA, "Alza")).suggestions).toHaveLength(1);

    const own = await search(target, shopA, "2708");
    expect(own.status).toBe("matched");
    expect(own.suggestions.map((suggestion) => suggestion.ico)).toEqual(["27082440"]);

    const other = await search(target, shopB, "2708");
    expect(other.status).toBe("no_match");
    expect(other.suggestions).toEqual([]);
  });

  it("separates two shops that share the installation's one project", async () => {
    const target = app(
      store(
        keys.map((key) => ({ ...key, projectRef: "default", integrationId: `shop-${key.id}` })),
      ),
    );
    await search(target, shopA, "Alza");

    expect((await search(target, shopA, "2708")).suggestions).toHaveLength(1);
    expect((await search(target, shopB, "2708")).suggestions).toEqual([]);
  });

  it("counts every request, not every distinct query once", async () => {
    const pilotStore = store();
    const target = app(pilotStore);
    await search(target, shopA, "Alza");
    await search(target, shopA, "Alza");
    await search(target, shopA, "2708");
    await search(target, shopA, "2708");

    expect(
      pilotStore.events.filter((event) => event.operation === "company.autocomplete"),
    ).toHaveLength(4);
  });
});
