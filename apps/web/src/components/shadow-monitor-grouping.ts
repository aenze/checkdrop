export interface GroupableShadowObservation {
  readonly id: string;
  readonly checkout_session_ref: string | null;
  readonly observed_at: string;
  readonly form_id: string | null;
  readonly form_name: string | null;
  readonly client_name: string;
}

/** One customer case as the server pages it (`/v1/operator/observation-cases`). */
export interface ServerObservationCase<T extends GroupableShadowObservation> {
  readonly key: string;
  readonly checkout_session_ref: string | null;
  readonly latest_observed_at: string;
  readonly observation_count: number;
  readonly observations: readonly T[];
}

export interface GroupedShadowObservationCase<T extends GroupableShadowObservation> {
  readonly key: string;
  readonly sessionRef: string | null;
  /** Newest first; the server returns at most 200 of a case. */
  readonly observations: readonly T[];
  /** All observations of the case, including any the server did not return. */
  readonly observationCount: number;
  readonly latestObservedAt: string;
  readonly formId: string | null;
  readonly formName: string | null;
  readonly clientName: string;
}

/** The server already groups and orders the cases; this only adapts names for the view. */
export function casesFromServer<T extends GroupableShadowObservation>(
  cases: readonly ServerObservationCase<T>[],
): readonly GroupedShadowObservationCase<T>[] {
  return cases.flatMap((customerCase) => {
    const latest = customerCase.observations[0];
    if (!latest) return [];
    return [
      {
        key: customerCase.key,
        sessionRef: customerCase.checkout_session_ref,
        observations: customerCase.observations,
        observationCount: Math.max(
          customerCase.observation_count,
          customerCase.observations.length,
        ),
        latestObservedAt: customerCase.latest_observed_at,
        formId: latest.form_id,
        formName: latest.form_name,
        clientName: latest.client_name,
      },
    ];
  });
}
