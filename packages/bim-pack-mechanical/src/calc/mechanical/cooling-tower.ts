// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { COOLING_TOWER_CALC_ID } from "./cooling-tower-id";
import { COOLING_TOWER_REFERENCES } from "./cooling-tower-references";

export { COOLING_TOWER_CALC_ID };

/**
 * `mech.cooling_tower_sizing` (v1.0.0): Cooling tower thermal duty, circulation
 * flow, range/approach/effectiveness, CTI nominal rating, multi-cell sizing,
 * water mass balance (evaporation, drift, blowdown, make-up water and pipe
 * sizing), optional water chemistry TDS verification, optional ASHRAE 90.1-2022
 * Table 6.8.1-7 fan power efficiency check, and optional cold-water basin /
 * remote sump draindown capacity check.
 *
 * Standards & engineering basis:
 * - ASHRAE Handbook—HVAC Systems and Equipment, Chapter 40 (Cooling Towers)
 * - CTI STD-201 (Standard for the Certification of Water-Cooling Tower Thermal
 *   Performance; nominal rating basis 15,000 Btu/h-ton at 95 °F EWT / 85 °F LWT
 *   / 78 °F WB, 3 gpm/ton)
 * - ASHRAE/IES Standard 90.1-2022 §6.5.5.3 & Table 6.8.1-7 (Heat Rejection
 *   Equipment minimum gpm/hp efficiency)
 */

export const TOWER_TYPES = ["open_axial", "open_centrifugal", "closed_axial"] as const;
export type CoolingTowerType = (typeof TOWER_TYPES)[number];

export const TOWER_REDUNDANCY_MODES = ["none", "n_plus_1"] as const;
export type CoolingTowerRedundancy = (typeof TOWER_REDUNDANCY_MODES)[number];

/** ASHRAE 90.1-2022 Table 6.8.1-7 minimum performance (gpm/hp) at CTI standard rating conditions (95 °F EWT / 85 °F LWT / 78 °F WB). */
export const ASHRAE_90_1_MIN_GPM_PER_HP: Readonly<Record<CoolingTowerType, number>> = {
  open_axial: 40.2,
  open_centrifugal: 20.0,
  closed_axial: 16.1,
};

export const TOWER_TYPE_LABELS: Readonly<Record<CoolingTowerType, string>> = {
  open_axial: "Open-circuit axial/propeller fan",
  open_centrifugal: "Open-circuit centrifugal fan",
  closed_axial: "Closed-circuit axial/propeller fan",
};

/** Default condenser heat rejection per chiller evaporator ton (water-cooled electric chillers, 1.25 × 12,000 Btu/h-ton). */
export const CTI_NOMINAL_BTUH_PER_TON = 15_000;
/** Standard water volumetric heat capacity constant: 8.33 lb/gal × 60 min/h × 1.0 Btu/(lb·°F) ≈ 500 Btu/(h·gpm·°F). */
export const WATER_HEAT_CAPACITY_BTUH_PER_GPM_F = 500;
/** ASHRAE Ch. 40 practical lower bound on cooling tower approach before tower size and fan power escalate steeply. */
export const PRACTICAL_MIN_APPROACH_F = 5;
/** Maximum design velocity (ft/s) for make-up water supply line sizing to prevent noise and float-valve water hammer. */
export const MAKEUP_PIPE_MAX_VELOCITY_FPS = 5.0;

/** Schedule 40 standard pipe inside diameters (inches) used for make-up supply line sizing. */
const MAKEUP_PIPE_SIZES_IN: readonly { readonly nominalIn: number; readonly idIn: number }[] = [
  { nominalIn: 0.5, idIn: 0.622 },
  { nominalIn: 0.75, idIn: 0.824 },
  { nominalIn: 1.0, idIn: 1.049 },
  { nominalIn: 1.25, idIn: 1.38 },
  { nominalIn: 1.5, idIn: 1.61 },
  { nominalIn: 2.0, idIn: 2.067 },
  { nominalIn: 2.5, idIn: 2.469 },
  { nominalIn: 3.0, idIn: 3.068 },
  { nominalIn: 4.0, idIn: 4.026 },
  { nominalIn: 6.0, idIn: 6.065 },
  { nominalIn: 8.0, idIn: 7.981 },
];

