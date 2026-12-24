// SPDX-License-Identifier: Apache-2.0
import { defineCalc, fToC, ftToM, methodCite, q, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { airProperties } from "../../routing/pressure";
import { airflowAtStatic, fabricDuctFlow, FabricDuctRefusal, type FabricDuctBody, type FabricDuctFlow, type FabricOutletRow } from "./flow";
import { buoyancyFactor, jetStopsAt, jetThrow, jetVelocity, offDownDeg, rowThrow, rowVelocity, throwNeeded, type Jet, type RowJets } from "./jets";

/**
 * `mech.fabric_duct_airflow`: the airflow out of every outlet of a fabric
 * duct, the static pressure along it, and what the jets do in the room.
 * `mech.fabric_duct_outlets`: the reverse, the outlets a static pressure needs.
 * The arithmetic is in flow.ts and jets.ts. No coefficient is built in: each
 * one comes with its source, or is marked as assumed and named in the result.
 */

const CITES = {
  layout: methodCite("Outlets as entered", "centered in equal bays along each row's stretch of duct"),
  stated: methodCite("Inputs as entered", "coefficients marked assumed: true, and static regain when left out"),
  orifice: methodCite("Orifice flow", "Q = Cd x A x sqrt(2 x static pressure / air density)", "each outlet at the static pressure beside it"),
  friction: methodCite("ASHRAE Handbook—Fundamentals (2025), ch. 21 Duct Design", "Eqs. (18) and (19), Darcy with Colebrook"),
  regain: methodCite("ASHRAE Handbook—Fundamentals (2025), ch. 21 Duct Design", "Eq. (41), static regain", "as air leaves and the duct slows down"),
  cloth: methodCite("ASHRAE Handbook—HVAC Applications (2023), ch. 58 Room Air Distribution", "Eq. (13), airflow through porous cloth"),
  design: methodCite("ASHRAE Handbook—HVAC Applications (2023), ch. 58 Room Air Distribution", "Air Dispersion Systems, sizing and inflation"),
  position: methodCite("ASHRAE Handbook—HVAC Applications (2023), ch. 58 Room Air Distribution", "Eq. (15), distance from the duct along an angled jet"),
  jet: methodCite("ASHRAE Handbook—Fundamentals (2025), ch. 20 Space Air Diffusion", "Eqs. (4) and (5), centerline speed and throw", "30% off a throw to 50 fpm or less"),
  merged: methodCite("Jiang, Ma and Cheng (2023), Applied Sciences 13, 4143", "Eqs. (3) to (5), parallel jets added by momentum"),
  buoyancy: methodCite("Li, Zhang, Zhivov and Christianson (1993), ASHRAE Transactions 99(1)", "Eqs. (5) and (6), warm or cool vertical jet"),
};

const text = z.string().trim().min(1).max(300);
/** A coefficient with where it comes from, or an explicit admission that nobody has looked it up. */
const sourced = (value: z.ZodNumber) =>
  z.object({ value, source: text.optional().describe("The test report, catalog page or published table it comes from."), assumed: z.literal(true).optional().describe("Set instead of source when the value is a placeholder. The result names it.") }).strict()
    .refine((v) => (v.source !== undefined) !== (v.assumed === true), { message: "Give the source of this value, or assumed: true when it hasn't been confirmed, not both." });

const coefficient = sourced(z.number().min(0.3).max(1));
const clock = z.number().gt(0).max(12).describe("Clock position looking from the inlet to the closed end: 6 is straight down, 3 and 9 are the sides, 12 is up.");
/** The most this calculation takes. Both directions read these, so a reverse answer is always an input the forward one accepts. */
const MAX_OUTLETS = 4000;
const MAX_OUTLET_IN = 24;
const MAX_ROWS = 24;
/** Outlet sizes are answered to this, and holes closer than TOUCH_IN to touching count as touching. */
const SIZE_STEP_IN = 0.0001;
const TOUCH_IN = 1e-6;

const ductFields = {
  diameter_in: z.number().positive().max(120),
  length_ft: z.number().positive().max(1000).describe("From the inlet to the closed end."),
  cfm: z.number().positive().max(200_000),
  roughness_ft: sourced(z.number().min(0).max(0.05)).describe("Absolute roughness, ft. ASHRAE HVAC Applications (2023) ch. 58 gives 0.0004 with no internal frame and 0.0056 with one, for one coated polyester duct."),
  static_regain: sourced(z.number().min(0).max(1)).optional().describe("Part of the lost velocity pressure that returns as static pressure. Left out: 1, no loss where air leaves, named as assumed."),
  cloth: sourced(z.number().min(0).max(100)).optional().describe("Cloth permeability, CFM per ft² at 0.5 in. w.g. Leave out for cloth that passes no air."),
  altitude_ft: z.number().min(-1000).max(15_000).default(0),
  air_temp_f: z.number().min(-40).max(250).default(68).describe("Air inside the duct."),
};

const jet = z.object({
  constant: sourced(z.number().min(1).max(10)).describe("The outlet's centerline velocity constant K."),
  area: z.enum(["free", "effective"]).describe("The area that constant was published with: the open hole (free), or Cd times the hole (effective)."),
  temperature_constant: sourced(z.number().min(0.5).max(10)).optional().describe("The jet's temperature decay constant K2. Needed for cool and warm air."),
}).strict();

const rowInput = z.object({
  name: text.optional(),
  clock,
  outlet: z.enum(["orifice", "nozzle", "micro_perforation"]),
  diameter_in: z.number().positive().max(MAX_OUTLET_IN),
  discharge_coefficient: coefficient,
  count: z.number().int().min(1).max(MAX_OUTLETS).optional(),
  spacing_in: z.number().positive().max(1200).optional(),
  start_ft: z.number().min(0).optional().describe("Where the row's stretch starts, from the inlet. Left out: at the inlet."),
  end_ft: z.number().positive().optional().describe("Where it stops. Left out: at the closed end. Outlets sit centered in equal bays."),
  jet: jet.optional(),
}).strict().refine((r) => (r.count === undefined) !== (r.spacing_in === undefined), { message: "Give count or spacing_in, not both." });

const airflowInput = z.object({
  ...ductFields,
  static_in_wc: z.number().positive().max(10).optional().describe("Static pressure available at the inlet, to compare with what the outlets need."),
  rows: z.array(rowInput).max(MAX_ROWS),
  terminal_velocity_fpm: z.number().min(20).max(500).optional().describe("The speed throw is measured to."),
  bottom_height_ft: z.number().positive().max(200).optional().describe("Bottom of the duct above the floor."),
  speed_at_height_ft: z.number().min(0).max(100).optional().describe("Height above the floor to report the air speed at, such as head height."),
  conditions: z.array(z.object({ name: text, supply_f: z.number().min(30).max(200), room_f: z.number().min(30).max(120) }).strict()).max(6).default([]),
}).strict();

const sizingInput = z.object({
  ...ductFields,
  static_in_wc: z.number().positive().max(10).describe("Static pressure available at the inlet."),
  clocks: z.array(clock).min(1).max(MAX_ROWS).describe("One row of equal outlets at each position."),
  discharge_coefficient: coefficient,
  outlet_diameter_in: z.number().positive().max(MAX_OUTLET_IN).optional().describe("Give this to find the number of outlets."),
  outlets_per_row: z.number().int().min(1).max(MAX_OUTLETS).optional().describe("Give this to find the outlet size."),
  start_ft: z.number().min(0).optional(),
  end_ft: z.number().positive().optional(),
}).strict().refine((v) => (v.outlet_diameter_in === undefined) !== (v.outlets_per_row === undefined), { message: "Give outlet_diameter_in to find the number of outlets, or outlets_per_row to find their size." });

type Sourced = { readonly value: number; readonly source?: string | undefined; readonly assumed?: true | undefined };

export interface FabricDuctOutletDetail {
  readonly atFt: number;
  readonly staticInWc: number;
  readonly cfm: number;
  readonly velocityFpm: number;
}
export interface FabricDuctConditionDetail {
  readonly name: string;
  /** One outlet on its own at the stated height. Null when there is no published equation for this row, or no height. */
  readonly speedAtHeightFpm: number | null;
  /** Where a jet blown against buoyancy stops, along the jet. Null when buoyancy helps it. */
  readonly stopsAtFt: number | null;
}
export interface FabricDuctRowDetail {
  readonly name: string;
  readonly clock: number;
  readonly outlet: "orifice" | "nozzle" | "micro_perforation";
  readonly diameterIn: number;
  readonly count: number;
  readonly spacingIn: number;
  readonly cfm: number;
  readonly minCfm: number;
  readonly maxCfm: number;
  /** Largest less smallest outlet, over the average. */
  readonly unevennessPct: number;
  readonly outlets: readonly FabricDuctOutletDetail[];
  readonly oneOutletThrowFt: number | null;
  readonly rowThrowFt: number | null;
  /** Along the jet from the bottom of the duct to the stated height. */
  readonly distanceToHeightFt: number | null;
  readonly oneOutletSpeedAtHeightFpm: number | null;
  readonly rowSpeedAtHeightFpm: number | null;
  readonly conditions: readonly FabricDuctConditionDetail[];
}
export interface FabricDuctDetail {
  readonly inletStaticInWc: number;
  readonly endStaticInWc: number;
  readonly averageStaticInWc: number;
  readonly inletVelocityFpm: number;
  readonly inletVelocityPressureInWc: number;
  readonly outletCfm: number;
  readonly clothCfm: number;
  readonly unevennessPct: number;
  readonly airflowAtStaticCfm: number | null;
  readonly rows: readonly FabricDuctRowDetail[];
  readonly profile: FabricDuctFlow["profile"];
  /** Coefficients nobody has confirmed, in words. */
  readonly assumed: readonly string[];
}
export interface FabricDuctSizingDetail {
  readonly outletsPerRow: number;
  readonly outletCount: number;
  readonly outletDiameterIn: number;
  /** Rounded, for reading. outletsPerRow is what lays the row out again. */
  readonly spacingIn: number;
  /** What this layout needs at the inlet. */
  readonly inletStaticInWc: number;
  readonly unevennessPct: number;
  readonly assumed: readonly string[];
}

/** Collects each coefficient's citation, or its place on the assumed list. */
class Basis {
  readonly assumed: string[] = [];
  readonly cites: Citation[] = [];
  use(what: string, v: Sourced, unit = ""): number {
    if (v.source === undefined) this.assumed.push(`${what}: ${v.value}${unit}`);
    else this.cites.push(methodCite(what, `${v.value}${unit}`, v.source));
    return v.value;
  }
  issues(): CalcIssue[] {
    return this.assumed.map((a) => ({ severity: "warning", message: `Assumed, not confirmed: ${a}. Replace it with the manufacturer's tested value.`, cite: [] }));
  }
}

function bodyOf(input: z.output<z.ZodObject<typeof ductFields>>, basis: Basis): FabricDuctBody {
  return {
    diameterIn: input.diameter_in,
    lengthFt: input.length_ft,
    roughnessFt: basis.use("Duct roughness", input.roughness_ft, " ft"),
    regain: basis.use("Static regain", input.static_regain ?? { value: 1, assumed: true }),
    permeabilityCfmFt2: input.cloth ? basis.use("Cloth permeability", input.cloth, " CFM/ft² at 0.5 in. w.g.") : 0,
    air: airProperties(ftToM(q(input.altitude_ft, "ft")), fToC(input.air_temp_f)),
  };
}

interface Stretch {
  readonly name: string;
  readonly clock: number;
  readonly diameterIn: number;
  readonly count?: number | undefined;
  readonly spacingIn?: number | undefined;
  readonly startFt?: number | undefined;
  readonly endFt?: number | undefined;
}
/** A stretch of duct from the inlet, checked to be on the duct and the right way round. */
function stretchOf(s: Pick<Stretch, "name" | "startFt" | "endFt">, duct: FabricDuctBody): { readonly start: number; readonly inches: number } {
  const start = s.startFt ?? 0;
  const end = s.endFt ?? duct.lengthFt;
  if (start >= duct.lengthFt) throw new FabricDuctRefusal(`${s.name} starts past the duct: ${start} ft on a duct ${duct.lengthFt} ft long.`);
  if (end > duct.lengthFt + 1e-9) throw new FabricDuctRefusal(`${s.name} ends past the duct: ${end} ft on a duct ${duct.lengthFt} ft long.`);
  if (end <= start) throw new FabricDuctRefusal(`${s.name} starts at ${start} ft and stops at ${end} ft. Its end must be farther from the inlet than its start.`);
  return { start, inches: (end - start) * 12 };
}

/** Outlet positions centered in equal bays over the row's stretch of duct. */
function layOut(s: Stretch, duct: FabricDuctBody): { positionsFt: number[]; spacingIn: number } {
  const { start, inches } = stretchOf(s, duct);
  if (s.diameterIn >= duct.diameterIn) throw new FabricDuctRefusal(`${s.name}: each outlet must be smaller than the duct (${s.diameterIn} in. on a ${duct.diameterIn} in. duct).`);
  const count = s.count ?? Math.floor(inches / (s.spacingIn ?? inches) + 1e-9);
  if (count < 1) throw new FabricDuctRefusal(`${s.name}: no outlet fits in ${round(inches / 12, 2)} ft at that spacing.`);
  if (count > MAX_OUTLETS) throw new FabricDuctRefusal(`${s.name} has ${count} outlets. This calculation takes up to ${MAX_OUTLETS}.`);
  const spacingIn = s.spacingIn ?? inches / count;
  if (spacingIn < s.diameterIn - TOUCH_IN) throw new FabricDuctRefusal(`${s.name}: the outlets overlap. ${count} at ${round(spacingIn, 2)} in. apart are each ${s.diameterIn} in. across.`);
  const lead = (inches - spacingIn * (count - 1)) / 2;
  return { positionsFt: Array.from({ length: count }, (_, i) => start + (lead + i * spacingIn) / 12), spacingIn };
}

/** Around the cloth between two clock positions, the short way, so 11:30 and 12:30 are an hour apart. */
function aroundIn(a: number, b: number, ductIn: number): number {
  const hours = Math.abs(a - b);
  return (Math.min(hours, 12 - hours) / 12) * Math.PI * ductIn;
}

/** The two closest positions of two ascending lists, in one pass over both. */
function closest(a: readonly number[], b: readonly number[]): { readonly apart: number; readonly at: number } {
  let best = { apart: Infinity, at: 0 };
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const [p, r] = [a[i] ?? 0, b[j] ?? 0];
    if (Math.abs(p - r) < best.apart) best = { apart: Math.abs(p - r), at: p };
    if (p < r) i++;
    else j++;
  }
  return best;
}

