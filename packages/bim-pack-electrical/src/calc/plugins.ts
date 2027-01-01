import { z } from "zod";
import { isNecEdition, necCite, type NecEdition, CONDUCTOR_SIZES, parseConductorSize, sizeLabel, type ConductorSize, CONDUIT_TABLE9_RACEWAY, defineCalc, type CalcContext, type CalcIssue, type CalcValue, q, round } from "@permitzip/bim-calc";
import { wirewayExample, wirewayFill, wirewayReference } from "./wireway-fill";
import { boxFillInput, boxFillOutput } from "./box-fill";
import { BOX_FILL_REFERENCES } from "./box-fill-references";
import { CONDUCTOR_AMPACITY_REFERENCES, EGC_REFERENCES, VOLTAGE_DROP_REFERENCES } from "./nec-references";
import { demandInput, demandLoad } from "./demand";
import { conductorAmpacity, conduitFill, conduitLabel, effectiveImpedance, equipmentGround, meetsVoltageDropTarget, voltageDrop } from "./nec";
import { motorCircuit, motorCircuitInput } from "./motor";
import { CIRCUIT_SYSTEMS, sizeCircuit, sizeCircuitInput } from "./size-circuit";
import { serviceSize, serviceSizeInput } from "./service-size";
import { faultCurrent, faultCurrentInput } from "./fault-current";
import { TRANSFORMER_SIZING_CALC } from "./transformer-sizing";
import { lpdComplianceCalc } from "./lpd-compliance";
import { generatorSizingCalc } from "./generator-sizing";
import {
  ARC_FLASH_IEEE1584_CALC_ID,
  ARC_FLASH_IEEE1584_VERSION,
  arcFlashIeee1584InputSchema,
  runArcFlashIeee1584,
} from "./arc-flash-ieee1584";
import { ARC_FLASH_IEEE1584_REFERENCES } from "./arc-flash-ieee1584-references";
import { harmonicDistortionCalc } from "./harmonic-distortion";
import { solarPvNec690Calc } from "./solar-pv-nec690";
import { GROUND_GRID_IEEE80_CALC } from "./ground-grid-ieee80";
import { batteryUpsIeee485Calc } from "./battery-ups";
import { lightningNfpa780Calc } from "./lightning-nfpa780";
import { POWER_FACTOR_CAPACITOR_CALC } from "./power-factor-capacitor";
import { motorStartingVdCalc } from "./motor-starting-vd";
import { evseEmsNec625Calc } from "./evse-ems-nec625";
import { selectiveCoordinationCalc } from "./selective-coordination";
import { PHOTOMETRIC_CALCS } from "../photometrics/calcs";
import { cableTrayNec392Calc } from "./cable-tray-nec392";
import { nacVoltageDropCalc } from "./nac-voltage-drop";

function nec(ctx: CalcContext): NecEdition {
  if (!isNecEdition(ctx.code)) throw new Error("This calc needs the NEC pack; the registry resolves it before running");
  return ctx.code;
}

const size = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .transform((text, check): ConductorSize => {
    const parsed = parseConductorSize(text);
    if (parsed) return parsed;
    check.addIssue({ code: "custom", message: `"${text}" isn't a conductor size; use AWG or kcmil as NEC tables do (${CONDUCTOR_SIZES.slice(0, 4).join(", ")}, …, 1/0, 250, 500)` });
    return z.NEVER;
  })
  .describe('Conductor size: "12", "#12", "1/0", "250 kcmil".');

const temp = z.union([z.literal(60), z.literal(75), z.literal(90)]);

export const sizeCircuitCalc = defineCalc({
  id: "nec.size_circuit",
  version: "1.2.1",
  domain: "electrical",
  title: "Size a branch circuit or feeder (NEC)",
  summary:
    "From the load (continuous at 125%), length and voltage: overcurrent device (240.6(A)), smallest conductor with the ampacity at the terminations' temperature and the installation's ambient and conductor count (310.16, 310.15, 110.14(C)) and protected by the device (240.4(B)/(D)), voltage drop by Chapter 9 Table 9 upsized to the design target, the EGC from 250.122 grown in proportion when the phase conductors grow, and the conduit (Chapter 9 Tables 1, 4, 5). Every value cites its clause.",
  codeFamily: "nec",
  needsModel: false,
  input: sizeCircuitInput,
  example: { circuit: "feeder", system: "3ph_4w", voltage_v: 480, continuous_load_a: 100, length_ft: 250, conduit: "emt" },
  run: (input, ctx) => sizeCircuit(nec(ctx), ctx.criteria, input),
});

