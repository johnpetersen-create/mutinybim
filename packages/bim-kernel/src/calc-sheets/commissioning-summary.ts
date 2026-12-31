// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces } from "../blocks/option-text";
import {
  commissioningChecklistOptionsProblem,
  commissioningProblem,
  commissioningTargetText,
  storedCommissioningChecklistSchema,
  type CommissioningTemplate,
} from "../commissioning/checklist";
import { commissioningMeasuredText } from "../commissioning/results";
import { summaryForValidatedOptions } from "../commissioning/summary";
import type { PackRefusal } from "../packs/points";
import type { ElementId, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * Commissioning summary by system as a live calculation block (#2287).
 * Stores only the supplied templates (and optional element list); each time
 * the sheet draws or prints, it reads covered parts, their systems (runs and
 * served-from supply links, plus an explicit "Unassigned" bucket), and their
 * recorded commissioning results live from the model. Pure step counts only:
 * never fabricates a pass grade.
 */

export const COMMISSIONING_SUMMARY_SHEET_ID = "kernel.commissioning_summary";

const PIECES_MAX = 80;

export interface CommissioningSummaryBlockInput {
  readonly templates: readonly CommissioningTemplate[];
  /** Only these parts, by id. Omitted: every placed part a template takes. Empty: none. */
  readonly elements?: readonly string[];
}

/** Flat block options for `input`. Throws when refused or too large for a block. */
export function commissioningSummarySheetOptions(input: CommissioningSummaryBlockInput): Readonly<Record<string, string>> {
  const problem = commissioningChecklistOptionsProblem({
    templates: input.templates,
    ...(input.elements !== undefined ? { elements: input.elements } : {}),
  });
  if (problem) throw new Error(problem);
  const t = optionPieces("t", JSON.stringify(input.templates));
  const e = input.elements !== undefined ? optionPieces("e", JSON.stringify(input.elements)) : {};
  if (Object.keys(t).length > PIECES_MAX || Object.keys(e).length > PIECES_MAX) {
    throw new Error(`a commissioning summary block holds at most ${PIECES_MAX * CALC_OPTION_LENGTH} characters of templates and of element ids; use fewer templates, steps or elements`);
  }
  return { ...t, ...e };
}

/** Recover the input from flat block options, or return a refusal in words. */
export function commissioningSummaryInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): CommissioningSummaryBlockInput | PackRefusal {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => !/^[te]\d+$/.test(k));
  if (unknown.length) return { refused: `A commissioning summary block takes only its templates and elements; ${unknown.join(", ")} is not one of them.` };
  const t = readOptionPieces(o, "t");
  if (t === null) return { refused: "A commissioning summary block needs the templates it summarises (documents.commissioningSummaryBlock)." };
  if (typeof t !== "string") return t;
  const e = readOptionPieces(o, "e");
  if (e !== null && typeof e !== "string") return e;
  let templates: unknown;
  let elements: unknown;
  try {
    templates = JSON.parse(t);
    elements = e === null ? undefined : JSON.parse(e);
  } catch {
    return { refused: "The commissioning summary block's stored templates or element list isn't readable." };
  }
  const parsed = storedCommissioningChecklistSchema.safeParse({ templates, elements });
  if (!parsed.success) return { refused: `The commissioning summary block's templates or elements are refused: ${commissioningProblem(parsed.error)}.` };
  return { templates: parsed.data.templates, ...(parsed.data.elements !== undefined ? { elements: parsed.data.elements } : {}) };
}

const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
const nameOf = (mark: string | null, id: string) => mark ?? id;