/**
 * Every row's outlets, within the limits and with no two holes on top of each
 * other. Holes in different rows are measured on the cloth laid flat: along the
 * duct and around it. The gap around is the same for a whole pair of rows, so
 * only their closest pair along the duct has to be checked.
 */
function layOutRows<R extends Stretch>(rows: readonly R[], duct: FabricDuctBody): (R & { readonly positionsFt: number[]; readonly spacingIn: number })[] {
  const laid = rows.map((r) => ({ ...r, ...layOut(r, duct) }));
  const total = laid.reduce((n, r) => n + r.positionsFt.length, 0);
  if (total > MAX_OUTLETS) throw new FabricDuctRefusal(`This duct has ${total} outlets. This calculation takes up to ${MAX_OUTLETS}.`);
  laid.forEach((a, i) => {
    for (const b of laid.slice(i + 1)) {
      const need = (a.diameterIn + b.diameterIn) / 2;
      const around = aroundIn(a.clock, b.clock, duct.diameterIn);
      if (around >= need - TOUCH_IN) continue;
      const near = closest(a.positionsFt, b.positionsFt);
      const apart = Math.hypot(near.apart * 12, around);
      if (apart < need - TOUCH_IN) {
        throw new FabricDuctRefusal(`${a.name} and ${b.name} overlap: near ${round(near.at, 1)} ft from the inlet their outlets are ${round(apart, 2)} in. apart, center to center, and need ${round(need, 2)} in. Move one row to another clock position, or give the rows separate stretches of duct.`);
      }
    }
  });
  return laid;
}

