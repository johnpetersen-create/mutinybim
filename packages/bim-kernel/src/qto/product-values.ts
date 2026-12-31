import { basisTable, type BasisId } from "../basis/types";
import type { PartTypeDefinition } from "../parts";

/** Weeks from order to delivery, as a person entered it. */
export const LEAD_TIME_WEEKS_PARAM = "lead_time_weeks";
/** Where the lead time came from, in words (a quote number, a submittal, a call with the rep). */
export const LEAD_TIME_SOURCE_PARAM = "lead_time_source";
/** How far along the lead time is: a value basis rung id (`selected`, `submitted`…). Optional. */
export const LEAD_TIME_BASIS_PARAM = "lead_time_basis";
/** Explicit product selection state (`allowance` or absent/generic; `selected` comes from naming a manufacturer). */
export const PRODUCT_SELECTION_STATE_PARAM = "product_selection_state";

/** Every product selection state a bill or timeline reports. */
export const PRODUCT_SELECTION_STATES = ["selected", "allowance", "generic"] as const;
export type ProductSelectionState = (typeof PRODUCT_SELECTION_STATES)[number];

/** Explicit product selection state a person can store without naming a manufacturer. */
export interface ProductSelectionInput {
  readonly state: "allowance" | "generic";
}

/** What a type or system with no manufacturer reads in a bill of materials and its schedule. */
export const GENERIC_NOT_SELECTED = "Generic, not selected";
/** What a type or system marked as an allowance reads in a bill of materials and its schedule. */
export const ALLOWANCE_NOT_SELECTED = "Allowance, not selected";

/** The longest lead time a type takes: ten years, in weeks. */
export const LEAD_TIME_MAX_WEEKS = 520;
const SOURCE_MAX = 200;

export function leadValueProblem(weeks: unknown, source: unknown): string | null {
  if (typeof weeks !== "number" || !Number.isFinite(weeks) || weeks <= 0) return "a lead time must be more than 0 weeks";
  if (weeks > LEAD_TIME_MAX_WEEKS) return `a lead time must be at most ${LEAD_TIME_MAX_WEEKS} weeks`;
  if (typeof source !== "string" || source.trim().length === 0) return "a lead time needs its source (a quote, a submittal, a call): no lead time is guessed";
  if (source.trim().length > SOURCE_MAX) return `a lead time's source must be at most ${SOURCE_MAX} characters`;
  return null;
}

/** Check an explicit product selection state before it is stored. Returns the reason it is refused, or null. */
export function productSelectionProblem(state: unknown): string | null {
  if (state === "allowance" || state === "generic") return null;
  return `selection state must be "allowance" or "generic" (got ${JSON.stringify(state)})`;
}

/** Full product text (`manufacturer model`, "Allowance, not selected", or "Generic, not selected"). Never blank. */
export function productDisplayLabel(manufacturer: string | null, model: string | null, selectionState: ProductSelectionState): string {
  if (manufacturer !== null) return [manufacturer, model].filter(Boolean).join(" ");
  return selectionState === "allowance" ? ALLOWANCE_NOT_SELECTED : GENERIC_NOT_SELECTED;
}

/** Schedule PRODUCT cell text (`manufacturer`, "Allowance, not selected", or "Generic, not selected"). */
export function productSummaryLabel(manufacturer: string | null, selectionState: ProductSelectionState): string {
  if (manufacturer !== null) return manufacturer;
  return selectionState === "allowance" ? ALLOWANCE_NOT_SELECTED : GENERIC_NOT_SELECTED;
}

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

/** Shared product facts for the bill and live fields, including types created before lead times existed. */
export function productValues(values: PartTypeDefinition["typeValues"]) {
  const manufacturer = text(values.manufacturer);
  const plain = text(values.model);
  const model = text(values.model_number) ?? (plain?.toLowerCase() === "generic" ? null : plain);
  const rawState = text(values[PRODUCT_SELECTION_STATE_PARAM])?.toLowerCase() ?? null;
  let selectionState: ProductSelectionState;
  let stateProblem: string | null = null;
  if (manufacturer !== null) {
    selectionState = "selected";
    if (rawState === "allowance") {
      stateProblem = "marked as an allowance while also naming a manufacturer; using the manufacturer";
    }
  } else if (rawState === "allowance") {
    selectionState = "allowance";
  } else {
    selectionState = "generic";
    if (rawState !== null && rawState !== "generic") {
      stateProblem = rawState === "selected"
        ? "marked as selected without a manufacturer, so it reads as generic"
        : `selection state "${rawState}" isn't recognised; use "allowance" or "generic"`;
    }
  }
  const raw = values[LEAD_TIME_WEEKS_PARAM];
  const source = text(values[LEAD_TIME_SOURCE_PARAM]);
  const problem = raw == null ? null : source === null
    ? `its lead time of ${raw} weeks has no source, so it isn't used`
    : leadValueProblem(raw, source);
  return {
    manufacturer,
    model,
    selectionState,
    product: productDisplayLabel(manufacturer, model, selectionState),
    productSummary: productSummaryLabel(manufacturer, selectionState),
    source,
    weeks: typeof raw === "number" && !problem ? raw : null,
    problem,
    stateProblem,
  };
}

/** A lead time to store on a part type or a run's system. */
export interface LeadTimeInput {
  /** Weeks from order to delivery. More than 0, at most 520. */
  readonly weeks: number;
  /** Where the figure came from. Required: a lead time with no source is refused. */
  readonly source: string;
  /** How far along the figure is: a value basis rung id (`rule_of_thumb`, `selected`, `submitted`…). Absent: not recorded. */
  readonly basis?: BasisId;
}

/** A rung as a reader shows it. */
export interface BillBasis {
  readonly maturity: BasisId;
  readonly label: string;
}

/** A lead time as read back. */
export interface BillLeadTime {
  readonly weeks: number;
  readonly source: string;
  /** Null when the person gave none: print "not recorded". */
  readonly basis: BillBasis | null;
}

/** A basis rung id as a reader shows it; null for none or an id that isn't a rung. */
export function basisRung(id: string | null): BillBasis | null {
  if (id === null) return null;
  const row = basisTable().row(id);
  return row ? { maturity: row.id, label: row.label } : null;
}

/** Read a type's stored, sourced lead time (never guessed). Null when absent or missing its source. */
export function readLeadTime(values: PartTypeDefinition["typeValues"]): BillLeadTime | null {
  const { weeks, source } = productValues(values);
  if (weeks === null || source === null) return null;
  return { weeks, source, basis: basisRung(text(values[LEAD_TIME_BASIS_PARAM])) };
}

/** Check a lead time before it is stored. Returns the reason it is refused, or null. */
export function leadTimeInputProblem(input: LeadTimeInput): string | null {
  const problem = leadValueProblem(input.weeks, input.source);
  if (problem) return problem;
  if (input.basis !== undefined && !basisTable().row(input.basis)) {
    return `"${input.basis}" isn't a basis rung; use one of ${basisTable().rows.map((r) => r.id).join(", ")}`;
  }
  return null;
}
