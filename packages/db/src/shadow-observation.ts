import type { Pool } from "pg";
import { interactivePoolOptions } from "./interactive-pool.js";
import { createPool } from "./pool.js";
import {
  createShadowObservationCipher,
  type ShadowObservationCipher,
} from "./shadow-observation-crypto.js";
import { createShadowObservationSearchIndex } from "./shadow-observation-search.js";

export type ShadowObservationOperation =
  | "name.validate"
  | "email.validate"
  | "phone.validate"
  | "address.validate"
  | "company_id.validate";
export type ShadowObservationFilter = "all" | "changed" | "review";
export type ShadowObservationStatus = "valid" | "correctable" | "risky" | "invalid" | "unknown";
export type ShadowObservationAssistFilter = "shown_only" | "applied" | "kept" | "undone" | "none";
export type ShadowObservationAction =
  | "accept"
  | "normalize"
  | "suggest"
  | "warn"
  | "block"
  | "defer"
  | "fail_open";
export type AssistInteractionEvent = "shown" | "applied" | "kept" | "undone";
export type AssistOutcome = Exclude<AssistInteractionEvent, "shown">;

export interface RecordAssistInteractionInput {
  readonly projectRef: string;
  readonly apiKeyId: string;
  readonly requestId: string;
  readonly event: AssistInteractionEvent;
  readonly proposedValue?: string;
  readonly proposedPreview?: string;
  readonly changedFields?: readonly string[];
  readonly occurredAt: Date;
}

