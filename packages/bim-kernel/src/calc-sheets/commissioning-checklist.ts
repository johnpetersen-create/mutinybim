// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces } from "../blocks/option-text";
import {
  checklistForValidatedOptions, commissioningChecklistOptionsProblem, commissioningTargetText, commissioningProblem, storedCommissioningChecklistSchema,
  type CommissioningChecklist, type CommissioningTemplate,
} from "../commissioning/checklist";
import { commissioningMeasuredText, commissioningResultText } from "../commissioning/results";
import type { PackRefusal } from "../packs/points";
import type { ElementId, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * A commissioning checklist as a live calculation block (#2287). The block
 * stores the template it was given and, optionally, the parts it covers; each
 * time the sheet draws or prints, the checklist is read from the model again:
 * which parts the template takes, which steps drop out and each design
 * target. Change a part's value, retype it, delete it or undo that, and the
 * sheet follows. Nothing read is kept on the block.
 *
 * The kernel's own template (every trade's). Not in Insert › Calculation: a
 * script supplies the template (`documents.commissioningChecklistBlock` with
 * `documents.placeCalcBlock`).
 */

export const COMMISSIONING_CHECKLIST_SHEET_ID = "kernel.commissioning_checklist";

/** Block options are flat words of at most 400 characters: the template and the element list are JSON cut into pieces. */
const PIECES_MAX = 60;

export interface CommissioningChecklistBlockInput {
  readonly template: CommissioningTemplate;
  /** Only these parts, by id. Omitted: every part the template takes. Empty: none. */
  readonly elements?: readonly string[];
}

/** The block's flat options for `input`. Throws when the template or elements are refused, or too long for a block. */
export function commissioningChecklistSheetOptions(input: CommissioningChecklistBlockInput): Readonly<Record<string, string>> {
  const problem = commissioningChecklistOptionsProblem({ templates: [input.template], ...(input.elements !== undefined ? { elements: input.elements } : {}) });
  if (problem) throw new Error(problem);
  const t = optionPieces("t", JSON.stringify(input.template));
  const e = input.elements !== undefined ? optionPieces("e", JSON.stringify(input.elements)) : {};
  if (Object.keys(t).length > PIECES_MAX || Object.keys(e).length > PIECES_MAX) {
    throw new Error(`a checklist block holds at most ${PIECES_MAX * CALC_OPTION_LENGTH} characters of template and of element ids; use fewer steps or elements`);
  }
  return { ...t, ...e };
}

/** The input back from a block's options, or the reason in words. */
export function commissioningChecklistInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): CommissioningChecklistBlockInput | PackRefusal {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => !/^[te]\d+$/.test(k));
  if (unknown.length) return { refused: `A commissioning checklist block takes only its template and elements; ${unknown.join(", ")} is not one of them.` };
  const t = readOptionPieces(o, "t");
  if (t === null) return { refused: "A commissioning checklist block needs the template it prints (documents.commissioningChecklistBlock)." };
  if (typeof t !== "string") return t;
  const e = readOptionPieces(o, "e");
  if (e !== null && typeof e !== "string") return e;
  let template: unknown;
  let elements: unknown;
  try {
    template = JSON.parse(t);
    elements = e === null ? undefined : JSON.parse(e);
  } catch {
    return { refused: "The checklist block's stored template or element list isn't readable." };
  }
  const parsed = storedCommissioningChecklistSchema.safeParse({ templates: [template], elements });
  if (!parsed.success) return { refused: `The checklist block's template or elements are refused: ${commissioningProblem(parsed.error)}.` };
  const [saved] = parsed.data.templates;
  if (!saved) return { refused: "The checklist block's stored template is missing." };
  return { template: saved, ...(parsed.data.elements !== undefined ? { elements: parsed.data.elements } : {}) };
}

/** Plain characters a printed sheet's font has. */
const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
const name = (mark: string | null, id: string) => mark ?? id;

function fromWords(row: CommissioningChecklist["rows"][number]): string {
  if (!row.target) return row.reason ? printable(row.reason) : "-";
  const said = `${row.target.param} (${row.target.basis})`;
  // The reason starts with the parameter's name, already said.
  const why = row.reason?.startsWith(`${row.target.param} `) ? row.reason.slice(row.target.param.length + 1) : row.reason;
  return why ? `${said}: ${printable(why)}` : said;
}