/** The live calculation spec drawn for `input` on `model`. */
export function commissioningSummarySheetSpec(model: Pick<ModelState, "elements">, input: CommissioningSummaryBlockInput): CalcSheetSpec {
  const extraReads = new Set<string>();
  const summary = summaryForValidatedOptions(model.elements, {
    templates: input.templates,
    ...(input.elements !== undefined ? { elements: input.elements } : {}),
  }, (id) => extraReads.add(id));
  const { totals, checklist: cx } = summary;

  for (const id of cx.equipment) {
    const el = model.elements[id];
    if (el?.kind !== "part") continue;
    extraReads.add(el.id);
    extraReads.add(el.typeId);
    for (const link of Object.values(el.links ?? {})) {
      extraReads.add(link.elementId);
      const run = model.elements[link.elementId];
      if (run && (run.kind === "run_segment" || run.kind === "run_fitting")) extraReads.add(run.systemId);
    }
  }
  for (const id of input.elements ?? []) extraReads.add(id);
  for (const p of cx.problems) extraReads.add(p.elementId);
  for (const id of cx.notPlaced) extraReads.add(id);

  const conflicts = cx.rows.filter((r) => r.result?.passConflictsWithTolerance);
  const notInSummary = [
    ...cx.problems.map((p) => [p.elementId, printable(p.message)]),
    ...summary.systemProblems.map((p) => [p.elementId, printable(p.message)]),
    ...cx.notPlaced.map((id) => [id, "not placed yet: not in the summary"]),
    ...cx.unknownElements.map((id) => [id, "named, but not in the model"]),
    ...cx.notCovered.map((id) => [id, "named, but no template takes it"]),
  ];
  const markOf = (id: string) => {
    const el = model.elements[id] as { readonly mark?: unknown } | undefined;
    return typeof el?.mark === "string" && el.mark.trim() !== "" ? el.mark.trim() : id;
  };
  const labelList = input.templates.map((t) => printable(t.label)).join(", ");

  return {
    template: COMMISSIONING_SUMMARY_SHEET_ID,
    title: printable(`Commissioning summary by system: ${totals.equipmentCount} unit${totals.equipmentCount === 1 ? "" : "s"}, ${totals.totalSteps} step${totals.totalSteps === 1 ? "" : "s"}`),
    inputs: [
      {
        key: "completion",
        label: "Tested steps",
        unit: "%",
        bind: { from: "typed", value: totals.completionPercent },
        maximumFractionDigits: 1,
        basis: `${totals.passed} pass, ${totals.failed} fail, ${totals.outOfTolerance} out of tolerance, ${totals.notTested} not tested across ${totals.totalSteps} step${totals.totalSteps === 1 ? "" : "s"} (${totals.systems} system${totals.systems === 1 ? "" : "s"}, ${totals.unassignedEquipmentCount} unassigned)`,
      },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Supplied templates", note: `${labelList}. Templates are supplied with the block, not bundled.` },
      { section: "Pure step counts, no pass grade", note: "Tested % counts (passed + failed) / total applicable steps. Failed and out-of-tolerance steps are reported separately. Equipment linked to no system appears in Unassigned." },
    ],
    sections: [
      {
        title: "Summary by system",
        headers: ["System", "Units", "Steps", "Pass", "Fail", "Out of tol.", "Not tested", "Tested %"],
        rows: summary.systems.length > 0
          ? summary.systems.map((g) => [
              printable(g.systemName),
              String(g.equipmentCount),
              String(g.totalSteps),
              String(g.passed),
              String(g.failed),
              String(g.outOfTolerance),
              String(g.notTested),
              `${g.completionPercent}%`,
            ])
          : [["(none)", "0", "0", "0", "0", "0", "0", "0%"]],
      },
      ...(conflicts.length > 0 ? [{
        title: "Tolerance conflicts",
        headers: ["Equipment", "Step", "Target", "Measured", "Note"],
        rows: conflicts.map((r) => [
          nameOf(r.mark, r.elementId),
          printable(r.step.text),
          commissioningTargetText(r),
          commissioningMeasuredText(r.result),
          printable(r.result?.comparisonNote ?? "recorded pass conflicts with out-of-tolerance measurement"),
        ]),
      }] : []),
      ...(notInSummary.length > 0 ? [{
        title: "Not in the summary",
        headers: ["Element", "Why"],
        rows: notInSummary.map(([id, why]) => [markOf(id ?? ""), why ?? ""]),
      }] : []),
    ],
    result: { key: "completion", label: "Tested steps (%)" },
    reads: [...extraReads] as ElementId[],
  };
}

export const COMMISSIONING_SUMMARY_SHEET: CalcSheetTemplateRow = {
  id: COMMISSIONING_SUMMARY_SHEET_ID,
  label: "Commissioning summary by system",
  discipline: "general",
  additionalReads: () => (el) =>
    el.kind === "part"
    || el.kind === "part_type"
    || el.kind === "run_segment"
    || el.kind === "run_fitting"
    || el.kind === "mep_system"
    || el.kind === "service_link",
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = commissioningSummaryInputFromOptions(request.options);
    if ("refused" in input) return input;
    return commissioningSummarySheetSpec(model, input);
  },
};