export const demandLoadCalc = defineCalc({
  id: "nec.demand_load",
  version: "1.0.0",
  domain: "electrical",
  title: "Calculated (demand) load at a panel or service (NEC Article 220)",
  summary:
    "Connected load by class and the demand factor each class gets: general lighting (2020 Table 220.42 / 2023 Table 220.45), non-dwelling receptacles over 10 kVA at 50% (220.44 / 220.47), kitchen equipment by the count at this node (Table 220.56, not less than the two largest), motors and HVAC at 100% plus 25% of the largest (220.50, 430.24), the larger of heating and cooling (220.60). Gives the calculated load, the load conductors and the device are sized for (continuous at 125%), and the smallest standard device. Give the raw inventory below the node, not child panels' demand.",
  codeFamily: "nec",
  needsModel: false,
  input: demandInput,
  example: {
    node: "MDP",
    voltage_v: 480,
    phases: 3,
    loads: [
      { class: "lighting", va: 1600, quantity: 2, label: "277 V lighting circuits" },
      { class: "receptacle", va: 180, quantity: 80 },
      { class: "kitchen", va: 1320, quantity: 6, label: "reach-in freezer" },
      { class: "hvac", va: 26600, label: "RTU-1" },
    ],
  },
  run: (input, ctx) => demandLoad(nec(ctx), input),
});

const ampacityInput = z
  .object({
    size,
    material: z.enum(["copper", "aluminum"]).default("copper"),
    insulation_temp_c: temp.default(90).describe("Conductor insulation rating: 90 for THHN/THWN-2/XHHW-2."),
    terminal_temp_c: temp.default(75).describe("Termination rating (110.14(C)): 60 or 75 for most equipment."),
    ambient_c: z.number().min(-40).max(85).default(30),
    current_carrying_conductors: z.number().int().min(1).max(100).default(3),
  })
  .strict();

export const conductorAmpacityCalc = defineCalc({
  id: "nec.conductor_ampacity",
  version: "1.0.0",
  domain: "electrical",
  title: "Conductor ampacity (NEC 310.16 with corrections)",
  summary: "Table 310.16 at the insulation's column, corrected for ambient (Table 310.15(B)(1) / 2023 (B)(1)(1)) and more than three current-carrying conductors (Table 310.15(C)(1)), then limited to the terminations' column (110.14(C)).",
  codeFamily: "nec",
  needsModel: false,
  input: ampacityInput,
  example: { size: "1", material: "copper", insulation_temp_c: 90, terminal_temp_c: 75, ambient_c: 40, current_carrying_conductors: 6 },
  references: CONDUCTOR_AMPACITY_REFERENCES,
  run: (input, ctx) => {
    const n = nec(ctx);
    const a = conductorAmpacity(n, { size: input.size, material: input.material, insulationTempC: input.insulation_temp_c, terminalTempC: input.terminal_temp_c, ambientC: input.ambient_c, currentCarrying: input.current_carrying_conductors });
    const issues: CalcIssue[] = a.allowable === null ? [{ severity: "error", message: `Table 310.16 has no ${input.insulation_temp_c}°C ${input.material} value for ${sizeLabel(input.size)} at ${input.ambient_c}°C.`, cite: a.cite }] : [];
    const values: CalcValue[] = [
      { key: "base_a", label: `Table 310.16, ${input.insulation_temp_c}°C`, value: a.base, unit: "A", cite: [a.cite[0] ?? necCite(n, "ampacity_table")] },
      { key: "ambient_factor", label: "Ambient correction", value: a.ambientFactor, unit: "ratio", cite: [necCite(n, "ambient_correction")] },
      { key: "adjustment_factor", label: "More than three conductors", value: a.adjustmentFactor, unit: "ratio", cite: [necCite(n, "ccc_adjustment")] },
      { key: "corrected_a", label: "Corrected", value: a.corrected === null ? null : round(a.corrected, 2), unit: "A", cite: a.cite },
      { key: "terminal_limit_a", label: `Terminations, ${a.terminalColumnTempC}°C column`, value: a.terminalLimit, unit: "A", cite: [necCite(n, "terminal_rating")] },
      { key: "allowable_a", label: "Allowable ampacity", value: a.allowable === null ? null : round(a.allowable, 2), unit: "A", cite: a.cite },
    ];
    return { values, steps: [{ label: "Ampacity", detail: `${a.base} A x ${a.ambientFactor} x ${a.adjustmentFactor} = ${a.corrected === null ? "—" : round(a.corrected, 2)} A; terminations allow ${a.terminalLimit} A → ${a.allowable === null ? "—" : round(a.allowable, 2)} A`, cite: a.cite }], issues, detail: a };
  },
});

