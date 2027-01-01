// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { HYDRONIC_GLYCOL_CALC_ID, HYDRONIC_GLYCOL_CALC_VERSION } from "./id";
import {
  glycolPropertiesAt,
  resolveConcentrationPct,
  waterReferencePropertiesAt,
  type ConcentrationBasis,
  type GlycolType,
} from "./properties";
import { HYDRONIC_GLYCOL_REFERENCES } from "./references";

export type HydronicGlycolApplication =
  | "chilled_water"
  | "heating_water"
  | "condenser_water"
  | "snowmelt"
  | "heat_recovery";

export type HydronicGlycolProtectionMode = "freeze" | "burst";
export type HydronicGlycolStatus = "PASS" | "WARN" | "FAIL";
export type HydronicFreezeCheckStatus = "not_checked" | "pass" | "warn" | "fail";

export const HYDRONIC_GLYCOL_INPUTS_NOTE =
  "Fluid properties interpolated from ASHRAE Handbook—Fundamentals Ch. 31 & DOW inhibited glycol tables (0–60% vol, 0–200°F). Verify exact inhibited concentrate datasheet before procurement.";

export const HYDRONIC_GLYCOL_SCOPE_NOTE =
  "Covers aqueous inhibited ethylene and propylene glycol solution properties, freeze/burst protection, flow/thermal capacity factor, coil tubeside derating, Blasius/Darcy-Weisbach hydraulic head correction, ANSI/HI viscosity pump efficiency derating, brake horsepower penalty, and loop glycol charge. Does not size expansion tanks, select specific pump impellers, verify wetted seal metallurgy, or substitute for manufacturer coil selection software.";

const CITE_ASHRAE_CH31: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 31 (Physical Properties of Secondary Coolants / Brines)",
  "Bilinear interpolation of SG, cp, k and log-linear interpolation of dynamic viscosity mu across 0–60% volume and 0–200°F; kinematic viscosity nu = mu / SG; Pr = cp * mu / k",
);
const CITE_FREEZE_BURST: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 31 & Systems Ch. 13",
  "Freeze protection (ice crystal onset) vs burst protection (slush/expansion limit) checked against minimum ambient temperature; minimum 25% vol recommended for corrosion inhibitor & biological stability, <= 55% vol to avoid severe viscosity penalty",
);
const CITE_FLOW_THERMAL: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment, Ch. 13 (Hydronic Heating and Cooling)",
  "Glycol fluid factor C_glycol = 500.4 * SG * cp [Btu/(hr*GPM*F)] vs water baseline C_water = 500; required flow GPM_glycol = Q / (C_glycol * delta_T)",
);
const CITE_COIL_DERATE: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment, Ch. 23 & Dittus–Boelter Tubeside Film Resistance",
  "h_g/h_w = (k_g/k_w)*(nu_w/nu_g)^0.8*(Pr_g/Pr_w)^0.35; coil conductance ratio U_g/U_w = 1 / (0.85 + 0.15 * h_w/h_g) combined with capacity-rate factor min(1, C_glycol/500)^0.25",
);
const CITE_HYDRAULIC_HEAD: Citation = methodCite(
  "ASHRAE Systems Ch. 13 / Darcy–Weisbach–Blasius Hydraulic Head Correction",
  "head_factor = (flow_ratio^1.85) * (nu_glycol / nu_water)^0.15 applied to base water friction head; ANSI/HI 9.6.7 viscosity efficiency factor C_eta = 1 / (1 + 0.0045 * max(0, nu_cSt - 4)^0.95)",
);
const CITE_PUMP_BHP: Citation = methodCite(
  "Hydraulic Institute Centrifugal Pump Power",
  "BHP = (GPM * Head_ft * SG) / (3960 * eta); bhp_ratio = flow_ratio * head_factor * SG / C_eta",
);
const CITE_CHARGE: Citation = methodCite(
  "ASHRAE Systems Ch. 13 Hydronic Fluid Charge & Expansion",
  "Pure glycol volume = system_volume_gal * (vol_pct / 100), 55-gal drum count = ceil(pure_glycol_gal / 55), expansion ratio vs water approx. 1 + 0.006 * vol_pct",
);

