// SPDX-License-Identifier: Apache-2.0
import { convert, isUnitCode, UnitError } from "@permitzip/bim-units";
import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { PART_CATEGORIES, isKnownPartCategory, paramNamed, parameterOfParamDef, paramValue, type PartCategory, type PartTypeDefinition } from "../parts";
import { elementsOfKind } from "../store";
import type { BimElement, CommissioningTolerance, ParamValue, PartInstance } from "../types";
import {
  buildToleranceSchema,
  evaluateCommissioningResult,
  readCommissioningResults,
  type CommissioningRowResult,
} from "./results";

/**
 * Commissioning checklists for any equipment (#2287): a template names the
 * equipment it is for (part categories and family names) and its steps. Each
 * placed part a template takes gets one row per step that applies to it.
 * A step drops out by what the part has (a connector, a section, a stated
 * value), and the checklist lists each step that dropped out with the reason,
 * so a short list is never read as a complete one. A step can name the design
 * value it checks against: the row shows that target read from the model (the
 * part's own value, else its type's), or says it is missing.
 *
 * Templates are supplied by the caller, never bundled: nothing here is any
 * commissioning guideline's form. Read only; results are recorded later.
 */

/** A condition on what a part has. Give exactly one of connector, section or param. */
export interface CommissioningCondition {
  /** The part's type has a connector of this registered domain. */
  readonly connector?: string;
  /** With `connector`: only a connector matching this registered system kind. */
  readonly systemKind?: string;
  /** The part's type has a section with this role. */
  readonly section?: string;
  /** The part (or its type) has a value for this parameter (blank text and `false` count as none). With `equals`: that value (text case-insensitive). */
  readonly param?: string;
  readonly equals?: string | number | boolean;
}

/** The design value a step checks against: the first of `param` the part has a value for. */
export interface CommissioningTarget {
  /** One parameter name, or names to try in order (`["design_length", "length"]`). */
  readonly param: string | readonly string[];
  /** The unit to show it in (a unit code such as `mm` or `ft`). A value in another unit of the same quantity is converted; a different quantity is withheld. */
  readonly unit?: string;
}

export interface CommissioningStep {
  /** Stable within the template: lower case, digits and underscores. */
  readonly key: string;
  /** What to check, as the checklist prints it. */
  readonly text: string;
  /** Every condition must hold, or the step drops out. */
  readonly when?: readonly CommissioningCondition[];
  /** No condition may hold, or the step drops out. */
  readonly unless?: readonly CommissioningCondition[];
  readonly target?: CommissioningTarget;
  /** Optional default tolerance for comparing recorded measurements against `target`. */
  readonly tolerance?: CommissioningTolerance;
}

/** Which placed parts a template is for. Each list: omitted means no limit; an empty list takes nothing. Give at least one. */
export interface CommissioningApplies {
  readonly categories?: readonly PartCategory[];
  /** Family names, case-insensitive, whole names. */
  readonly families?: readonly string[];
}

export interface CommissioningTemplate {
  /** Stable id: letters, digits, `.`, `_`, `-`. */
  readonly id: string;
  /** What the checklist is called ("Equipment functional checklist"). */
  readonly label: string;
  readonly applies: CommissioningApplies;
  readonly steps: readonly CommissioningStep[];
}

export interface CommissioningChecklistOptions {
  readonly templates: readonly CommissioningTemplate[];
  /** Only these parts, by id. Omitted: every part a template takes. Empty: none. */
  readonly elements?: readonly string[];
}

export type CommissioningTargetStatus =
  /** The step names no target. */
  | "none"
  /** Read from the model, in the step's unit when it gives one. */
  | "read"
  /** Read, but the parameter states no unit, so the step's unit is not confirmed. */
  | "no-unit"
  /** None of the named parameters has a value on this part. */
  | "missing"
  /** A value was found but can't be compared with the step's unit (another quantity, or not a number). */
  | "withheld";

export interface CommissioningTargetValue {
  readonly value: string | number | boolean;
  /** Its unit code; null when the parameter states none. */
  readonly unit: string | null;
  /** The parameter it came from. */
  readonly param: string;
  /** `instance`: the part's own value; `type`: its type's; `default`: the parameter's default; `formula`: worked from other values. */
  readonly basis: "instance" | "type" | "default" | "formula";
}

