import { DEMAND_PROFILE_SCHEMA, type DemandProfile, type DemandProfileCite, type DemandProfileStep } from "../../demand/profile";
import { NEC_PACK_VERSION, type NecClause, type NecEdition } from "./pack";
import type { DemandStep, LightingOccupancy } from "./tables";

/**
 * NEC Article 220 as demand profiles: data for `evaluateDemandProfile`.
 *
 * `necDemandProfile` holds only values already transcribed in tables.ts and
 * reproduces the Electrical add-on's `demandLoad` for the same inventory (a
 * test there keeps the two equal). `necDwellingOptionalProfile` is new
 * engineering content and is marked unverified until it has been compared with
 * the code book.
 *
 * The load classes are the Electrical add-on's: lighting, receptacle,
 * kitchen, motor, hvac, heating, cooling, other.
 */

export const NEC_LIGHTING_OCCUPANCIES: readonly LightingOccupancy[] = ["other", "dwelling", "hospital", "hotel", "warehouse"];

const cite = (nec: NecEdition, clause: NecClause, detail?: string): DemandProfileCite => ({ code: "NEC", edition: nec.edition, clause: nec.clauses[clause], ...(detail ? { detail } : {}) });
/** A clause the pack doesn't number yet, by the number printed in this edition. */
const clauseCite = (nec: NecEdition, clause: string, detail?: string): DemandProfileCite => ({ code: "NEC", edition: nec.edition, clause, ...(detail ? { detail } : {}) });
const steps = (list: readonly DemandStep[]): DemandProfileStep[] => list.map((s) => ({ upTo: Number.isFinite(s.upToVa) ? s.upToVa : null, factor: s.factor }));
/** Article 220 loads are apparent power, written in volt-amperes. */
const VA = { kind: "power_apparent", unit: "VA" } as const;

/** "nec-2023", "nec-2023-dwelling": the id a schedule stores. */
export function necDemandProfileId(nec: NecEdition, occupancy: LightingOccupancy = "other"): string {
  return `nec-${nec.edition}${occupancy === "other" ? "" : `-${occupancy}`}`;
}

/**
 * The standard method as the pack has it today: general lighting by
 * occupancy, non-dwelling receptacles, commercial kitchen equipment by count,
 * the larger of heating and cooling, motors with a quarter of the largest
 * added, everything else at 100%.
 */
export function necDemandProfile(nec: NecEdition, occupancy: LightingOccupancy = "other"): DemandProfile {
  const t = nec.tables;
  const atFull = cite(nec, "calculated_load", "sum of the loads after demand factors; no factor for this class");
  return {
    schema: DEMAND_PROFILE_SCHEMA,
    id: necDemandProfileId(nec, occupancy),
    label: `NEC ${nec.edition} Article 220${occupancy === "other" ? "" : ` (${occupancy} lighting)`}`,
    version: nec.packVersion,
    verification: { status: "transcribed", note: "Built from the NEC pack's transcribed tables (see tables.ts for each table's source note)." },
    loadUnit: VA,
    continuous: { factor: t.CONTINUOUS_FACTOR, classes: nec.continuousClasses.map((r) => r.loadClass) },
    lines: [
      {
        key: "lighting",
        label: "General lighting",
        classes: ["lighting"],
        rule: { kind: "stepped", steps: steps(t.LIGHTING_DEMAND[occupancy]) },
        basis: occupancy === "other" ? "100% (all other occupancies)" : `${occupancy} demand steps`,
        cite: [cite(nec, "lighting_demand", occupancy === "other" ? "all others, 100%" : occupancy)],
      },
      occupancy === "dwelling"
        ? { key: "receptacle", label: "Receptacles", classes: ["receptacle"], rule: { kind: "full" }, basis: "100%: the non-dwelling receptacle table doesn't apply in a dwelling", cite: [cite(nec, "receptacle_demand", "not applied: dwelling occupancy")] }
        : { key: "receptacle", label: "Receptacles", classes: ["receptacle"], rule: { kind: "stepped", steps: steps(t.RECEPTACLE_DEMAND) }, basis: "first 10 kVA at 100%, the rest at 50%", cite: [cite(nec, "receptacle_demand", "first 10 kVA at 100%, remainder at 50%")] },
      { key: "kitchen", label: "Kitchen equipment (220.56)", classes: ["kitchen"], rule: { kind: "by_count", rows: t.KITCHEN_DEMAND.map((r) => ({ minUnits: r.minUnits, factor: r.factor })), floorLargest: 2 }, cite: [cite(nec, "kitchen_demand", "by the number of units, not less than the two largest loads")] },
      {
        kind: "noncoincident",
        key: "heating_cooling",
        sets: [
          { key: "heating", label: "Heating", parts: [{ class: "heating", label: "Heating", cite: [cite(nec, "space_heating_load", "fixed electric space heating at 100% of the connected load")] }] },
          { key: "cooling", label: "Cooling", parts: [{ class: "cooling", label: "Cooling", cite: [atFull] }] },
        ],
        cite: [cite(nec, "noncoincident", "larger of heating and cooling")],
      },
      { key: "motor", label: "Motors", classes: ["motor"], rule: { kind: "full" }, cite: [cite(nec, "motor_load")] },
      { key: "hvac", label: "HVAC equipment", classes: ["hvac"], rule: { kind: "full" }, cite: [cite(nec, "motor_load")] },
      { kind: "largest_adder", key: "largest_motor", label: "Largest motor (+25%)", classes: ["motor", "hvac", "cooling"], factor: t.LARGEST_MOTOR_EXTRA, cite: [cite(nec, "largest_motor", "25% of the largest motor")] },
      { key: "other", label: "Other", classes: ["other"], rule: { kind: "full" }, cite: [atFull] },
    ],
    unlisted: { rule: "full", key: "unlisted", label: "Other (no rule in this profile)", cite: [atFull] },
  };
}

