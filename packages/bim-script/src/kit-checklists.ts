// SPDX-License-Identifier: Apache-2.0
import {
  checklist,
  checklistKeysProblem,
  checklistRollup,
  checklistRollupOptionsProblem,
  checklistScheduleDefinition,
  checklistTemplateProblem,
  type Checklist,
  type ChecklistRollup,
  type ChecklistRollupOptions,
  type ChecklistTemplate,
} from "@permitzip/bim-kernel";
import {
  CHECKLIST_ROLLUP_SHEET_ID,
  checklistRollupInputFromOptions,
  checklistRollupSheetOptions,
} from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onCompleteWorking, onWorking, sliceOf } from "./working";

/**
 * Inspection and quality checklists read from the model (#2286), as a read,
 * as a live schedule, and as a per-level and per-stage rollup (feeding #2291).
 * A template names what to look at (element classes, optionally families,
 * levels, construction stages and grid locations) and the checks in plain
 * words. The read gives one row per matching element per check, with the
 * element's tag, level, room, stage, grid location, installed status and the
 * sheet that locates it; the schedule prints the same elements with a box per
 * check to tick on paper or a tablet; the rollup summarizes elements, checks,
 * and installed/inspected counts overall, by level, by stage, and by level ×
 * stage. Nothing is stored but the schedule's or block's definition, so all
 * follow every edit.
 */

/** `documents.checklistSchedule` input: the template, plus an optional view id. */
export type ChecklistScheduleInput = ChecklistTemplate & { readonly id?: string };

/** `documents.checklistRollupBlock` input: the template and an optional status cutoff day (YYYY-MM-DD). */
export interface ChecklistRollupBlockSpec {
  readonly template: ChecklistTemplate;
  /** Optional day (YYYY-MM-DD) to read installed/inspected status as of. Omitted counts every recorded step. */
  readonly on?: string;
}

/** A live rollup block for `documents.placeCalcBlock`. */
export interface ChecklistRollupBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

const ROLLUP_OPTIONS = knownOptionKeys<ChecklistRollupOptions>({ on: true });
const ROLLUP_BLOCK_OPTIONS = knownOptionKeys<ChecklistRollupBlockSpec>({ template: true, on: true });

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
  const helper = "documents.checklist";
  if (template === null || typeof template !== "object" || Array.isArray(template)) {
    throw new ScriptRunError(`${helper}: give the checklist as { name, filter, items }.`);
  }
  const keysProblem = checklistKeysProblem(template);
  if (keysProblem) throw new ScriptRunError(`${helper}: ${keysProblem}.`);
  return onCompleteWorking(ctx, helper, (model) => checklist(model.elements, checked(helper, template, model.elements)),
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

/**
 * `documents.checklistRollup`: summarize a checklist template's elements,
 * checks, and recorded installed/inspected counts overall, by level, by
 * construction stage, and by level × stage (optionally as of `options.on`,
 * YYYY-MM-DD). Needs `reads: { all: true }`.
 */
export function checklistRollupRead(ctx: ScriptContext, template: ChecklistTemplate, options: ChecklistRollupOptions = {}): ChecklistRollup {
  const helper = "documents.checklistRollup";
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new ScriptRunError(`${helper}: give options as { on? }.`);
  }
  assertKnownOptions(options, ROLLUP_OPTIONS, helper);
  const optProblem = checklistRollupOptionsProblem(options);
  if (optProblem) throw new ScriptRunError(`${helper}: ${optProblem}.`);
  if (template === null || typeof template !== "object" || Array.isArray(template)) {
    throw new ScriptRunError(`${helper}: give the checklist as { name, filter, items }.`);
  }
  const keysProblem = checklistKeysProblem(template);
  if (keysProblem) throw new ScriptRunError(`${helper}: ${keysProblem}.`);
  return onCompleteWorking(
    ctx,
    helper,
    (model) => checklistRollup(model.elements, checked(helper, template, model.elements), options),
    "documents.checklistRollup reads every element the template could take, their levels, stages and installed status: set reads: { all: true } and run the script again.",
  );
}

/**
 * `documents.checklistRollupBlock`: a live per-level and per-stage rollup
 * block for `documents.placeCalcBlock`, storing only the template (and
 * optional `on` day) and reading the model each time the sheet draws.
 */
export function checklistRollupBlock(spec: ChecklistRollupBlockSpec): ChecklistRollupBlock {
  const helper = "documents.checklistRollupBlock";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}({ template, on? }) takes a checklist template and an optional YYYY-MM-DD day.`);
  }
  assertKnownOptions(spec, ROLLUP_BLOCK_OPTIONS, helper);
  let options: Readonly<Record<string, string>>;
  try {
    options = checklistRollupSheetOptions({ template: spec.template, ...(spec.on !== undefined ? { on: spec.on } : {}) });
  } catch (e) {
    throw new ScriptRunError(`${helper}: ${e instanceof Error ? e.message : String(e)}.`);
  }
  const back = checklistRollupInputFromOptions(options);
  if ("refused" in back) throw new ScriptRunError(`${helper}: ${back.refused}`);
  return { template: CHECKLIST_ROLLUP_SHEET_ID, options };
}

export type {
  Checklist,
  ChecklistElement,
  ChecklistFilter,
  ChecklistLevelRollup,
  ChecklistLevelStageRollup,
  ChecklistProblem,
  ChecklistRollup,
  ChecklistRollupCounts,
  ChecklistRollupOptions,
  ChecklistRow,
  ChecklistStageRollup,
  ChecklistTemplate,
  ShownOnSheet,
} from "@permitzip/bim-kernel";