export interface SaveShadowObservationInput {
  readonly id: string;
  readonly requestId: string;
  readonly projectRef: string;
  readonly apiKeyId: string;
  readonly operation: ShadowObservationOperation;
  readonly idempotencyKeyHash: string;
  readonly clientName: string;
  readonly formId: string | null;
  readonly checkoutSessionRef: string | null;
  readonly inputValue: string;
  readonly proposedValue: string | null;
  readonly inputPreview: string;
  readonly proposedPreview: string | null;
  readonly changed: boolean;
  readonly resultClass: ShadowObservationStatus;
  readonly action: ShadowObservationAction;
  readonly issueCodes: readonly string[];
  readonly evidenceSources: readonly string[];
  readonly durationMs: number;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface StoredShadowObservation {
  readonly id: string;
  readonly requestId: string;
  readonly operation: ShadowObservationOperation;
  readonly clientName: string;
  readonly formId: string | null;
  readonly formName: string | null;
  readonly checkoutSessionRef: string | null;
  readonly inputValue: string | null;
  readonly proposedValue: string | null;
  readonly inputPreview: string;
  readonly proposedPreview: string | null;
  readonly changed: boolean;
  readonly resultClass: ShadowObservationStatus;
  readonly action: ShadowObservationAction;
  readonly issueCodes: readonly string[];
  readonly evidenceSources: readonly string[];
  readonly durationMs: number;
  readonly assistShownAt: Date | null;
  readonly assistOutcome: AssistOutcome | null;
  readonly assistOutcomeAt: Date | null;
  readonly assistChangedFields?: readonly string[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface ShadowObservationSummary {
  readonly total: number;
  readonly proposedChanges: number;
  readonly reviewRequired: number;
  readonly averageDurationMs: number;
  readonly p95DurationMs: number;
  readonly assistShown: number;
  readonly assistApplied: number;
  readonly assistKept: number;
  readonly assistUndone: number;
}

export interface ShadowObservationListPage {
  readonly observations: readonly StoredShadowObservation[];
  /** Number of customer cases selected by the active filters. */
  readonly total: number;
  readonly summary: ShadowObservationSummary;
}

/** At most this many newest observations are returned per case; the count stays exact. */
export const MAX_SHADOW_CASE_OBSERVATIONS = 200;

/** One customer case: every observation of one checkout session, or a single ungrouped one. */
export interface ShadowObservationCase {
  /** `session:<checkout_session_ref>` or `observation:<id>`; stable across pages and refreshes. */
  readonly key: string;
  readonly checkoutSessionRef: string | null;
  /** Newest observation of the case within the site, form and time scope. */
  readonly latestCreatedAt: Date;
  /** All observations of the case within that scope, even beyond the returned ones. */
  readonly observationCount: number;
  /** Newest first, at most MAX_SHADOW_CASE_OBSERVATIONS. */
  readonly observations: readonly StoredShadowObservation[];
}

export interface ShadowObservationCasePage {
  readonly cases: readonly ShadowObservationCase[];
  /** Number of customer cases selected by the active filters. */
  readonly total: number;
  readonly summary: ShadowObservationSummary;
}

export interface ShadowObservationListOptions {
  readonly offset: number;
  readonly limit: number;
  readonly filter: ShadowObservationFilter;
  readonly operation?: ShadowObservationOperation;
  readonly resultClass?: ShadowObservationStatus;
  readonly assistOutcome?: ShadowObservationAssistFilter;
  /** Integration client identifier; limits the page to one connected website. */
  readonly clientName?: string;
  readonly formId?: string;
  readonly checkoutSessionRef?: string;
  readonly checkoutOutcome?: "completed" | "active" | "abandoned" | "unmeasured";
  readonly search?: string;
  readonly from?: Date;
  readonly to?: Date;
}

export interface ShadowObservationStore {
  readonly fullValuesEnabled: boolean;
  readonly searchEnabled?: boolean;
  save(input: SaveShadowObservationInput): Promise<boolean>;
  recordAssistInteraction(input: RecordAssistInteractionInput): Promise<boolean>;
  list(
    projectRef: string,
    now: Date,
    options: ShadowObservationListOptions,
  ): Promise<ShadowObservationListPage>;
  /**
   * Pages whole customer cases, newest case activity first. A case is selected when any of its
   * observations matches the filters; it is returned with all its observations in the site, form
   * and time scope, so a case never spans two pages.
   */
  listCases?(
    projectRef: string,
    now: Date,
    options: ShadowObservationListOptions,
  ): Promise<ShadowObservationCasePage>;
  deleteExpired(now: Date): Promise<number>;
  close(): Promise<void>;
}

interface ShadowObservationRow {
  id: string;
  request_id: string;
  operation: ShadowObservationOperation;
  client_name: string;
  form_id: string | null;
  form_name: string | null;
  checkout_session_ref: string | null;
  input_value_ciphertext: string | null;
  proposed_value_ciphertext: string | null;
  input_preview: string;
  proposed_preview: string | null;
  changed: boolean;
  result_class: ShadowObservationStatus;
  action: ShadowObservationAction;
  issue_codes: string[];
  evidence_sources: string[];
  duration_ms: number;
  assist_shown_at: Date | null;
  assist_outcome: AssistOutcome | null;
  assist_outcome_at: Date | null;
  assist_changed_fields: string[];
  created_at: Date;
  expires_at: Date;
}

interface ShadowSummaryRow {
  total: string;
  proposed_changes: string;
  review_required: string;
  average_duration_ms: string | null;
  p95_duration_ms: string | null;
  assist_shown: string;
  assist_applied: string;
  assist_kept: string;
  assist_undone: string;
}

interface ShadowCaseRow {
  case_key: string;
  latest_created_at: Date;
}

interface ShadowCaseCountRow {
  total: string;
}

interface ShadowCasePageRow {
  case_key: string;
  latest_created_at: Date;
  observation_count: string;
  total_cases: string;
}

interface ShadowCaseObservationRow extends ShadowObservationRow {
  case_key: string;
}

const observationColumns = `observation.id, observation.request_id, observation.operation,
  observation.client_name, observation.form_id, form.name AS form_name,
  observation.checkout_session_ref,
  observation.input_value_ciphertext, observation.proposed_value_ciphertext,
  observation.input_preview, observation.proposed_preview, observation.changed,
  observation.result_class, observation.action, observation.issue_codes,
  observation.evidence_sources, observation.duration_ms, observation.created_at,
  observation.expires_at, observation.assist_shown_at, observation.assist_outcome,
  observation.assist_outcome_at, observation.assist_changed_fields`;

export function createPostgresShadowObservationStore(
  connectionString: string,
  encryptionKey?: string | null,
): ShadowObservationStore {
  const pool = createPool({ ...interactivePoolOptions, connectionString, max: 6 });
  const cipher = createShadowObservationCipher(encryptionKey);
  const searchIndex = createShadowObservationSearchIndex(encryptionKey);

  return {
    fullValuesEnabled: cipher !== null,
    searchEnabled: searchIndex !== null,

    async save(input) {
      // A single INSERT is atomic on its own; an explicit transaction only added round trips.
      const searchTokens = searchIndex?.valueTokens(input.inputValue) ?? [];
      const result = await pool.query<{ id: string }>(
        `INSERT INTO app.shadow_observations (
             id, request_id, project_ref, api_key_id, operation, idempotency_key_hash,
             client_name, form_id, checkout_session_ref, input_value_ciphertext, proposed_value_ciphertext,
             input_preview, proposed_preview, changed, result_class, action, issue_codes,
             evidence_sources, duration_ms, created_at, expires_at, search_tokens,
             search_index_version, assist_changed_fields
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
             $17, $18, $19, $20, $21, $22, $23, $24
           )
           ON CONFLICT (api_key_id, operation, idempotency_key_hash) DO NOTHING
           RETURNING id`,
        [
          input.id,
          input.requestId,
          input.projectRef,
          input.apiKeyId,
          input.operation,
          input.idempotencyKeyHash,
          input.clientName,
          input.formId,
          input.checkoutSessionRef,
          encryptValue(cipher, input.inputValue, input.id, "input"),
          input.proposedValue !== null
            ? encryptValue(cipher, input.proposedValue, input.id, "proposed")
            : null,
          input.inputPreview,
          input.proposedPreview,
          input.changed,
          input.resultClass,
          input.action,
          [...input.issueCodes],
          [...input.evidenceSources],
          input.durationMs,
          input.createdAt,
          input.expiresAt,
          searchTokens,
          searchIndex?.version ?? 0,
          [],
        ],
      );
      return result.rows.length === 1;
    },

    async recordAssistInteraction(input) {
      const isShown = input.event === "shown";
      const selectedAddress =
        input.event === "applied" && input.proposedValue ? input.proposedValue : null;
      if (!selectedAddress) {
        const result = await pool.query<{ id: string }>(
          `UPDATE app.shadow_observations
           SET assist_shown_at = COALESCE(assist_shown_at, $4),
               assist_outcome = CASE WHEN $5::boolean THEN assist_outcome ELSE $6::text END,
               assist_outcome_at = CASE WHEN $5::boolean THEN assist_outcome_at ELSE $4 END,
               assist_changed_fields = CASE WHEN $5::boolean THEN assist_changed_fields ELSE $7::text[] END
           WHERE project_ref = $1
             AND api_key_id = $2
             AND request_id = $3
             AND operation IN ('name.validate', 'email.validate', 'phone.validate', 'address.validate', 'company_id.validate')
             AND expires_at > $4
           RETURNING id`,
          [
            input.projectRef,
            input.apiKeyId,
            input.requestId,
            input.occurredAt,
            isShown,
            isShown ? null : input.event,
            [...(input.changedFields ?? [])],
          ],
        );
        return result.rows.length === 1;
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query<{ id: string }>(
          `SELECT id
           FROM app.shadow_observations
           WHERE project_ref = $1
             AND api_key_id = $2
             AND request_id = $3
             AND operation IN ('address.validate', 'company_id.validate')
             AND expires_at > $4
           FOR UPDATE`,
          [input.projectRef, input.apiKeyId, input.requestId, input.occurredAt],
        );
        const observation = selected.rows[0];
        if (!observation) {
          await client.query("COMMIT");
          return false;
        }
        const result = await client.query<{ id: string }>(
          `UPDATE app.shadow_observations
           SET assist_shown_at = COALESCE(assist_shown_at, $2),
               assist_outcome = $3::text,
               assist_outcome_at = $2,
               proposed_value_ciphertext = $4,
               proposed_preview = $5,
               changed = TRUE,
               assist_changed_fields = $6::text[],
               search_tokens = ARRAY(
                 SELECT DISTINCT token FROM unnest(search_tokens || $7::text[]) AS token
               ),
               search_index_version = CASE
                 WHEN cardinality($7::text[]) > 0 THEN 1
                 ELSE search_index_version
               END
           WHERE id = $1
           RETURNING id`,
          [
            observation.id,
            input.occurredAt,
            input.event,
            encryptValue(cipher, selectedAddress, observation.id, "proposed"),
            input.proposedPreview ?? null,
            [...(input.changedFields ?? [])],
            searchIndex?.valueTokens(selectedAddress) ?? [],
          ],
        );
        await client.query("COMMIT");
        return result.rows.length === 1;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async listCases(projectRef, now, options) {
      const filter = buildShadowFilter(projectRef, now, options, "observation", searchIndex, {
        caseLevelSearch: true,
      });
      const caseKey = shadowCaseKey("observation");
      const offsetIndex = filter.values.length + 1;
      const limitIndex = filter.values.length + 2;
      // One pass over the scope: a case qualifies when any of its observations matches; its
      // activity and count include all its observations, so the order matches what is shown.
      const cases = `WITH scoped AS (
           SELECT ${caseKey} AS case_key, observation.created_at, (${filter.matchSql}) AS matches
           FROM app.shadow_observations AS observation
           WHERE ${filter.scopeSql}
         ), cases AS (
           SELECT case_key, max(created_at) AS latest_created_at, count(*) AS observation_count
           FROM scoped
           GROUP BY case_key
           HAVING bool_or(matches)
         )`;
      const [casePage, summary] = await Promise.all([
        pool.query<ShadowCasePageRow>(
          `${cases}
           SELECT case_key, latest_created_at, observation_count::text,
                  count(*) OVER ()::text AS total_cases
           FROM cases
           ORDER BY latest_created_at DESC, case_key DESC
           OFFSET $${offsetIndex} LIMIT $${limitIndex}`,
          [...filter.values, options.offset, options.limit],
        ),
        loadSummary(pool, projectRef, now, options, searchIndex),
      ]);
      let total = Number(casePage.rows[0]?.total_cases ?? 0);
      if (casePage.rows.length === 0 && options.offset > 0) {
        // Past the last page the window count has no row to ride on.
        const count = await pool.query<ShadowCaseCountRow>(
          `${cases} SELECT count(*)::text AS total FROM cases`,
          filter.values,
        );
        total = Number(count.rows[0]?.total ?? 0);
      }
      const sessionRefs: string[] = [];
      const observationIds: string[] = [];
      for (const row of casePage.rows) {
        if (row.case_key.startsWith("observation:")) {
          observationIds.push(row.case_key.slice("observation:".length));
        } else sessionRefs.push(row.case_key);
      }
      const byCase = new Map<string, StoredShadowObservation[]>();
      if (casePage.rows.length > 0) {
        // Only the scope applies here, so every selected case comes back complete. Session and
        // single-observation keys are matched separately so both can use an index.
        const sessionIndex = filter.scopeValueCount + 1;
        const idIndex = filter.scopeValueCount + 2;
        const limitPerCase = filter.scopeValueCount + 3;
        const details = await pool.query<ShadowCaseObservationRow>(
          `SELECT ranked.* FROM (
             SELECT ${observationColumns}, ${caseKey} AS case_key,
                    row_number() OVER (
                      PARTITION BY ${caseKey}
                      ORDER BY observation.created_at DESC, observation.id DESC
                    ) AS case_position
             FROM app.shadow_observations AS observation
             LEFT JOIN app.integration_forms AS form ON form.id = observation.form_id
             WHERE ${filter.scopeSql}
               AND (observation.checkout_session_ref = ANY($${sessionIndex}::text[])
                    OR (observation.checkout_session_ref IS NULL
                        AND observation.id = ANY($${idIndex}::text[])))
           ) AS ranked
           WHERE ranked.case_position <= $${limitPerCase}
           ORDER BY ranked.created_at DESC, ranked.id DESC`,
          [
            ...filter.values.slice(0, filter.scopeValueCount),
            sessionRefs,
            observationIds,
            MAX_SHADOW_CASE_OBSERVATIONS,
          ],
        );
        for (const row of details.rows) {
          const current = byCase.get(row.case_key) ?? [];
          current.push(mapObservation(row, cipher));
          byCase.set(row.case_key, current);
        }
      }
      return {
        cases: casePage.rows.map((row) => {
          const ungrouped = row.case_key.startsWith("observation:");
          return {
            key: ungrouped ? row.case_key : `session:${row.case_key}`,
            checkoutSessionRef: ungrouped ? null : row.case_key,
            latestCreatedAt: row.latest_created_at,
            observationCount: Number(row.observation_count),
            observations: byCase.get(row.case_key) ?? [],
          };
        }),
        total,
        summary,
      };
    },

    async list(projectRef, now, options) {
      const caseFilter = buildShadowFilter(projectRef, now, options, "observation", searchIndex);
      const offsetIndex = caseFilter.values.length + 1;
      const limitIndex = caseFilter.values.length + 2;
      const caseKey = shadowCaseKey("observation");
      const [casePage, caseCount, summary] = await Promise.all([
        pool.query<ShadowCaseRow>(
          `SELECT ${caseKey} AS case_key,
                  max(observation.created_at) AS latest_created_at
           FROM app.shadow_observations AS observation
           WHERE ${caseFilter.sql}
           GROUP BY ${caseKey}
           ORDER BY latest_created_at DESC, case_key DESC
           OFFSET $${offsetIndex} LIMIT $${limitIndex}`,
          [...caseFilter.values, options.offset, options.limit],
        ),
        pool.query<ShadowCaseCountRow>(
          `SELECT count(DISTINCT ${caseKey})::text AS total
           FROM app.shadow_observations AS observation
           WHERE ${caseFilter.sql}`,
          caseFilter.values,
        ),
        loadSummary(pool, projectRef, now, options, searchIndex),
      ]);
      const selectedCaseKeys = casePage.rows.map((row) => row.case_key);
      const detailOptions: ShadowObservationListOptions = {
        offset: 0,
        limit: options.limit,
        filter: "all",
        ...(options.clientName ? { clientName: options.clientName } : {}),
        ...(options.formId ? { formId: options.formId } : {}),
        ...(options.from ? { from: options.from } : {}),
        ...(options.to ? { to: options.to } : {}),
      };
      const detailScope = buildShadowFilter(
        projectRef,
        now,
        detailOptions,
        "observation",
        searchIndex,
      );
      const caseKeysIndex = detailScope.values.length + 1;
      const observations =
        selectedCaseKeys.length === 0
          ? { rows: [] as ShadowObservationRow[] }
          : await pool.query<ShadowObservationRow>(
              `SELECT ${observationColumns}
               FROM app.shadow_observations AS observation
               LEFT JOIN app.integration_forms AS form ON form.id = observation.form_id
               WHERE ${detailScope.sql}
                 AND ${caseKey} = ANY($${caseKeysIndex}::text[])
               ORDER BY array_position($${caseKeysIndex}::text[], ${caseKey}),
                        observation.created_at DESC,
                        observation.id DESC`,
              [...detailScope.values, selectedCaseKeys],
            );
      return {
        observations: observations.rows.map((row) => mapObservation(row, cipher)),
        total: Number(caseCount.rows[0]?.total ?? 0),
        summary,
      };
    },

    async deleteExpired(now) {
      let total = 0;
      // Bound lock duration and transaction size, including after a missed cleanup run.
      for (;;) {
        const result = await pool.query(
          `WITH expired AS (
             SELECT id FROM app.shadow_observations WHERE expires_at <= $1
             ORDER BY expires_at, id LIMIT 1000 FOR UPDATE SKIP LOCKED
           ) DELETE FROM app.shadow_observations AS observation
             USING expired WHERE observation.id = expired.id`,
          [now],
        );
        const deleted = result.rowCount ?? 0;
        total += deleted;
        if (deleted < 1000) return total;
      }
    },

    async close() {
      await pool.end();
    },
  };
}

function shadowCaseKey(alias: string): string {
  return `COALESCE(${alias}.checkout_session_ref, 'observation:' || ${alias}.id)`;
}

interface ShadowFilter {
  /** Scope and match conditions together: the observations that match the filters. */
  readonly sql: string;
  /** Project, expiry, site, form, case and time; uses only the first scopeValueCount values. */
  readonly scopeSql: string;
  /** Row conditions of the filters (result, field, response, checkout state), or TRUE. */
  readonly matchSql: string;
  readonly values: unknown[];
  readonly scopeValueCount: number;
}

function buildShadowFilter(
  projectRef: string,
  now: Date,
  options: ShadowObservationListOptions,
  alias: string,
  searchIndex: ReturnType<typeof createShadowObservationSearchIndex>,
  { caseLevelSearch = false }: { readonly caseLevelSearch?: boolean } = {},
): ShadowFilter {
  const column = (name: string) => `${alias}.${name}`;
  const values: unknown[] = [projectRef, now];
  const parameter = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };

  // Scope first, so its parameters are a prefix that a scope-only query can reuse.
  const scope = [`${column("project_ref")} = $1`, `${column("expires_at")} > $2`];
  if (options.clientName) {
    scope.push(`${column("client_name")} = ${parameter(options.clientName)}`);
  }
  if (options.formId) scope.push(`${column("form_id")} = ${parameter(options.formId)}`);
  if (options.checkoutSessionRef) {
    scope.push(`${column("checkout_session_ref")} = ${parameter(options.checkoutSessionRef)}`);
  }
  if (options.search) {
    const normalizedSearch = options.search.trim().toLocaleLowerCase("cs-CZ");
    const queryTokens = searchIndex?.queryTokens(normalizedSearch) ?? [];
    const searchConditions: string[] = [];
    if (queryTokens.length > 0) {
      searchConditions.push(
        `search_observation.search_index_version = 1 AND search_observation.search_tokens @> ${parameter(queryTokens)}::text[]`,
      );
    }
    if (/^[a-f0-9]{2,64}$/.test(normalizedSearch)) {
      searchConditions.push(
        `search_observation.checkout_session_ref LIKE ${parameter(`${normalizedSearch}%`)}`,
      );
    }
    const matched = searchConditions.map((condition) => `(${condition})`).join(" OR ");
    scope.push(
      searchConditions.length === 0
        ? "FALSE"
        : caseLevelSearch
          ? // Finds the matching cases once through the blind index instead of once per row.
            `${shadowCaseKey(alias)} IN (
             SELECT ${shadowCaseKey("search_observation")}
             FROM app.shadow_observations AS search_observation
             WHERE search_observation.project_ref = $1
               AND search_observation.expires_at > $2
               AND (${matched})
           )`
          : `EXISTS (
             SELECT 1
             FROM app.shadow_observations AS search_observation
             WHERE search_observation.project_ref = ${column("project_ref")}
               AND search_observation.expires_at > $2
               AND ${shadowCaseKey("search_observation")} = ${shadowCaseKey(alias)}
               AND (${matched})
           )`,
    );
  }
  if (options.from) scope.push(`${column("created_at")} >= ${parameter(options.from)}`);
  if (options.to) scope.push(`${column("created_at")} <= ${parameter(options.to)}`);
  const scopeValueCount = values.length;

  const clauses: string[] = [];
  if (options.filter === "changed") clauses.push(column("changed"));
  if (options.checkoutOutcome) {
    clauses.push(`COALESCE((SELECT CASE
      WHEN bool_or(ce.event='purchase_reported') THEN 'completed'
      WHEN max(ce.created_at) <= $2::timestamptz - interval '30 minutes' THEN 'abandoned'
      ELSE 'active' END FROM app.checkout_events ce
      WHERE ce.project_ref=$1 AND ce.session_ref=${column("checkout_session_ref")}
      AND ce.created_at >= $2::timestamptz - interval '90 days'
      GROUP BY ce.session_ref), 'unmeasured') = ${parameter(options.checkoutOutcome)}`);
  }
  if (options.filter === "review") {
    clauses.push(`${column("result_class")} IN ('risky', 'invalid', 'unknown')`);
  }
  if (options.operation) {
    clauses.push(`${column("operation")} = ${parameter(options.operation)}`);
  }
  if (options.resultClass) {
    clauses.push(`${column("result_class")} = ${parameter(options.resultClass)}`);
  }
  if (options.assistOutcome === "shown_only") {
    clauses.push(`${column("assist_shown_at")} IS NOT NULL`);
    clauses.push(`${column("assist_outcome")} IS NULL`);
  } else if (options.assistOutcome === "none") {
    clauses.push(`${column("assist_shown_at")} IS NULL`);
  } else if (options.assistOutcome) {
    clauses.push(`${column("assist_outcome")} = ${parameter(options.assistOutcome)}`);
  }

  return {
    sql: [...scope, ...clauses].join(" AND "),
    scopeSql: scope.join(" AND "),
    matchSql: clauses.length > 0 ? clauses.join(" AND ") : "TRUE",
    values,
    scopeValueCount,
  };
}

async function loadSummary(
  pool: Pool,
  projectRef: string,
  now: Date,
  options: ShadowObservationListOptions,
  searchIndex: ReturnType<typeof createShadowObservationSearchIndex>,
): Promise<ShadowObservationSummary> {
  // Detailed filters scope the metrics; the changed/review tab does not.
  const scope = buildShadowFilter(
    projectRef,
    now,
    { ...options, filter: "all" },
    "observation",
    searchIndex,
    { caseLevelSearch: true },
  );
  const result = await pool.query<ShadowSummaryRow>(
    `SELECT
       count(*)::text AS total,
       count(*) FILTER (WHERE changed)::text AS proposed_changes,
       count(*) FILTER (WHERE result_class IN ('risky', 'invalid', 'unknown'))::text AS review_required,
       avg(duration_ms)::text AS average_duration_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::text AS p95_duration_ms,
       count(*) FILTER (WHERE assist_shown_at IS NOT NULL)::text AS assist_shown,
       count(*) FILTER (WHERE assist_outcome = 'applied')::text AS assist_applied,
       count(*) FILTER (WHERE assist_outcome = 'kept')::text AS assist_kept,
       count(*) FILTER (WHERE assist_outcome = 'undone')::text AS assist_undone
     FROM app.shadow_observations AS observation
     WHERE ${scope.sql}`,
    scope.values,
  );
  const aggregate = result.rows[0];
  return {
    total: Number(aggregate?.total ?? 0),
    proposedChanges: Number(aggregate?.proposed_changes ?? 0),
    reviewRequired: Number(aggregate?.review_required ?? 0),
    averageDurationMs: roundedMetric(aggregate?.average_duration_ms),
    p95DurationMs: roundedMetric(aggregate?.p95_duration_ms),
    assistShown: Number(aggregate?.assist_shown ?? 0),
    assistApplied: Number(aggregate?.assist_applied ?? 0),
    assistKept: Number(aggregate?.assist_kept ?? 0),
    assistUndone: Number(aggregate?.assist_undone ?? 0),
  };
}

function mapObservation(
  row: ShadowObservationRow,
  cipher: ShadowObservationCipher | null,
): StoredShadowObservation {
  return {
    id: row.id,
    requestId: row.request_id,
    operation: row.operation,
    clientName: row.client_name,
    formId: row.form_id,
    formName: row.form_name,
    checkoutSessionRef: row.checkout_session_ref,
    inputValue: decryptValue(cipher, row.input_value_ciphertext, row.id, "input"),
    proposedValue: decryptValue(cipher, row.proposed_value_ciphertext, row.id, "proposed"),
    inputPreview: row.input_preview,
    proposedPreview: row.proposed_preview,
    changed: row.changed,
    resultClass: row.result_class,
    action: row.action,
    issueCodes: row.issue_codes,
    evidenceSources: row.evidence_sources,
    durationMs: row.duration_ms,
    assistShownAt: row.assist_shown_at,
    assistOutcome: row.assist_outcome,
    assistOutcomeAt: row.assist_outcome_at,
    assistChangedFields: row.assist_changed_fields ?? [],
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

function encryptValue(
  cipher: ShadowObservationCipher | null,
  value: string,
  observationId: string,
  field: "input" | "proposed",
): string | null {
  return cipher?.encrypt(value, `${observationId}:${field}`) ?? null;
}

function decryptValue(
  cipher: ShadowObservationCipher | null,
  envelope: string | null,
  observationId: string,
  field: "input" | "proposed",
): string | null {
  if (!cipher || !envelope) return null;
  try {
    return cipher.decrypt(envelope, `${observationId}:${field}`);
  } catch {
    return null;
  }
}

function roundedMetric(value: string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.round(parsed * 10) / 10 : 0;
}