/**
 * What is and is not checked about the optional dwelling profiles.
 *
 * 2020: on 2026-12-16 every figure was compared with 220.82(A), (B) and (C)
 * as the PermitZIP firm code library holds them (Virginia Electrical Code,
 * NEC 2020 numbering) and matches: 33 VA/m2 (3 VA/ft2), 1500 VA for each
 * small-appliance and laundry circuit, the first 10 kVA at 100% and the
 * remainder at 40%, air conditioning at 100%, a heat-pump compressor at
 * 100% with supplemental electric heat at 65%. The defaults of two
 * small-appliance circuits and one laundry circuit follow 210.11(C)(1) and
 * (C)(2). That is a comparison of numbers, not an engineer's sign-off.
 *
 * 2023: not compared with the 2023 text; the library has no 2023 edition.
 *
 * Both stay unverified for the reasons in `NEC_DWELLING_OPTIONAL_OPEN`.
 */
export const NEC_DWELLING_OPTIONAL_OPEN = "A positive floor area is required for each dwelling. Without it the optional calculation is unavailable. Verify the area basis and exclusions. Confirm eligibility under 220.82(A) for one 120/240 V or 208Y/120 V 3-wire service or feeder of at least 100 A. The calculation does not check eligibility. It treats class hvac as a heat-pump compressor and omits it when air conditioning governs. It does not model 40% for four or more separately controlled heating units under (C)(5) or 100% for thermal storage under (C)(6).";
const UNVERIFIED_BY_EDITION: Readonly<Record<string, string>> = {
  "2020": `Figures cross-checked on 2026-12-16 against 220.82(B) and (C) of the Virginia Electrical Code (NEC 2020 text). Verify the adopted edition and local amendments. ${NEC_DWELLING_OPTIONAL_OPEN}`,
};
/** Why the optional dwelling profile of an edition is not yet to be relied on. */
export function necDwellingOptionalUnverified(nec: NecEdition): string {
  return UNVERIFIED_BY_EDITION[nec.edition] ?? `Entered from memory of the optional dwelling-unit method and not compared with the NEC ${nec.edition} text. Compare every value with the code book before relying on it. ${NEC_DWELLING_OPTIONAL_OPEN}`;
}

/** "nec-2023-dwelling-standard". */
export function necDwellingStandardProfileId(nec: NecEdition): string {
  return `nec-${nec.edition}-dwelling-standard`;
}

export const NEC_DWELLING_STANDARD_OPEN =
  "A positive floor area is required for each dwelling. General lighting steps come from tables.ts; small-appliance and laundry allowances (220.52), four-or-more fastened-in-place appliances (220.53), dryer factors (Table 220.54) and Column C range demands (Table 220.55) have not been verified against the code text. Enter at least 5,000 VA per electric dryer (220.54) and check ranges over 12 kW against Table 220.55 Note 1. Neutral load (220.61) and EVSE energy management limits are not modelled here.";