const vdInput = z
  .object({
    size,
    material: z.enum(["copper", "aluminum"]).default("copper"),
    conduit: z.enum(["emt", "pvc40", "pvc80"]).default("emt"),
    system: z.enum(CIRCUIT_SYSTEMS),
    voltage_v: z.number().positive().max(1000),
    load_a: z.number().positive().max(6000),
    length_ft: z.number().positive().max(10000),
    power_factor: z.number().min(0.5).max(1).optional(),
    parallel_sets: z.number().int().min(1).max(12).default(1),
  })
  .strict();

export const voltageDropCalc = defineCalc({
  id: "nec.voltage_drop",
  version: "1.1.1",
  domain: "electrical",
  title: "Voltage drop (NEC Chapter 9 Table 9)",
  summary: "Effective impedance Ze = R x PF + XL x sin(arccos PF) from Chapter 9 Table 9 (75°C, by raceway), then 2 x I x Ze x L single-phase or √3 x I x Ze x L three-phase; percent of the nominal voltage, against the design target.",
  codeFamily: "nec",
  needsModel: false,
  input: vdInput,
  example: { size: "10", material: "copper", conduit: "emt", system: "1ph_2w", voltage_v: 277, load_a: 16, length_ft: 300 },
  references: VOLTAGE_DROP_REFERENCES,
  run: (input, ctx) => {
    const n = nec(ctx);
    const pf = input.power_factor ?? ctx.criteria.electrical.powerFactor;
    const raceway = CONDUIT_TABLE9_RACEWAY[input.conduit];
    const z9 = effectiveImpedance(n, input.size, input.material, raceway, pf);
    const cite = [necCite(n, "ac_impedance", `${sizeLabel(input.size)} ${input.material}, ${raceway} raceway, PF ${pf}`)];
    if (!z9) return { values: [], steps: [], issues: [{ severity: "error", message: `Chapter 9 Table 9 doesn't list ${sizeLabel(input.size)} ${input.material}.`, cite }], detail: null };
    const phases = input.system.startsWith("3ph") ? 3 : 1;
    const vd = voltageDrop(z9.ze, q(input.load_a, "A"), q(input.length_ft, "ft"), q(input.voltage_v, "V"), phases, input.parallel_sets);
    const target = ctx.criteria.electrical.branchVoltageDropPct;
    return {
      values: [
        { key: "r_ohm_per_kft", label: "AC resistance", value: z9.r, unit: "ohm_per_kft", cite },
        { key: "xl_ohm_per_kft", label: "Reactance", value: z9.xl, unit: "ohm_per_kft", cite },
        { key: "ze_ohm_per_kft", label: "Effective impedance", value: round(z9.ze, 5), unit: "ohm_per_kft", cite },
        { key: "voltage_drop_v", label: "Voltage drop", value: round(vd.volts, 2), unit: "V", cite },
        { key: "voltage_drop_pct", label: "Voltage drop", value: round(vd.pct, 2), unit: "pct", cite },
      ],
      steps: [{ label: "Voltage drop", detail: `${phases === 3 ? "√3" : "2"} x ${input.load_a} A x ${round(z9.ze, 4)} Ω/kft x ${input.length_ft} ft${input.parallel_sets > 1 ? ` / ${input.parallel_sets} sets` : ""} = ${round(vd.volts, 2)} V = ${round(vd.pct, 2)}% of ${input.voltage_v} V`, cite }],
      issues: !meetsVoltageDropTarget(vd.pct, target) ? [{ severity: "warning", message: `${round(vd.pct, 2)}% is over the ${target}% design target.`, cite: [] }] : [],
      detail: { ...z9, ...vd },
    };
  },
});

const egcInput = z
  .object({
    ocpd_a: z.number().positive().max(6000).describe("Rating or setting of the overcurrent device ahead of the circuit."),
    material: z.enum(["copper", "aluminum"]).default("copper").describe("EGC material."),
    minimum_phase_size: size.optional().describe("The smallest phase conductor that had the ampacity (before any voltage-drop upsizing)."),
    phase_size: size.optional().describe("The phase conductor actually installed."),
  })
  .strict();