export interface CommissioningChecklistRow {
  readonly elementId: string;
  /** The part's mark; null when it has none. */
  readonly mark: string | null;
  readonly type: { readonly id: string; readonly label: string; readonly category: string };
  readonly template: string;
  readonly step: { readonly key: string; readonly text: string };
  readonly targetStatus: CommissioningTargetStatus;
  /** The design value, when one was found (also for `no-unit` and `withheld`, so the person sees what was there). */
  readonly target: CommissioningTargetValue | null;
  /** Why a target is missing, unconfirmed or withheld. */
  readonly reason?: string;
  /** Recorded field test result evaluated against the live design target and tolerance, or null if not recorded. */
  readonly result: CommissioningRowResult | null;
}

export interface CommissioningSkippedStep {
  readonly elementId: string;
  readonly mark: string | null;
  readonly template: string;
  readonly step: string;
  /** The condition that excluded this step. */
  readonly because: string;
}

export interface CommissioningChecklistProblem {
  readonly elementId: string;
  readonly message: string;
}

export interface CommissioningChecklist {
  /** One per part and step that applies, sorted by mark, id, template order and step order. */
  readonly rows: readonly CommissioningChecklistRow[];
  /** Steps that dropped out, with the reason. */
  readonly skipped: readonly CommissioningSkippedStep[];
  /** The parts the checklist covers, by id, in row order. */
  readonly equipment: readonly string[];
  /** Counts over the rows and skipped steps above, and nothing else. */
  readonly counts: {
    readonly equipment: number;
    readonly steps: number;
    readonly targetsRead: number;
    readonly targetsMissing: number;
    readonly targetsUnconfirmed: number;
    readonly targetsWithheld: number;
    readonly skipped: number;
  };
  /** Counts of recorded field results across `rows` above. */
  readonly resultCounts: {
    readonly passed: number;
    readonly failed: number;
    readonly notTested: number;
    readonly outOfTolerance: number;
    readonly passToleranceConflicts: number;
  };
  /** Parts a template takes that could not be read (their type is not in the model). */
  readonly problems: readonly CommissioningChecklistProblem[];
  /** Parts a template takes that are not placed yet. */
  readonly notPlaced: readonly string[];
  /** Named in `elements` but not in the model (deleted, or a typo). */
  readonly unknownElements: readonly string[];
  /** Named in `elements` and in the model, but no template takes them (not a part, or not the equipment a template is for). */
  readonly notCovered: readonly string[];
}

