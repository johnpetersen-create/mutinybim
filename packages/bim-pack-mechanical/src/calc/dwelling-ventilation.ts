// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { childrenOf, measureSelectedSpaceAreas, spaceLabel, type ModelState, type Space } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { z } from "zod";

/**
 * `mech.dwelling_ventilation`: the continuous outdoor airflow ASHRAE 62.2-2022
 * asks of one dwelling unit, before any credit (Section 4.1.1, with the
 * occupant rule of 4.1.3). It is not a 62.2 compliance check.
 *
 * What the basis rests on. The equations and the occupant rule were read in
 * ASHRAE's published text of an earlier edition (62.2-2013). ASHRAE lists the
 * addenda that turned 62.2-2019 into 62.2-2022, and none of them revises
 * either one. ASHRAE's 2022 interpretation and addenda still cite both
 * sections for the same purpose. The 2022 text of the two sections was not
 * read, so every result says so.
 *
 * The I-P and SI equations are both printed in the standard and aren't exact
 * conversions of each other (SI comes out up to 2% lower). The unit system
 * picks the equation, and neither answer is converted into the other.
 *
 * Bedrooms and which spaces make up the dwelling are always given. Room names
 * are never read for them.
 */

const EDITION = "2022";
const EQUATIONS = {
  ip: { area: "ft2", flow: "cfm", perArea: 0.03, perPerson: 7.5, clause: "4.1.1, I-P equation", areaWord: "ft²", flowWord: "cfm" },
  si: { area: "m2", flow: "L/s", perArea: 0.15, perPerson: 3.5, clause: "4.1.1, SI equation", areaWord: "m²", flowWord: "L/s" },
} as const;


const UNSUPPORTED = {
  infiltration_credit: "An infiltration credit isn't calculated. It needs a blower door test, and who may take it depends on how the dwelling is attached to others.",
  filtration_credit: "A filtration credit isn't calculated. Addendum a to 62.2-2022 changed which filters qualify.",
  intermittent_or_variable_operation: "Only continuous operation is calculated. Intermittent or variable operation has its own rules.",
  energy_recovery_adjustment: "The airflow isn't changed for an energy recovery ventilator. No such multiplier was found in the rule this uses.",
  indoor_air_quality_procedure: "The indoor air quality procedure of addendum c isn't calculated.",
  existing_building_path: "The existing building path isn't calculated.",
} as const;
type Adjustment = keyof typeof UNSUPPORTED;
const ADJUSTMENTS = Object.keys(UNSUPPORTED) as [Adjustment, ...Adjustment[]];

export const dwellingVentilationInput = z
  .object({
    edition: z.literal(EDITION).describe("Edition of ASHRAE 62.2. Only 2022 is offered. Confirm it is the one adopted or specified for the project."),
    unit_system: z.enum(["ip", "si"]).describe("Which of the standard's two equations to use. ip: ft² and cfm. si: m² and L/s. They differ by up to 2%."),
    bedrooms: z.number().int().min(0).max(30).optional().describe("Bedrooms in the dwelling. 0 for a studio, which the standard counts as 1. Leave it out only if unknown: the airflow is then not calculated."),
    floor_area_ft2: z.number().positive().max(1_000_000).optional().describe("The dwelling's floor area as 62.2 defines it. Give this, floor_area_m2 or space_ids."),
    floor_area_m2: z.number().positive().max(100_000).optional(),
    space_ids: z.array(z.string().min(1).max(200)).min(1).max(200).optional().describe("The model spaces that make up this one dwelling. A space inside another one listed is counted once, through the outer space."),
    occupants: z.number().int().min(1).max(200).optional().describe("People known to live there. More than bedrooms + 1 raises the airflow. Fewer never lowers it here."),
    adjustments: z.array(z.enum(ADJUSTMENTS)).max(ADJUSTMENTS.length).default([]).describe("Credits or methods wanted. None is supported: naming one stops the calculation and says why."),
  })
  .strict();

export type DwellingVentilationInput = z.output<typeof dwellingVentilationInput>;

export interface DwellingSpaceArea {
  readonly id: string;
  readonly label: string;
  readonly areaM2: number | null;
  /** The listed space this one sits inside. Its area is already in that space's. */
  readonly insideId: string | null;
}

export interface DwellingVentilationResult {
  readonly status: "calculated" | "incomplete" | "unsupported";
  readonly standard: string;
  readonly unitSystem: DwellingVentilationInput["unit_system"];
  /** In the equation's own unit, ft² or m². */
  readonly floorArea: number | null;
  readonly spaces: readonly DwellingSpaceArea[];
  readonly bedroomsGiven: number | null;
  /** At least 1. */
  readonly bedroomsCounted: number | null;
  /** Bedrooms counted + 1, or the known occupants when that is more. */
  readonly people: number | null;
  readonly areaAirflow: number | null;
  readonly peopleAirflow: number | null;
  /** cfm or L/s, not rounded. */
  readonly airflow: number | null;
  readonly missing: readonly string[];
  readonly unsupported: readonly string[];
  readonly notes: readonly string[];
}

