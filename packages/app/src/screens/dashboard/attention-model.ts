/** What the Dashboard's one-line source summary says, from each environment's latest status. */
export type DashboardSourcesState =
  | { kind: "attention"; issues: number }
  | { kind: "reporting" }
  /** No environment's settings name an optional source; the owner can read what sources are. */
  | { kind: "none-set-up" };

export interface DashboardSourcesInput {
  /** Environment problems plus sources unavailable at its latest observation. */
  issues: number;
  /**
   * The optional sources its settings named at the latest observation. Undefined when the daemon
   * does not report them or the observation could not tell.
   */
  namedSources?: readonly string[];
}

export function dashboardSourcesState(
  environments: readonly DashboardSourcesInput[],
): DashboardSourcesState {
  const issues = environments.reduce((sum, environment) => sum + environment.issues, 0);
  if (issues > 0) return { kind: "attention", issues };
  // Say none are set up only when every environment says so; an unknown one may have some.
  const noneNamed =
    environments.length > 0 &&
    environments.every((environment) => environment.namedSources?.length === 0);
  return noneNamed ? { kind: "none-set-up" } : { kind: "reporting" };
}