/** The smallest whole number that passes, given that `most` does and that anything above one that passes does too. */
function smallest(most: number, passes: (n: number) => boolean): number {
  let no = 0;
  let yes = most;
  while (yes - no > 1) {
    const mid = Math.floor((no + yes) / 2);
    if (passes(mid)) yes = mid;
    else no = mid;
  }
  return yes;
}

const spread = (cfm: readonly number[]): { min: number; max: number; pct: number } => {
  const min = cfm.reduce((a, b) => Math.min(a, b), Infinity);
  const max = cfm.reduce((a, b) => Math.max(a, b), 0);
  const total = cfm.reduce((a, b) => a + b, 0);
  return { min, max, pct: total > 0 ? ((max - min) / (total / cfm.length)) * 100 : 0 };
};

/** Turns a layout the method can't answer into the calc's own refusal, with no numbers beside it. */
function refusing<D>(work: () => CalcOutput<D | null>): CalcOutput<D | null> {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof FabricDuctRefusal)) throw error;
    return { values: [], steps: [], issues: [{ severity: "error", message: error.message, cite: [] }], detail: null };
  }
}

const inWc = (v: number) => `${round(v, 3)} in. w.g.`;

function ductIssues(flow: FabricDuctFlow): CalcIssue[] {
  const out: CalcIssue[] = [];
  if (flow.inletStaticInWc < 1.3 * flow.inletVelocityPressureInWc) {
    out.push({ severity: "warning", message: `The inlet static pressure (${inWc(flow.inletStaticInWc)}) is less than 1.3 times the velocity pressure there (${inWc(flow.inletVelocityPressureInWc)}), so the duct may not stay inflated. Use fewer or smaller outlets, or a larger duct.`, cite: [CITES.design] });
  }
  if (flow.inletVelocityFpm > 1600) {
    out.push({ severity: "warning", message: `The inlet velocity is ${round(flow.inletVelocityFpm, 0)} fpm. The Handbook recommends 1600 fpm at most for a straight fabric duct.`, cite: [CITES.design] });
  }
  return out;
}