export const hydronicGlycolInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional().describe("Optional hydronic loop or system mark (e.g. CHW-1, HHW-PH, SM-1)."),
    glycol_type: z.enum(["ethylene", "propylene"]).describe("Inhibited glycol base fluid: ethylene or propylene."),
    concentration_pct: z.number().min(0).max(60).describe("Glycol concentration (0 to 60%)."),
    concentration_basis: z.enum(["volume", "weight"]).default("volume").describe("Basis of concentration_pct: volume (default, HVAC standard) or weight."),
    mean_fluid_temp_f: z.number().min(0).max(200).describe("Operating mean fluid temperature in °F (0 to 200°F)."),
    load_btuh: z.number().positive().max(1_000_000_000).optional().describe("Thermal load in Btu/h (provide load_btuh or load_mbh)."),
    load_mbh: z.number().positive().max(1_000_000).optional().describe("Thermal load in MBH (1,000 Btu/h; provide load_btuh or load_mbh)."),
    delta_t_f: z.number().positive().max(150).describe("Design loop temperature difference delta-T in °F."),
    base_water_head_ft: z.number().positive().max(1000).optional().describe("Optional base pure-water system hydraulic head in ft w.g. for adjusted head and pump BHP."),
    pump_efficiency: z.number().gt(0.1).lte(0.98).default(0.72).describe("Base water centrifugal pump efficiency as a decimal (0.10 to 0.98; default 0.72)."),
    min_ambient_f: z.number().min(-65).max(120).optional().describe("Optional design minimum ambient temperature in °F for freeze and burst protection verification."),
    safety_margin_f: z.number().min(0).max(30).default(0).describe("Optional extra freeze safety margin below min_ambient_f in °F (default 0°F)."),
    protection_mode: z.enum(["freeze", "burst"]).default("freeze").describe("Freeze protection (no ice crystals, default) or burst protection only."),
    cold_start_temp_f: z.number().min(0).max(200).optional().describe("Optional cold-start fluid temperature in °F (e.g. 20°F for snowmelt start-up viscosity & BHP check)."),
    system_volume_gal: z.number().positive().max(500_000).optional().describe("Optional total hydronic loop volume in US gallons for pure glycol charge and 55-gal drum count."),
    application: z
      .enum(["chilled_water", "heating_water", "condenser_water", "snowmelt", "heat_recovery"])
      .default("chilled_water")
      .describe("Hydronic loop application."),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.load_btuh === undefined && v.load_mbh === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["load_btuh"],
        message: "Provide either load_btuh or load_mbh.",
      });
    }
    if (v.load_btuh !== undefined && v.load_mbh !== undefined) {
      if (Math.abs(v.load_btuh - v.load_mbh * 1000) > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["load_mbh"],
          message: `load_btuh (${v.load_btuh}) and load_mbh (${v.load_mbh}) disagree; pass only one or matching values.`,
        });
      }
    }
  });

export type HydronicGlycolInput = z.input<typeof hydronicGlycolInputSchema>;
export type HydronicGlycolParsedInput = z.output<typeof hydronicGlycolInputSchema>;

export interface HydronicColdStartCheck {
  readonly tempF: number;
  readonly frozen: boolean;
  readonly sg: number;
  readonly muCp: number;
  readonly nuCst: number;
  readonly waterRefTempF: number;
  readonly waterRefNuCst: number;
  readonly headFactor: number;
  readonly glycolHeadFt: number | null;
  readonly etaCorrection: number;
  readonly etaGlycol: number;
  readonly bhpGlycol: number | null;
  readonly bhpRatio: number;
  readonly bhpIncreasePct: number;
}

export interface HydronicGlycolCharge {
  readonly systemVolumeGal: number;
  readonly pureGlycolGal: number;
  readonly deionizedWaterGal: number;
  readonly drums55Gal: number;
  readonly drums55GalExact: number;
  readonly expansionFactorVsWater: number;
}

