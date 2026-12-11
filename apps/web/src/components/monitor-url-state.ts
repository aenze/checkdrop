export type MonitorFilter = "all" | "changed" | "review";
export type ObservationStatus = "valid" | "correctable" | "risky" | "invalid" | "unknown";
export type ObservationOperation =
  | "name.validate"
  | "email.validate"
  | "phone.validate"
  | "address.validate"
  | "company_id.validate";
export type AssistOutcomeFilter = "shown_only" | "applied" | "kept" | "undone" | "none";
export type CheckoutOutcomeFilter = "completed" | "active" | "abandoned" | "unmeasured";
export type PeriodFilter = "24h" | "7d" | "30d" | "90d";

/**
 * What a shared monitor link carries. The search text is left out on purpose: it holds customer
 * names and e-mails, which must not end up in browser history or access logs.
 */
export interface MonitorUrlState {
  readonly page: number;
  readonly filter: MonitorFilter;
  readonly operation: ObservationOperation | "all";
  readonly resultClass: ObservationStatus | "all";
  readonly assistOutcome: AssistOutcomeFilter | "all";
  readonly checkoutOutcome: CheckoutOutcomeFilter | "all";
  readonly period: PeriodFilter;
  /** Integration client identifier of one connected website, or "all". */
  readonly clientName: string;
  readonly formId: string | null;
}

export const defaultMonitorUrlState: MonitorUrlState = {
  page: 1,
  filter: "all",
  operation: "all",
  resultClass: "all",
  assistOutcome: "all",
  checkoutOutcome: "all",
  period: "7d",
  clientName: "all",
  formId: null,
};

const filters = ["changed", "review"] as const;
const operations = [
  "name.validate",
  "email.validate",
  "phone.validate",
  "address.validate",
  "company_id.validate",
] as const;
const statuses = ["valid", "correctable", "risky", "invalid", "unknown"] as const;
const assistOutcomes = ["shown_only", "applied", "kept", "undone", "none"] as const;
const checkoutOutcomes = ["completed", "active", "abandoned", "unmeasured"] as const;
const periods = ["24h", "7d", "30d", "90d"] as const;

// Parameter names; `period`, `outcome` and `web` are older links from the dashboard.
const keys = {
  page: "page",
  filter: "view",
  operation: "field",
  resultClass: "result",
  assistOutcome: "outcome",
  checkoutOutcome: "checkout",
  period: "period",
  clientName: "web",
  formId: "form",
} as const;

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

export function isClientName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(value) && /[A-Za-z]/.test(value);
}

/** Unknown or malformed values fall back to the default, so an old or edited link still opens. */
export function readMonitorUrlState(search: string): MonitorUrlState {
  const params = new URLSearchParams(search);
  const page = Number(params.get(keys.page));
  const clientName = params.get(keys.clientName);
  const formId = params.get(keys.formId);
  return {
    page: Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : 1,
    filter: oneOf(params.get(keys.filter), filters) ?? "all",
    operation: oneOf(params.get(keys.operation), operations) ?? "all",
    resultClass: oneOf(params.get(keys.resultClass), statuses) ?? "all",
    assistOutcome: oneOf(params.get(keys.assistOutcome), assistOutcomes) ?? "all",
    checkoutOutcome: oneOf(params.get(keys.checkoutOutcome), checkoutOutcomes) ?? "all",
    period: oneOf(params.get(keys.period), periods) ?? "7d",
    clientName: clientName && isClientName(clientName) ? clientName : "all",
    formId: formId && /^[\x21-\x7e]{1,160}$/.test(formId) ? formId : null,
  };
}

/** The query string for a state, `""` for the defaults; only values that differ are written. */
export function monitorUrlSearch(state: MonitorUrlState): string {
  const params = new URLSearchParams();
  for (const name of Object.keys(keys) as (keyof MonitorUrlState)[]) {
    const value = state[name];
    if (value === null || value === defaultMonitorUrlState[name]) continue;
    params.set(keys[name], String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}
