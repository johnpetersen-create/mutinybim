// SPDX-License-Identifier: Apache-2.0
import {
  commissioningChecklist,
  commissioningChecklistOptionsProblem,
  type CommissioningChecklist,
  type CommissioningTemplate,
} from "@permitzip/bim-kernel";
import {
  COMMISSIONING_CHECKLIST_SHEET_ID,
  commissioningChecklistInputFromOptions,
  commissioningChecklistSheetOptions,
} from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * Commissioning checklists for any equipment (#2287), as a read and as a live
 * block on a sheet. A supplied template names the equipment it is for and its
 * steps; a step drops out by what the part has and can name the design value
 * it checks against, read from the model. Read only: results are recorded
 * later.
 */

/** What `documents.commissioningChecklist` takes: one template or several, and optionally the parts. */
export interface CommissioningChecklistReadOptions {
  /** One template. Give this or `templates`. */
  readonly template?: CommissioningTemplate;
  /** Several templates (at most 10). A part two of them take is listed under each. */
  readonly templates?: readonly CommissioningTemplate[];
  /** Only these parts, by id. Omitted: every placed part a template takes. Empty: none. */
  readonly elements?: readonly string[];
}

/** What `documents.commissioningChecklistBlock` takes: one template, optionally the parts. */
export interface CommissioningChecklistBlockSpec {
  readonly template: CommissioningTemplate;
  /** Only these parts, by id. Omitted: every placed part the template takes. Empty: none. */
  readonly elements?: readonly string[];
}

/** A block for `documents.placeCalcBlock`. */
export interface CommissioningChecklistBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

/** The kinds the checklist reads in full: without one, a part would be left out or read as having nothing. */
const KINDS = ["part", "part_type"] as const;

function templatesOf(helper: string, options: CommissioningChecklistReadOptions): readonly CommissioningTemplate[] {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new ScriptRunError(`${helper}(ctx, { template, elements? }) takes a template (or templates) and optionally the parts.`);
  const unknown = Object.keys(options).filter((k) => !["template", "templates", "elements"].includes(k));
  if (unknown.length) throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use template, templates or elements.`);
  if ((options.template === undefined) === (options.templates === undefined)) throw new ScriptRunError(`${helper}: give template or templates, not both and not neither.`);
  return options.template !== undefined ? [options.template] : (options.templates as readonly CommissioningTemplate[]);
}

/** `documents.commissioningChecklist`: one row per placed part and step that applies, each design target with its source, the steps that dropped out and why. */
export function commissioningChecklistRead(ctx: ScriptContext, options: CommissioningChecklistReadOptions): CommissioningChecklist {
  const helper = "documents.commissioningChecklist";
  const templates = templatesOf(helper, options);
  const opts = { templates, ...(options.elements !== undefined ? { elements: options.elements } : {}) };
  const problem = commissioningChecklistOptionsProblem(opts);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  const slice = sliceOf(ctx);
  const missing = slice ? KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    const why = slice?.areaOnly ? "this script read one area only, so equipment elsewhere would be left out; run it without a level or zone" : `add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true })`;
    throw new ScriptReadError(`${helper} reads every part and its type: ${why}.`);
  }
  return onWorking(ctx, helper, (model) => commissioningChecklist(model.elements, opts));
}

/** `documents.commissioningChecklistBlock`: a live checklist block for `documents.placeCalcBlock`, storing the template (and parts) and reading the model each time the sheet draws. */
export function commissioningChecklistBlock(spec: CommissioningChecklistBlockSpec): CommissioningChecklistBlock {
  const helper = "documents.commissioningChecklistBlock";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${helper}({ template, elements? }) takes one template and optionally the parts.`);
  const unknown = Object.keys(spec).filter((k) => !["template", "elements"].includes(k));
  if (unknown.length) throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use template or elements (one template per block).`);
  let options: Readonly<Record<string, string>>;
  try {
    options = commissioningChecklistSheetOptions({ template: spec.template, ...(spec.elements !== undefined ? { elements: spec.elements } : {}) });
  } catch (e) {
    throw new ScriptRunError(`${helper}: ${e instanceof Error ? e.message : String(e)}.`);
  }
  const back = commissioningChecklistInputFromOptions(options);
  if ("refused" in back) throw new ScriptRunError(`${helper}: ${back.refused}`);
  return { template: COMMISSIONING_CHECKLIST_SHEET_ID, options };
}

export type {
  CommissioningApplies, CommissioningChecklist, CommissioningChecklistProblem, CommissioningChecklistRow, CommissioningCondition,
  CommissioningSkippedStep, CommissioningStep, CommissioningTarget, CommissioningTargetStatus, CommissioningTargetValue, CommissioningTemplate,
} from "@permitzip/bim-kernel";