export interface HydronicGlycolDeratingResult {
  readonly mark: string | null;
  readonly application: HydronicGlycolApplication;
  readonly glycolType: GlycolType;
  readonly concentrationBasis: ConcentrationBasis;
  readonly concentrationInputPct: number;
  readonly concentrationVolPct: number;
  readonly concentrationWtPct: number;
  readonly meanFluidTempF: number;
  readonly waterRefTempF: number;
  readonly loadBtuh: number;
  readonly loadMbh: number;
  readonly deltaTF: number;
  // Thermophysical properties
  readonly freezePointF: number;
  readonly burstPointF: number;
  readonly sg: number;
  readonly cpBtuLbF: number;
  readonly muCp: number;
  readonly nuCst: number;
  readonly kBtuHrFtF: number;
  readonly prandtl: number;
  readonly waterRefNuCst: number;
  // Flow & thermal capacity
  readonly waterFluidFactor: number;
  readonly glycolFluidFactor: number;
  readonly gpmWater: number;
  readonly gpmGlycol: number;
  readonly flowRatio: number;
  readonly tubesideHeatTransferRatio: number;
  readonly coilCapacityFactor: number;
  readonly coilCapacityDeratePct: number;
  readonly effectiveCoilCapacityBtuh: number;
  readonly requiredCoilOversizeFactor: number;
  // Hydraulic head & pump BHP
  readonly headFactor: number;
  readonly baseWaterHeadFt: number | null;
  readonly glycolHeadFt: number | null;
  readonly pumpEfficiencyWater: number;
  readonly etaCorrection: number;
  readonly pumpEfficiencyGlycol: number;
  readonly bhpWater: number | null;
  readonly bhpGlycol: number | null;
  readonly bhpRatio: number;
  readonly bhpIncreasePct: number;
  // Cold start (optional)
  readonly coldStart: HydronicColdStartCheck | null;
  // Fluid charge (optional)
  readonly charge: HydronicGlycolCharge | null;
  // Freeze & concentration compliance
  readonly minAmbientF: number | null;
  readonly safetyMarginF: number;
  readonly protectionMode: HydronicGlycolProtectionMode;
  readonly freezeMarginF: number | null;
  readonly burstMarginF: number | null;
  readonly freezeCheckStatus: HydronicFreezeCheckStatus;
  readonly operatingAboveFreeze: boolean;
  readonly lowInhibitorWarning: boolean;
  readonly highConcentrationWarning: boolean;
  readonly status: HydronicGlycolStatus;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
}

/** Hydraulic Institute ANSI/HI 9.6.7 centrifugal pump viscosity efficiency correction factor. */
export function hiViscosityEfficiencyCorrection(nuCst: number): number {
  if (nuCst <= 4) return 1;
  return Math.max(0.55, 1 / (1 + 0.0045 * Math.pow(nuCst - 4, 0.95)));
}

/** Blasius/Darcy-Weisbach hydraulic head multiplier from flow increase and kinematic viscosity ratio. */
export function hydraulicHeadFactor(flowRatio: number, nuGlycolCst: number, nuWaterCst: number): number {
  const nuRatio = Math.max(1e-6, nuGlycolCst / nuWaterCst);
  return Math.pow(flowRatio, 1.85) * Math.pow(nuRatio, 0.15);
}

/** Coil overall heat-transfer & capacity derating factor at fixed water-rated GPM. */
export function coilCapacityFactors(
  kGlycol: number,
  kWater: number,
  nuGlycolCst: number,
  nuWaterCst: number,
  prGlycol: number,
  prWater: number,
  glycolFluidFactor: number,
): { readonly tubesideRatio: number; readonly coilCapacityFactor: number } {
  const tubesideRatio =
    (kGlycol / kWater) *
    Math.pow(nuWaterCst / nuGlycolCst, 0.8) *
    Math.pow(prGlycol / prWater, 0.35);
  const conductanceRatio = 1 / (0.85 + 0.15 / tubesideRatio);
  const capacityRateFactor = Math.pow(Math.min(1, glycolFluidFactor / 500), 0.25);
  const coilCapacityFactor = Math.min(1, conductanceRatio * capacityRateFactor);
  return { tubesideRatio, coilCapacityFactor };
}