/** The sheet the block draws for `input` on `model` (exported for tests and the Showcase). */
export function commissioningChecklistSheetSpec(model: Pick<ModelState, "elements">, input: CommissioningChecklistBlockInput): CalcSheetSpec {
  const cx = checklistForValidatedOptions(model.elements, { templates: [input.template], ...(input.elements !== undefined ? { elements: input.elements } : {}) });
  const t = input.template;
  const c = cx.counts;
  const rc = cx.resultCounts;
  const hasResults = cx.rows.some((r) => r.result !== null);
  const notRead = [
    ...cx.problems.map((p) => [p.elementId, printable(p.message)]),
    ...cx.notPlaced.map((id) => [id, "not placed yet: not in the checklist"]),
    ...cx.unknownElements.map((id) => [id, "named, but not in the model"]),
    ...cx.notCovered.map((id) => [id, "named, but the template isn't for it"]),
  ];
  const markOf = (id: string) => {
    const el = model.elements[id] as { readonly mark?: unknown } | undefined;
    return typeof el?.mark === "string" && el.mark.trim() !== "" ? el.mark.trim() : id;
  };
  const conflicts = cx.rows.filter((r) => r.result?.passConflictsWithTolerance);
  const resultSummary = hasResults
    ? `; recorded: ${rc.passed} pass, ${rc.failed} fail, ${rc.notTested} not tested${rc.outOfTolerance > 0 ? `, ${rc.outOfTolerance} out of tolerance` : ""}${rc.passToleranceConflicts > 0 ? `, ${rc.passToleranceConflicts} pass/tolerance conflict${rc.passToleranceConflicts === 1 ? "" : "s"}` : ""}`
    : "";
  const checklistHeaders = hasResults
    ? ["Equipment", "Step", "Design target", "Result / From"]
    : ["Equipment", "Step", "Design target", "From"];
  const checklistRows = cx.rows.length > 0
    ? cx.rows.map((r) => [
        name(r.mark, r.elementId),
        printable(r.step.text),
        commissioningTargetText(r),
        hasResults && r.result ? printable(commissioningResultText(r.result)) : fromWords(r),
      ])
    : [["(none)", "No placed part matches the template.", "-", "-"]];
  return {
    template: COMMISSIONING_CHECKLIST_SHEET_ID,
    title: printable(`${t.label}: ${c.equipment} unit${c.equipment === 1 ? "" : "s"}, ${c.steps} step${c.steps === 1 ? "" : "s"}`),
    inputs: [{ key: "steps", label: "Steps to check", unit: "1", bind: { from: "typed", value: c.steps }, basis: `${c.targetsRead} design targets read from the model, ${c.targetsMissing} missing, ${c.targetsUnconfirmed + c.targetsWithheld} not confirmed; ${c.skipped} step${c.skipped === 1 ? "" : "s"} dropped out${resultSummary}` }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Supplied template", note: `${printable(t.label)} (${t.id}), supplied with the block. Not any commissioning guideline's form.` },
      { section: "Design targets and recorded results", note: "Each target is a value read live from the model. Recorded field measurements are compared against the current target and tolerance; MISSING means the model holds no value to check against." },
    ],
    sections: [
      {
        title: "Checklist",
        headers: checklistHeaders,
        rows: checklistRows,
      },
      ...(conflicts.length > 0 ? [{
        title: "Tolerance conflicts",
        headers: ["Equipment", "Step", "Target", "Measured", "Note"],
        rows: conflicts.map((r) => [
          name(r.mark, r.elementId),
          printable(r.step.text),
          commissioningTargetText(r),
          commissioningMeasuredText(r.result),
          printable(r.result?.comparisonNote ?? "recorded pass conflicts with out-of-tolerance measurement"),
        ]),
      }] : []),
      {
        title: "Steps that drop out",
        headers: ["Equipment", "Step", "Why"],
        rows: cx.skipped.length > 0
          ? cx.skipped.map((s) => [name(s.mark, s.elementId), t.steps.find((x) => x.key === s.step)?.text ?? s.step, s.because].map(printable))
          : [["(none)", "Every step applies to every unit.", "-"]],
      },
      { title: "Not in the checklist", headers: ["Element", "Why"], rows: notRead.length > 0 ? notRead.map(([id, why]) => [markOf(id ?? ""), why ?? ""]) : [["(none)", "every part the template takes was read"]] },
    ],
    result: { key: "steps", label: "Steps to check" },
    // The parts read and their types, and any named id (here or not), so an edit, a delete or its undo redraws.
    reads: [...new Set([...cx.equipment, ...cx.equipment.map((id) => (model.elements[id] as { typeId?: string }).typeId ?? id), ...(input.elements ?? []), ...cx.problems.map((p) => p.elementId), ...cx.notPlaced])] as ElementId[],
  };
}

export const COMMISSIONING_CHECKLIST_SHEET: CalcSheetTemplateRow = {
  id: COMMISSIONING_CHECKLIST_SHEET_ID,
  label: "Commissioning checklist",
  discipline: "general",
  // A new part, a retype or a type edit can bring a part into the checklist or change a step: watch every part and type.
  additionalReads: () => (el) => el.kind === "part" || el.kind === "part_type",
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = commissioningChecklistInputFromOptions(request.options);
    if ("refused" in input) return input;
    return commissioningChecklistSheetSpec(model, input);
  },
};
