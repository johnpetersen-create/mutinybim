import { canonicalJson } from "../canonical";
import type { BimElement } from "../types";
import { landingRecord } from "./extension-origins";
import { hasKeptSets, hostedCuts, keptSetsFingerprint, withoutGroupPhasesAndStage } from "./kept-sets";

/**
 * `next`, which is `planned` without what a refused record gave it: a joint, or its place along a run whose start came
 * back. The mark `planned` had is renewed, since nothing of its own shape changed and nobody edited it. A run whose end
 * moved, a mark that didn't fit and a host that lost an opening keep what they had.
 */
export function withMarkRenewed(planned: BimElement, next: BimElement, records: readonly BimElement[]): BimElement {
  if (next === planned || !hasKeptSets(planned) || !("provenance" in planned) || !("provenance" in next) || !next.provenance) return next;
  if (planned.kind === "run_segment" && next.kind === "run_segment" && canonicalJson([planned.start, planned.end]) !== canonicalJson([next.start, next.end])) return next;
  const cuts = hostedCuts(records, planned.id);
  const mark = (el: BimElement) => keptSetsFingerprint(withoutGroupPhasesAndStage(landingRecord(el)), cuts);
  if (planned.provenance?.ifcSetsOf !== mark(planned)) return next;
  return { ...next, provenance: { ...next.provenance, ifcSetsOf: mark(next) } } as BimElement;
}