export const COMMISSIONING_TEMPLATES_MAX = 10;
export const COMMISSIONING_STEPS_MAX = 40;
export const COMMISSIONING_STEP_TEXT_MAX = 200;
export const COMMISSIONING_ELEMENTS_MAX = 2000;
// The saved model may contain fields written by a newer client. For new
// requests, catch typos before they can silently broaden a checklist.
function checklistSchemas(stored: boolean) {
  function object<S extends z.ZodRawShape>(shape: S, unknownKey: string) {
    return stored ? z.looseObject(shape) : z.strictObject(shape, {
      error: (issue) => issue.code === "unrecognized_keys" ? `${issue.keys.join(", ")} isn't ${unknownKey}` : undefined,
    });
  }
  const words = (max: number) => z.string().max(max).refine((s) => s.trim() !== "" && !/\p{Cc}/u.test(s), "give nonempty text without control characters");
  const name = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/, "give a lower-case name from the part type");
  const registryId = z.string().refine(isRegistryIdShape, "give a registered id");
  const condition: z.ZodType<CommissioningCondition> = object({
    connector: registryId.optional(), systemKind: registryId.optional(), section: name.optional(), param: name.optional(),
    equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
  }, "a condition key; use connector (with systemKind), section, or param (with equals)")
    .refine((c) => [c.connector, c.section, c.param].filter((v) => v !== undefined).length === 1, "give exactly one of connector, section or param")
    .refine((c) => c.systemKind === undefined || c.connector !== undefined, "systemKind goes with connector")
    .refine((c) => c.equals === undefined || c.param !== undefined, "equals goes with param");
  const paramHint = "target.param is a parameter name, or a list of up to 8 to try in order";
  const target: z.ZodType<CommissioningTarget> = object({
    param: z.union([name, z.array(name).min(1, paramHint).max(8, paramHint)], { error: paramHint }),
    unit: z.string().refine(isUnitCode, { error: (issue) => `target.unit "${String(issue.input)}" isn't a unit code (for example mm, ft or kg)` }).optional(),
  }, "a target key; use param or unit");
  const conditions = (key: string) => z.array(condition).min(1, `${key} is a list of one or more conditions; leave it out for none`).optional();
  const tolerance = buildToleranceSchema(stored);
  const step: z.ZodType<CommissioningStep> = object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "key is lower case, digits and underscores, starting with a letter (at most 40)"),
    text: words(COMMISSIONING_STEP_TEXT_MAX), when: conditions("when"), unless: conditions("unless"), target: target.optional(), tolerance: tolerance.optional(),
  }, "a step key; use key, text, when, unless, target, tolerance");
  const category = z.custom<PartCategory>(isKnownPartCategory, {
    error: (issue) => `"${String(issue.input)}" isn't a part category; use ${PART_CATEGORIES.join(", ")}`,
  });
  const applies: z.ZodType<CommissioningApplies> = object({
    categories: z.array(category).optional(), families: z.array(words(120)).optional(),
  }, "an applies key; use categories or families");
  const template: z.ZodType<CommissioningTemplate> = object({
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, "a template id is letters, digits, dots, dashes or underscores (at most 80)"),
    label: words(120), applies, steps: z.array(step).max(COMMISSIONING_STEPS_MAX),
  }, "a template key; use id, label, applies, steps").superRefine((t, ctx) => {
    if (t.applies.categories === undefined && t.applies.families === undefined) {
      ctx.addIssue({ code: "custom", message: `template ${t.id}: applies needs categories or families, so it doesn't take every part` });
    }
    if (!t.steps.length) ctx.addIssue({ code: "custom", message: `template ${t.id}: give at least one step` });
    const seen = new Set<string>();
    for (const [i, s] of t.steps.entries()) {
      if (seen.has(s.key)) ctx.addIssue({ code: "custom", message: `template ${t.id} step ${i + 1}: key ${s.key} is used twice` });
      seen.add(s.key);
    }
  });
  const options: z.ZodType<CommissioningChecklistOptions> = object({
    templates: z.array(template).min(1, "give at least one template").max(COMMISSIONING_TEMPLATES_MAX),
    elements: z.array(z.string()).max(COMMISSIONING_ELEMENTS_MAX).optional(),
  }, "an option; use templates or elements").superRefine(({ templates }, ctx) => {
    const ids = new Set<string>();
    for (const { id } of templates) {
      if (ids.has(id)) ctx.addIssue({ code: "custom", message: `template ${id} is given twice` });
      ids.add(id);
    }
  });
  return { template, options };
}

const request = checklistSchemas(false);
export const storedCommissioningChecklistSchema = checklistSchemas(true).options;

export function commissioningProblem(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "give a checklist template";
  return issue.path.length && issue.path.join(".") !== "templates" ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
}

/** Why a template can't be used, or null. */
export function commissioningTemplateProblem(t: unknown): string | null {
  const result = request.template.safeParse(t);
  return result.success ? null : commissioningProblem(result.error);
}

/** Why checklist options can't be used, or null. */
export function commissioningChecklistOptionsProblem(options: unknown): string | null {
  const result = request.options.safeParse(options);
  return result.success ? null : commissioningProblem(result.error);
}

type Elements = Readonly<Record<string, BimElement>>;

const lower = (s: string) => s.trim().toLowerCase();

function takes(t: CommissioningTemplate, def: PartTypeDefinition): boolean {
  const { categories, families } = t.applies;
  if (categories !== undefined && !categories.includes(def.category as PartCategory)) return false;
  if (families !== undefined && !families.some((f) => lower(f) === lower(def.familyName))) return false;
  return true;
}

/** The part's value for `name` and where it came from; null when it has none. Throws when a formula can't be worked out. */
function valueOf(def: PartTypeDefinition, part: PartInstance, name: string): { readonly value: ParamValue; readonly basis: CommissioningTargetValue["basis"] } | null {
  const p = paramNamed(def, name);
  const v = paramValue(def, part.values, name);
  if (v === undefined || (typeof v === "string" && v.trim() === "")) return null;
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  const basis = p?.formula ? "formula" : part.values[name] !== undefined ? "instance" : def.typeValues[name] !== undefined ? "type" : "default";
  return { value: v, basis };
}

function holds(c: CommissioningCondition, def: PartTypeDefinition, part: PartInstance): boolean {
  if (c.connector !== undefined) return (def.connectors ?? []).some((k) => k.domain === c.connector && (c.systemKind === undefined || k.systemKind === c.systemKind));
  if (c.section !== undefined) return (def.sections ?? []).some((s) => s.role === c.section);
  if (c.param !== undefined) {
    let got: ReturnType<typeof valueOf> = null;
    try {
      got = valueOf(def, part, c.param);
    } catch {
      return false;
    }
    if (got === null) return false;
    if (c.equals === undefined) return got.value !== false;
    return typeof got.value === "string" && typeof c.equals === "string" ? lower(got.value) === lower(c.equals) : got.value === c.equals;
  }
  return false;
}