export const egcCalc = defineCalc({
  id: "nec.egc",
  version: "1.0.0",
  domain: "electrical",
  title: "Equipment grounding conductor (NEC 250.122)",
  summary: "Table 250.122 by the overcurrent device; when the phase conductors were upsized from the minimum that had the ampacity, the EGC grows by the same ratio of circular mils (250.122(B), Chapter 9 Table 8), and is never larger than the phase conductors (250.122(A)).",
  codeFamily: "nec",
  needsModel: false,
  input: egcInput,
  example: { ocpd_a: 20, material: "copper", minimum_phase_size: "12", phase_size: "8" },
  references: EGC_REFERENCES,
  run: (input, ctx) => {
    const n = nec(ctx);
    const min = input.minimum_phase_size ?? input.phase_size ?? "2000";
    const phase = input.phase_size ?? min;
    const egc = equipmentGround(n, input.ocpd_a, input.material, min, phase);
    if (!egc) return { values: [], steps: [], issues: [{ severity: "error", message: `Table 250.122 stops at 6000 A.`, cite: [necCite(n, "egc_table")] }], detail: null };
    return {
      values: [
        { key: "table_size", label: "Table 250.122", value: sizeLabel(egc.tableSize), unit: null, cite: [necCite(n, "egc_table")] },
        { key: "egc", label: "Equipment grounding conductor", value: sizeLabel(egc.size), unit: null, cite: egc.cite },
      ],
      steps: [{ label: "EGC", detail: egc.upsized ? `${sizeLabel(egc.tableSize)} grown x${egc.ratio.toFixed(3)} → ${sizeLabel(egc.size)}` : `${sizeLabel(egc.size)}`, cite: egc.cite }],
      issues: [],
      detail: egc,
    };
  },
});

const fillInput = z
  .object({
    conduit: z.enum(["fmc", "emt", "pvc40", "pvc80"]),
    conductors: z.array(z.object({ size, insulation: z.enum(["THHN", "XHHW-2"]).default("THHN"), count: z.number().int().min(1).max(200) }).strict()).min(1).max(50),
  })
  .strict();

export const conduitFillCalc = defineCalc({
  id: "nec.conduit_fill",
  version: "1.1.0",
  domain: "electrical",
  title: "Conduit size by fill (NEC Chapter 9)",
  summary: "Sum of conductor areas (Chapter 9 Table 5) against the allowed fill (Table 1: 53% one conductor, 31% two, 40% over two) of each trade size (Table 4) for EMT, PVC Schedule 40 or 80, or FMC (NEC 2023 only, 1/2 through 1-1/4 in). Check built-in values before permit use.",
  codeFamily: "nec",
  needsModel: false,
  input: fillInput,
  example: { conduit: "emt", conductors: [{ size: "1", count: 4 }, { size: "6", count: 1 }] },
  run: (input, ctx) => {
    const n = nec(ctx);
    const fill = conduitFill(n, input.conduit, input.conductors.map((c) => ({ ...c, role: "conductor" })));
    const issues: CalcIssue[] = fill.missing.length > 0 ? [{ severity: "error", message: `Chapter 9 Table 5 has no area for ${fill.missing.join(", ")}.`, cite: [necCite(n, "conductor_areas")] }] : !fill.conduit && input.conduit === "fmc" ? [{
      severity: "error",
      message: n.edition === "2023" ? "No supported FMC size fits. Check Table 4 above 1-1/4 in separately." : `FMC areas are unverified for NEC ${n.edition}. Check Chapter 9 Table 4.`,
      cite: fill.cite,
    }] : !fill.conduit ? [{ severity: "error", message: `Too much for one ${conduitLabel(input.conduit)}; split into two raceways.`, cite: fill.cite }] : [];
    return {
      values: [
        { key: "area_in2", label: "Conductor area", value: round(fill.areaIn2, 4), unit: "in2", cite: [necCite(n, "conductor_areas")] },
        { key: "conduit", label: "Conduit", value: fill.conduit ? `${fill.conduit.tradeSize} in ${conduitLabel(input.conduit)}` : null, unit: null, cite: fill.cite },
        { key: "fill_pct", label: "Fill", value: fill.usedPct === null ? null : round(fill.usedPct, 1), unit: "pct", cite: fill.cite },
      ],
      steps: [{ label: "Conduit fill", detail: `${fill.conductors} conductors, ${round(fill.areaIn2, 4)} in², ${fill.fillPercent}% allowed${fill.conduit ? ` → ${fill.conduit.tradeSize} in` : ""}`, cite: fill.cite }],
      issues,
      detail: fill,
    };
  },
});