/** Why the standard dwelling profile of an edition is marked unverified. */
export function necDwellingStandardUnverified(nec: NecEdition): string {
  return `Entered from Article 220 Part III dwelling rules and not cross-checked against the NEC ${nec.edition} text. Compare every value with the adopted code before relying on it. ${NEC_DWELLING_STANDARD_OPEN}`;
}

const DRYER_DEMAND_ROWS = [
  { minUnits: 43, factor: 0.25 },
  { minUnits: 40, factor: 0.27 },
  { minUnits: 35, factor: 0.28 },
  { minUnits: 30, factor: 0.3 },
  { minUnits: 25, factor: 0.32 },
  { minUnits: 24, factor: 0.33 },
  { minUnits: 23, factor: 0.34 },
  { minUnits: 22, factor: 0.35 },
  { minUnits: 21, factor: 0.36 },
  { minUnits: 20, factor: 0.37 },
  { minUnits: 19, factor: 0.38 },
  { minUnits: 18, factor: 0.39 },
  { minUnits: 17, factor: 0.4 },
  { minUnits: 16, factor: 0.41 },
  { minUnits: 15, factor: 0.42 },
  { minUnits: 14, factor: 0.43 },
  { minUnits: 12, factor: 0.45 },
  { minUnits: 11, factor: 0.47 },
  { minUnits: 10, factor: 0.5 },
  { minUnits: 9, factor: 0.55 },
  { minUnits: 8, factor: 0.6 },
  { minUnits: 7, factor: 0.65 },
  { minUnits: 6, factor: 0.75 },
  { minUnits: 5, factor: 0.85 },
  { minUnits: 1, factor: 1 },
] as const;

const RANGE_COL_C_ROWS = [
  { minUnits: 41, base: 25_000, perUnit: 750, overUnits: 0 },
  { minUnits: 26, base: 15_000, perUnit: 1_000, overUnits: 0 },
  { minUnits: 25, base: 40_000 },
  { minUnits: 24, base: 39_000 },
  { minUnits: 23, base: 38_000 },
  { minUnits: 22, base: 37_000 },
  { minUnits: 21, base: 36_000 },
  { minUnits: 20, base: 35_000 },
  { minUnits: 19, base: 34_000 },
  { minUnits: 18, base: 33_000 },
  { minUnits: 17, base: 32_000 },
  { minUnits: 16, base: 31_000 },
  { minUnits: 15, base: 30_000 },
  { minUnits: 14, base: 29_000 },
  { minUnits: 13, base: 28_000 },
  { minUnits: 12, base: 27_000 },
  { minUnits: 11, base: 26_000 },
  { minUnits: 10, base: 25_000 },
  { minUnits: 9, base: 24_000 },
  { minUnits: 8, base: 23_000 },
  { minUnits: 7, base: 22_000 },
  { minUnits: 6, base: 21_000 },
  { minUnits: 5, base: 20_000 },
  { minUnits: 4, base: 17_000 },
  { minUnits: 3, base: 14_000 },
  { minUnits: 2, base: 11_000 },
  { minUnits: 1, base: 8_000 },
] as const;

/**
 * The standard method for a dwelling unit (Article 220 Part III: 220.52 to
 * 220.55 plus 220.50 and 220.60), UNVERIFIED.
 *
 * General lighting (33 VA/m² from `floor_area`), small-appliance circuits
 * (1,500 VA each, default 2) and laundry circuits (1,500 VA each, default 1)
 * are pooled under the dwelling general-lighting stepped table. Four or more
 * fastened-in-place appliances (`appliance` class) take 75% (220.53); electric
 * clothes dryers (`dryer`) follow Table 220.54; electric ranges (`range`,
 * `kitchen`) follow Table 220.55 Column C. Any other registered class is
 * counted at 100% on the unlisted line.
 */
