// SPDX-License-Identifier: Apache-2.0
import {
  commissioningChecklist,
  commissioningChecklistOptionsProblem,
  commissioningResultWriteProblem,
  commissioningSystemSummary,
  elementsOfKind,
  type CommissioningChecklist,
  type CommissioningResultStatus,
  type CommissioningSystemSummary,
  type CommissioningTemplate,
  type CommissioningTolerance,
} from "@permitzip/bim-kernel";
import {
  COMMISSIONING_CHECKLIST_SHEET_ID,
  COMMISSIONING_SUMMARY_SHEET_ID,
  commissioningChecklistInputFromOptions,
  commissioningChecklistSheetOptions,
  commissioningSummaryInputFromOptions,
  commissioningSummarySheetOptions,
} from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf, withWorkingEdits } from "./working";

/**
 * Commissioning checklists, field results and system summaries (#2287).
 * A supplied template names the equipment it is for and its steps; a step drops
 * out by what the part has and can name the design value it checks against,
 * read live from the model. Field test results (`documents.recordCommissioningResult`)
 * are stored on the placed part through the normal edit spine and evaluated
 * live against the current design target and tolerance, flagging any `"pass"`
 * that conflicts with an out-of-tolerance measurement.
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

/** What `documents.commissioningSummary` takes: one template or several, and optionally the parts. */
export type CommissioningSummaryReadOptions = CommissioningChecklistReadOptions;

/** What `documents.commissioningChecklistBlock` takes: one template, optionally the parts. */
export interface CommissioningChecklistBlockSpec {
  readonly template: CommissioningTemplate;
  /** Only these parts, by id. Omitted: every placed part the template takes. Empty: none. */
  readonly elements?: readonly string[];
}

/** What `documents.commissioningSummaryBlock` takes: one or several templates, optionally the parts. */
export interface CommissioningSummaryBlockSpec {
  readonly template?: CommissioningTemplate;
  readonly templates?: readonly CommissioningTemplate[];
  /** Only these parts, by id. Omitted: every placed part a template takes. Empty: none. */
  readonly elements?: readonly string[];
}

/** A block for `documents.placeCalcBlock`. */
export interface CommissioningChecklistBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

/** A summary block for `documents.placeCalcBlock`. */
export type CommissioningSummaryBlock = CommissioningChecklistBlock;

/** Input for `documents.recordCommissioningResult`. */
export interface CommissioningResultInput {
  /** Placed part id or unique mark (for example `"ef-1"` or `"EF-1"`). */
  readonly element: string;
  /** Commissioning template id (matches `template.id`). */
  readonly templateId: string;
  /** Step key within the template (matches `step.key`). */
  readonly stepKey: string;
  /** Observed test outcome: `"pass"`, `"fail"`, or `"not_tested"`. */
  readonly status: CommissioningResultStatus;
  /** Optional numeric field measurement. */
  readonly measured?: number;
  /** Unit code for `measured` (for example `"cfm"`, `"gpm"`, `"V"`). */
  readonly unit?: string;
  /** Optional tolerance (`{ percent }` or `{ absolute, unit? }`). Overrides any default tolerance on the template step. */
  readonly tolerance?: CommissioningTolerance;
  /** Person, role or crew who recorded the test. */
  readonly recordedBy?: string;
  /** Calendar day the test was recorded (`YYYY-MM-DD`). */
  readonly recordedOn?: string;
  /** Optional field note. */
  readonly note?: string;
}

/** The kinds the checklist reads in full: without one, a part would be left out or read as having nothing. */
const CHECKLIST_KINDS = ["part", "part_type"] as const;

/** The kinds the system summary reads in full so system membership never reads Unassigned when the model holds a system. */
const SUMMARY_KINDS = ["part", "part_type", "run_segment", "run_fitting", "mep_system", "service_link"] as const;

const RESULT_KEYS = knownOptionKeys<CommissioningResultInput>({
  element: true, templateId: true, stepKey: true, status: true,
  measured: true, unit: true, tolerance: true, recordedBy: true, recordedOn: true, note: true,
});

function templatesOf(helper: string, options: CommissioningChecklistReadOptions): readonly CommissioningTemplate[] {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new ScriptRunError(`${helper}(ctx, { template, elements? }) takes a template (or templates) and optionally the parts.`);
  const unknown = Object.keys(options).filter((k) => !["template", "templates", "elements"].includes(k));
  if (unknown.length) throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use template, templates or elements.`);
  if ((options.template === undefined) === (options.templates === undefined)) throw new ScriptRunError(`${helper}: give template or templates, not both and not neither.`);
  return options.template !== undefined ? [options.template] : (options.templates as readonly CommissioningTemplate[]);
}

/** Resolve a part id or unique mark on the working model. */
function resolvePartId(ctx: ScriptContext, helper: string, ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed) throw new ScriptRunError(`${helper}: element must be a placed part id or unique mark.`);
  return onWorking(ctx, helper, (model) => {
    const direct = model.elements[ref] ?? model.elements[trimmed];
    if (direct?.kind === "part") {
      if (direct.planned !== undefined) throw new ScriptRunError(`${helper}: ${direct.mark.trim() || direct.id} is not placed yet, so commissioning results can't be recorded on it.`);
      return direct.id;
    }
    if (direct) throw new ScriptRunError(`${helper}: ${ref} is a ${direct.kind.replace(/_/g, " ")}, not a part.`);
    const matches = elementsOfKind(model.elements, "part").filter((p) => p.planned === undefined && p.mark.trim().toLowerCase() === trimmed.toLowerCase());
    if (matches.length === 1) return (matches[0] as { readonly id: string }).id;
    if (matches.length > 1) {
      throw new ScriptRunError(`${helper}: more than one placed part has mark "${trimmed}" (${matches.map((p) => p.id).sort().join(", ")}); pass its element id instead.`);
    }
    throw new ScriptRunError(`${helper}: no placed part matches "${ref}". Add "part" to reads.kinds or pass a valid placed part id.`);
  });
}

