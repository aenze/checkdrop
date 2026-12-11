import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresPilotStore, type PilotStore } from "../src/pilot.js";
import {
  createPostgresShadowObservationStore,
  MAX_SHADOW_CASE_OBSERVATIONS,
  type SaveShadowObservationInput,
  type ShadowObservationCase,
  type ShadowObservationListOptions,
  type ShadowObservationStore,
} from "../src/shadow-observation.js";

// Applies every migration to a disposable database, the same way migrate.ts does in production.
const connection = process.env.CHECKDROP_MONITOR_TEST_DATABASE_URL;
const migrationsUrl = new URL("../migrations/", import.meta.url);
const projectRef = "project-monitor";
const apiKeyId = "key-monitor";
const base = new Date("2026-12-01T08:00:00.000Z");
const now = new Date("2026-12-02T08:00:00.000Z");
const at = (minutes: number) => new Date(base.getTime() + minutes * 60_000);
const session = (letter: string) => letter.repeat(64);
let sequence = 0;

function observation(
  checkoutSessionRef: string | null,
  minute: number,
  overrides: Partial<SaveShadowObservationInput> = {},
): SaveShadowObservationInput {
  sequence += 1;
  const createdAt = at(minute);
  return {
    id: `obs-${sequence.toString().padStart(5, "0")}`,
    requestId: `00000000-0000-4000-8000-${sequence.toString().padStart(12, "0")}`,
    projectRef,
    apiKeyId,
    operation: "email.validate",
    idempotencyKeyHash: sequence.toString(16).padStart(64, "0"),
    clientName: "test-shop",
    formId: null,
    checkoutSessionRef,
    inputValue: `TEST-${sequence}@example.com`,
    proposedValue: null,
    inputPreview: "T***@example.com",
    proposedPreview: null,
    changed: false,
    resultClass: "valid",
    action: "accept",
    issueCodes: [],
    evidenceSources: ["syntax"],
    durationMs: 10,
    createdAt,
    expiresAt: new Date(createdAt.getTime() + 90 * 86_400_000),
    ...overrides,
  };
}

const options = (overrides: Partial<ShadowObservationListOptions> = {}) =>
  ({ offset: 0, limit: 25, filter: "all", ...overrides }) satisfies ShadowObservationListOptions;

