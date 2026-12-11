export type ProviderHealth = "available" | "degraded" | "unavailable" | "not_checked";

export type ProviderLookupState =
  | "confirmed"
  | "not_found"
  | "invalid_input"
  | "unavailable"
  | "invalid_response";

/**
 * Stable, redacted evidence about one external-source lookup.
 * `detail` is an application-owned code, never a raw provider response or exception message.
 */
export interface ProviderEvidence {
  readonly source: string;
  readonly checked_at: string;
  readonly state: ProviderLookupState;
  readonly health: ProviderHealth;
  readonly http_status?: number;
  readonly detail?: string;
}