/** `documents.recordCommissioningResult`: store or update a field test result on a placed part's commissioning step. Returns `{ elementId }`. */
export function recordCommissioningResult(ctx: ScriptContext, input: CommissioningResultInput): { readonly elementId: string } {
  const helper = "documents.recordCommissioningResult";
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ScriptRunError(`${helper}(ctx, { element, templateId, stepKey, status, ... }) takes a result object.`);
  }
  assertKnownOptions(input, RESULT_KEYS, helper);
  if (typeof input.element !== "string" || input.element.trim() === "") {
    throw new ScriptRunError(`${helper}: element must be a placed part id or unique mark.`);
  }
  const write = {
    templateId: input.templateId,
    stepKey: input.stepKey,
    status: input.status,
    ...(input.measured !== undefined ? { measured: input.measured } : {}),
    ...(input.unit !== undefined ? { unit: input.unit } : {}),
    ...(input.tolerance !== undefined ? { tolerance: input.tolerance } : {}),
    ...(input.recordedBy !== undefined ? { recordedBy: input.recordedBy } : {}),
    ...(input.recordedOn !== undefined ? { recordedOn: input.recordedOn } : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
  };
  const problem = commissioningResultWriteProblem(write);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  const elementId = resolvePartId(ctx, helper, input.element);
  withWorkingEdits(ctx, helper, () => {
    ctx.edit({ type: "record_commissioning_result", elementId, ...write });
  });
  return { elementId };
}

/** `documents.commissioningChecklist`: one row per placed part and step that applies, each design target with its source, any recorded field result with deviation & tolerance check, and the steps that dropped out. */
export function commissioningChecklistRead(ctx: ScriptContext, options: CommissioningChecklistReadOptions): CommissioningChecklist {
  const helper = "documents.commissioningChecklist";
  const templates = templatesOf(helper, options);
  const opts = { templates, ...(options.elements !== undefined ? { elements: options.elements } : {}) };
  const problem = commissioningChecklistOptionsProblem(opts);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  const slice = sliceOf(ctx);
  const missing = slice ? CHECKLIST_KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    const why = slice?.areaOnly ? "this script read one area only, so equipment elsewhere would be left out; run it without a level or zone" : `add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true })`;
    throw new ScriptReadError(`${helper} reads every part and its type: ${why}.`);
  }
  return onWorking(ctx, helper, (model) => commissioningChecklist(model.elements, opts));
}

/** `documents.commissioningSummary`: commissioning step counts grouped by system (`mep_system` and served-from links, plus `"Unassigned"` for unlinked units). Pure counts, no pass grade. */
export function commissioningSummaryRead(ctx: ScriptContext, options: CommissioningSummaryReadOptions): CommissioningSystemSummary {
  const helper = "documents.commissioningSummary";
  const templates = templatesOf(helper, options);
  const opts = { templates, ...(options.elements !== undefined ? { elements: options.elements } : {}) };
  const problem = commissioningChecklistOptionsProblem(opts);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  const slice = sliceOf(ctx);
  if (slice?.areaOnly) {
    throw new ScriptReadError(`${helper} reads equipment and systems across the whole model, and this script read one area only: run it without a level or zone.`);
  }
  const missing = slice ? SUMMARY_KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    throw new ScriptReadError(`${helper} reads every part, its type and its systems: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
  return onWorking(ctx, helper, (model) => commissioningSystemSummary(model.elements, opts));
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

/** `documents.commissioningSummaryBlock`: a live commissioning summary block by system for `documents.placeCalcBlock`, storing the supplied templates (and optionally parts) and reading live results and systems each draw. */
export function commissioningSummaryBlock(spec: CommissioningSummaryBlockSpec): CommissioningSummaryBlock {
  const helper = "documents.commissioningSummaryBlock";
  const templates = templatesOf(helper, spec);
  let options: Readonly<Record<string, string>>;
  try {
    options = commissioningSummarySheetOptions({ templates, ...(spec.elements !== undefined ? { elements: spec.elements } : {}) });
  } catch (e) {
    throw new ScriptRunError(`${helper}: ${e instanceof Error ? e.message : String(e)}.`);
  }
  const back = commissioningSummaryInputFromOptions(options);
  if ("refused" in back) throw new ScriptRunError(`${helper}: ${back.refused}`);
  return { template: COMMISSIONING_SUMMARY_SHEET_ID, options };
}

export type {
  CommissioningApplies, CommissioningChecklist, CommissioningChecklistProblem, CommissioningChecklistRow, CommissioningCondition,
  CommissioningResultStatus, CommissioningRowResult, CommissioningSkippedStep, CommissioningStep, CommissioningSystemGroup,
  CommissioningSystemSummary, CommissioningTarget, CommissioningTargetStatus, CommissioningTargetValue, CommissioningTemplate,
  CommissioningTolerance,
} from "@permitzip/bim-kernel";
