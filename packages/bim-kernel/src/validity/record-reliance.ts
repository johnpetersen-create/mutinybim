import type { ConstructionStageElement } from "../qto/types";
import { DIVERGENCE_KIND, SUBMITTAL_KIND } from "../submittals/types";
import { isIssuedArtifactRecord, ISSUED_ARTIFACT_KIND, relianceOfRecord } from "../graph/record-bedrock";
import { isDeterminationRecord } from "../graph/records";
import type { DeterminationElement } from "../graph/types";
import type { ModelState } from "../types";
import { registerRelianceSource, validityOf, type Validity } from "./index";

/**
 * Registers universal incremental `RelianceSource`s across every governed
 * record kind (`determination`, `submittal`, `divergence`, `construction_stage`,
 * and `issued_artifact`) so ONE incremental kernel validity engine
 * (`validityOf` / `recordValidityOf` / `changedSinceReliance`) tracks element
 * mutations AND Code-of-Record rule changes uniformly across the entire model.
 */
let registered = false;

export function registerBedrockRelianceSources(): void {
  if (registered) return;
  registered = true;

  registerRelianceSource({
    name: "bedrock:records",
    kinds: ["determination", SUBMITTAL_KIND, DIVERGENCE_KIND, "construction_stage", ISSUED_ARTIFACT_KIND],
    relianceOf: (el) => {
      if (isDeterminationRecord(el)) return (el as DeterminationElement).determination.reliance ?? null;
      if (el.kind === SUBMITTAL_KIND) return el.submittal?.reliance ?? null;
      if (el.kind === DIVERGENCE_KIND) return el.divergence?.reliance ?? null;
      if (el.kind === "construction_stage") return (el as ConstructionStageElement).stage?.reliance ?? null;
      if (isIssuedArtifactRecord(el)) return el.artifact.reliance ?? null;
      return null;
    },
  });
}

// Auto-register on module load alongside question_answer's reliance source.
registerBedrockRelianceSources();

/** Checks incremental temporal validity (`holds` vs `may_not_hold`) for any governed record by id. */
export function recordValidityOf(model: ModelState, recordId: string): Validity | null {
  const rel = relianceOfRecord(model.elements[recordId]);
  if (!rel) return null;
  return validityOf(model.elements, rel);
}