interface Findings {
  readonly missing: string[];
  readonly notes: string[];
}

/** The listed spaces, with each square foot in the total once. */
function readSpaces(model: ModelState, ids: readonly string[], out: Findings): readonly DwellingSpaceArea[] {
  const { elements } = model;
  const listed = new Set(ids);
  if (listed.size !== ids.length) out.missing.push("each space once in space_ids");
  const spaces: Space[] = [];
  for (const id of listed) {
    const el = elements[id];
    if (el?.kind === "space") spaces.push(el);
    else out.missing.push(`space_ids: ${id} isn't a space in this model`);
  }
  const measured = measureSelectedSpaceAreas(elements, spaces);
  out.missing.push(...measured.problems);
  const rows = measured.rows.map(({ space, areaM2, insideId }) => ({ id: space.id, label: spaceLabel(space), areaM2, insideId }));
  const outer = measured.rows.filter((r) => r.insideId === null).map((r) => r.space);
  const parents = new Set(outer.flatMap((s) => (s.parentId === undefined ? [] : [s.parentId])));
  for (const parentId of parents) {
    const parent = elements[parentId];
    const left = childrenOf(elements, parentId).filter((c) => !listed.has(c.id));
    if (parent?.kind === "space" && left.length) out.notes.push(`${spaceLabel(parent)} also holds ${left.map((c) => c.name || c.id).join(", ")}, not listed here. Add them if they are part of this dwelling.`);
  }
  return rows;
}

export function dwellingVentilation(input: DwellingVentilationInput, model: ModelState | null): DwellingVentilationResult {
  const out: Findings = { missing: [], notes: [] };
  const eq = EQUATIONS[input.unit_system];
  const areas = [input.floor_area_ft2, input.floor_area_m2, input.space_ids].filter((a) => a !== undefined).length;
  if (areas === 0) out.missing.push("the floor area: floor_area_ft2, floor_area_m2 or space_ids");
  if (areas > 1) out.missing.push("only one of floor_area_ft2, floor_area_m2 and space_ids");
  if (input.space_ids && !model) out.missing.push("the model the spaces are in");
  const spaces = input.space_ids && model ? readSpaces(model, input.space_ids, out) : [];

  let floorArea: number | null = null;
  if (!out.missing.length) {
    if (input.floor_area_ft2 !== undefined) floorArea = convert(input.floor_area_ft2, "ft2", eq.area);
    else if (input.floor_area_m2 !== undefined) floorArea = convert(input.floor_area_m2, "m2", eq.area);
    else floorArea = convert(spaces.reduce((sum, s) => sum + (s.insideId === null ? (s.areaM2 ?? 0) : 0), 0), "m2", eq.area);
  }
  if (input.bedrooms === undefined) out.missing.push("bedrooms. Give 0 for a studio");
  const bedroomsCounted = input.bedrooms === undefined ? null : Math.max(1, input.bedrooms);
  const assumed = bedroomsCounted === null ? null : bedroomsCounted + 1;
  const people = assumed === null ? null : Math.max(assumed, input.occupants ?? 0);
  if (assumed !== null) {
    if (input.occupants === undefined) out.notes.push(`The rate assumes ${assumed} people. If more are known to live there, give occupants.`);
    else if (input.occupants < assumed) out.notes.push(`${input.occupants} occupants is fewer than the ${assumed} the rate assumes. Using fewer takes the approval of the authority having jurisdiction, so it isn't applied.`);
  }
  if (input.space_ids) out.notes.push("The floor area is the area inside the listed spaces' outlines. 62.2 has its own floor area definition, so compare the two.");

  const unsupported = [...new Set(input.adjustments)].map((a) => UNSUPPORTED[a]);
  const ready = !unsupported.length && !out.missing.length && floorArea !== null && people !== null;
  const areaAirflow = ready && floorArea !== null ? eq.perArea * floorArea : null;
  const peopleAirflow = ready && people !== null ? eq.perPerson * people : null;
  return {
    status: unsupported.length ? "unsupported" : ready ? "calculated" : "incomplete",
    standard: `ASHRAE 62.2-${EDITION}`,
    unitSystem: input.unit_system,
    floorArea, spaces,
    bedroomsGiven: input.bedrooms ?? null, bedroomsCounted, people,
    areaAirflow, peopleAirflow,
    airflow: areaAirflow === null || peopleAirflow === null ? null : areaAirflow + peopleAirflow,
    missing: out.missing, unsupported, notes: out.notes,
  };
}

