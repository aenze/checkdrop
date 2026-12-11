import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// When an update fails, ./checkdrop starts the previous version on the schema the new version has
// already migrated, and restores the pre-update backup only when that does not work (the restore
// loses everything written since the backup). That only works while migrations add things: new
// tables, new nullable or defaulted columns, new allowed values, new indexes.
//
// A migration that drops, renames, retypes or rewrites something the previous version may use, or
// adds a constraint or unique index to a table it does not create itself, fails this test: a new
// CHECK, UNIQUE or foreign key can reject the previous version's writes while its health check
// stays green. When that is deliberate, start the file with a comment that says why the previous
// version still works, or that it will not and the update falls back to the backup:
//   -- checkdrop:non-additive: <reason, at least 20 characters>
//
// Not detected: statements built as text and run with EXECUTE (only DROP is caught inside
// strings). Review those by hand.

const migrationsUrl = new URL("../migrations/", import.meta.url);
const markerPattern = /^--\s*checkdrop:non-additive:\s*(.*)$/m;

// Migrations released before this test existed, frozen by name. Each one trips at least one rule
// below and was checked by hand on 10. 12. 2026. New migrations use the marker comment instead.
const lastReviewedMigration = "0036_block_foreign_address.sql";
const reviewedNonAdditive: Record<string, string> = {
  "0002_ruian_staging.sql":
    "Drops and re-adds a CHECK with one more allowed state; replaces a view with more columns.",
  "0005_api_key_format_constraints.sql":
    "Adds format CHECKs to the existing api_keys key_prefix and verifier columns.",
  "0006_shadow_measurements.sql": "Adds CHECKs on usage_events, only on its own new columns.",
  "0007_pilot_security_constraints.sql":
    "Replaces the client_name CHECK with a stricter one (narrowing).",
  "0009_ruian_snapshot_rotation.sql":
    "Replaces the primary key of reference_cz.addresses (id) with (dataset_version_id, id).",
  "0010_async_audit_imports.sql":
    "Drops NOT NULL on dataset and corrected_csv and moves result rows out of dataset JSON.",
  "0011_audit_import_source_encoding.sql": "Drops and re-adds a CHECK on its own new column.",
  "0012_audit_import_purpose.sql": "Backfills its own new column with UPDATE.",
  "0014_shadow_address_company_operations.sql":
    "Drops and re-adds a CHECK with more allowed operations.",
  "0015_integrations_and_form_mapping.sql":
    "Drops and re-adds a CHECK with one more allowed operation.",
  "0017_multi_form_sites.sql":
    "Adds form_id to existing tables, backfills it and sets NOT NULL; replaces a unique key.",
  "0018_encrypted_shadow_values.sql": "Drops and re-adds CHECKs on its own new columns.",
  "0019_shadow_observation_retention_90d.sql":
    "Replaces the 25-hour retention CHECK with 90 days and extends expires_at of kept rows.",
  "0020_assist_outcomes.sql":
    "Drops and re-adds CHECKs on its own new columns; adds a unique index on the existing shadow_observations (api_key_id, request_id).",
  "0021_checkout_session_grouping.sql": "Drops and re-adds a CHECK on its own new column.",
  "0022_shadow_observation_search.sql": "Drops and re-adds CHECKs on its own new columns.",
  "0023_universal_form_assistance.sql":
    "Widens a CHECK; replaces the unique key of integration_forms and an index with wider ones.",
  "0024_required_person_name.sql": "Adds CHECKs on integration_fields for its own new columns.",
  "0026_checkout_purchase.sql":
    "Drops and re-adds a CHECK with one more allowed event; unique index on its own new order_ref.",
  "0030_domestic_address_guard.sql": "Drops and re-adds a CHECK with one more allowed reason.",
  "0031_drop_legacy_integration_field_unique.sql":
    "Drops a unique constraint that 0017 meant to drop already.",
  "0034_required_phone_guard.sql": "Drops and re-adds a CHECK with one more allowed reason.",
  "0035_village_street_fill.sql": "Adds a CHECK on integration_fields for its own new column.",
  "0036_block_foreign_address.sql": "Adds a CHECK on integration_fields for its own new column.",
};

type Rule = { name: string; find: (sql: string) => boolean };

