// SPDX-License-Identifier: Apache-2.0
import {
  checklist,
  checklistScheduleDefinition,
  checklistTemplateProblem,
  checklistKeysProblem,
  type Checklist,
  type ChecklistTemplate,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onCompleteWorking, onWorking, sliceOf } from "./working";

/**
 * Inspection and quality checklists read from the model (#2286), as a read
 * and as a live schedule. A template names what to look at (element classes,
 * optionally families, levels, construction stages and grid locations) and
 * the checks in plain words. The read
 * gives one row per matching element per check, with the element's tag,
 * level, room and the sheet that locates it; the schedule prints the same
 * elements with a box per check to tick on paper or a tablet. Nothing is
 * stored but the schedule's definition, so both follow every edit.
 */

/** `documents.checklistSchedule` input: the template, plus an optional view id. */
export type ChecklistScheduleInput = ChecklistTemplate & { readonly id?: string };

function checked(helper: string, template: unknown, model: Parameters<typeof checklistTemplateProblem>[1]): ChecklistTemplate {
  const problem = checklistTemplateProblem(template, model);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return template as ChecklistTemplate;
}

/**
 * `documents.checklist`: one row per element the template takes per check.
 * Reads the whole model (every class it might name, the rooms and the sheets
 * that locate each element), so the script needs `reads: { all: true }` and
 * no level or zone filter.
 */
export function checklistRead(ctx: ScriptContext, template: ChecklistTemplate): Checklist {
  return onCompleteWorking(ctx, "documents.checklist", (model) => checklist(model.elements, checked("documents.checklist", template, model.elements)),
    "documents.checklist reads every element the template could take, the rooms and the sheets: set reads: { all: true } and run the script again.");
}

/** `documents.checklistSchedule`: a live schedule view of the checklist, a box per check. Returns its view id. */
export function checklistSchedule(ctx: ScriptContext, input: ChecklistScheduleInput): string {
  const helper = "documents.checklistSchedule";
  if (input === null || typeof input !== "object") throw new ScriptRunError(`${helper}: give the checklist as { name, filter, items }.`);
  const { id, ...template } = input;
  const problem = checklistKeysProblem(template);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  if (id !== undefined && (typeof id !== "string" || id.trim() === "")) throw new ScriptRunError(`${helper}: id must be words.`);
  const slice = sliceOf(ctx);
  const needs: readonly (readonly [unknown, string, string])[] = [
    [template.filter?.levels, "level", "levels"],
    [template.filter?.stages, "construction_stage", "construction stages"],
    [template.filter?.grids, "grid", "grid lines"],
  ];
  for (const [named, kind, what] of needs) {
    if (slice && named !== undefined && !sliceHoldsAll(slice, kind)) {
      throw new ScriptReadError(`${helper} finds the ${what} the template names: add "${kind}" to reads.kinds (or set reads: { all: true }).`);
    }
  }
  const definition = onWorking(ctx, helper, (model) => checklistScheduleDefinition(model.elements, checked(helper, template, model.elements)));
  const viewId = id ?? ctx.id("checklist");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
  return viewId;
}

export type { Checklist, ChecklistElement, ChecklistFilter, ChecklistProblem, ChecklistRow, ChecklistTemplate, ShownOnSheet } from "@permitzip/bim-kernel";