const RESULT_WORDS: Readonly<Record<DwellingVentilationResult["status"], string>> = { calculated: "Calculated", incomplete: "Not calculated: inputs missing", unsupported: "Not calculated: not supported" };
const SOURCE_NOTE = "cross-checked with ASHRAE's 62.2-2013 text, addenda and interpretations; the 2022 text of this section wasn't read";
const code = (clause: string): Citation => ({ source: "code", code: "ASHRAE 62.2", edition: EDITION, clause, detail: SOURCE_NOTE, text: `ASHRAE 62.2-${EDITION} ${clause} (${SOURCE_NOTE})` });
const GIVEN = methodCite("Given", "input value");
const FROM_SPACES = methodCite("Model", "area inside the listed spaces' outlines, each counted once");

export const DWELLING_VENTILATION_LIMITS =
  "This is one airflow, not a 62.2 compliance check. Kitchen and bathroom exhaust are separate requirements. The installed airflow must be measured, and the system type, controls, filters, sound and air sealing have their own rules. For nontransient dwelling units.";

export const dwellingVentilationCalc = defineCalc({
  id: "mech.dwelling_ventilation",
  version: "1.0.0",
  domain: "mechanical",
  title: "Whole-dwelling ventilation airflow (ASHRAE 62.2-2022)",
  summary:
    "The continuous outdoor airflow for one dwelling unit from its floor area and bedrooms, by ASHRAE 62.2-2022 Section 4.1.1, before any credit. Give the floor area, or list the spaces that make up the dwelling: a room inside another listed space is counted once. Give the bedrooms, 0 for a studio. They are never read from room names. More occupants than the rate assumes raise it. Infiltration and filtration credits, intermittent operation and energy recovery adjustments aren't supported, and asking for one stops the calculation. Kitchen and bathroom exhaust are separate. Not a compliance check, and not for spaces that ASHRAE 62.1 or the mechanical code covers. The rule was cross-checked with ASHRAE's published addenda and interpretations, not read in the 2022 text.",
  codeFamily: null,
  needsModel: true,
  modelKinds: ["space", "room", "level"],
  input: dwellingVentilationInput,
  example: { edition: EDITION, unit_system: "ip", floor_area_ft2: 1000, bedrooms: 2 },
  run: (input, ctx) => {
    const r = dwellingVentilation(input, ctx.model ?? null);
    const eq = EQUATIONS[input.unit_system];
    const rate = code(eq.clause);
    const occupants = code("4.1.3");
    const areaCite = input.space_ids ? FROM_SPACES : GIVEN;
    const value = (key: string, label: string, v: number | null, unit: CalcValue["unit"], cite: readonly Citation[]): CalcValue => ({ key, label, value: v === null ? null : round(v, 4), unit, cite: [...cite] });
    const values: CalcValue[] = [
      { key: "result", label: "Result", value: RESULT_WORDS[r.status], unit: null, cite: [rate] },
      { key: "standard", label: "Standard", value: r.standard, unit: null, cite: [rate] },
      value("floor_area", "Floor area", r.floorArea, eq.area, [areaCite]),
      value("bedrooms", "Bedrooms", r.bedroomsGiven, null, [GIVEN]),
      value("bedrooms_counted", "Bedrooms counted", r.bedroomsCounted, null, [rate]),
      value("people", "People the rate is for", r.people, null, [rate, occupants]),
      value("area_airflow", "Airflow for floor area", r.areaAirflow, eq.flow, [rate]),
      value("people_airflow", "Airflow for people", r.peopleAirflow, eq.flow, [rate, occupants]),
      value("airflow", "Whole-dwelling airflow, continuous", r.airflow, eq.flow, [rate, occupants]),
    ];
    const steps: CalcStep[] = r.spaces.map((s) => ({
      label: s.label,
      detail: s.insideId !== null ? `inside ${r.spaces.find((o) => o.id === s.insideId)?.label ?? s.insideId}, already counted` : s.areaM2 === null ? "not drawn" : `${round(convert(s.areaM2, "m2", eq.area), 2)} ${eq.areaWord}`,
      cite: [FROM_SPACES],
    }));
    if (r.bedroomsGiven === 0) steps.push({ label: "Studio", detail: "counted as 1 bedroom", cite: [rate] });
    if (r.floorArea !== null && r.people !== null && r.airflow !== null) {
      steps.push({
        label: "Whole-dwelling airflow",
        detail: `${eq.perArea} × ${round(r.floorArea, 2)} ${eq.areaWord} + ${eq.perPerson} × ${r.people} people = ${round(r.airflow, 2)} ${eq.flowWord}`,
        cite: [rate, occupants],
      });
    }
    const issues: CalcIssue[] = [];
    for (const message of r.unsupported) issues.push({ severity: "error", message, cite: [rate] });
    if (r.missing.length) issues.push({ severity: "error", message: `Not calculated. Still to give: ${r.missing.join("; ")}.`, cite: [rate] });
    for (const message of r.notes) issues.push({ severity: "warning", message, cite: [rate] });
    issues.push({ severity: "info", message: DWELLING_VENTILATION_LIMITS, cite: [rate] });
    return { values, steps, issues, detail: r };
  },
});