export function necDwellingStandardProfile(nec: NecEdition): DemandProfile {
  const t = nec.tables;
  const atFull = cite(nec, "calculated_load", "sum of the loads after demand factors; no factor for this class");
  return {
    schema: DEMAND_PROFILE_SCHEMA,
    id: necDwellingStandardProfileId(nec),
    label: `NEC ${nec.edition} Article 220 Part III standard method, dwelling unit`,
    version: `${NEC_PACK_VERSION}-unverified.1`,
    verification: { status: "unverified", note: necDwellingStandardUnverified(nec) },
    loadUnit: VA,
    facts: [
      { name: "floor_area", label: "Floor area of the dwelling unit", kind: "area", unit: "m2" },
      { name: "small_appliance_circuits", label: "Small-appliance branch circuits", kind: "count", unit: "ea" },
      { name: "laundry_circuits", label: "Laundry branch circuits", kind: "count", unit: "ea" },
    ],
    continuous: { factor: t.CONTINUOUS_FACTOR, classes: nec.continuousClasses.map((r) => r.loadClass) },
    factLoads: [
      {
        key: "general_lighting_area",
        class: "general_lighting",
        label: "General lighting and receptacles by floor area",
        fact: "floor_area",
        perUnit: 33,
        requiredPositive: true,
        replaces: ["lighting", "receptacle"],
        cite: [clauseCite(nec, "220.14(J)", "33 VA per square metre (3 VA per square foot)")],
      },
    ],
    fixedLoads: [
      { key: "small_appliance_circuits", class: "small_appliance", label: "Small-appliance branch circuits", value: 1500, quantity: 2, quantityFact: "small_appliance_circuits", cite: [clauseCite(nec, "220.52(A)", "1500 VA for each 2-wire, 20 A small-appliance circuit")] },
      { key: "laundry_circuits", class: "laundry", label: "Laundry branch circuit", value: 1500, quantity: 1, quantityFact: "laundry_circuits", cite: [clauseCite(nec, "220.52(B)", "1500 VA for each laundry circuit")] },
    ],
    lines: [
      {
        key: "general_lighting",
        label: "General lighting, small-appliance and laundry",
        classes: ["general_lighting", "lighting", "receptacle", "small_appliance", "laundry"],
        rule: { kind: "stepped", steps: steps(t.LIGHTING_DEMAND.dwelling) },
        basis: "dwelling demand steps (first 3 kVA at 100%, next 117 kVA at 35%, remainder at 25%)",
        cite: [cite(nec, "lighting_demand", "dwelling"), clauseCite(nec, "220.52", "small-appliance and laundry loads included with general lighting")],
      },
      {
        key: "appliances",
        label: "Fastened-in-place appliances (220.53)",
        classes: ["appliance"],
        rule: { kind: "by_count", rows: [{ minUnits: 4, factor: 0.75 }, { minUnits: 1, factor: 1 }] },
        cite: [clauseCite(nec, "220.53", "four or more fastened-in-place appliances at 75%")],
      },
      {
        key: "dryers",
        label: "Electric clothes dryers (220.54)",
        classes: ["dryer"],
        rule: { kind: "by_count", rows: DRYER_DEMAND_ROWS },
        cite: [clauseCite(nec, "Table 220.54", "electric clothes dryers by count")],
      },
      {
        key: "ranges",
        label: "Household cooking appliances (220.55)",
        classes: ["range", "kitchen"],
        rule: { kind: "value_by_count", rows: RANGE_COL_C_ROWS },
        cite: [clauseCite(nec, "Table 220.55", "Column C demand for household ranges not over 12 kW")],
      },
      {
        kind: "noncoincident",
        key: "heating_cooling",
        sets: [
          { key: "heating", label: "Heating", parts: [{ class: "heating", label: "Heating", cite: [cite(nec, "space_heating_load", "fixed electric space heating at 100% of the connected load")] }] },
          { key: "cooling", label: "Cooling", parts: [{ class: "cooling", label: "Cooling", cite: [atFull] }] },
        ],
        cite: [cite(nec, "noncoincident", "larger of heating and cooling")],
      },
      { key: "motor", label: "Motors", classes: ["motor"], rule: { kind: "full" }, cite: [cite(nec, "motor_load")] },
      { key: "hvac", label: "HVAC equipment", classes: ["hvac"], rule: { kind: "full" }, cite: [cite(nec, "motor_load")] },
      { kind: "largest_adder", key: "largest_motor", label: "Largest motor (+25%)", classes: ["motor", "hvac", "cooling"], factor: t.LARGEST_MOTOR_EXTRA, cite: [cite(nec, "largest_motor", "25% of the largest motor")] },
      { key: "other", label: "Other", classes: ["other"], rule: { kind: "full" }, cite: [atFull] },
    ],
    unlisted: { rule: "full", key: "unlisted", label: "Other (no rule in this profile)", cite: [atFull] },
  };
}