export const coolingTowerSizingInputSchema = z
  .object({
    chiller_tons: z.number().finite().positive().max(100_000).optional().describe("Chiller evaporator cooling capacity (tons, 12,000 Btu/h per ton). Give exactly one of chiller_tons, heat_rejection_btuh, or heat_rejection_mbtuh."),
    heat_rejection_btuh_per_ton: z.number().finite().min(12_000).max(40_000).optional().describe("Condenser heat-rejection factor per evaporator ton (Btu/h-ton). Defaults to 15,000 for water-cooled electric chillers (1.25x); use 18,000-24,000 for absorption chillers. Only valid with chiller_tons."),
    heat_rejection_btuh: z.number().finite().positive().max(5_000_000_000).optional().describe("Direct total condenser heat rejection (Btu/h)."),
    heat_rejection_mbtuh: z.number().finite().positive().max(5_000_000).optional().describe("Direct total condenser heat rejection (MBH = 1,000 Btu/h)."),
    ewt_f: z.number().finite().min(35).max(180).describe("Entering (hot) condenser water temperature (°F), e.g. 95."),
    lwt_f: z.number().finite().min(33).max(175).describe("Leaving (cold) condenser water temperature (°F), e.g. 85."),
    wet_bulb_f: z.number().finite().min(10).max(110).describe("Ambient design entering air wet-bulb temperature (°F), e.g. 78."),
    flow_gpm: z.number().finite().positive().max(1_000_000).optional().describe("Optional caller-supplied condenser water flow (GPM) to verify against thermal balance GPM = Q / (500 * R)."),
    cells: z.number().int().min(1).max(24).default(1).describe("Number of active duty cells sharing the design load."),
    redundancy: z.enum(TOWER_REDUNDANCY_MODES).default("none").describe("Cell redundancy: 'none' or 'n_plus_1' (adds one standby cell beyond active duty cells)."),
    evap_latent_fraction: z.number().finite().min(0.65).max(1.0).default(0.85).describe("Latent heat fraction of total heat rejection (0.65-1.00; default 0.85 typical summer design per ASHRAE Ch. 40; 1.00 equals conservative 0.001*GPM*R rule of thumb)."),
    drift_rate_pct: z.number().finite().min(0).max(1.0).default(0.005).describe("Drift loss as percentage of circulation flow (default 0.005% for high-efficiency cellular drift eliminators per ASHRAE 90.1 / LEED; older louver towers up to 0.02%)."),
    cycles_of_concentration: z.number().finite().gt(1.0).max(20).default(5.0).describe("Target cycles of concentration (COC > 1.0, typically 4.0-6.0)."),
    makeup_tds_ppm: z.number().finite().positive().max(50_000).optional().describe("Make-up water total dissolved solids (ppm). Must be paired with max_basin_tds_ppm."),
    max_basin_tds_ppm: z.number().finite().positive().max(100_000).optional().describe("Maximum allowable basin water TDS (ppm). Must be paired with makeup_tds_ppm and exceed makeup_tds_ppm."),
    peak_hours_per_day: z.number().finite().positive().max(24).default(10).describe("Equivalent full-load operating hours per peak design day for daily make-up volume (gal/day)."),
    tower_type: z.enum(TOWER_TYPES).default("open_axial").describe("Tower configuration for ASHRAE 90.1-2022 Table 6.8.1-7 minimum gpm/hp check."),
    fan_hp_total: z.number().finite().positive().max(50_000).optional().describe("Total active duty nameplate fan motor horsepower (hp) for ASHRAE 90.1-2022 Table 6.8.1-7 efficiency check."),
    piping_draindown_gal: z.number().finite().min(0).max(500_000).optional().describe("Overhead condenser water piping volume draining back to the basin on pump shutdown (gal)."),
    basin_volume_gal: z.number().finite().positive().max(1_000_000).optional().describe("Available cold-water basin or remote sump storage volume (gal) for operating surge + draindown verification."),
    basin_surge_minutes: z.number().finite().min(0.5).max(15).default(1.0).describe("Cold-water basin operating surge reserve in minutes of circulation flow (default 1.0 min, floored by 5 min of make-up water)."),
  })
  .strict()
  .superRefine((v, ctx) => {
    const modeCount =
      (v.chiller_tons !== undefined ? 1 : 0) +
      (v.heat_rejection_btuh !== undefined ? 1 : 0) +
      (v.heat_rejection_mbtuh !== undefined ? 1 : 0);
    if (modeCount === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["chiller_tons"],
        message: "Provide exactly one thermal capacity input: chiller_tons, heat_rejection_btuh, or heat_rejection_mbtuh.",
      });
    } else if (modeCount > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["chiller_tons"],
        message: "Provide only one of chiller_tons, heat_rejection_btuh, or heat_rejection_mbtuh (not multiple).",
      });
    }
    if (v.heat_rejection_btuh_per_ton !== undefined && v.chiller_tons === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["heat_rejection_btuh_per_ton"],
        message: "heat_rejection_btuh_per_ton is only used with chiller_tons.",
      });
    }
    if (v.ewt_f <= v.lwt_f) {
      ctx.addIssue({
        code: "custom",
        path: ["ewt_f"],
        message: `Entering water temperature ewt_f (${v.ewt_f} °F) must be strictly greater than leaving water temperature lwt_f (${v.lwt_f} °F) so range R > 0 °F.`,
      });
    }
    if (v.lwt_f <= v.wet_bulb_f) {
      ctx.addIssue({
        code: "custom",
        path: ["lwt_f"],
        message: `Leaving water temperature lwt_f (${v.lwt_f} °F) must be strictly greater than ambient wet-bulb temperature wet_bulb_f (${v.wet_bulb_f} °F) so approach A > 0 °F.`,
      });
    }
    const hasMakeupTds = v.makeup_tds_ppm !== undefined;
    const hasMaxTds = v.max_basin_tds_ppm !== undefined;
    if (hasMakeupTds !== hasMaxTds) {
      ctx.addIssue({
        code: "custom",
        path: [hasMakeupTds ? "max_basin_tds_ppm" : "makeup_tds_ppm"],
        message: "Provide both makeup_tds_ppm and max_basin_tds_ppm together for water chemistry COC verification.",
      });
    } else if (hasMakeupTds && hasMaxTds && (v.max_basin_tds_ppm as number) <= (v.makeup_tds_ppm as number)) {
      ctx.addIssue({
        code: "custom",
        path: ["max_basin_tds_ppm"],
        message: `max_basin_tds_ppm (${v.max_basin_tds_ppm} ppm) must exceed makeup_tds_ppm (${v.makeup_tds_ppm} ppm) so allowable COC > 1.0.`,
      });
    }
  });

