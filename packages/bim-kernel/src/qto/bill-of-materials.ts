import { BASIS_NOT_RECORDED } from "../basis/types";
import { newWorkReader } from "../cost/phase-work";
import { readValueBasis } from "../basis/read";
import { livePartType, type PartTypeDefinition } from "../parts";
import { submittalsIn } from "../submittals/records";
import type { SubmittalElement } from "../submittals/types";
import { elementsOfKind } from "../store";
import type { BimElement, ParamValue, PartTypeElement } from "../types";
import { measureElement } from "./measure";
import { basisRung, LEAD_TIME_BASIS_PARAM, LEAD_TIME_MAX_WEEKS, LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM, leadTimeInputProblem, PRODUCT_SELECTION_STATE_PARAM, productSelectionProblem, productValues, readLeadTime, type BillBasis, type BillLeadTime, type LeadTimeInput, type ProductSelectionInput, type ProductSelectionState } from "./product-values";
import { runBillRows, type BillOfMaterialsRunRow } from "./run-bill-of-materials";
export { ALLOWANCE_NOT_SELECTED, GENERIC_NOT_SELECTED, LEAD_TIME_BASIS_PARAM, LEAD_TIME_MAX_WEEKS, LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM, PRODUCT_SELECTION_STATE_PARAM, PRODUCT_SELECTION_STATES, readLeadTime } from "./product-values";
export type { BillBasis, BillLeadTime, LeadTimeInput, ProductSelectionInput, ProductSelectionState } from "./product-values";
export * from "./run-bill-of-materials";

/**
 * A bill of materials by product type (#2285): every part type with placed
 * parts, how many (by its measure rule's main quantity), the product chosen
 * for it, its cut sheet, the basis of that choice, the submittals that cover
 * it and its lead time. Nothing here guesses. A type with no manufacturer
 * reads "Generic, not selected"; a type with no lead time has none, and only
 * a lead time a person entered, with its source, can flag a type long-lead.
 *
 * The bill is what the job buys, so what was there before it (the Existing
 * phase, or an earlier one) is in no row, whether it stays or is demolished.
 * `existing` names it.
 *
 * The lead time is stored on the part type as three type values
 * (`withLeadTime`), so it travels with the type and every schedule can read
 * it: weeks, where the figure came from (a quote, a submittal, a call) and,
 * optionally, how far along that figure is (a value basis rung).
 */

/** A submittal that covers a type: offered for one of its placed parts, or for the type itself. */
export interface BillSubmittal {
  readonly id: string;
  readonly title: string;
  readonly revision: string;
  /** The overall review state (`pending`, `approved_as_noted`…). */
  readonly state: string;
}

/** One product type in the bill. */
export interface BillOfMaterialsRow {
  readonly typeId: string;
  readonly family: string;
  readonly typeName: string;
  /** `family: type`, as people read it. */
  readonly label: string;
  /** How much: the type's measure rule's main quantity, summed over its placed parts (parts count each). */
  readonly quantity: number;
  /** The quantity's measure key (`qto.count`), unit (`ea`) and words. */
  readonly measure: { readonly key: string; readonly unit: string; readonly label: string };
  readonly partIds: readonly string[];
  /** True when the type names a manufacturer. */
  readonly selected: boolean;
  /** Explicit selection state: `"selected"` (manufacturer named), `"allowance"` (marked allowance, no manufacturer), or `"generic"`. */
  readonly selectionState: ProductSelectionState;
  readonly manufacturer: string | null;
  readonly model: string | null;
  /** `manufacturer model`, "Allowance, not selected", or "Generic, not selected". Never blank. */
  readonly product: string;
  /** The literature reference (`cut_sheet`): a URL or a document reference. Null when there is none. */
  readonly cutSheet: string | null;
  /** The basis of the selection (the manufacturer value's, else the type's). Null: not recorded. */
  readonly basis: BillBasis | null;
  readonly leadTime: BillLeadTime | null;
  /** True only when a lead time a person entered, with its source, is over the threshold given. */
  readonly longLead: boolean;
  readonly submittals: readonly BillSubmittal[];
}

export interface BillOfMaterialsProblem {
  /** The part type's id, or for a run, its system's id. */
  readonly typeId: string;
  readonly message: string;
}

