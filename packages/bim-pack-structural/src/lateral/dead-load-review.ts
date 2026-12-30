/** Review a stabilizing vertical term without imposing a particular load combination. */
export function deadLoadCreditReview(
  gammaD: number,
  hasDeadLoad: boolean,
  basis?: "ASD" | "LRFD",
  justification?: string,
): string | null {
  // Flag a credit above the usual wind stability combination. Other load combinations
  // can have different vertical terms. Never apply or substitute a factor here.
  const stabilityScreen = basis === "LRFD" ? 0.9 : 0.6;
  return gammaD > stabilityScreen && hasDeadLoad
    ? `VERIFY DEAD LOAD. Factor ${gammaD} exceeds the ${basis ?? "unspecified basis (ASD screen)"} wind stability screen of ${stabilityScreen} (ASCE 7-22 ${basis === "LRFD" ? "2.3.1" : "2.4.1"}). Tension may be understated. ${justification ?? "Provisional tension. Give dead_load_justification for the stabilizing credit."}`
    : null;
}