export function runHydronicGlycolDerating(input: HydronicGlycolParsedInput): {
  readonly values: CalcValue[];
  readonly steps: CalcStep[];
  readonly issues: CalcIssue[];
  readonly detail: HydronicGlycolDeratingResult;
} {
  const { volPct, wtPct } = resolveConcentrationPct(
    input.glycol_type,
    input.concentration_pct,
    input.concentration_basis,
  );
  const loadBtuh = input.load_btuh ?? (input.load_mbh ?? 0) * 1000;
  const loadMbh = loadBtuh / 1000;

  const props = glycolPropertiesAt(input.glycol_type, volPct, input.mean_fluid_temp_f);
  const waterRef = waterReferencePropertiesAt(input.mean_fluid_temp_f);

  const waterFluidFactor = 500;
  const glycolFluidFactor = 500.4 * props.sg * props.cpBtuLbF;
  const gpmWater = loadBtuh / (waterFluidFactor * input.delta_t_f);
  const gpmGlycol = loadBtuh / (glycolFluidFactor * input.delta_t_f);
  const flowRatio = gpmGlycol / gpmWater;

  const { tubesideRatio, coilCapacityFactor } =
    volPct === 0
      ? { tubesideRatio: 1, coilCapacityFactor: 1 }
      : coilCapacityFactors(
          props.kBtuHrFtF,
          waterRef.kBtuHrFtF,
          props.nuCst,
          waterRef.nuCst,
          props.prandtl,
          waterRef.prandtl,
          glycolFluidFactor,
        );
  const coilCapacityDeratePct = (1 - coilCapacityFactor) * 100;
  const effectiveCoilCapacityBtuh = loadBtuh * coilCapacityFactor;
  const requiredCoilOversizeFactor = 1 / coilCapacityFactor;

  const headFactor = volPct === 0 ? 1 : hydraulicHeadFactor(flowRatio, props.nuCst, waterRef.nuCst);
  const baseWaterHeadFt = input.base_water_head_ft ?? null;
  const glycolHeadFt = baseWaterHeadFt !== null ? baseWaterHeadFt * headFactor : null;

  const etaCorrection = hiViscosityEfficiencyCorrection(props.nuCst);
  const pumpEfficiencyWater = input.pump_efficiency;
  const pumpEfficiencyGlycol = pumpEfficiencyWater * etaCorrection;

  const bhpRatio = (flowRatio * headFactor * props.sg) / etaCorrection;
  const bhpIncreasePct = (bhpRatio - 1) * 100;
  const bhpWater =
    baseWaterHeadFt !== null ? (gpmWater * baseWaterHeadFt) / (3960 * pumpEfficiencyWater) : null;
  const bhpGlycol =
    glycolHeadFt !== null ? (gpmGlycol * glycolHeadFt * props.sg) / (3960 * pumpEfficiencyGlycol) : null;

  // Optional cold-start viscosity & pumping check (e.g. snowmelt start-up at 20°F)
  let coldStart: HydronicColdStartCheck | null = null;
  if (input.cold_start_temp_f !== undefined) {
    const csProps = glycolPropertiesAt(input.glycol_type, volPct, input.cold_start_temp_f);
    const csWaterRef = waterReferencePropertiesAt(input.cold_start_temp_f);
    const csHeadFactor = volPct === 0 ? 1 : hydraulicHeadFactor(flowRatio, csProps.nuCst, csWaterRef.nuCst);
    const csHeadFt = baseWaterHeadFt !== null ? baseWaterHeadFt * csHeadFactor : null;
    const csEtaCorr = hiViscosityEfficiencyCorrection(csProps.nuCst);
    const csEta = pumpEfficiencyWater * csEtaCorr;
    const csBhpRatio = (flowRatio * csHeadFactor * csProps.sg) / csEtaCorr;
    const csBhp = csHeadFt !== null ? (gpmGlycol * csHeadFt * csProps.sg) / (3960 * csEta) : null;
    coldStart = {
      tempF: input.cold_start_temp_f,
      frozen: input.cold_start_temp_f <= props.freezePointF,
      sg: csProps.sg,
      muCp: csProps.muCp,
      nuCst: csProps.nuCst,
      waterRefTempF: csWaterRef.refTempF,
      waterRefNuCst: csWaterRef.nuCst,
      headFactor: csHeadFactor,
      glycolHeadFt: csHeadFt,
      etaCorrection: csEtaCorr,
      etaGlycol: csEta,
      bhpGlycol: csBhp,
      bhpRatio: csBhpRatio,
      bhpIncreasePct: (csBhpRatio - 1) * 100,
    };
  }

  // Optional glycol charge & drum count
  let charge: HydronicGlycolCharge | null = null;
  if (input.system_volume_gal !== undefined) {
    const pureGlycolGal = input.system_volume_gal * (volPct / 100);
    const deionizedWaterGal = input.system_volume_gal - pureGlycolGal;
    const drums55GalExact = pureGlycolGal / 55;
    charge = {
      systemVolumeGal: input.system_volume_gal,
      pureGlycolGal,
      deionizedWaterGal,
      drums55Gal: Math.ceil(drums55GalExact),
      drums55GalExact,
      expansionFactorVsWater: 1 + 0.006 * volPct,
    };
  }

  // Compliance checks & warnings
  const issues: CalcIssue[] = [];
  const failedChecks: string[] = [];
  const warnings: string[] = [];

  const operatingAboveFreeze = input.mean_fluid_temp_f > props.freezePointF;
  if (!operatingAboveFreeze) {
    const msg = `Mean fluid temperature (${round(input.mean_fluid_temp_f, 1)}°F) is at or below the solution freeze point (${round(props.freezePointF, 1)}°F). Increase glycol concentration.`;
    failedChecks.push("operating_temp_above_freeze");
    issues.push({ severity: "error", message: msg, cite: [CITE_FREEZE_BURST] });
  }

  if (coldStart?.frozen) {
    const msg = `Cold-start temperature (${round(coldStart.tempF, 1)}°F) is at or below the solution freeze point (${round(props.freezePointF, 1)}°F).`;
    failedChecks.push("cold_start_above_freeze");
    issues.push({ severity: "error", message: msg, cite: [CITE_FREEZE_BURST] });
  }

  const lowInhibitorWarning = volPct > 0 && volPct < 25;
  if (lowInhibitorWarning) {
    const msg = `Glycol concentration (${round(volPct, 1)}% vol) is below the 25% minimum recommended for corrosion inhibitor stability and biological growth prevention.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_FREEZE_BURST] });
  }

  const highConcentrationWarning = volPct > 55;
  if (highConcentrationWarning) {
    const msg = `Glycol concentration (${round(volPct, 1)}% vol) exceeds 55% vol, incurring severe viscosity/pumping penalties with diminishing freeze-point return (ethylene glycol eutectic reverses above ~60%).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_FREEZE_BURST] });
  }

  const minAmbientF = input.min_ambient_f ?? null;
  const freezeMarginF = minAmbientF !== null ? minAmbientF - props.freezePointF : null;
  const burstMarginF = minAmbientF !== null ? minAmbientF - props.burstPointF : null;
  let freezeCheckStatus: HydronicFreezeCheckStatus = "not_checked";

  if (minAmbientF !== null) {
    const requiredLimitF = minAmbientF - input.safety_margin_f;
    if (props.freezePointF <= requiredLimitF) {
      freezeCheckStatus = "pass";
    } else if (input.protection_mode === "burst" && props.burstPointF <= minAmbientF) {
      freezeCheckStatus = "warn";
      const msg = `Burst-protected only at ${round(minAmbientF, 1)}°F (burst point ${round(props.burstPointF, 1)}°F, freeze point ${round(props.freezePointF, 1)}°F): fluid will form ice crystals/slush and cannot be pumped during extreme cold.`;
      warnings.push(msg);
      issues.push({ severity: "warning", message: msg, cite: [CITE_FREEZE_BURST] });
    } else if (props.freezePointF <= minAmbientF) {
      freezeCheckStatus = "warn";
      const msg = `Freeze point (${round(props.freezePointF, 1)}°F) is below minimum ambient (${round(minAmbientF, 1)}°F) but does not satisfy the ${round(input.safety_margin_f, 1)}°F safety margin (limit ${round(requiredLimitF, 1)}°F).`;
      warnings.push(msg);
      issues.push({ severity: "warning", message: msg, cite: [CITE_FREEZE_BURST] });
    } else {
      freezeCheckStatus = "fail";
      failedChecks.push(input.protection_mode === "burst" ? "burst_protection" : "freeze_protection");
      const burstNote =
        props.burstPointF <= minAmbientF
          ? `burst point (${round(props.burstPointF, 1)}°F) is below ambient, so piping is burst-protected only`
          : `burst point (${round(props.burstPointF, 1)}°F) is also above minimum ambient — pipe rupture hazard`;
      const msg = `Freeze protection FAIL: freeze point (${round(props.freezePointF, 1)}°F) exceeds minimum ambient (${round(minAmbientF, 1)}°F); ${burstNote}.`;
      issues.push({ severity: "error", message: msg, cite: [CITE_FREEZE_BURST] });
    }
  }

  if (input.glycol_type === "ethylene" && input.application === "snowmelt") {
    const msg = "Ethylene glycol is toxic; verify local code and double-wall heat exchanger isolation before using in snowmelt or potable-adjacent loops (propylene glycol is typically preferred).";
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_FREEZE_BURST] });
  }

  const status: HydronicGlycolStatus =
    failedChecks.length > 0 ? "FAIL" : freezeCheckStatus === "warn" || lowInhibitorWarning || highConcentrationWarning ? "WARN" : "PASS";

  const detail: HydronicGlycolDeratingResult = {
    mark: input.mark ?? null,
    application: input.application,
    glycolType: input.glycol_type,
    concentrationBasis: input.concentration_basis,
    concentrationInputPct: input.concentration_pct,
    concentrationVolPct: volPct,
    concentrationWtPct: wtPct,
    meanFluidTempF: input.mean_fluid_temp_f,
    waterRefTempF: waterRef.refTempF,
    loadBtuh,
    loadMbh,
    deltaTF: input.delta_t_f,
    freezePointF: props.freezePointF,
    burstPointF: props.burstPointF,
    sg: props.sg,
    cpBtuLbF: props.cpBtuLbF,
    muCp: props.muCp,
    nuCst: props.nuCst,
    kBtuHrFtF: props.kBtuHrFtF,
    prandtl: props.prandtl,
    waterRefNuCst: waterRef.nuCst,
    waterFluidFactor,
    glycolFluidFactor,
    gpmWater,
    gpmGlycol,
    flowRatio,
    tubesideHeatTransferRatio: tubesideRatio,
    coilCapacityFactor,
    coilCapacityDeratePct,
    effectiveCoilCapacityBtuh,
    requiredCoilOversizeFactor,
    headFactor,
    baseWaterHeadFt,
    glycolHeadFt,
    pumpEfficiencyWater,
    etaCorrection,
    pumpEfficiencyGlycol,
    bhpWater,
    bhpGlycol,
    bhpRatio,
    bhpIncreasePct,
    coldStart,
    charge,
    minAmbientF,
    safetyMarginF: input.safety_margin_f,
    protectionMode: input.protection_mode,
    freezeMarginF,
    burstMarginF,
    freezeCheckStatus,
    operatingAboveFreeze,
    lowInhibitorWarning,
    highConcentrationWarning,
    status,
    failedChecks,
    warnings,
  };

  const values: CalcValue[] = [
    { key: "concentration_vol_pct", label: "Glycol concentration (by volume)", value: round(volPct, 2), unit: "%", cite: [CITE_ASHRAE_CH31] },
    { key: "concentration_wt_pct", label: "Glycol concentration (by weight)", value: round(wtPct, 2), unit: "%", cite: [CITE_ASHRAE_CH31] },
    { key: "freeze_point_f", label: "Freeze protection point", value: round(props.freezePointF, 1), unit: "degF", cite: [CITE_FREEZE_BURST] },
    { key: "burst_point_f", label: "Burst protection point", value: round(props.burstPointF, 1), unit: "degF", cite: [CITE_FREEZE_BURST] },
    { key: "sg", label: "Specific gravity (vs 60°F water)", value: round(props.sg, 4), unit: "1", cite: [CITE_ASHRAE_CH31] },
    { key: "cp_btu_lb_f", label: "Specific heat cp (Btu/(lb·°F))", value: round(props.cpBtuLbF, 4), unit: null, cite: [CITE_ASHRAE_CH31] },
    { key: "mu_cp", label: "Dynamic viscosity (cP)", value: round(props.muCp, 3), unit: null, cite: [CITE_ASHRAE_CH31] },
    { key: "nu_cst", label: "Kinematic viscosity (cSt)", value: round(props.nuCst, 3), unit: null, cite: [CITE_ASHRAE_CH31] },
    { key: "k_btu_hr_ft_f", label: "Thermal conductivity (Btu/(hr·ft·°F))", value: round(props.kBtuHrFtF, 4), unit: null, cite: [CITE_ASHRAE_CH31] },
    { key: "prandtl", label: "Prandtl number", value: round(props.prandtl, 2), unit: "1", cite: [CITE_ASHRAE_CH31] },
    { key: "c_glycol", label: "Glycol fluid factor C_glycol (Btu/(hr·GPM·°F))", value: round(glycolFluidFactor, 2), unit: null, cite: [CITE_FLOW_THERMAL] },
    { key: "gpm_water", label: "Baseline pure-water flow rate", value: round(gpmWater, 2), unit: "gpm", cite: [CITE_FLOW_THERMAL] },
    { key: "gpm_glycol", label: "Required glycol flow rate", value: round(gpmGlycol, 2), unit: "gpm", cite: [CITE_FLOW_THERMAL] },
    { key: "flow_ratio", label: "Flow increase multiplier (GPM_glycol / GPM_water)", value: round(flowRatio, 4), unit: "ratio", cite: [CITE_FLOW_THERMAL] },
    { key: "coil_capacity_factor", label: "Coil capacity derate factor (at fixed water-rated GPM)", value: round(coilCapacityFactor, 4), unit: "ratio", cite: [CITE_COIL_DERATE] },
    { key: "effective_coil_capacity_btuh", label: "Effective coil capacity at fixed water-rated GPM", value: round(effectiveCoilCapacityBtuh, 0), unit: "Btu/h", cite: [CITE_COIL_DERATE] },
    { key: "head_factor", label: "Hydraulic head correction factor", value: round(headFactor, 4), unit: "ratio", cite: [CITE_HYDRAULIC_HEAD] },
    { key: "glycol_head_ft", label: "Adjusted glycol hydraulic head", value: glycolHeadFt !== null ? round(glycolHeadFt, 2) : null, unit: "ft", cite: [CITE_HYDRAULIC_HEAD] },
    { key: "eta_correction", label: "ANSI/HI viscosity pump efficiency factor", value: round(etaCorrection, 4), unit: "ratio", cite: [CITE_HYDRAULIC_HEAD] },
    { key: "eta_glycol", label: "Viscosity-adjusted pump efficiency", value: round(pumpEfficiencyGlycol, 4), unit: "ratio", cite: [CITE_HYDRAULIC_HEAD] },
    { key: "bhp_water", label: "Baseline water pump brake horsepower", value: bhpWater !== null ? round(bhpWater, 3) : null, unit: "hp", cite: [CITE_PUMP_BHP] },
    { key: "bhp_glycol", label: "Glycol pump brake horsepower", value: bhpGlycol !== null ? round(bhpGlycol, 3) : null, unit: "hp", cite: [CITE_PUMP_BHP] },
    { key: "bhp_ratio", label: "Pump BHP multiplier (BHP_glycol / BHP_water)", value: round(bhpRatio, 4), unit: "ratio", cite: [CITE_PUMP_BHP] },
    { key: "bhp_increase_pct", label: "Pump power increase vs water", value: round(bhpIncreasePct, 1), unit: "%", cite: [CITE_PUMP_BHP] },
    { key: "cold_start_mu_cp", label: "Cold-start dynamic viscosity (cP)", value: coldStart ? round(coldStart.muCp, 3) : null, unit: null, cite: [CITE_ASHRAE_CH31] },
    { key: "cold_start_head_factor", label: "Cold-start hydraulic head factor", value: coldStart ? round(coldStart.headFactor, 4) : null, unit: "ratio", cite: [CITE_HYDRAULIC_HEAD] },
    { key: "cold_start_bhp_ratio", label: "Cold-start pump BHP multiplier", value: coldStart ? round(coldStart.bhpRatio, 4) : null, unit: "ratio", cite: [CITE_PUMP_BHP] },
    { key: "pure_glycol_gal", label: "Pure glycol charge volume", value: charge ? round(charge.pureGlycolGal, 1) : null, unit: "gal", cite: [CITE_CHARGE] },
    { key: "deionized_water_gal", label: "Deionized water fill volume", value: charge ? round(charge.deionizedWaterGal, 1) : null, unit: "gal", cite: [CITE_CHARGE] },
    { key: "drums_55_gal", label: "Estimated 55-gallon glycol drums", value: charge ? charge.drums55Gal : null, unit: "ea", cite: [CITE_CHARGE] },
    { key: "freeze_check_status", label: "Freeze protection compliance", value: freezeCheckStatus, unit: null, cite: [CITE_FREEZE_BURST] },
    { key: "status", label: "Overall glycol loop status", value: status, unit: null, cite: [CITE_FREEZE_BURST] },
  ];

  const fluidLabel = `${round(volPct, 1)}% vol (${round(wtPct, 1)}% wt) ${input.glycol_type} glycol`;
  const steps: CalcStep[] = [
    {
      label: "Thermophysical properties (ASHRAE Ch. 31)",
      detail: `${fluidLabel} at ${round(input.mean_fluid_temp_f, 1)}°F: SG = ${round(props.sg, 4)}, cp = ${round(props.cpBtuLbF, 4)} Btu/(lb·°F), mu = ${round(props.muCp, 3)} cP (nu = ${round(props.nuCst, 3)} cSt vs water ${round(waterRef.nuCst, 3)} cSt at ${round(waterRef.refTempF, 1)}°F), k = ${round(props.kBtuHrFtF, 4)} Btu/(hr·ft·°F), Pr = ${round(props.prandtl, 2)}. Freeze ${round(props.freezePointF, 1)}°F / Burst ${round(props.burstPointF, 1)}°F.`,
      cite: [CITE_ASHRAE_CH31, CITE_FREEZE_BURST],
    },
    {
      label: "Flow rate & coil capacity adjustment",
      detail: `C_glycol = 500.4 × ${round(props.sg, 4)} × ${round(props.cpBtuLbF, 4)} = ${round(glycolFluidFactor, 2)} Btu/(hr·GPM·°F). At ${round(loadMbh, 1)} MBH and ${round(input.delta_t_f, 1)}°F ΔT: GPM increases from ${round(gpmWater, 2)} (water) to ${round(gpmGlycol, 2)} (×${round(flowRatio, 4)}). Fixed-GPM coil capacity factor = ${round(coilCapacityFactor, 4)} (${round(coilCapacityDeratePct, 1)}% derate, effective ${round(effectiveCoilCapacityBtuh / 1000, 1)} MBH).`,
      cite: [CITE_FLOW_THERMAL, CITE_COIL_DERATE],
    },
    {
      label: "Hydraulic head & pump brake horsepower penalty",
      detail: `head_factor = (${round(flowRatio, 4)})^1.85 × (${round(props.nuCst, 3)}/${round(waterRef.nuCst, 3)})^0.15 = ${round(headFactor, 4)}; ANSI/HI C_eta = ${round(etaCorrection, 4)} (eta = ${round(pumpEfficiencyGlycol, 4)}). Pump BHP multiplier = ${round(bhpRatio, 4)} (+${round(bhpIncreasePct, 1)}% vs water)${baseWaterHeadFt !== null && bhpWater !== null && bhpGlycol !== null && glycolHeadFt !== null ? `: head ${round(baseWaterHeadFt, 1)} → ${round(glycolHeadFt, 2)} ft, BHP ${round(bhpWater, 3)} → ${round(bhpGlycol, 3)} hp` : ""}.`,
      cite: [CITE_HYDRAULIC_HEAD, CITE_PUMP_BHP],
    },
  ];

  if (coldStart) {
    steps.push({
      label: `Cold-start viscosity check at ${round(coldStart.tempF, 1)}°F`,
      detail: `At ${round(coldStart.tempF, 1)}°F: mu = ${round(coldStart.muCp, 3)} cP (nu = ${round(coldStart.nuCst, 3)} cSt), head_factor = ${round(coldStart.headFactor, 4)}, C_eta = ${round(coldStart.etaCorrection, 4)}, cold-start BHP multiplier = ${round(coldStart.bhpRatio, 4)} (+${round(coldStart.bhpIncreasePct, 1)}% vs water)${coldStart.bhpGlycol !== null ? ` (${round(coldStart.bhpGlycol, 3)} hp)` : ""}.`,
      cite: [CITE_ASHRAE_CH31, CITE_HYDRAULIC_HEAD, CITE_PUMP_BHP],
    });
  }

  if (charge) {
    steps.push({
      label: "Loop glycol charge & thermal expansion note",
      detail: `${round(charge.systemVolumeGal, 0)} gal loop at ${round(volPct, 1)}% vol requires ${round(charge.pureGlycolGal, 1)} gal pure ${input.glycol_type} glycol (${charge.drums55Gal} × 55-gal drums, ${round(charge.drums55GalExact, 2)} exact) + ${round(charge.deionizedWaterGal, 1)} gal deionized water. Expansion tank acceptance volume increases ~${round((charge.expansionFactorVsWater - 1) * 100, 0)}% vs pure water (×${round(charge.expansionFactorVsWater, 2)}).`,
      cite: [CITE_CHARGE],
    });
  }

  return { values, steps, issues, detail };
}