describe.skipIf(!connection)("monitor pages whole customer cases on PostgreSQL", () => {
  let pool: Pool;
  let pilot: PilotStore;
  let store: ShadowObservationStore;
  const listCases = (overrides: Partial<ShadowObservationListOptions> = {}) => {
    if (!store.listCases) throw new Error("listCases missing");
    return store.listCases(projectRef, now, options(overrides));
  };

  beforeAll(async () => {
    if (!connection) throw new Error("Test database URL required");
    const url = new URL(connection);
    if (url.pathname !== "/checkdrop_monitor_qa" || url.hostname !== "127.0.0.1") {
      throw new Error("Only a local, disposable checkdrop_monitor_qa database is allowed");
    }
    pool = new Pool({ connectionString: connection });
    // Intentionally fails if a schema already exists. Never clean or overwrite a database.
    await pool.query("CREATE SCHEMA app");
    const files = readdirSync(migrationsUrl)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort();
    for (const name of files) await pool.query(readFileSync(new URL(name, migrationsUrl), "utf8"));
    pilot = createPostgresPilotStore(connection);
    store = createPostgresShadowObservationStore(connection, randomBytes(32).toString("base64url"));
    await pilot.createApiKey({
      id: apiKeyId,
      projectRef,
      name: "Monitor",
      keyPrefix: "cdp_0123456789ab",
      verifier: `sha256:${"a".repeat(64)}`,
      state: "active",
      createdAt: base,
    });

    const rows: SaveShadowObservationInput[] = [];
    // Case A: 30 observations, more than a whole page of 25 rows. One of them needs review.
    for (let minute = 100; minute < 130; minute += 1) {
      rows.push(
        observation(
          session("a"),
          minute,
          minute === 105 ? { resultClass: "risky", action: "warn" } : {},
        ),
      );
    }
    // Case B: newest activity.
    for (const minute of [198, 199, 200]) rows.push(observation(session("b"), minute));
    // Cases C and D end at the same minute; the case key decides their order.
    for (const minute of [150, 160]) rows.push(observation(session("c"), minute));
    for (const minute of [155, 160]) rows.push(observation(session("d"), minute));
    // Five observations without a checkout session are five single cases.
    for (const minute of [50, 60, 70, 80, 90]) rows.push(observation(null, minute));
    // A named customer to search for, in a case with an unrelated newer field.
    rows.push(
      observation(session("e"), 40, {
        operation: "name.validate",
        inputValue: "TEST Andrea Králová",
        inputPreview: "TEST A*** K***",
      }),
    );
    rows.push(observation(session("e"), 45, { operation: "phone.validate" }));
    // Out of scope: another project and an expired observation.
    rows.push(observation(session("f"), 300, { projectRef: "project-other" }));
    rows.push(
      observation(session("a"), 10, { expiresAt: new Date(now.getTime() - 1), createdAt: at(10) }),
    );
    for (const row of rows) expect(await store.save(row)).toBe(true);
  });

  afterAll(async () => {
    await pilot?.close();
    await store?.close();
    await pool?.end();
  });

  it("never splits a case across pages and never repeats one", async () => {
    const seen: ShadowObservationCase[] = [];
    const totals = new Set<number>();
    for (let page = 0; page < 10; page += 1) {
      const result = await listCases({ offset: page * 2, limit: 2 });
      totals.add(result.total);
      if (result.cases.length === 0) break;
      expect(result.cases.length).toBeLessThanOrEqual(2);
      seen.push(...result.cases);
    }

    // B, C/D tie, A, five single observations, E: ten cases, each exactly once.
    expect(totals).toEqual(new Set([10]));
    expect(seen.map((item) => item.key)).toEqual([
      `session:${session("b")}`,
      `session:${session("d")}`,
      `session:${session("c")}`,
      `session:${session("a")}`,
      "observation:obs-00042",
      "observation:obs-00041",
      "observation:obs-00040",
      "observation:obs-00039",
      "observation:obs-00038",
      `session:${session("e")}`,
    ]);
    const caseA = seen.find((item) => item.checkoutSessionRef === session("a"));
    expect(caseA?.observationCount).toBe(30);
    expect(caseA?.observations).toHaveLength(30);
    expect(caseA?.latestCreatedAt).toEqual(at(129));
    expect(caseA?.observations[0]?.createdAt).toEqual(at(129));
    expect(caseA?.observations.every((item) => item.checkoutSessionRef === session("a"))).toBe(
      true,
    );
    // Every observation in scope is shown exactly once, none from the other project or expired.
    const ids = seen.flatMap((item) => item.observations.map((entry) => entry.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(30 + 3 + 2 + 2 + 5 + 2);
    // Values are decrypted for the operator.
    expect(seen[0]?.observations[0]?.inputValue).toMatch(/^TEST-\d+@example\.com$/);
  });

  it("selects a case by one matching observation and returns all of it", async () => {
    const review = await listCases({ filter: "review" });
    expect(review.total).toBe(1);
    expect(review.cases[0]?.key).toBe(`session:${session("a")}`);
    expect(review.cases[0]?.observations).toHaveLength(30);
    // Ordered by the newest activity of the case, not by the matching observation.
    expect(review.cases[0]?.latestCreatedAt).toEqual(at(129));

    const names = await listCases({ operation: "name.validate" });
    expect(names.cases.map((item) => item.key)).toEqual([`session:${session("e")}`]);
    expect(names.cases[0]?.observations.map((item) => item.operation)).toEqual([
      "phone.validate",
      "name.validate",
    ]);
  });

  it("finds a customer by name and keeps the whole case", async () => {
    const found = await listCases({ search: "králová" });
    expect(found.total).toBe(1);
    expect(found.cases[0]?.key).toBe(`session:${session("e")}`);
    expect(found.cases[0]?.observations).toHaveLength(2);
    const byCaseId = await listCases({ search: "bbbbbb" });
    expect(byCaseId.cases.map((item) => item.key)).toEqual([`session:${session("b")}`]);
  });

  it("keeps pages stable with an upper time bound while new cases arrive", async () => {
    const before = await listCases({ offset: 2, limit: 2, to: at(250) });
    await store.save(observation(session("9"), 260));
    await store.save(observation(session("8"), 261));
    const after = await listCases({ offset: 2, limit: 2, to: at(250) });
    expect(after.cases.map((item) => item.key)).toEqual(before.cases.map((item) => item.key));
    expect(after.total).toBe(before.total);
    const live = await listCases({ offset: 2, limit: 2 });
    expect(live.total).toBe(before.total + 2);
  });

  it("reports the total past the last page and limits rows per case", async () => {
    const past = await listCases({ offset: 500, limit: 25, to: at(250) });
    expect(past.cases).toEqual([]);
    expect(past.total).toBe(10);

    for (let index = 0; index < MAX_SHADOW_CASE_OBSERVATIONS + 5; index += 1) {
      await store.save(observation(session("7"), 400 + index / 1000));
    }
    const busy = await listCases({ limit: 1 });
    expect(busy.cases[0]?.key).toBe(`session:${session("7")}`);
    expect(busy.cases[0]?.observationCount).toBe(MAX_SHADOW_CASE_OBSERVATIONS + 5);
    expect(busy.cases[0]?.observations).toHaveLength(MAX_SHADOW_CASE_OBSERVATIONS);
    expect(busy.cases[0]?.observations[0]?.createdAt).toEqual(busy.cases[0]?.latestCreatedAt);
  });

  it("matches the case grouping of the existing observation list", async () => {
    const cases = await listCases({ limit: 5, to: at(250) });
    const flat = await store.list(projectRef, now, options({ limit: 5, to: at(250) }));
    expect(flat.total).toBe(cases.total);
    expect(new Set(flat.observations.map((item) => item.id))).toEqual(
      new Set(cases.cases.flatMap((item) => item.observations.map((entry) => entry.id))),
    );
    expect(flat.summary).toEqual(cases.summary);
  });
});