export type CoolingTowerSizingInput = z.input<typeof coolingTowerSizingInputSchema>;
export type CoolingTowerSizingParsed = z.output<typeof coolingTowerSizingInputSchema>;

export interface CoolingTowerSizingDetail {
  readonly capacityMode: "chiller_tons" | "heat_rejection_btuh" | "heat_rejection_mbtuh";
  readonly chillerTons: number | null;
  readonly heatRejectionBtuhPerTon: number | null;
  readonly heatRejectionBtuh: number;
  readonly heatRejectionMbtuh: number;
  readonly ctiNominalTons: number;
  readonly ewtF: number;
  readonly lwtF: number;
  readonly wetBulbF: number;
  readonly rangeF: number;
  readonly approachF: number;
  readonly effectivenessPct: number;
  readonly thermalFlowGpm: number;
  readonly designFlowGpm: number;
  readonly flowDeviationPct: number | null;
  readonly dutyCells: number;
  readonly standbyCells: number;
  readonly installedCells: number;
  readonly redundancy: CoolingTowerRedundancy;
  readonly flowPerCellGpm: number;
  readonly heatRejectionPerCellBtuh: number;
  readonly evapLatentFraction: number;
  readonly evaporationGpm: number;
  readonly evaporationConservativeGpm: number;
  readonly driftRatePct: number;
  readonly driftGpm: number;
  readonly targetCoc: number;
  readonly effectiveCoc: number;
  readonly maxDriftLimitedCoc: number | null;
  readonly driftLimited: boolean;
  readonly blowdownGpm: number;
  readonly makeupGpm: number;
  readonly makeupGph: number;
  readonly peakHoursPerDay: number;
  readonly makeupGpd: number;
  readonly recommendedMakeupPipeIn: number;
  readonly makeupPipeVelocityFps: number;
  readonly makeupTdsPpm: number | null;
  readonly maxBasinTdsPpm: number | null;
  readonly maxTdsCoc: number | null;
  readonly basinTdsPpm: number | null;
  readonly waterChemistryPass: boolean | null;
  readonly towerType: CoolingTowerType;
  readonly fanHpTotal: number | null;
  readonly fanGpmPerHp: number | null;
  readonly ashrae901MinGpmPerHp: number;
  readonly fanPowerPass: boolean | null;
  readonly basinSurgeMinutes: number;
  readonly basinOperatingReserveGal: number;
  readonly pipingDraindownGal: number | null;
  readonly requiredBasinVolumeGal: number;
  readonly basinVolumeGal: number | null;
  readonly basinMarginGal: number | null;
  readonly basinPass: boolean | null;
  readonly passes: boolean;
}

const CITE_ASHRAE_CH40: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment, Ch. 40",
  "Cooling tower thermal duty (Q = 500·GPM·R), range R = EWT − LWT, approach A = LWT − WB, thermal effectiveness ε = R/(R + A), and evaporative water mass balance",
);
const CITE_CTI_STD201: Citation = methodCite(
  "CTI STD-201",
  "Nominal cooling tower ton rating basis: 15,000 Btu/h-ton at 95 °F EWT / 85 °F LWT / 78 °F WB (3 gpm/ton); water-cooled electric chiller heat rejection ≈ 15,000 Btu/h-ton (1.25× evaporator load), absorption chillers 18,000–24,000 Btu/h-ton",
);
const CITE_WATER_BALANCE: Citation = methodCite(
  "ASHRAE Handbook Ch. 40 / CTI Water Chemistry",
  "Evaporation E = GPM·R·f_evap/1000 (default f_evap = 0.85 latent share; conservative 1.00 rule-of-thumb = 0.001·GPM·R), drift D = GPM·(drift%/100), blowdown B = max(0, (E − (C − 1)·D)/(C − 1)), make-up M = E + D + B",
);
const CITE_MAKEUP_PIPE: Citation = methodCite(
  "ASHRAE / IPC Water Supply Sizing",
  "Schedule 40 nominal make-up pipe sized for velocity V = 0.4085·M/d² <= 5.0 ft/s to limit noise and float-valve water hammer",
);
const CITE_ASHRAE_90_1: Citation = {
  source: "code",
  code: "ASHRAE 90.1",
  edition: "2022",
  clause: "§6.5.5.3, Table 6.8.1-7",
  detail: "Minimum heat rejection fan efficiency at CTI standard rating conditions (95/85/78 °F): open axial >= 40.2 gpm/hp, open centrifugal >= 20.0 gpm/hp, closed axial >= 16.1 gpm/hp",
  text: "ASHRAE 90.1-2022 §6.5.5.3, Table 6.8.1-7 (Heat Rejection Equipment minimum gpm/hp)",
};
const CITE_BASIN: Citation = methodCite(
  "ASHRAE Handbook Ch. 40 / CTI Sump Sizing",
  "Cold-water basin or remote sump volume must accommodate operating surge reserve (max of circulation surge minutes × GPM or 5 min make-up) plus overhead piping draindown volume without overflow",
);