export const wirewayFillCalc = defineCalc({
  id: "nec.wireway_fill", version: "1.0.0", domain: "electrical",
  title: "Metal wireway or auxiliary gutter fill",
  summary: "Check one clear rectangular section under NEC 376 or 366. Count all conductors for 20% and include extra splice or tap area for 75%. Flag over 30 current-carrying conductors. Check pull space, bend room, ampacity and listing separately.",
  codeFamily: "nec", needsModel: false,
  input: z.object({
    enclosure: z.enum(["metal_wireway", "sheet_metal_auxiliary_gutter"]),
    clear_height_in: z.number().min(0.01).max(1000),
    clear_depth_in: z.number().min(0.01).max(1000),
    conductors: z.array(z.object({ size, insulation: z.enum(["THHN", "XHHW-2"]), count: z.number().int().min(1).max(1000) }).strict()).min(1).max(100),
    current_carrying: z.number().int().nonnegative(),
    additional_splice_area_in2: z.number().nonnegative().max(1e6).describe("Extra occupied area beyond the conductors. Use zero for no splices or taps."),
    target_pct: z.number().min(0.01).max(20).optional().describe("Optional tighter conductor fill target (%)."),
  }).strict().refine(row => row.current_carrying <= row.conductors.reduce((n, c) => n + c.count, 0), "Current-carrying count exceeds the inventory."),
  example: { ...wirewayExample, conductors: [...wirewayExample.conductors] }, references: [wirewayReference],
  run: (input, ctx) => wirewayFill(nec(ctx), input),
});

export const boxFillCalc = defineCalc({
  id: "nec.box_fill",
  version: "1.1.0",
  domain: "electrical",
  title: "Box fill (NEC 314.16)",
  summary:
    "The volume that the conductors, internal clamps, luminaire studs and hickeys, devices, equipment grounds and (from 2023) terminal blocks in one outlet, device or junction box need (314.16(B)), against the box volume you give. Each device goes by the largest conductor connected to it, clamps and fittings by the largest in the box. Anything not stated leaves the result unverified. Covers 18 to 6 AWG. Leaves out conduit bodies, pull boxes under 314.28, box depth under 314.24 and the canopy exception, and doesn't choose a box.",
  codeFamily: "nec",
  needsModel: false,
  input: boxFillInput,
  example: {
    box: "Office receptacle",
    box_volume_in3: 21,
    volume_source: "marked on the box",
    conductors: [{ size: "12", count: 4 }],
    devices: [{ label: "Duplex receptacle", largest_conductor: "12", gangs: 1 }],
    internal_clamps: 1,
    luminaire_studs: 0,
    luminaire_hickeys: 0,
    equipment_grounds: [{ size: "12", count: 2 }],
    terminal_blocks: [],
  },
  references: BOX_FILL_REFERENCES,
  run: (input, ctx) => boxFillOutput(nec(ctx), input),
});

export const motorCircuitCalc = defineCalc({
  id: "nec.motor_circuit",
  version: "1.0.1",
  domain: "electrical",
  title: "Size a motor branch circuit (NEC Article 430)",
  summary:
    "From horsepower, voltage and phases: the table full-load current (Table 430.248 / 430.250, read by 430.6(A)(1), not the nameplate), conductors at 125% (430.22), the largest short-circuit and ground-fault device Table 430.52 allows for the device type (next standard rating up), then conductor, voltage drop, EGC and conduit as for any branch circuit, with the device protecting the conductors against faults only (240.4(G)).",
  codeFamily: "nec",
  needsModel: false,
  input: motorCircuitInput,
  example: { hp: 10, voltage_v: 460, phases: 3, device: "inverse_time_breaker", length_ft: 120 },
  run: (input, ctx) => motorCircuit(nec(ctx), ctx.criteria, input),
});

export const serviceSizeCalc = defineCalc({
  id: "nec.service_size",
  version: "1.0.0",
  domain: "electrical",
  title: "Early service size from an equipment list (NEC 220, 230.42, 230.79)",
  summary:
    "Before layout: the kitchen and mechanical equipment (one row per item, VA per unit, the load class the engineer confirmed) through the Article 220 demand calc (220.56 kitchen count, 25% of the largest motor, larger of heating and cooling), then the smallest standard service at or above the load with continuous loads at 125% and any spare the engineer adds. Read a pasted list into rows first with bim_service_from_equipment_list.",
  codeFamily: "nec",
  needsModel: false,
  input: serviceSizeInput,
  example: {
    voltage_v: 208,
    phases: 3,
    items: [
      { label: "K-10 Sandwich prep refrigerator", class: "kitchen", va: 600 },
      { label: "K-14 Fryer", class: "kitchen", va: 14000, quantity: 2 },
      { label: "RTU-1", class: "hvac", va: 16400 },
    ],
  },
  run: (input, ctx) => serviceSize(nec(ctx), input),
});