/** "nec-2023-dwelling-optional". */
export function necDwellingOptionalProfileId(nec: NecEdition): string {
  return `nec-${nec.edition}-dwelling-optional`;
}

/**
 * The optional method for one dwelling unit (220.82), UNVERIFIED.
 *
 * General loads are pooled and take 100% of the first 10 kVA and 40% of the
 * rest. General lighting and receptacles require a positive `floor_area`
 * in square metres. Modeled devices cannot establish a dwelling's floor
 * area. Two small-appliance circuits and one laundry circuit are
 * added at 1500 VA each (`small_appliance_circuits`, `laundry_circuits`
 * change the counts). Heating and air conditioning take the larger of
 * cooling at 100%, or heat-pump compressors (class hvac) at 100% plus
 * electric heat (class heating) at 65%. The 40% selection for four or more
 * separately controlled heating units and thermal storage are not modelled.
 * These need a separate profile. A line override cannot replace the sets.
 */
export function necDwellingOptionalProfile(nec: NecEdition): DemandProfile {
  const general = clauseCite(nec, "220.82(B)", "general loads: first 10 kVA at 100%, remainder at 40%");
  return {
    schema: DEMAND_PROFILE_SCHEMA,
    id: necDwellingOptionalProfileId(nec),
    label: `NEC ${nec.edition} 220.82 optional method, one dwelling unit`,
    version: `${NEC_PACK_VERSION}-unverified.3`,
    verification: { status: "unverified", note: necDwellingOptionalUnverified(nec) },
    loadUnit: VA,
    facts: [
      { name: "floor_area", label: "Floor area of the dwelling unit", kind: "area", unit: "m2" },
      { name: "small_appliance_circuits", label: "Small-appliance branch circuits", kind: "count", unit: "ea" },
      { name: "laundry_circuits", label: "Laundry branch circuits", kind: "count", unit: "ea" },
    ],
    // This unverified profile reports demand unchanged. Feeder sizing applies its own continuous factor.
    continuous: { factor: 1, classes: [] },
    factLoads: [{ key: "general_lighting_area", class: "general_lighting", label: "General lighting and receptacles by floor area", fact: "floor_area", perUnit: 33, requiredPositive: true, replaces: ["lighting", "receptacle"], cite: [clauseCite(nec, "220.82(B)(1)", "33 VA per square metre (3 VA per square foot)")] }],
    fixedLoads: [
      { key: "small_appliance_circuits", class: "small_appliance", label: "Small-appliance branch circuits", value: 1500, quantity: 2, quantityFact: "small_appliance_circuits", cite: [clauseCite(nec, "220.82(B)(2)", "1500 VA for each 2-wire, 20 A small-appliance circuit")] },
      { key: "laundry_circuits", class: "laundry", label: "Laundry branch circuit", value: 1500, quantity: 1, quantityFact: "laundry_circuits", cite: [clauseCite(nec, "220.82(B)(2)", "1500 VA for each laundry circuit")] },
    ],
    lines: [
      {
        key: "general",
        label: "General loads",
        classes: ["general_lighting", "lighting", "receptacle", "small_appliance", "laundry", "kitchen", "motor", "other"],
        rule: { kind: "stepped", steps: [{ upTo: 10_000, factor: 1 }, { upTo: null, factor: 0.4 }] },
        cite: [general],
      },
      {
        kind: "noncoincident",
        key: "heating_cooling",
        sets: [
          { key: "heat_pump", label: "Heat pump and electric heat", parts: [{ class: "hvac", label: "Heat pump compressors", factor: 1, cite: [clauseCite(nec, "220.82(C)(3)", "heat pump compressor at 100%")] }, { class: "heating", label: "Electric heat", factor: 0.65, cite: [clauseCite(nec, "220.82(C)(3) and (C)(4)", "electric space heating at 65%")] }] },
          { key: "cooling", label: "Air conditioning", parts: [{ class: "cooling", label: "Air conditioning", factor: 1, cite: [clauseCite(nec, "220.82(C)(1)", "air conditioning and cooling at 100%")] }] },
        ],
        cite: [clauseCite(nec, "220.82(C)", "the largest of the heating and air-conditioning selections")],
      },
    ],
    unlisted: { rule: "full", key: "unlisted", label: "Other (no rule in this profile)", cite: [general] },
  };
}
