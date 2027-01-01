import { defineExtensionPoint } from "../../packs/contract";
import { activePackSet } from "../../packs/scope";
import { firstPartyStoredOwner, isFirstPartyPackId } from "../../packs/first-party/manifests";
import { packNotLoadedMessage } from "../../packs/set";
import { unitSystemOf } from "../../display-units";
import type { ModelState } from "../../types";
import { completeModel, empty, INCOMPLETE_SCOPE, type EvaluatedForm } from "./support";
import type { FormScheduleDefinition, FormTemplate } from "./types";
import type { ScheduleSource } from "../definition";
import type { FormRoute } from "./route";
import type { FormCellSource } from "./source";

export type { EvaluatedForm, FormAlign, FormGrid } from "./support";

/**
 * A form schedule as it prints at one model state, from the pack that owns
 * its kind (`FORM_SCHEDULE_POINT`): the shared shape is in `./support.ts`, the
 * kinds themselves in their packs.
 */


/**
 * One form schedule kind (v1), from the pack that owns it: how it evaluates
 * and (round 15, additive) what a person calls it, the template a new one
 * starts from, whether it is the schedule of one element, and what it lists.
 * The kernel names no kind: New schedule, the agent tools and the firm
 * template library list the rows in force.
 */
export interface FormScheduleDef {
  /** The stored form kind (`FormScheduleDefinition.kind`). */
  readonly kind: string;
  /** A connection-aware form must receive an entire snapshot. Never reuse an elements-only result. */
  readonly requiresWholeModel?: true;
  evaluate(model: Pick<ModelState, "elements"> & Partial<ModelState>, def: FormScheduleDefinition): EvaluatedForm;
  /** Where the cell in the row of `ids` and the column of `field` comes from (`traceFormCell` checks the answer). Null: it can't say. */
  sourceOf?(model: ModelState, def: FormScheduleDefinition, ids: readonly string[], field: string): FormCellSource | null;
  /** The run it solved, piece by piece, for a plan and profile (`formRoute` checks it). Throws, in words, when there is none. */
  routeOf?(model: ModelState, def: FormScheduleDefinition): FormRoute;
  /** What a person calls it (the menus' words). Absent: the kind. */
  readonly label?: string;
  /** The built-in template a new one starts from (before a firm saves its own). Absent: the kind can't be made new. */
  readonly template?: FormTemplate;
  /** Set when it is the schedule of one element: what that element is, in words (the refusal names it). */
  readonly boundTo?: string;
  /** Eligible subjects for bound schedules whose pack owns equipment selection. */
  readonly subjects?: (model: Pick<ModelState, "elements">) => readonly { id: string; name: string }[];
  /** When populated, the grid shows where its pack edits the underlying records. */
  readonly readOnlyHint?: string;
  /** What it lists, for the grid and agents. Absent: nothing listed outside the form. */
  readonly source?: ScheduleSource;
  /** Where it sorts among the kinds in force, lowest first. Absent: after the ordered ones, in contribution order. */
  readonly order?: number;
  /**
   * How a view of this kind is named from the subject it is bound to, and how
   * that name is read back. The pack owns the words. Absent: the view's stored
   * name is left as it was written.
   */
  readonly viewName?: FormScheduleViewName;
}

/** The name a new bound schedule view gets, and the subject token inside a name that still follows it. */
export interface FormScheduleViewName {
  generated(equipmentName: string): string | null;
  equipmentIn(viewName: string): string | null;
}

/** Form schedule evaluators, by stored form kind (bare: kinds are stored). */
export const FORM_SCHEDULE_POINT = defineExtensionPoint<FormScheduleDef>({ id: "kernel.form_schedule", version: 1, label: "Form schedules", idOf: (f) => f.kind, namespaced: false });

/** The form kind row in force for `kind`, or null (its add-on is off or not installed). */
export function formScheduleRow(kind: string): FormScheduleDef | null {
  return formDef(kind);
}

function formDef(kind: string): FormScheduleDef | null {
  const set = activePackSet();
  return set.memo("kernel.form_schedule#table", () => new Map(set.items(FORM_SCHEDULE_POINT).map((f) => [f.kind, f] as const))).get(kind) ?? null;
}

/** Older bare kinds need the stored owner table. New forms can name their
 * pack in the kind. A missing row in a loaded pack is not a missing pack. */
function missingFormPack(kind: string): string | null {
  const dot = kind.indexOf(".");
  const prefix = dot > 0 && dot < kind.length - 1 ? kind.slice(0, dot) : "";
  const owner = firstPartyStoredOwner("form", kind) ?? (isFirstPartyPackId(prefix) ? prefix : null);
  return owner && !activePackSet().has(owner) ? packNotLoadedMessage(owner) : null;
}

/** The form schedule as it prints at this model state (cached per pack set, model state and definition). */
export function evaluateFormSchedule(model: Pick<ModelState, "elements"> & Partial<ModelState>, def: FormScheduleDefinition): EvaluatedForm {
  const set = activePackSet();
  const row = formDef(def.kind);
  if (row?.requiresWholeModel) {
    if (!completeModel(model)) return empty(def, def.template.title, INCOMPLETE_SCOPE);
  }
  const evaluated = set.memo("kernel.form_schedule#evaluated:"+unitSystemOf(model), () => new WeakMap<object, WeakMap<FormScheduleDefinition, EvaluatedForm>>());
  // Whole-model studies also depend on connections, settings and revision.
  // A new immutable snapshot can still share the same elements.
  const snapshot = row?.requiresWholeModel ? model : model.elements;
  let byDef = evaluated.get(snapshot);
  if (!byDef) {
    byDef = new WeakMap();
    evaluated.set(snapshot, byDef);
  }
  const known = byDef.get(def);
  if (known) return known;
  if (!row) console.error("[bim-kernel/schedules] no pack in this model's set evaluates this form kind; it prints empty", { kind: def.kind });
  const out = row ? row.evaluate(model, def) : empty(def, def.kind.replace(/_/g, " ").toUpperCase(), missingFormPack(def.kind) ?? `No add-on in this model evaluates ${def.kind} schedules`);
  byDef.set(def, out);
  return out;
}

/** The form kinds in force that a person can make new (their rows carry a template), in their order. */
export function formScheduleKinds(): readonly string[] {
  const set = activePackSet();
  return set.memo("kernel.form_schedule#kinds", (s) => {
    const rows = s.items(FORM_SCHEDULE_POINT).filter((f) => f.template !== undefined);
    return rows.map((f, i) => ({ f, i })).sort((a, b) => (a.f.order ?? Number.MAX_SAFE_INTEGER) - (b.f.order ?? Number.MAX_SAFE_INTEGER) || a.i - b.i).map(({ f }) => f.kind);
  });
}

/** What a person calls a form kind; for a kind no add-on in force names, the kind in words. */
export function formScheduleKindLabel(kind: string): string {
  return formDef(kind)?.label ?? kind.replace(/_/g, " ");
}

/** Whether a form kind is the schedule of one element, as its row says. */
export function isBoundFormKind(kind: string): boolean {
  return formDef(kind)?.boundTo !== undefined;
}

/** The built-in template a new schedule of this kind starts from, from the add-on that owns it. Throws, in words, when none in force has it. */
export function builtinFormTemplate(kind: string): FormTemplate {
  const template = formDef(kind)?.template;
  if (template) return template;
  throw new Error(missingFormPack(kind) ?? `No add-on loaded here makes ${kind.replace(/_/g, " ")} schedules`);
}