export const HYDRONIC_GLYCOL_DERATING_CALC = defineCalc({
  id: HYDRONIC_GLYCOL_CALC_ID,
  version: HYDRONIC_GLYCOL_CALC_VERSION,
  domain: "mechanical",
  title: "ASHRAE hydronic glycol solution properties, freeze/burst protection, coil derating & pump head/BHP correction",
  summary:
    "ASHRAE Fundamentals Ch. 31 & Systems Ch. 13/23 hydronic ethylene and propylene glycol analysis (0–60% vol or wt, 0–200°F): freeze vs burst protection, thermophysical properties (SG, cp, dynamic/kinematic viscosity, thermal conductivity, Prandtl), glycol fluid factor C_glycol = 500.4*SG*cp, flow rate adjustment, fixed-GPM coil capacity derating, Darcy-Weisbach/Blasius hydraulic head correction, ANSI/HI viscosity pump efficiency and BHP penalty, cold-start viscosity check, and loop glycol charge.",
  codeFamily: null,
  needsModel: false,
  input: hydronicGlycolInputSchema,
  example: {
    mark: "CHW-1",
    glycol_type: "propylene",
    concentration_pct: 30,
    mean_fluid_temp_f: 45,
    load_mbh: 1200,
    delta_t_f: 12,
    base_water_head_ft: 60,
    pump_efficiency: 0.72,
    min_ambient_f: 15,
    application: "chilled_water",
  },
  references: HYDRONIC_GLYCOL_REFERENCES,
  run: (input) => runHydronicGlycolDerating(input),
});

export const HYDRONIC_GLYCOL_CALCS = [HYDRONIC_GLYCOL_DERATING_CALC] as const;
