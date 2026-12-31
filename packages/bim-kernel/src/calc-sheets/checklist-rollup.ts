// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces } from "../blocks/option-text";
import { checklistTemplateProblem, checklistTemplateShapeProblem, type ChecklistTemplate } from "../checklists/match";
import { checklistRollup, checklistRollupOptionsProblem } from "../checklists/rollup";
import { isPlannedDate } from "../construction/stage-dates";
import type { PackRefusal } from "../packs/points";
import type { ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * Inspection checklist rollup per level and construction stage as a live
 * calculation block (#2286, feeding #2291). The block stores only the supplied
 * template (and optional `on` day); each time the sheet draws or prints, the
 * rollup reads the model again: covered elements, checks to inspect, and
 * installed/inspected counts per level, per construction stage, and per level
 * × stage. Record an element installed or inspected, move it, reassign its
 * stage, or undo that, and the printed table follows. Paper stays black on
 * white.
 *
 * The kernel's own template (every trade's). Placed by scripts with
 * `documents.checklistRollupBlock` and `documents.placeCalcBlock`.
 */

export const CHECKLIST_ROLLUP_SHEET_ID = "kernel.checklist_rollup";

/** Block options are flat words of at most 400 characters: the template is JSON cut into pieces. */
const PIECES_MAX = 40;

export interface ChecklistRollupBlockInput {
  readonly template: ChecklistTemplate;
  /** Optional day (YYYY-MM-DD) to read installed/inspected status as of. Omitted counts every recorded step. */
  readonly on?: string;
}

const storedFilterSchema = z.looseObject({
  classes: z.array(z.string()),
  families: z.array(z.string()).optional(),
  levels: z.array(z.string()).optional(),
  stages: z.array(z.string()).optional(),
  grids: z.array(z.string()).optional(),
});

const storedTemplateSchema: z.ZodType<ChecklistTemplate> = z.looseObject({
  name: z.string(),
  filter: storedFilterSchema,
  items: z.array(z.string()),
});

/** The block's flat options for `input`. Throws when the template or day is refused, or too long for a block. */
export function checklistRollupSheetOptions(input: ChecklistRollupBlockInput): Readonly<Record<string, string>> {
  const optProblem = checklistRollupOptionsProblem(input.on !== undefined ? { on: input.on } : undefined);
  if (optProblem) throw new Error(optProblem);
  const shapeProblem = checklistTemplateShapeProblem(input.template);
  if (shapeProblem) throw new Error(shapeProblem);
  const t = optionPieces("t", JSON.stringify(input.template));
  if (Object.keys(t).length > PIECES_MAX) {
    throw new Error(`a checklist rollup block holds at most ${PIECES_MAX * CALC_OPTION_LENGTH} characters of template; use a shorter template`);
  }
  return input.on !== undefined ? { ...t, on: input.on } : t;
}

/** The input back from a block's options, or the reason in words. */
export function checklistRollupInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): ChecklistRollupBlockInput | PackRefusal {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "on" && !/^t\d+$/.test(k));
  if (unknown.length) return { refused: `A checklist rollup block takes only its template and optional on day; ${unknown.join(", ")} is not one of them.` };
  if (o.on !== undefined && (typeof o.on !== "string" || !isPlannedDate(o.on.trim()))) {
    return { refused: `A checklist rollup block's on option must be a day written YYYY-MM-DD (got "${String(o.on)}").` };
  }
  const t = readOptionPieces(o, "t");
  if (t === null) return { refused: "A checklist rollup block needs the template it rolls up (documents.checklistRollupBlock)." };
  if (typeof t !== "string") return t;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(t);
  } catch {
    return { refused: "The checklist rollup block's stored template isn't readable." };
  }
  const parsed = storedTemplateSchema.safeParse(parsedJson);
  if (!parsed.success) return { refused: "The checklist rollup block's stored template isn't valid." };
  const shapeProblem = checklistTemplateShapeProblem(parsed.data);
  if (shapeProblem) return { refused: `The checklist rollup block's template is refused: ${shapeProblem}.` };
  const on = typeof o.on === "string" ? o.on.trim() : undefined;
  return { template: parsed.data, ...(on !== undefined ? { on } : {}) };
}

/** Plain characters a printed sheet's font has. */
const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
const percent = (p: number | null): string => (p === null ? "-" : `${p}%`);