export interface BillOfMaterials {
  readonly rows: readonly BillOfMaterialsRow[];
  /** Runs bought by length: one row per system, its product stored on the system. Empty unless `runs` was asked for. */
  readonly runs: readonly BillOfMaterialsRunRow[];
  /** Type ids with no manufacturer (both generic and allowance). */
  readonly notSelected: readonly string[];
  /** Type ids explicitly marked as an allowance. */
  readonly allowances: readonly string[];
  /** Placed parts and run segments the options cover that were there before the job: not bought, so in no row. Sorted. */
  readonly existing: { readonly partIds: readonly string[]; readonly segmentIds: readonly string[] };
  /** The threshold used, weeks; null when none was given (nothing is flagged). */
  readonly longLeadOverWeeks: number | null;
  /** Stored values the bill could not use, with the reason (a lead time with no source). */
  readonly problems: readonly BillOfMaterialsProblem[];
}

export interface BillOfMaterialsOptions {
  /** Flag a type long-lead when its lead time is over this many weeks. Absent: nothing is flagged. */
  readonly longLeadOverWeeks?: number;
  /** Only these families (case-insensitive). Absent: every part type with placed parts. */
  readonly families?: readonly string[];
  /** Also list runs by length, their product read from their system. `systemKinds`: only those kinds. Absent: no runs. */
  readonly runs?: { readonly systemKinds?: readonly string[] };
  /** Count what was there before the job as well, for a list of everything placed rather than what to buy. */
  readonly includeExisting?: boolean;
}

const text = (v: ParamValue | undefined): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);

const rung = basisRung;

/** Check a lead time before it is stored. Returns the reason it is refused, or null. */
export function leadTimeProblem(input: LeadTimeInput): string | null {
  return leadTimeInputProblem(input);
}

/**
 * The definition with its lead time set: three type parameters (added when
 * missing) and their values. Geometry, connectors and the other values are
 * kept. Throws with the reason when the lead time is refused.
 */
export function withLeadTime(definition: PartTypeDefinition, input: LeadTimeInput): PartTypeDefinition {
  const problem = leadTimeProblem(input);
  if (problem) throw new Error(`${definition.familyName} ${definition.typeName}: ${problem}.`);
  const typeParams = definition.typeParams.slice();
  const add = (param: PartTypeDefinition["typeParams"][number]) => {
    if (!typeParams.some((p) => p.name === param.name)) typeParams.push(param);
  };
  add({ name: LEAD_TIME_WEEKS_PARAM, label: "Lead time (weeks)", kind: "number", min: 0, max: LEAD_TIME_MAX_WEEKS });
  add({ name: LEAD_TIME_SOURCE_PARAM, label: "Lead time source", kind: "text" });
  const typeValues: Record<string, ParamValue> = { ...definition.typeValues, [LEAD_TIME_WEEKS_PARAM]: input.weeks, [LEAD_TIME_SOURCE_PARAM]: input.source.trim() };
  if (input.basis !== undefined) {
    add({ name: LEAD_TIME_BASIS_PARAM, label: "Lead time basis", kind: "text" });
    typeValues[LEAD_TIME_BASIS_PARAM] = input.basis;
  } else {
    delete typeValues[LEAD_TIME_BASIS_PARAM];
  }
  return { ...definition, typeParams, typeValues };
}

/**
 * The definition with its explicit product selection state set (`"allowance"` or `"generic"`).
 * Refused when marking `"allowance"` on a type that already names a manufacturer or model:
 * an allowance never fabricates or keeps a vendor selection. Geometry, connectors and other values are kept.
 */
export function withProductSelection(definition: PartTypeDefinition, input: ProductSelectionInput): PartTypeDefinition {
  const problem = productSelectionProblem(input?.state);
  if (problem) throw new Error(`${definition.familyName} ${definition.typeName}: ${problem}.`);
  const typeParams = definition.typeParams.slice();
  const typeValues: Record<string, ParamValue> = { ...definition.typeValues };
  if (input.state === "allowance") {
    const existing = productValues(typeValues);
    if (existing.manufacturer !== null || existing.model !== null) {
      throw new Error(`${definition.familyName} ${definition.typeName}: an allowance has no selected manufacturer or model; clear them first.`);
    }
    if (!typeParams.some((p) => p.name === PRODUCT_SELECTION_STATE_PARAM)) {
      typeParams.push({ name: PRODUCT_SELECTION_STATE_PARAM, label: "Product selection", kind: "text" });
    }
    typeValues[PRODUCT_SELECTION_STATE_PARAM] = "allowance";
  } else {
    delete typeValues[PRODUCT_SELECTION_STATE_PARAM];
  }
  return { ...definition, typeParams, typeValues };
}

function submittalCovers(s: SubmittalElement, typeId: string, partIds: ReadonlySet<string>): boolean {
  const refs = [s.submittal.offeredFor, ...s.submittal.items.map((i) => i.offeredFor)];
  return refs.some((r) => (r?.typeIds ?? []).some((id) => String(id) === typeId) || (r?.elementIds ?? []).some((id) => partIds.has(String(id))));
}

