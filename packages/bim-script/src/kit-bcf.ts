// SPDX-License-Identifier: Apache-2.0
import { bcfTopicPlans, type BcfTopicPlan } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { checkBcfRead, checkBcfReferences } from "./bcf-reads";
import { onWorking, sliceOf } from "./working";

/**
 * The script side of BCF 3.0 export (`documents.bcfTopics`, `documents.exportModel`
 * format `"bcf"`). The topics are the kernel's (`bcfTopicPlans`); the file is
 * written by the host through the `bcf` export target.
 */

/**
 * The questions a `bcf` export request carries, checked against the working
 * model now so the preview refuses what the file would: undefined for every
 * question, else each named question's id (a number is resolved to its id, so
 * renumbering after approval can't change what is sent).
 */
export function bcfQuestionsForExport(ctx: ScriptContext, questions: readonly string[] | undefined): readonly string[] | undefined {
  if (questions !== undefined && !Array.isArray(questions)) throw new ScriptRunError("questions is a list of question ids or numbers.");
  const plans = readBcfTopics(ctx, questions, "documents.exportModel (bcf)");
  if (plans.length === 0) throw new ScriptRunError("This model has no questions, so there is no BCF topic to write. Ask one first (documents.addQuestion).");
  return questions === undefined ? undefined : plans.map((p) => p.questionId);
}

export function readBcfTopics(ctx: ScriptContext, questions: readonly string[] | undefined, helper: string): readonly BcfTopicPlan[] {
  const slice = sliceOf(ctx);
  if (slice) checkBcfRead(slice, helper);
  return onWorking(ctx, helper, (model) => {
    let plans;
    try {
      plans = bcfTopicPlans(model, questions === undefined ? {} : { questions });
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
    return checkBcfReferences(slice, model, plans, helper);
  });
}
