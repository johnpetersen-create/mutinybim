// SPDX-License-Identifier: Apache-2.0
import { questionAt, type ModelState, type BcfTopicPlan, QUESTION_ANSWER_KIND, QUESTION_KIND, QUESTION_REPLY_KIND } from "@permitzip/bim-kernel";
import { ScriptReadError, sliceHoldsAll, type ModelSlice } from "./slice";

/** Both the documents helper and the underlying export request need the
 * full discussion and its drawing references, even for one topic. */
const BCF_KINDS = [QUESTION_KIND, QUESTION_ANSWER_KIND, QUESTION_REPLY_KIND, "view", "sheet"] as const;

export function checkBcfRead(slice: ModelSlice, helper: string): void {
  if (slice.areaOnly) throw new ScriptReadError(`${helper} needs the entire model. Run it again without a level or zone.`);
  const missing = BCF_KINDS.filter((kind) => !sliceHoldsAll(slice, kind));
  if (missing.length > 0) {
    throw new ScriptReadError(`${helper} reads every question with its answers, replies, saved views and sheets. Add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or read all) and run the script again.`);
  }
}

/** Validate the references actually selected, on the working copy. A legacy
 * view with only a plan crop derives its depth from levels and model solids. */
export function checkBcfReferences(slice: ModelSlice | undefined, model: ModelState, plans: readonly BcfTopicPlan[], helper: string): readonly BcfTopicPlan[] {
  if (!slice || slice.complete || slice.reads.all) return plans;
  for (const plan of plans) {
    const anchor = questionAt(model.elements, plan.questionId)?.anchor;
    const pin = anchor?.point;
    if (pin && !model.elements[pin.levelId] && !sliceHoldsAll(slice, "level")) {
      throw new ScriptReadError(`${helper} needs the pin's level for ${plan.number}. Add "level" to reads.kinds or read its id and run the script again.`);
    }
    for (const ref of anchor?.documentRefs ?? []) {
      if (ref.kind !== "view") continue;
      const view = model.elements[ref.id];
      if (view?.kind !== "view" || view.viewType !== "three_d") continue;
      if (!view.props?.cropBox3d) {
        throw new ScriptReadError(`${helper} needs the full height of the model for 3D view "${view.name}" on ${plan.number}. Read all (reads: { all: true }) and run the script again.`);
      }
      if (ref.id === plan.viewpoint?.viewId) break;
    }
  }
  const unsure = [...new Set(plans.flatMap((p) => p.missingElementIds))];
  if (unsure.length === 0) return plans;
  const shown = unsure.slice(0, 12).join(", ") + (unsure.length > 12 ? ` and ${unsure.length - 12} more` : "");
  throw new ScriptReadError(`${helper} can't tell whether these subject elements were deleted or only not read: ${shown}. Read all (reads: { all: true }) or add their ids to reads.ids, and run the script again.`);
}