/** The bill of materials for the model's placed parts, one row per part type, sorted by family then type. */
export function billOfMaterials(elements: Readonly<Record<string, BimElement>>, options: BillOfMaterialsOptions = {}): BillOfMaterials {
  const over = options.longLeadOverWeeks;
  if (over !== undefined && (!Number.isFinite(over) || over < 0)) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const families = options.families ? new Set(options.families.map((f) => f.trim().toLowerCase()).filter(Boolean)) : null;
  const byType = new Map<string, { type: PartTypeElement; partIds: string[]; quantity: number; measure: BillOfMaterialsRow["measure"] | null }>();
  const submittals = submittalsIn(elements);
  const isNew = options.includeExisting ? () => true : newWorkReader(elements);
  const existing: string[] = [];
  for (const el of elementsOfKind(elements, "part")) {
    if (el.planned !== undefined) continue;
    const type = livePartType(elements, el);
    if (!type) continue;
    if (families && !families.has(type.definition.familyName.trim().toLowerCase())) continue;
    if (!isNew(el)) {
      existing.push(el.id);
      continue;
    }
    let entry = byType.get(type.id);
    if (!entry) {
      entry = { type, partIds: [], quantity: 0, measure: null };
      byType.set(type.id, entry);
    }
    entry.partIds.push(el.id);
    const m = measureElement(elements, el);
    const primary = m?.rule.measures.find((d) => d.primary) ?? m?.rule.measures[0];
    if (!primary) {
      entry.quantity += 1;
      entry.measure ??= { key: "qto.count", unit: "ea", label: "Count" };
      continue;
    }
    entry.measure ??= { key: primary.key, unit: primary.unit ?? "", label: primary.label ?? primary.key };
    const v = m?.values[primary.key];
    entry.quantity += typeof v === "number" ? v : 0;
  }
  const problems: BillOfMaterialsProblem[] = [];
  const rows: BillOfMaterialsRow[] = [...byType.values()].map(({ type, partIds, quantity, measure }) => {
    const d = type.definition;
    const v = d.typeValues;
    const typeId = String(type.id);
    const { manufacturer, model, selectionState, product, problem, stateProblem } = productValues(v);
    const reading = readValueBasis(type, "manufacturer");
    const basis = reading.known ? (rung(reading.basis.maturity) ?? { maturity: reading.basis.maturity, label: reading.basis.maturity }) : null;
    if (problem) problems.push({ typeId, message: `${d.familyName} ${d.typeName}: ${problem}` });
    if (stateProblem) problems.push({ typeId, message: `${d.familyName} ${d.typeName}: ${stateProblem}` });
    const leadTime = readLeadTime(v);
    const ids = new Set(partIds);
    return {
      typeId,
      family: d.familyName,
      typeName: d.typeName,
      label: `${d.familyName}: ${d.typeName}`,
      quantity: Math.round(quantity * 1000) / 1000,
      measure: measure ?? { key: "qto.count", unit: "ea", label: "Count" },
      partIds: partIds.sort(),
      selected: selectionState === "selected",
      selectionState,
      manufacturer,
      model,
      product,
      cutSheet: text(v.cut_sheet),
      basis,
      leadTime,
      longLead: over !== undefined && leadTime !== null && leadTime.weeks > over,
      submittals: submittals
        .filter((s) => submittalCovers(s, typeId, ids))
        .map((s) => ({ id: String(s.id), title: s.submittal.title, revision: s.submittal.revision, state: s.submittal.review.state }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    };
  });
  rows.sort((a, b) => a.family.localeCompare(b.family) || a.typeName.localeCompare(b.typeName) || a.typeId.localeCompare(b.typeId));
  const runs = options.runs
    ? runBillRows(elements, submittals, { ...(options.includeExisting ? { includeExisting: true } : {}), ...(over !== undefined ? { longLeadOverWeeks: over } : {}), ...(options.runs.systemKinds ? { systemKinds: options.runs.systemKinds } : {}) })
    : { rows: [], problems: [], existing: [] };
  return {
    rows,
    runs: runs.rows,
    notSelected: rows.filter((r) => !r.selected).map((r) => r.typeId),
    allowances: rows.filter((r) => r.selectionState === "allowance").map((r) => r.typeId),
    existing: { partIds: existing.sort(), segmentIds: runs.existing },
    longLeadOverWeeks: over ?? null,
    problems: [...problems, ...runs.problems],
  };
}

/** What a reader prints for a missing basis. */
export const BILL_BASIS_NOT_RECORDED = BASIS_NOT_RECORDED;