const rules: Rule[] = [
  {
    name: "DROP (table, column, constraint, index, default or NOT NULL the previous version may rely on)",
    find: (sql) => /\bdrop\b/i.test(sql),
  },
  { name: "RENAME", find: (sql) => /\brename\b/i.test(sql) },
  {
    name: "ALTER COLUMN … TYPE",
    find: (sql) => /\balter\s+column\s+\S+\s+(set\s+data\s+)?type\b/i.test(sql),
  },
  { name: "SET NOT NULL on an existing column", find: (sql) => /\bset\s+not\s+null\b/i.test(sql) },
  { name: "SET SCHEMA", find: (sql) => /\bset\s+schema\b/i.test(sql) },
  { name: "DELETE or TRUNCATE", find: (sql) => /\b(delete\s+from|truncate)\b/i.test(sql) },
  {
    name: "UPDATE of existing rows",
    find: (sql) => /\bupdate\s+[\w."]+(\s+as\s+\w+)?\s+set\b/i.test(sql),
  },
  { name: "REVOKE", find: (sql) => /\brevoke\b/i.test(sql) },
  {
    name: "CREATE OR REPLACE (a view or function the previous version reads)",
    find: (sql) => /\bcreate\s+or\s+replace\b/i.test(sql),
  },
  {
    name: "ADD COLUMN … NOT NULL without DEFAULT",
    find: (sql) =>
      addedColumns(sql).some(
        (column) => /\bnot\s+null\b/i.test(column) && !/\bdefault\b/i.test(column),
      ),
  },
  {
    name: "new constraint or unique index on an existing table (may reject writes of the previous version while its health check stays green)",
    find: (sql) => constrainedExistingTables(sql).length > 0,
  },
];

const tableName = (name: string) => name.replace(/"/g, "").toLowerCase();

// Tables that get a new CHECK, UNIQUE, PRIMARY KEY, FOREIGN KEY or EXCLUDE constraint, a validated
// constraint or a unique index, and are not created by a CREATE TABLE in the same file.
function constrainedExistingTables(sql: string): string[] {
  const created = new Set(
    [
      ...sql.matchAll(/\bcreate\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?([\w."]+)/gi),
    ].map((match) => tableName(match[1] ?? "")),
  );
  const targets: string[] = [];
  const alter = /\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."]+)([^;]*)/gi;
  for (const match of sql.matchAll(alter)) {
    const body = match[2] ?? "";
    if (
      /\badd\s+(constraint|primary\s+key|unique|check|foreign\s+key|exclude)\b/i.test(body) ||
      /\bvalidate\s+constraint\b/i.test(body)
    ) {
      targets.push(tableName(match[1] ?? ""));
    }
  }
  const uniqueIndex =
    /\bcreate\s+unique\s+index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?(?:[\w."]+\s+)?on\s+(?:only\s+)?([\w."]+)/gi;
  for (const match of sql.matchAll(uniqueIndex)) targets.push(tableName(match[1] ?? ""));
  return targets.filter((table) => !created.has(table));
}

// Column definitions after ADD [COLUMN] in ALTER TABLE, each up to the next top-level comma or
// semicolon, so a CHECK (a, b) inside the definition stays in one piece.
function addedColumns(sql: string): string[] {
  const columns: string[] = [];
  const add =
    /\badd\s+(?!constraint\b|check\b|primary\b|unique\b|foreign\b|exclude\b|value\b)(?:column\s+)?(?:if\s+not\s+exists\s+)?/gi;
  for (let match = add.exec(sql); match; match = add.exec(sql)) {
    let depth = 0;
    let end = match.index + match[0].length;
    for (; end < sql.length; end += 1) {
      const char = sql[end];
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      else if ((char === "," || char === ";") && depth <= 0) break;
    }
    columns.push(sql.slice(match.index + match[0].length, end));
  }
  return columns;
}

// Comments are removed so an explanation may mention DROP; string literals stay, so dynamic SQL
// such as EXECUTE format('… DROP CONSTRAINT %I', …) is still caught.
function withoutComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

function nonAdditiveRules(sql: string): string[] {
  const code = withoutComments(sql);
  return rules.filter((rule) => rule.find(code)).map((rule) => rule.name);
}

const migrations = readdirSync(migrationsUrl)
  .filter((name) => /^\d+.*\.sql$/.test(name))
  .sort();

describe("database migrations stay additive", () => {
  it("finds the migrations", () => {
    expect(migrations.length).toBeGreaterThan(30);
    expect(migrations).toContain(lastReviewedMigration);
  });

  for (const name of migrations) {
    it(`${name} only adds, or says why not`, () => {
      const sql = readFileSync(new URL(name, migrationsUrl), "utf8");
      const found = nonAdditiveRules(sql);
      const marker = markerPattern.exec(sql);
      if (marker) {
        expect(
          marker[1]?.trim().length ?? 0,
          `${name}: the checkdrop:non-additive comment needs a reason of at least 20 characters.`,
        ).toBeGreaterThanOrEqual(20);
        return;
      }
      if (reviewedNonAdditive[name]) {
        expect(
          found,
          `${name} is listed as reviewed but no longer trips any rule; remove it from the list.`,
        ).not.toEqual([]);
        return;
      }
      expect(
        found,
        [
          `${name} is not additive: ${found.join("; ")}.`,
          "After a failed update the previous Checkdrop version runs on this schema. Split the change",
          "into an additive migration now and a cleanup in a later release, or, if this is deliberate,",
          "start the file with: -- checkdrop:non-additive: <why the previous version still works>",
        ].join("\n"),
      ).toEqual([]);
    });
  }

  it("keeps the reviewed list to migrations released before this test", () => {
    for (const name of Object.keys(reviewedNonAdditive)) {
      expect(migrations, `${name} is listed but does not exist`).toContain(name);
      expect(name <= lastReviewedMigration, `${name}: new migrations use the marker comment`).toBe(
        true,
      );
    }
  });
});

describe("migration rules", () => {
  it.each([
    ["DROP TABLE app.old;", "DROP"],
    ["ALTER TABLE app.t DROP COLUMN c;", "DROP"],
    ["ALTER TABLE app.t RENAME COLUMN a TO b;", "RENAME"],
    ["ALTER TABLE app.t RENAME TO u;", "RENAME"],
    ["ALTER TABLE app.t ALTER COLUMN c TYPE integer;", "ALTER COLUMN … TYPE"],
    ["ALTER TABLE app.t ALTER COLUMN c SET DATA TYPE integer;", "ALTER COLUMN … TYPE"],
    ["ALTER TABLE app.t ALTER COLUMN c SET NOT NULL;", "SET NOT NULL"],
    ["ALTER TABLE app.t ADD COLUMN c text NOT NULL;", "ADD COLUMN … NOT NULL without DEFAULT"],
    [
      "ALTER TABLE app.t ADD c text NOT NULL CHECK (c IN ('a', 'b'));",
      "ADD COLUMN … NOT NULL without DEFAULT",
    ],
    ["DELETE FROM app.t WHERE true;", "DELETE or TRUNCATE"],
    ["TRUNCATE app.t;", "DELETE or TRUNCATE"],
    ["UPDATE app.t AS row SET c = 1;", "UPDATE of existing rows"],
    ["CREATE OR REPLACE VIEW app.v AS SELECT 1;", "CREATE OR REPLACE"],
    ["DO $$ BEGIN EXECUTE format('ALTER TABLE app.t DROP CONSTRAINT %I', 'x'); END $$;", "DROP"],
    ["ALTER TABLE app.t ADD CONSTRAINT t_c CHECK (c IS NOT NULL);", "new constraint"],
    ["ALTER TABLE IF EXISTS ONLY app.t ADD CHECK (c > 0);", "new constraint"],
    ["ALTER TABLE app.t ADD UNIQUE (a, b);", "new constraint"],
    ["ALTER TABLE app.t ADD PRIMARY KEY (id);", "new constraint"],
    ["ALTER TABLE app.t ADD FOREIGN KEY (u) REFERENCES app.u(id);", "new constraint"],
    ["ALTER TABLE app.t ADD EXCLUDE USING gist (r WITH &&);", "new constraint"],
    ["ALTER TABLE app.t VALIDATE CONSTRAINT t_c;", "new constraint"],
    ["ALTER TABLE app.t ADD COLUMN c text, ADD CONSTRAINT t_c CHECK (c <> '');", "new constraint"],
    ["CREATE UNIQUE INDEX t_c ON app.t (c);", "new constraint"],
    ["CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS t_c ON ONLY app.t (c);", "new constraint"],
    ["CREATE UNIQUE INDEX ON app.t (c) WHERE c IS NOT NULL;", "new constraint"],
    [
      'CREATE TABLE app.u (id text);\nALTER TABLE "app"."t" ADD CONSTRAINT t_c CHECK (c > 0);',
      "new constraint",
    ],
    [
      "DO $$ BEGIN ALTER TABLE app.t ADD CONSTRAINT t_c CHECK (c > 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;",
      "new constraint",
    ],
  ])("flags %s", (sql, rule) => {
    expect(nonAdditiveRules(sql).join("; ")).toContain(rule);
  });

  it.each([
    "CREATE TABLE app.t (id text PRIMARY KEY, name text NOT NULL);",
    "ALTER TABLE app.t ADD COLUMN c text;",
    "ALTER TABLE app.t ADD COLUMN IF NOT EXISTS c text NOT NULL DEFAULT '', ADD COLUMN d integer;",
    "ALTER TABLE app.t ADD COLUMN c text CHECK (c IN ('a', 'b')), ADD COLUMN d boolean NOT NULL DEFAULT false;",
    "CREATE TABLE IF NOT EXISTS app.t (c text);\nALTER TABLE app.t ADD CONSTRAINT t_c CHECK (c IS NOT NULL);",
    'CREATE TABLE app.t (c text);\nALTER TABLE "app"."T" ADD UNIQUE (c);\nCREATE UNIQUE INDEX t_c ON app.t (c);',
    "CREATE INDEX IF NOT EXISTS t_c ON app.t (c);",
    "CREATE INDEX t_c ON app.t (c) WHERE c IS NOT NULL;",
    "CREATE TABLE app.u (id text REFERENCES app.t(id) ON DELETE CASCADE ON UPDATE CASCADE);",
    "INSERT INTO app.t (id) VALUES ('x') ON CONFLICT DO NOTHING;",
    "-- We never DROP anything here.\nCREATE TABLE app.t (id text);",
  ])("accepts %s", (sql) => {
    expect(nonAdditiveRules(sql)).toEqual([]);
  });
});