export const fabricDuctAirflow = defineCalc({
  id: "mech.fabric_duct_airflow",
  version: "1.0.0",
  domain: "mechanical",
  title: "Fabric duct airflow, static pressure and throw",
  summary: "A fabric (textile) duct, or any round duct that delivers air along its length through orifices, nozzles, micro-perforation or porous cloth. Solves the airflow and velocity of every outlet and the static pressure along the duct, with friction and static regain, so the outlets add up to the inlet airflow. Reports the static pressure needed, how uneven the outlets are, throw, and the air speed at a height for room-temperature, cool and warm air. Coefficients are inputs with a source; assumed ones are named in the result.",
  codeFamily: null,
  needsModel: false,
  input: airflowInput,
  example: {
    diameter_in: 20, length_ft: 40, cfm: 1500, static_in_wc: 0.5,
    roughness_ft: { value: 0.0004, source: "ASHRAE HVAC Applications (2023) ch. 58, no internal frame" },
    rows: [5, 7].map((at) => ({ clock: at, outlet: "orifice" as const, diameter_in: 2, discharge_coefficient: { value: 0.65, assumed: true as const }, count: 36, jet: { constant: { value: 6, assumed: true as const }, area: "free" as const } })),
    terminal_velocity_fpm: 50, bottom_height_ft: 14, speed_at_height_ft: 6,
  },
  run: (input): CalcOutput<FabricDuctDetail | null> => refusing(() => {
    const basis = new Basis();
    const duct = bodyOf(input, basis);
    const issues: CalcIssue[] = [];
    const rows = layOutRows(input.rows.map((r, i) => ({
      input: r, name: r.name ?? `Row ${i + 1} (${r.clock} o'clock)`, clock: r.clock,
      diameterIn: r.diameter_in, count: r.count, spacingIn: r.spacing_in, startFt: r.start_ft, endFt: r.end_ft,
    })), duct).map((r) => ({ ...r, cd: basis.use(`${r.name} discharge coefficient`, r.input.discharge_coefficient) }));
    const total = rows.reduce((n, r) => n + r.positionsFt.length, 0);
    const holes: FabricOutletRow[] = rows.map((r) => ({ positionsFt: r.positionsFt, diameterIn: r.input.diameter_in, cd: r.cd }));
    const flow = fabricDuctFlow(duct, holes, input.cfm);
    issues.push(...ductIssues(flow));

    const toFpm = input.terminal_velocity_fpm;
    const bottomFt = input.bottom_height_ft;
    const atFt = input.speed_at_height_ft;
    const rowDetails = rows.map((r, i): FabricDuctRowDetail => {
      const outlets = flow.outlets.filter((o) => o.row === i).map(({ atFt: x, staticInWc, cfm, velocityFpm }) => ({ atFt: round(x, 3), staticInWc: round(staticInWc, 4), cfm: round(cfm, 3), velocityFpm: round(velocityFpm, 1) }));
      const flows = flow.outlets.filter((o) => o.row === i).map((o) => o.cfm);
      const { min, max, pct } = spread(flows);
      const spec = r.input.jet;
      const base = {
        name: r.name, clock: r.input.clock, outlet: r.input.outlet, diameterIn: r.input.diameter_in, count: outlets.length, spacingIn: round(r.spacingIn, 3),
        cfm: round(flows.reduce((a, b) => a + b, 0), 1), minCfm: round(min, 2), maxCfm: round(max, 2), unevennessPct: round(pct, 1), outlets,
      };
      const none = { oneOutletThrowFt: null, rowThrowFt: null, distanceToHeightFt: null, oneOutletSpeedAtHeightFpm: null, rowSpeedAtHeightFpm: null, conditions: input.conditions.map((c) => ({ name: c.name, speedAtHeightFpm: null, stopsAtFt: null })) };
      if (r.input.outlet === "micro_perforation") {
        if (toFpm !== undefined || atFt !== undefined) issues.push({ severity: "info", message: `${r.name}: no throw or air speed for micro-perforation. Its many small jets blend at the cloth, which these jet equations don't cover. Use the manufacturer's data.`, cite: [] });
        return { ...base, ...none };
      }
      if (!spec) {
        if (toFpm !== undefined || atFt !== undefined || input.conditions.length > 0) issues.push({ severity: "warning", message: `${r.name}: no throw or air speed, because it has no jet constant. Add jet with the outlet's K and its source.`, cite: [] });
        return { ...base, ...none };
      }
      const k = basis.use(`${r.name} jet constant K`, spec.constant);
      const areaFt2 = ((Math.PI * r.input.diameter_in ** 2) / 4 / 144) * (spec.area === "effective" ? r.cd : 1);
      const jets: RowJets = { positionsFt: r.positionsFt, jets: flows.map((cfm): Jet => ({ cfm, areaFt2, k })) };
      const strongest: Jet = { cfm: max, areaFt2, k };
      const distance = bottomFt !== undefined && atFt !== undefined ? throwNeeded(r.input.clock, bottomFt, atFt) : null;
      if (atFt !== undefined && distance === null) {
        issues.push({ severity: "info", message: bottomFt === undefined ? `${r.name}: give bottom_height_ft for the air speed at ${atFt} ft.` : bottomFt <= atFt ? `${r.name}: the bottom of the duct is not above ${atFt} ft.` : `${r.name}: no air speed at ${atFt} ft. These outlets blow sideways or up, and no straight path reaches that height.`, cite: [CITES.position] });
      }
      const merged = distance === null ? null : rowVelocity(jets, distance);
      const alone = distance === null ? null : jetVelocity(strongest, distance);
      const vertical = offDownDeg(r.input.clock) < 1 || offDownDeg(r.input.clock) > 179;
      const k2 = spec.temperature_constant && input.conditions.length > 0 ? basis.use(`${r.name} temperature constant K2`, spec.temperature_constant) : null;
      if (input.conditions.length > 0 && !vertical) issues.push({ severity: "info", message: `${r.name}: warm and cool air are only worked out for outlets pointing straight down or up. No published equation was found for an angled jet, so ask the manufacturer.`, cite: [CITES.buoyancy] });
      else if (input.conditions.length > 0 && k2 === null) issues.push({ severity: "warning", message: `${r.name}: warm and cool air need the jet's temperature constant K2, with its source.`, cite: [CITES.buoyancy] });
      const conditions = input.conditions.map((c): FabricDuctConditionDetail => {
        if (!vertical || k2 === null) return { name: c.name, speedAtHeightFpm: null, stopsAtFt: null };
        const down = r.input.clock > 3 && r.input.clock < 9;
        const buoyancy = { k2, deltaF: (c.supply_f - c.room_f) * (down ? -1 : 1), meanR: (c.supply_f + c.room_f) / 2 + 459.67 };
        const stops = jetStopsAt(strongest, buoyancy);
        if (distance === null) return { name: c.name, speedAtHeightFpm: null, stopsAtFt: stops === null ? null : round(stops, 1) };
        const factor = buoyancyFactor(strongest, distance, buoyancy);
        if (factor === null) issues.push({ severity: "warning", message: `${r.name}, ${c.name}: the air stops ${round(stops ?? 0, 1)} ft below the duct and never reaches ${atFt} ft.`, cite: [CITES.buoyancy] });
        return { name: c.name, speedAtHeightFpm: factor === null ? 0 : round(jetVelocity(strongest, distance) * factor, 0), stopsAtFt: stops === null ? null : round(stops, 1) };
      });
      if (k2 !== null && vertical && merged !== null && alone !== null && merged > alone * 1.05) {
        issues.push({ severity: "warning", message: `${r.name}: the warm and cool speeds are for one outlet on its own. Neighbouring jets merge before ${atFt} ft and make room-temperature air ${round(merged / alone, 1)} times as fast. No published equation was found for merged warm or cool jets, so confirm drafts with the manufacturer.`, cite: [CITES.merged, CITES.buoyancy] });
      }
      return {
        ...base,
        oneOutletThrowFt: toFpm === undefined ? null : round(jetThrow(strongest, toFpm), 1),
        rowThrowFt: toFpm === undefined ? null : round(rowThrow(jets, toFpm), 1),
        distanceToHeightFt: distance === null ? null : round(distance, 2),
        oneOutletSpeedAtHeightFpm: alone === null ? null : round(alone, 0),
        rowSpeedAtHeightFpm: merged === null ? null : round(merged, 0),
        conditions,
      };
    });

    const blowing = rows.filter((r) => r.input.jet && r.input.outlet !== "micro_perforation");
    const close = blowing.flatMap((a, i) => blowing.slice(i + 1).filter((b) => Math.abs(a.input.clock - b.input.clock) < 1 || Math.abs(a.input.clock - b.input.clock) > 11).map((b) => `${a.name} and ${b.name}`));
    if (close.length > 0 && (toFpm !== undefined || atFt !== undefined)) {
      issues.push({ severity: "warning", message: `${close.join("; ")} point less than an hour apart, so their jets can merge. Throw and air speed here count each row on its own and may be low.`, cite: [CITES.merged] });
    }

    const available = input.static_in_wc === undefined ? null : airflowAtStatic(duct, holes, input.static_in_wc, input.cfm);
    if (input.static_in_wc !== undefined && input.static_in_wc < flow.inletStaticInWc * 0.995) {
      issues.push({ severity: "warning", message: `This duct needs ${inWc(flow.inletStaticInWc)} at its inlet for ${input.cfm} CFM and has ${inWc(input.static_in_wc)}${available === null ? "" : `, which gives about ${round(available, 0)} CFM`}. Add outlets, make them larger or raise the static pressure.`, cite: [CITES.orifice] });
    }
    issues.push(...basis.issues());

    const outletCfm = flow.outlets.reduce((a, o) => a + o.cfm, 0);
    const uneven = rowDetails.reduce((a, r) => Math.max(a, r.unevennessPct), 0);
    const most = (pick: (r: FabricDuctRowDetail) => number | null): number | null => rowDetails.reduce<number | null>((a, r) => { const v = pick(r); return v === null ? a : Math.max(a ?? 0, v); }, null);
    const pressure = [CITES.orifice, CITES.friction, CITES.regain, ...(duct.permeabilityCfmFt2 > 0 ? [CITES.cloth] : []), ...basis.cites];
    const smallest = rowDetails.length > 0 ? rowDetails.reduce((a, r) => Math.min(a, r.minCfm), Infinity) : null;
    const values: CalcValue[] = [
      { key: "inlet_static_in_wc", label: "Static pressure needed at the inlet", value: round(flow.inletStaticInWc, 4), unit: "in_wc", cite: pressure },
      { key: "end_static_in_wc", label: "Static pressure at the closed end", value: round(flow.endStaticInWc, 4), unit: "in_wc", cite: pressure },
      { key: "average_static_in_wc", label: "Average static pressure along the duct", value: round(flow.averageStaticInWc, 4), unit: "in_wc", cite: pressure },
      { key: "inlet_velocity_fpm", label: "Velocity at the inlet", value: round(flow.inletVelocityFpm, 0), unit: "fpm", cite: [CITES.regain] },
      { key: "outlet_count", label: "Outlets", value: total, unit: "ea", cite: [CITES.layout] },
      { key: "outlet_cfm", label: "Airflow through the outlets", value: round(outletCfm, 1), unit: "cfm", cite: pressure },
      { key: "cloth_cfm", label: "Airflow through the cloth", value: round(flow.clothCfm, 1), unit: "cfm", cite: [CITES.cloth] },
      { key: "smallest_outlet_cfm", label: "Smallest outlet airflow", value: smallest, unit: "cfm", cite: pressure },
      { key: "largest_outlet_cfm", label: "Largest outlet airflow", value: most((r) => r.maxCfm), unit: "cfm", cite: pressure },
      { key: "airflow_unevenness_pct", label: "Spread of outlet airflow in a row, over its average", value: uneven, unit: "pct", cite: pressure },
      { key: "outlet_velocity_fpm", label: "Fastest outlet velocity", value: flow.outlets.length > 0 ? round(flow.outlets.reduce((a, o) => Math.max(a, o.velocityFpm), 0), 0) : null, unit: "fpm", cite: pressure },
      ...(input.static_in_wc !== undefined ? [{ key: "airflow_at_static_cfm", label: `Airflow at ${input.static_in_wc} in. w.g.`, value: available === null ? null : round(available, 0), unit: "cfm" as const, cite: pressure }] : []),
      ...(toFpm !== undefined ? [
        { key: "row_throw_ft", label: `Longest throw to ${toFpm} fpm, neighbouring jets merged`, value: most((r) => r.rowThrowFt), unit: "ft" as const, cite: [CITES.jet, CITES.merged] },
        { key: "one_outlet_throw_ft", label: `Longest throw to ${toFpm} fpm, one outlet on its own`, value: most((r) => r.oneOutletThrowFt), unit: "ft" as const, cite: [CITES.jet] },
      ] : []),
      ...(atFt !== undefined ? [{ key: "speed_at_height_fpm", label: `Fastest air ${atFt} ft above the floor, room temperature, jets merged`, value: most((r) => r.rowSpeedAtHeightFpm), unit: "fpm" as const, cite: [CITES.jet, CITES.merged, CITES.position] }] : []),
      ...input.conditions.map((c, i) => ({ key: `speed_at_height_${i + 1}_fpm`, label: `${c.name} (${c.supply_f} °F into ${c.room_f} °F): air speed at that height, one outlet on its own`, value: most((r) => r.conditions[i]?.speedAtHeightFpm ?? null), unit: "fpm" as const, cite: [CITES.buoyancy] })),
      { key: "assumed_inputs", label: "Coefficients assumed, not confirmed", value: basis.assumed.length, unit: null, cite: [CITES.stated] },
    ];
    const steps: CalcStep[] = [
      { label: "Inlet", detail: `${input.cfm} CFM in a ${input.diameter_in} in. duct: ${round(flow.inletVelocityFpm, 0)} fpm, ${inWc(flow.inletVelocityPressureInWc)} velocity pressure`, cite: [CITES.regain] },
      ...rowDetails.map((r) => ({ label: r.name, detail: `${r.count} outlets, ${r.diameterIn} in. at ${round(r.spacingIn, 1)} in. apart: ${r.minCfm} to ${r.maxCfm} CFM each, ${r.cfm} CFM in all`, cite: [CITES.orifice] })),
      ...(duct.permeabilityCfmFt2 > 0 ? [{ label: "Cloth", detail: `${round(flow.clothCfm, 0)} CFM through the cloth at ${inWc(flow.averageStaticInWc)} on average`, cite: [CITES.cloth] }] : []),
      { label: "Static pressure", detail: `${inWc(flow.inletStaticInWc)} at the inlet, ${inWc(flow.endStaticInWc)} at the closed end after friction and static regain`, cite: [CITES.friction, CITES.regain] },
    ];
    return {
      values, steps, issues,
      detail: {
        inletStaticInWc: round(flow.inletStaticInWc, 4), endStaticInWc: round(flow.endStaticInWc, 4), averageStaticInWc: round(flow.averageStaticInWc, 4),
        inletVelocityFpm: round(flow.inletVelocityFpm, 0), inletVelocityPressureInWc: round(flow.inletVelocityPressureInWc, 4),
        outletCfm: round(outletCfm, 1), clothCfm: round(flow.clothCfm, 1), unevennessPct: uneven, airflowAtStaticCfm: available === null ? null : round(available, 0),
        rows: rowDetails, profile: flow.profile.map((p) => ({ atFt: round(p.atFt, 3), staticInWc: round(p.staticInWc, 4), cfm: round(p.cfm, 1) })), assumed: basis.assumed,
      },
    };
  }),
});