/** Why a condition stops a step: it failed under `when` (`lacks`) or held under `unless`. */
function conditionWords(c: CommissioningCondition, lacks: boolean): string {
  if (c.connector !== undefined) {
    const what = `${c.connector} connector${c.systemKind !== undefined ? ` (${c.systemKind})` : ""}`;
    return lacks ? `no ${what}` : `${what} present`;
  }
  if (c.section !== undefined) return lacks ? `no ${c.section} section` : `${c.section} section present`;
  if (c.equals === undefined) return lacks ? `no value for ${c.param}` : `${c.param} has a value`;
  return lacks ? `${c.param} is not ${String(c.equals)}` : `${c.param} is ${String(c.equals)}`;
}

/** Why a step drops out for this part, or null when it applies. */
function dropsOut(step: CommissioningStep, def: PartTypeDefinition, part: PartInstance): string | null {
  for (const c of step.when ?? []) if (!holds(c, def, part)) return conditionWords(c, true);
  for (const c of step.unless ?? []) if (holds(c, def, part)) return conditionWords(c, false);
  return null;
}

const ROUND = (n: number) => Math.round(n * 1e6) / 1e6;

function targetOf(target: CommissioningTarget, def: PartTypeDefinition, part: PartInstance): Pick<CommissioningChecklistRow, "targetStatus" | "target" | "reason"> {
  const names = typeof target.param === "string" ? [target.param] : target.param;
  const unreadable: string[] = [];
  for (const name of names) {
    let got: ReturnType<typeof valueOf>;
    try {
      got = valueOf(def, part, name);
    } catch (e) {
      unreadable.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (got === null) continue;
    const p = paramNamed(def, name);
    // An explicit dimensionless code has a scale. Omission and the legacy
    // "none" sentinel do not assert a unit.
    const stated = p && (p.kind !== "number" || (p.unit !== undefined && p.unit !== "none"))
      ? parameterOfParamDef(p, def.instanceParams.includes(p) ? "instance" : "type").storedUnit : undefined;
    const want = target.unit !== undefined && isUnitCode(target.unit) ? target.unit : undefined;
    if (typeof got.value !== "number") {
      if (want === undefined) return { targetStatus: "read", target: { value: got.value, unit: null, param: name, basis: got.basis } };
      return { targetStatus: "withheld", target: { value: got.value, unit: null, param: name, basis: got.basis }, reason: `${name} is not a number, so it can't be read in ${want}` };
    }
    if (!stated) {
      const target0 = { value: got.value, unit: null, param: name, basis: got.basis };
      return want === undefined
        ? { targetStatus: "read", target: target0 }
        : { targetStatus: "no-unit", target: target0, reason: `${name} states no unit, so ${want} is not confirmed` };
    }
    const source = { value: got.value, unit: stated, param: name, basis: got.basis };
    if (want === undefined || want === stated) return { targetStatus: "read", target: source };
    // convert checks every shared quantity kind for the two units.
    try {
      const value = ROUND(convert(got.value, stated, want));
      if (Number.isFinite(value)) return { targetStatus: "read", target: { ...source, value, unit: want } };
    } catch (error) {
      if (!(error instanceof UnitError)) throw error;
    }
    return { targetStatus: "withheld", target: source, reason: `${name} is in ${stated}, which can't be read as ${want}` };
  }
  const tried = names.join(", ");
  return { targetStatus: "missing", target: null, reason: unreadable.length ? `no readable value: ${unreadable.join("; ")}` : `no value for ${tried}` };
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/**
 * The checklist: one row per placed part a template takes and step that
 * applies to it, each with its design target, and every step that dropped
 * out. A part two templates take is listed under each. Throws when the
 * options are refused.
 */
export function commissioningChecklist(elements: Elements, options: CommissioningChecklistOptions): CommissioningChecklist {
  const result = request.options.safeParse(options);
  if (!result.success) throw new Error(commissioningProblem(result.error));
  return checklistForValidatedOptions(elements, result.data);
}

/** @internal Called after validating either a saved block or a new request. */
export function checklistForValidatedOptions(elements: Elements, options: CommissioningChecklistOptions): CommissioningChecklist {
  const named = options.elements ? [...new Set(options.elements)] : null;
  const only = named ? new Set(named) : null;
  const unknownElements = named ? named.filter((id) => !Object.hasOwn(elements, id) || elements[id] === undefined).sort() : [];
  const missing = new Set(unknownElements);
  const covered = new Set<string>();
  const problems: CommissioningChecklistProblem[] = [];
  const notPlaced: string[] = [];
  const found: { part: PartInstance; def: PartTypeDefinition; typeId: string; templates: CommissioningTemplate[] }[] = [];
  for (const part of elementsOfKind(elements, "part")) {
    if (only && !only.has(part.id)) continue;
    const type = elements[part.typeId];
    if (type?.kind !== "part_type") {
      // Never dropped quietly: its type is unknown, so no template can say it isn't for this part.
      problems.push({ elementId: part.id, message: `${part.mark || part.id}: its part type ${part.typeId} isn't in the model, so it can't be checked` });
      covered.add(part.id);
      continue;
    }
    const templates = options.templates.filter((t) => takes(t, type.definition));
    if (templates.length === 0) continue;
    covered.add(part.id);
    if (part.planned !== undefined) {
      notPlaced.push(part.id);
      continue;
    }
    found.push({ part, def: type.definition, typeId: type.id, templates });
  }
  found.sort((a, b) => COLLATOR.compare(a.part.mark.trim(), b.part.mark.trim()) || a.part.id.localeCompare(b.part.id));
  const rows: CommissioningChecklistRow[] = [];
  const skipped: CommissioningSkippedStep[] = [];
  for (const { part, def, typeId, templates } of found) {
    const mark = part.mark.trim() || null;
    const type = { id: typeId, label: `${def.familyName}: ${def.typeName}`, category: def.category };
    const stored = readCommissioningResults(part);
    for (const msg of stored.problems) {
      problems.push({ elementId: part.id, message: `${mark ?? part.id}: ${msg}` });
    }
    for (const t of templates) {
      for (const step of t.steps) {
        const because = dropsOut(step, def, part);
        if (because !== null) {
          skipped.push({ elementId: part.id, mark, template: t.id, step: step.key, because });
          continue;
        }
        const target = step.target ? targetOf(step.target, def, part) : { targetStatus: "none" as const, target: null };
        const rawResult = stored.results?.[t.id]?.[step.key] ?? null;
        const result = evaluateCommissioningResult(target.targetStatus, target.target, step.tolerance, rawResult);
        rows.push({ elementId: part.id, mark, type, template: t.id, step: { key: step.key, text: step.text.trim() }, ...target, result });
      }
    }
  }
  const count = (s: CommissioningTargetStatus) => rows.filter((r) => r.targetStatus === s).length;
  let passed = 0;
  let failed = 0;
  let notTested = 0;
  let outOfTolerance = 0;
  let passToleranceConflicts = 0;
  for (const r of rows) {
    if (!r.result || r.result.status === "not_tested") notTested++;
    else if (r.result.status === "pass") passed++;
    else if (r.result.status === "fail") failed++;
    if (r.result?.withinTolerance === false) outOfTolerance++;
    if (r.result?.passConflictsWithTolerance) passToleranceConflicts++;
  }
  problems.sort((a, b) => a.elementId.localeCompare(b.elementId) || a.message.localeCompare(b.message));
  return {
    rows,
    skipped,
    equipment: found.map((f) => f.part.id),
    counts: {
      equipment: found.length, steps: rows.length, targetsRead: count("read"), targetsMissing: count("missing"),
      targetsUnconfirmed: count("no-unit"), targetsWithheld: count("withheld"), skipped: skipped.length,
    },
    resultCounts: { passed, failed, notTested, outOfTolerance, passToleranceConflicts },
    problems,
    notPlaced: notPlaced.sort(),
    unknownElements,
    notCovered: named ? named.filter((id) => !missing.has(id) && !covered.has(id)).sort() : [],
  };
}

/** A target as a checklist prints it: "300 mm", "MISSING", "WITHHELD", "—" for no target. */
export function commissioningTargetText(row: Pick<CommissioningChecklistRow, "targetStatus" | "target">): string {
  if (row.targetStatus === "none") return "-";
  if (row.targetStatus === "missing") return "MISSING";
  if (row.targetStatus === "withheld") return "WITHHELD";
  const t = row.target;
  if (!t) return "MISSING";
  const v = String(t.value);
  return row.targetStatus === "no-unit" ? `${v} (NO UNIT)` : t.unit ? `${v} ${t.unit}` : v;
}