export function checklistRollupSheetSpec(model: Pick<ModelState, "elements">, input: ChecklistRollupBlockInput): CalcSheetSpec | PackRefusal {
  const optProblem = checklistRollupOptionsProblem(input.on !== undefined ? { on: input.on } : undefined);
  if (optProblem) return { refused: `${optProblem}.` };
  const templateProblem = checklistTemplateProblem(input.template, model.elements);
  if (templateProblem) return { refused: `${templateProblem}.` };
  const r = checklistRollup(model.elements, input.template, input.on !== undefined ? { on: input.on } : {});
  const o = r.overall;
  const asOf = r.on ? ` as of ${r.on}` : "";
  const notes: string[][] = [
    ...r.recordedAfter.map((id) => [id, `status step dated after ${r.on}: not counted yet`]),
    ...r.problems.map((p) => [p.elementId, printable(p.message)]),
    ...r.notPlaced.map((id) => [id, "not placed yet: not counted"]),
  ];
  return {
    template: CHECKLIST_ROLLUP_SHEET_ID,
    title: printable(`${r.name}${asOf}: ${o.inspected} of ${o.elements} inspected (${o.checks} checks)`),
    inputs: [{
      key: "inspected",
      label: "Elements recorded inspected",
      unit: "1",
      bind: { from: "typed", value: o.inspected },
      basis: `${o.installed} of ${o.elements} installed (${percent(o.percentInstalled)}), ${o.inspected} inspected (${percent(o.percentInspected)}), ${o.notInspected} not yet inspected across ${o.checks} check${o.checks === 1 ? "" : "s"}${asOf}`,
    }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Supplied template", note: `${printable(r.name)} (${r.items.length} check${r.items.length === 1 ? "" : "s"} per element), supplied with the block. Not copied from any standard.` },
      { section: "Element status, not per-check fail records", note: "Counts come from each element's recorded installed/inspected status (schedule.setInstallStatus). Per-check pass/fail outcomes are not recorded in the model yet; elements without an inspection record count as not inspected." },
    ],
    sections: [
      {
        title: "By level",
        headers: ["Level", "Elements", "Checks", "Installed", "Inspected", "Not inspected", "% installed", "% inspected"],
        rows: r.byLevel.length > 0
          ? r.byLevel.map((row) => [
              printable(row.level ?? "No level"),
              String(row.elements),
              String(row.checks),
              String(row.installed),
              String(row.inspected),
              String(row.notInspected),
              percent(row.percentInstalled),
              percent(row.percentInspected),
            ])
          : [["(none)", "0", "0", "0", "0", "0", "-", "-"]],
      },
      {
        title: "By construction stage",
        headers: ["Stage", "Elements", "Checks", "Installed", "Inspected", "Not inspected", "% installed", "% inspected"],
        rows: r.byStage.length > 0
          ? r.byStage.map((row) => [
              printable(row.stage ?? "No stage"),
              String(row.elements),
              String(row.checks),
              String(row.installed),
              String(row.inspected),
              String(row.notInspected),
              percent(row.percentInstalled),
              percent(row.percentInspected),
            ])
          : [["(none)", "0", "0", "0", "0", "0", "-", "-"]],
      },
      {
        title: "By level and stage",
        headers: ["Level", "Stage", "Elements", "Checks", "Installed", "Inspected", "Not inspected", "% inspected"],
        rows: r.byLevelAndStage.length > 0
          ? r.byLevelAndStage.map((row) => [
              printable(row.level ?? "No level"),
              printable(row.stage ?? "No stage"),
              String(row.elements),
              String(row.checks),
              String(row.installed),
              String(row.inspected),
              String(row.notInspected),
              percent(row.percentInspected),
            ])
          : [["(none)", "-", "0", "0", "0", "0", "0", "-"]],
      },
      {
        title: "Not counted",
        headers: ["Element", "Why"],
        rows: notes.length > 0 ? notes : [["(none)", "every element matching the template was counted"]],
      },
    ],
    result: { key: "inspected", label: `Elements recorded inspected${asOf}` },
  };
}

export const CHECKLIST_ROLLUP_SHEET: CalcSheetTemplateRow = {
  id: CHECKLIST_ROLLUP_SHEET_ID,
  label: "Inspection checklist rollup by level and stage",
  discipline: "general",
  readsWholeModel: true,
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = checklistRollupInputFromOptions(request.options);
    if ("refused" in input) return input;
    return checklistRollupSheetSpec(model, input);
  },
};