export const fabricDuctOutlets = defineCalc({
  id: "mech.fabric_duct_outlets",
  version: "1.0.0",
  domain: "mechanical",
  title: "Fabric duct outlets for a static pressure",
  summary: "The reverse of mech.fabric_duct_airflow: the fewest equal outlets of one size, or the size for a given count, that pass the airflow at the static pressure available at the inlet. Rounds a count up, so the duct needs no more than that pressure.",
  codeFamily: null,
  needsModel: false,
  input: sizingInput,
  example: {
    diameter_in: 20, length_ft: 40, cfm: 1500, static_in_wc: 0.5, clocks: [5, 7], outlet_diameter_in: 2,
    discharge_coefficient: { value: 0.65, assumed: true }, roughness_ft: { value: 0.0004, source: "ASHRAE HVAC Applications (2023) ch. 58, no internal frame" },
  },
  run: (input): CalcOutput<FabricDuctSizingDetail | null> => refusing(() => {
    const basis = new Basis();
    const duct = bodyOf(input, basis);
    const cd = basis.use("Discharge coefficient", input.discharge_coefficient);
    const { inches: lengthIn } = stretchOf({ name: "Each row", startFt: input.start_ft, endFt: input.end_ft }, duct);
    const twice = input.clocks.find((c, i) => input.clocks.indexOf(c) !== i);
    if (twice !== undefined) throw new FabricDuctRefusal(`There are two rows at ${twice} o'clock, on top of each other. Give each row its own clock position.`);
    const layout = (count: number, diameterIn: number) =>
      layOutRows(input.clocks.map((clock) => ({ name: `The row at ${clock} o'clock`, clock, count, diameterIn, startFt: input.start_ft, endFt: input.end_ft, cd })), duct);
    const target = input.static_in_wc;
    /** Whether a layout passes the airflow at or below the target. Too few outlets need more than any fabric duct holds. */
    const passes = (count: number, diameterIn: number): boolean => (airflowAtStatic(duct, layout(count, diameterIn), target, input.cfm) ?? Infinity) >= input.cfm;
    if (duct.permeabilityCfmFt2 > 0 && (airflowAtStatic(duct, [], target, input.cfm) ?? Infinity) >= input.cfm) {
      throw new FabricDuctRefusal(`The cloth alone passes ${input.cfm} CFM at ${inWc(target)}, so no outlets are needed. Use tighter cloth or a lower static pressure.`);
    }
    const clocks = input.clocks.length;
    let count: number;
    let diameterIn: number;
    if (input.outlet_diameter_in !== undefined) {
      diameterIn = input.outlet_diameter_in;
      const fit = Math.floor(lengthIn / diameterIn + 1e-9);
      const most = Math.min(fit, Math.floor(MAX_OUTLETS / clocks));
      if (most < fit && !passes(most, diameterIn)) throw new FabricDuctRefusal(`${input.cfm} CFM at ${inWc(target)} takes more than ${MAX_OUTLETS} outlets of ${diameterIn} in. Use larger outlets.`);
      if (most < 1 || !passes(most, diameterIn)) throw new FabricDuctRefusal(`Enough ${diameterIn} in. outlets for ${input.cfm} CFM at ${inWc(target)} don't fit in ${clocks} ${clocks === 1 ? "row" : "rows"}. Use larger outlets, more rows or more static pressure.`);
      count = smallest(most, (n) => passes(n, diameterIn));
    } else {
      count = input.outlets_per_row ?? 1;
      // The largest hole that clears its neighbors along the duct and around it, and that the airflow calculation takes.
      const around = input.clocks.flatMap((a, i) => input.clocks.slice(i + 1).map((b) => aroundIn(a, b, duct.diameterIn)));
      const sized = (steps: number) => round(steps * SIZE_STEP_IN, 4);
      const most = Math.floor(Math.min(lengthIn / count, duct.diameterIn * 0.999, MAX_OUTLET_IN, ...around) / SIZE_STEP_IN + 1e-6);
      if (most < 1 || !passes(count, sized(most))) throw new FabricDuctRefusal(`${count} ${count === 1 ? "outlet" : "outlets"} per row can't pass ${input.cfm} CFM at ${inWc(target)}: the largest that fits is ${round(sized(most), 2)} in. Use more outlets, more rows or more static pressure.`);
      diameterIn = sized(smallest(most, (n) => passes(count, sized(n))));
    }
    const laid = layout(count, diameterIn);
    const flow = fabricDuctFlow(duct, laid, input.cfm);
    const uneven = round(spread(flow.outlets.map((o) => o.cfm)).pct, 1);
    const cite = [CITES.orifice, CITES.friction, CITES.regain, ...(duct.permeabilityCfmFt2 > 0 ? [CITES.cloth] : []), ...basis.cites];
    const detail: FabricDuctSizingDetail = {
      outletsPerRow: count, outletCount: count * clocks, outletDiameterIn: diameterIn, spacingIn: round(laid[0]?.spacingIn ?? 0, 3),
      inletStaticInWc: round(flow.inletStaticInWc, 4), unevennessPct: uneven, assumed: basis.assumed,
    };
    return {
      values: [
        { key: "outlets_per_row", label: "Outlets in each row", value: count, unit: "ea", cite },
        { key: "outlet_count", label: "Outlets in all", value: count * clocks, unit: "ea", cite },
        { key: "outlet_diameter_in", label: "Outlet diameter", value: detail.outletDiameterIn, unit: "in", cite },
        { key: "spacing_in", label: "Spacing in a row", value: detail.spacingIn, unit: "in", cite: [CITES.layout] },
        { key: "inlet_static_in_wc", label: "Static pressure this layout needs at the inlet", value: detail.inletStaticInWc, unit: "in_wc", cite },
        { key: "airflow_unevenness_pct", label: "Spread of outlet airflow, over the average", value: uneven, unit: "pct", cite },
        { key: "assumed_inputs", label: "Coefficients assumed, not confirmed", value: basis.assumed.length, unit: null, cite: [CITES.stated] },
      ],
      steps: [{ label: "Outlets", detail: `${count * clocks} outlets of ${detail.outletDiameterIn} in. pass ${input.cfm} CFM at ${inWc(flow.inletStaticInWc)}, with ${inWc(target)} available`, cite }],
      issues: [...ductIssues(flow), ...basis.issues()],
      detail,
    };
  }),
});

export const FABRIC_DUCT_CALCS = [fabricDuctAirflow, fabricDuctOutlets] as const;