export const faultCurrentCalc = defineCalc({
  id: "elec.fault_current_p2p",
  version: "0.2.0",
  domain: "electrical",
  title: "Available fault current, point-to-point (preview)",
  summary:
    "Preview. From the utility's available fault current or a transformer (kVA, %Z, infinite bus unless the primary is given) through each feeder (size, material, parallel sets, steel or non-magnetic raceway, length) by the Eaton Bussmann point-to-point method, to the fault current at every panel, checked against its kA rating. Motor contribution and X/R are not included.",
  codeFamily: null,
  needsModel: false,
  input: faultCurrentInput,
  example: {
    source: { kind: "transformer", kva: 500, voltage_v: 208, phases: 3, impedance_pct: 5 },
    nodes: [
      { name: "MDP", fed_from: "source", size: "500", sets: 4, length_ft: 25, aic_ka: 65 },
      { name: "L1", fed_from: "MDP", size: "3/0", length_ft: 80, aic_ka: 22 },
    ],
  },
  run: (input) => faultCurrent(input),
});

export const arcFlashIeee1584Calc = defineCalc({
  id: ARC_FLASH_IEEE1584_CALC_ID,
  version: ARC_FLASH_IEEE1584_VERSION,
  domain: "electrical",
  title: "Arc-flash incident energy and boundary (IEEE Std 1584-2018 / NFPA 70E-2024)",
  summary:
    "Three-phase AC arc-flash hazard calculation per IEEE Std 1584-2018 (0.208–15 kV; VCB, VCBB, HCB, VOA, HOA): intermediate & interpolated arcing current I_arc (Table 1, Eq. 1/16–18/25), reduced arcing current variation I_arc_min via VarCf (Table 2, Eq. 2), typical/shallow enclosure size correction factor CF (Tables 6–7, Eq. 11–15), incident energy (cal/cm² and J/cm²) and 1.2 cal/cm² arc-flash boundary (Tables 3–5) evaluated at both nominal I_arc and reduced I_arc_min, reporting the governing hazard and NFPA 70E-2024 incident-energy-based minimum arc rating.",
  codeFamily: null,
  needsModel: false,
  input: arcFlashIeee1584InputSchema,
  example: {
    equipment_label: "MCC-1",
    v_oc_kv: 0.48,
    i_bf_ka: 22,
    electrode_config: "VCB",
    gap_mm: 25,
    working_distance_mm: 455,
    enclosure_height_mm: 508,
    enclosure_width_mm: 508,
    enclosure_depth_mm: 508,
    arc_duration_ms: 50,
    reduced_arc_duration_ms: 80,
  },
  references: ARC_FLASH_IEEE1584_REFERENCES,
  run: (input) => runArcFlashIeee1584(input),
});

export { generatorSizingCalc } from "./generator-sizing";
export { GROUND_GRID_IEEE80_CALC };
export { batteryUpsIeee485Calc } from "./battery-ups";

export const ELECTRICAL_CALCS = [
  sizeCircuitCalc,
  demandLoadCalc,
  conductorAmpacityCalc,
  voltageDropCalc,
  egcCalc,
  conduitFillCalc,
  wirewayFillCalc,
  boxFillCalc,
  motorCircuitCalc,
  serviceSizeCalc,
  TRANSFORMER_SIZING_CALC,
  lpdComplianceCalc,
  generatorSizingCalc,
  arcFlashIeee1584Calc,
  harmonicDistortionCalc,
  solarPvNec690Calc,
  GROUND_GRID_IEEE80_CALC,
  batteryUpsIeee485Calc,
  lightningNfpa780Calc,
  POWER_FACTOR_CAPACITOR_CALC,
  motorStartingVdCalc,
  evseEmsNec625Calc,
  cableTrayNec392Calc,
  nacVoltageDropCalc,
  selectiveCoordinationCalc,
  ...PHOTOMETRIC_CALCS,
] as const;

/** Calcs that run only where the preview flag is on (bim_run_calc reads it). */
export const PREVIEW_ELECTRICAL_CALCS = [faultCurrentCalc] as const;