function selectMakeupPipe(makeupGpm: number): { readonly nominalIn: number; readonly velocityFps: number } {
  for (const pipe of MAKEUP_PIPE_SIZES_IN) {
    const velocity = (0.4085 * makeupGpm) / (pipe.idIn * pipe.idIn);
    if (velocity <= MAKEUP_PIPE_MAX_VELOCITY_FPS) {
      return { nominalIn: pipe.nominalIn, velocityFps: velocity };
    }
  }
  const largest = MAKEUP_PIPE_SIZES_IN[MAKEUP_PIPE_SIZES_IN.length - 1] ?? { nominalIn: 8.0, idIn: 7.981 };
  return { nominalIn: largest.nominalIn, velocityFps: (0.4085 * makeupGpm) / (largest.idIn * largest.idIn) };
}

export function runCoolingTowerSizing(input: CoolingTowerSizingParsed): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: CoolingTowerSizingDetail;
} {
  const issues: CalcIssue[] = [];

  // 1. Thermal duty & heat rejection
  let capacityMode: CoolingTowerSizingDetail["capacityMode"];
  let chillerTons: number | null = null;
  let heatRejectionBtuhPerTon: number | null = null;
  let heatRejectionBtuh: number;

  if (input.chiller_tons !== undefined) {
    capacityMode = "chiller_tons";
    chillerTons = input.chiller_tons;
    heatRejectionBtuhPerTon = input.heat_rejection_btuh_per_ton ?? CTI_NOMINAL_BTUH_PER_TON;
    heatRejectionBtuh = chillerTons * heatRejectionBtuhPerTon;
  } else if (input.heat_rejection_btuh !== undefined) {
    capacityMode = "heat_rejection_btuh";
    heatRejectionBtuh = input.heat_rejection_btuh;
  } else {
    capacityMode = "heat_rejection_mbtuh";
    heatRejectionBtuh = (input.heat_rejection_mbtuh as number) * 1000;
  }

  const heatRejectionMbtuh = heatRejectionBtuh / 1000;
  const ctiNominalTons = heatRejectionBtuh / CTI_NOMINAL_BTUH_PER_TON;

  // 2. Range, approach, thermal effectiveness, circulation flow
  const rangeF = input.ewt_f - input.lwt_f;
  const approachF = input.lwt_f - input.wet_bulb_f;
  const effectivenessPct = (rangeF / (rangeF + approachF)) * 100;
  const thermalFlowGpm = heatRejectionBtuh / (WATER_HEAT_CAPACITY_BTUH_PER_GPM_F * rangeF);

  let designFlowGpm = thermalFlowGpm;
  let flowDeviationPct: number | null = null;
  if (input.flow_gpm !== undefined) {
    designFlowGpm = input.flow_gpm;
    flowDeviationPct = (Math.abs(input.flow_gpm - thermalFlowGpm) / thermalFlowGpm) * 100;
    if (flowDeviationPct > 2.0) {
      issues.push({
        severity: "warning",
        message: `Caller-supplied flow_gpm (${round(input.flow_gpm, 1)} GPM) differs by ${round(flowDeviationPct, 1)}% from heat-balance flow Q/(500·R) = ${round(thermalFlowGpm, 1)} GPM; evaporation uses exact heat rejection while drift and fan gpm/hp use flow_gpm.`,
        cite: [CITE_ASHRAE_CH40],
      });
    }
  }

  if (approachF < PRACTICAL_MIN_APPROACH_F) {
    issues.push({
      severity: "warning",
      message: `Tight cooling tower approach (${round(approachF, 2)} °F < ${PRACTICAL_MIN_APPROACH_F} °F practical ASHRAE Ch. 40 limit): tower fill size, footprint, and fan power increase steeply below 5 °F approach.`,
      cite: [CITE_ASHRAE_CH40],
    });
  }
  if (rangeF < 5 || rangeF > 25) {
    issues.push({
      severity: "warning",
      message: `Cooling range (${round(rangeF, 2)} °F) is outside typical HVAC condenser water range (5–25 °F); verify chiller condenser tube velocity and manufacturer thermal curves.`,
      cite: [CITE_ASHRAE_CH40],
    });
  }

  // 3. Multi-cell & redundancy breakdown
  const dutyCells = input.cells;
  const standbyCells = input.redundancy === "n_plus_1" ? 1 : 0;
  const installedCells = dutyCells + standbyCells;
  const flowPerCellGpm = designFlowGpm / dutyCells;
  const heatRejectionPerCellBtuh = heatRejectionBtuh / dutyCells;

  // 4. Water mass balance (ASHRAE Ch. 40 / CTI)
  const evaporationGpm = (thermalFlowGpm * rangeF * input.evap_latent_fraction) / 1000;
  const evaporationConservativeGpm = (thermalFlowGpm * rangeF) / 1000;
  const driftGpm = designFlowGpm * (input.drift_rate_pct / 100);
  const targetCoc = input.cycles_of_concentration;
  const maxDriftLimitedCoc = driftGpm > 0 ? 1 + evaporationGpm / driftGpm : null;

  const rawBlowdownGpm = (evaporationGpm - (targetCoc - 1) * driftGpm) / (targetCoc - 1);
  const driftLimited = rawBlowdownGpm < -1e-12;
  const blowdownGpm = driftLimited ? 0 : Math.max(0, rawBlowdownGpm);
  const effectiveCoc = driftLimited && maxDriftLimitedCoc !== null ? maxDriftLimitedCoc : targetCoc;

  if (driftLimited && maxDriftLimitedCoc !== null) {
    issues.push({
      severity: "warning",
      message: `Drift loss (${round(driftGpm, 4)} GPM at ${input.drift_rate_pct}%) caps achievable cycles of concentration at ${round(maxDriftLimitedCoc, 2)} (below target ${targetCoc}); blowdown clamped to 0 GPM. Specify lower-drift cellular eliminators to achieve higher cycles.`,
      cite: [CITE_WATER_BALANCE],
    });
  }

  const makeupGpm = evaporationGpm + driftGpm + blowdownGpm;
  const makeupGph = makeupGpm * 60;
  const makeupGpd = makeupGph * input.peak_hours_per_day;
  const makeupPipe = selectMakeupPipe(makeupGpm);

  if (makeupPipe.velocityFps > MAKEUP_PIPE_MAX_VELOCITY_FPS) {
    issues.push({
      severity: "warning",
      message: `Make-up water velocity in largest standard 8 in pipe (${round(makeupPipe.velocityFps, 2)} ft/s) exceeds ${MAKEUP_PIPE_MAX_VELOCITY_FPS} ft/s; size a larger or dual make-up header.`,
      cite: [CITE_MAKEUP_PIPE],
    });
  }

  // 5. Optional water chemistry TDS limit check
  let maxTdsCoc: number | null = null;
  let basinTdsPpm: number | null = null;
  let waterChemistryPass: boolean | null = null;
  if (input.makeup_tds_ppm !== undefined && input.max_basin_tds_ppm !== undefined) {
    maxTdsCoc = input.max_basin_tds_ppm / input.makeup_tds_ppm;
    basinTdsPpm = input.makeup_tds_ppm * effectiveCoc;
    waterChemistryPass = effectiveCoc <= maxTdsCoc + 1e-9;
    if (!waterChemistryPass) {
      issues.push({
        severity: "error",
        message: `Operating cycles of concentration (${round(effectiveCoc, 2)}) produces ${round(basinTdsPpm, 0)} ppm basin TDS, exceeding max_basin_tds_ppm (${input.max_basin_tds_ppm} ppm; max allowable COC = ${round(maxTdsCoc, 2)}).`,
        cite: [CITE_WATER_BALANCE],
      });
    }
  }

  // 6. Optional ASHRAE 90.1-2022 Table 6.8.1-7 fan power check
  const ashrae901MinGpmPerHp = ASHRAE_90_1_MIN_GPM_PER_HP[input.tower_type];
  let fanGpmPerHp: number | null = null;
  let fanPowerPass: boolean | null = null;
  if (input.fan_hp_total !== undefined) {
    fanGpmPerHp = designFlowGpm / input.fan_hp_total;
    fanPowerPass = fanGpmPerHp >= ashrae901MinGpmPerHp - 1e-9;
    if (!fanPowerPass) {
      issues.push({
        severity: "error",
        message: `Fan power efficiency (${round(fanGpmPerHp, 2)} gpm/hp) is below ASHRAE 90.1-2022 Table 6.8.1-7 minimum of ${ashrae901MinGpmPerHp} gpm/hp for ${TOWER_TYPE_LABELS[input.tower_type]}.`,
        cite: [CITE_ASHRAE_90_1],
      });
    }
    const isStandardCti = Math.abs(input.ewt_f - 95) < 1e-6 && Math.abs(input.lwt_f - 85) < 1e-6 && Math.abs(input.wet_bulb_f - 78) < 1e-6;
    if (!isStandardCti) {
      issues.push({
        severity: "warning",
        message: `Design temperatures (${input.ewt_f}/${input.lwt_f}/${input.wet_bulb_f} °F) differ from CTI standard rating conditions (95/85/78 °F); confirm CTI-certified gpm/hp rating at standard conditions for ASHRAE 90.1-2022 Table 6.8.1-7 compliance.`,
        cite: [CITE_ASHRAE_90_1, CITE_CTI_STD201],
      });
    }
  }

  // 7. Optional cold-water basin / sump volume & draindown check
  const basinOperatingReserveGal = Math.max(designFlowGpm * input.basin_surge_minutes, makeupGpm * 5.0);
  const pipingDraindownGal = input.piping_draindown_gal ?? null;
  const requiredBasinVolumeGal = basinOperatingReserveGal + (pipingDraindownGal ?? 0);
  const basinVolumeGal = input.basin_volume_gal ?? null;
  let basinMarginGal: number | null = null;
  let basinPass: boolean | null = null;
  if (basinVolumeGal !== null) {
    basinMarginGal = basinVolumeGal - requiredBasinVolumeGal;
    basinPass = basinMarginGal >= -1e-9;
    if (!basinPass) {
      issues.push({
        severity: "error",
        message: `Cold-water basin volume (${round(basinVolumeGal, 0)} gal) is below required ${round(requiredBasinVolumeGal, 0)} gal (${round(basinOperatingReserveGal, 0)} gal operating reserve + ${round(pipingDraindownGal ?? 0, 0)} gal piping draindown); overflow or pump cavitation risk.`,
        cite: [CITE_BASIN],
      });
    }
  }

  const passes = waterChemistryPass !== false && fanPowerPass !== false && basinPass !== false;

  const detail: CoolingTowerSizingDetail = {
    capacityMode,
    chillerTons,
    heatRejectionBtuhPerTon,
    heatRejectionBtuh: round(heatRejectionBtuh, 1),
    heatRejectionMbtuh: round(heatRejectionMbtuh, 3),
    ctiNominalTons: round(ctiNominalTons, 2),
    ewtF: input.ewt_f,
    lwtF: input.lwt_f,
    wetBulbF: input.wet_bulb_f,
    rangeF: round(rangeF, 2),
    approachF: round(approachF, 2),
    effectivenessPct: round(effectivenessPct, 2),
    thermalFlowGpm: round(thermalFlowGpm, 2),
    designFlowGpm: round(designFlowGpm, 2),
    flowDeviationPct: flowDeviationPct !== null ? round(flowDeviationPct, 2) : null,
    dutyCells,
    standbyCells,
    installedCells,
    redundancy: input.redundancy,
    flowPerCellGpm: round(flowPerCellGpm, 2),
    heatRejectionPerCellBtuh: round(heatRejectionPerCellBtuh, 1),
    evapLatentFraction: input.evap_latent_fraction,
    evaporationGpm: round(evaporationGpm, 4),
    evaporationConservativeGpm: round(evaporationConservativeGpm, 4),
    driftRatePct: input.drift_rate_pct,
    driftGpm: round(driftGpm, 4),
    targetCoc,
    effectiveCoc: round(effectiveCoc, 3),
    maxDriftLimitedCoc: maxDriftLimitedCoc !== null ? round(maxDriftLimitedCoc, 2) : null,
    driftLimited,
    blowdownGpm: round(blowdownGpm, 4),
    makeupGpm: round(makeupGpm, 4),
    makeupGph: round(makeupGph, 2),
    peakHoursPerDay: input.peak_hours_per_day,
    makeupGpd: round(makeupGpd, 1),
    recommendedMakeupPipeIn: makeupPipe.nominalIn,
    makeupPipeVelocityFps: round(makeupPipe.velocityFps, 2),
    makeupTdsPpm: input.makeup_tds_ppm ?? null,
    maxBasinTdsPpm: input.max_basin_tds_ppm ?? null,
    maxTdsCoc: maxTdsCoc !== null ? round(maxTdsCoc, 3) : null,
    basinTdsPpm: basinTdsPpm !== null ? round(basinTdsPpm, 1) : null,
    waterChemistryPass,
    towerType: input.tower_type,
    fanHpTotal: input.fan_hp_total ?? null,
    fanGpmPerHp: fanGpmPerHp !== null ? round(fanGpmPerHp, 2) : null,
    ashrae901MinGpmPerHp,
    fanPowerPass,
    basinSurgeMinutes: input.basin_surge_minutes,
    basinOperatingReserveGal: round(basinOperatingReserveGal, 1),
    pipingDraindownGal,
    requiredBasinVolumeGal: round(requiredBasinVolumeGal, 1),
    basinVolumeGal,
    basinMarginGal: basinMarginGal !== null ? round(basinMarginGal, 1) : null,
    basinPass,
    passes,
  };

  const values: CalcValue[] = [
    { key: "heat_rejection_btuh", label: "Total heat rejection", value: detail.heatRejectionBtuh, unit: "Btu/h", cite: [CITE_ASHRAE_CH40, CITE_CTI_STD201] },
    { key: "heat_rejection_mbtuh", label: "Total heat rejection (MBH)", value: detail.heatRejectionMbtuh, unit: "MBH", cite: [CITE_ASHRAE_CH40, CITE_CTI_STD201] },
    { key: "cti_nominal_tons", label: "CTI nominal tons (15,000 Btu/h-ton)", value: detail.ctiNominalTons, unit: null, cite: [CITE_CTI_STD201] },
    { key: "range_f", label: "Cooling range (EWT - LWT)", value: detail.rangeF, unit: "degF", cite: [CITE_ASHRAE_CH40] },
    { key: "approach_f", label: "Cooling approach (LWT - WB)", value: detail.approachF, unit: "degF", cite: [CITE_ASHRAE_CH40] },
    { key: "effectiveness_pct", label: "Thermal effectiveness R / (R + A)", value: detail.effectivenessPct, unit: "%", cite: [CITE_ASHRAE_CH40] },
    { key: "thermal_flow_gpm", label: "Condenser water thermal flow Q / (500 * R)", value: detail.thermalFlowGpm, unit: "gpm", cite: [CITE_ASHRAE_CH40] },
    { key: "design_flow_gpm", label: "Design condenser water circulation flow", value: detail.designFlowGpm, unit: "gpm", cite: [CITE_ASHRAE_CH40] },
    { key: "duty_cells", label: "Active duty cells", value: detail.dutyCells, unit: null, cite: [CITE_CTI_STD201] },
    { key: "standby_cells", label: "Standby redundant cells", value: detail.standbyCells, unit: null, cite: [CITE_CTI_STD201] },
    { key: "installed_cells", label: "Total installed cells", value: detail.installedCells, unit: null, cite: [CITE_CTI_STD201] },
    { key: "flow_per_cell_gpm", label: "Condenser flow per duty cell", value: detail.flowPerCellGpm, unit: "gpm", cite: [CITE_ASHRAE_CH40, CITE_CTI_STD201] },
    { key: "heat_rejection_per_cell_btuh", label: "Heat rejection per duty cell", value: detail.heatRejectionPerCellBtuh, unit: "Btu/h", cite: [CITE_ASHRAE_CH40, CITE_CTI_STD201] },
    { key: "evaporation_gpm", label: "Evaporation loss (exact latent share)", value: detail.evaporationGpm, unit: "gpm", cite: [CITE_WATER_BALANCE] },
    { key: "evaporation_conservative_gpm", label: "Evaporation loss (0.001*GPM*R rule of thumb)", value: detail.evaporationConservativeGpm, unit: "gpm", cite: [CITE_WATER_BALANCE] },
    { key: "drift_gpm", label: "Drift loss", value: detail.driftGpm, unit: "gpm", cite: [CITE_WATER_BALANCE] },
    { key: "effective_coc", label: "Effective cycles of concentration", value: detail.effectiveCoc, unit: "ratio", cite: [CITE_WATER_BALANCE] },
    { key: "max_drift_limited_coc", label: "Max drift-limited COC (1 + E/D)", value: detail.maxDriftLimitedCoc, unit: "ratio", cite: [CITE_WATER_BALANCE] },
    { key: "drift_limited", label: "Drift-limited cycles flag", value: detail.driftLimited, unit: null, cite: [CITE_WATER_BALANCE] },
    { key: "blowdown_gpm", label: "Blowdown (bleed) drain flow", value: detail.blowdownGpm, unit: "gpm", cite: [CITE_WATER_BALANCE] },
    { key: "makeup_gpm", label: "Total make-up water flow", value: detail.makeupGpm, unit: "gpm", cite: [CITE_WATER_BALANCE] },
    { key: "makeup_gph", label: "Total make-up water hourly rate", value: detail.makeupGph, unit: "gph", cite: [CITE_WATER_BALANCE] },
    { key: "makeup_gpd", label: "Peak daily make-up water volume", value: detail.makeupGpd, unit: "gpd", cite: [CITE_WATER_BALANCE] },
    { key: "recommended_makeup_pipe_in", label: "Recommended make-up supply pipe (Sch 40)", value: detail.recommendedMakeupPipeIn, unit: "in", cite: [CITE_MAKEUP_PIPE] },
    { key: "makeup_pipe_velocity_fps", label: "Make-up pipe velocity", value: detail.makeupPipeVelocityFps, unit: "ft/s", cite: [CITE_MAKEUP_PIPE] },
  ];
  if (detail.maxTdsCoc !== null) {
    values.push(
      { key: "max_tds_coc", label: "Max allowable COC from TDS ratio", value: detail.maxTdsCoc, unit: "ratio", cite: [CITE_WATER_BALANCE] },
      { key: "basin_tds_ppm", label: "Operating basin TDS (ppm)", value: detail.basinTdsPpm, unit: null, cite: [CITE_WATER_BALANCE] },
      { key: "water_chemistry_pass", label: "Water chemistry TDS check", value: detail.waterChemistryPass, unit: null, cite: [CITE_WATER_BALANCE] },
    );
  }
  if (detail.fanGpmPerHp !== null) {
    values.push(
      { key: "fan_gpm_per_hp", label: "Cooling tower fan efficiency (gpm/hp)", value: detail.fanGpmPerHp, unit: null, cite: [CITE_ASHRAE_90_1] },
      { key: "ashrae_90_1_min_gpm_per_hp", label: "ASHRAE 90.1 Table 6.8.1-7 minimum (gpm/hp)", value: detail.ashrae901MinGpmPerHp, unit: null, cite: [CITE_ASHRAE_90_1] },
      { key: "fan_power_pass", label: "ASHRAE 90.1 fan power check", value: detail.fanPowerPass, unit: null, cite: [CITE_ASHRAE_90_1] },
    );
  }
  if (detail.pipingDraindownGal !== null || detail.basinVolumeGal !== null) {
    values.push(
      { key: "basin_operating_reserve_gal", label: "Basin operating surge reserve", value: detail.basinOperatingReserveGal, unit: "gal", cite: [CITE_BASIN] },
      { key: "required_basin_volume_gal", label: "Required basin / sump volume", value: detail.requiredBasinVolumeGal, unit: "gal", cite: [CITE_BASIN] },
    );
    if (detail.basinVolumeGal !== null) {
      values.push(
        { key: "basin_margin_gal", label: "Basin volume margin", value: detail.basinMarginGal, unit: "gal", cite: [CITE_BASIN] },
        { key: "basin_pass", label: "Cold-water basin capacity check", value: detail.basinPass, unit: null, cite: [CITE_BASIN] },
      );
    }
  }
  values.push({ key: "passes", label: "All checked criteria pass", value: detail.passes, unit: null, cite: [CITE_ASHRAE_CH40, CITE_ASHRAE_90_1, CITE_WATER_BALANCE] });

  const steps: CalcStep[] = [
    {
      label: "Thermal duty & temperatures",
      detail:
        capacityMode === "chiller_tons"
          ? `${chillerTons} tons × ${heatRejectionBtuhPerTon?.toLocaleString("en-US")} Btu/h-ton = ${detail.heatRejectionBtuh.toLocaleString("en-US")} Btu/h (${detail.ctiNominalTons} CTI nominal tons); R = ${detail.rangeF} °F, A = ${detail.approachF} °F, ε = ${detail.effectivenessPct}%`
          : `Q_rej = ${detail.heatRejectionBtuh.toLocaleString("en-US")} Btu/h (${detail.ctiNominalTons} CTI nominal tons); R = ${detail.rangeF} °F, A = ${detail.approachF} °F, ε = ${detail.effectivenessPct}%`,
      cite: [CITE_ASHRAE_CH40, CITE_CTI_STD201],
    },
    {
      label: "Condenser water flow & cell layout",
      detail: `Q/(500·R) = ${detail.thermalFlowGpm} GPM; design flow = ${detail.designFlowGpm} GPM across ${detail.dutyCells} duty cell(s)${detail.standbyCells > 0 ? ` + ${detail.standbyCells} standby (N+1, ${detail.installedCells} installed)` : ""} => ${detail.flowPerCellGpm} GPM/cell (${detail.heatRejectionPerCellBtuh.toLocaleString("en-US")} Btu/h per cell)`,
      cite: [CITE_ASHRAE_CH40, CITE_CTI_STD201],
    },
    {
      label: "Water mass balance (E, D, B, M)",
      detail: `E = ${detail.evaporationGpm} GPM (f_evap=${detail.evapLatentFraction}; conservative 1.0=${detail.evaporationConservativeGpm} GPM), D = ${detail.driftGpm} GPM (${detail.driftRatePct}%), B = ${detail.blowdownGpm} GPM at COC ${detail.effectiveCoc}${detail.driftLimited ? " (drift-limited)" : ""}, M = ${detail.makeupGpm} GPM (${detail.makeupGph} GPH, ${detail.makeupGpd.toLocaleString("en-US")} gal/day at ${detail.peakHoursPerDay} h/d); recommended make-up pipe ${detail.recommendedMakeupPipeIn} in Sch 40 at ${detail.makeupPipeVelocityFps} ft/s`,
      cite: [CITE_WATER_BALANCE, CITE_MAKEUP_PIPE],
    },
    ...(detail.maxTdsCoc !== null
      ? [
          {
            label: "Water chemistry TDS check",
            detail: `Max COC = ${detail.maxBasinTdsPpm}/${detail.makeupTdsPpm} = ${detail.maxTdsCoc}; operating basin TDS = ${detail.basinTdsPpm} ppm (${detail.waterChemistryPass ? "PASS" : "FAIL"})`,
            cite: [CITE_WATER_BALANCE],
          },
        ]
      : []),
    ...(detail.fanGpmPerHp !== null
      ? [
          {
            label: "ASHRAE 90.1-2022 fan power check",
            detail: `${detail.designFlowGpm} GPM / ${detail.fanHpTotal} hp = ${detail.fanGpmPerHp} gpm/hp vs Table 6.8.1-7 min ${detail.ashrae901MinGpmPerHp} gpm/hp (${TOWER_TYPE_LABELS[detail.towerType]}) => ${detail.fanPowerPass ? "PASS" : "FAIL"}`,
            cite: [CITE_ASHRAE_90_1],
          },
        ]
      : []),
    ...(detail.pipingDraindownGal !== null || detail.basinVolumeGal !== null
      ? [
          {
            label: "Cold-water basin / sump check",
            detail: `Required = ${detail.basinOperatingReserveGal} gal surge + ${detail.pipingDraindownGal ?? 0} gal draindown = ${detail.requiredBasinVolumeGal} gal${detail.basinVolumeGal !== null ? ` vs ${detail.basinVolumeGal} gal available (${detail.basinPass ? "PASS" : "FAIL"})` : " (sizing only)"}`,
            cite: [CITE_BASIN],
          },
        ]
      : []),
  ];

  return { values, steps, issues, detail };
}

export const coolingTowerSizingCalc = defineCalc({
  id: COOLING_TOWER_CALC_ID,
  version: "1.0.0",
  domain: "mechanical",
  title: "Cooling tower thermal duty, water balance & fan power (ASHRAE Ch. 40 / 90.1)",
  summary:
    "Sizes cooling tower thermal heat rejection (from chiller tons + rejection factor or direct Btu/h / MBH), range, approach, thermal effectiveness, condenser water flow GPM, CTI nominal tons, multi-cell N+1 layout, evaporation/drift/blowdown/make-up water balance and pipe sizing at cycles of concentration (with optional TDS limit check), ASHRAE 90.1-2022 Table 6.8.1-7 fan gpm/hp efficiency check, and optional cold-water basin draindown verification.",
  codeFamily: null,
  needsModel: false,
  input: coolingTowerSizingInputSchema,
  example: {
    chiller_tons: 500,
    ewt_f: 95,
    lwt_f: 85,
    wet_bulb_f: 78,
    cells: 1,
    cycles_of_concentration: 5.0,
    tower_type: "open_axial",
    fan_hp_total: 30,
  },
  references: COOLING_TOWER_REFERENCES,
  run: (input) => runCoolingTowerSizing(input),
});
