import { asElementId } from "@permitzip/bim-kernel";
import { z } from "zod";
import { defineCalc, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { VENTILATION_STANDARD_IDS, type VentilationCite } from "./kernel-seam";
import {
  evaluateMultiZoneSystemFromModel,
  evaluateMultiZoneVentilation,
  type MultiZoneVentilationResult,
  type MultiZoneZoneInput,
} from "./multi-zone";
import { VENTILATION_PACK_VERSION } from "./standards";

/**
 * Multi-zone ventilation efficiency (Ev) and required outdoor air intake (Vot)
 * on the calc plugin interface (ASHRAE 62.1-2019 §6.2.5 / Normative Appendix A
 * and IMC 2021 403.3.1.1.2.3.3).
 *
 * Works in two modes:
 * - Model mode (`unit_id`): reads the unit's served zones, space ventilation
 *   requirements, zone primary airflows, and unit outdoor air from the model.
 * - Standalone mode (`zones`): evaluates an explicit list of zones without
 *   requiring `unit_id` (and without reading the model).
 */

const zoneInputSchema = z
  .object({
    zone_id: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    voz_cfm: z.number().min(0).max(500_000).describe("Zone outdoor airflow Voz, cfm."),
    vbz_cfm: z.number().min(0).max(500_000).optional().describe("Breathing-zone outdoor airflow Vbz, cfm (defaults to Voz × Ez)."),
    rp_pz_cfm: z.number().min(0).max(500_000).optional().describe("People outdoor air component Rp·Pz, cfm."),
    ra_az_cfm: z.number().min(0).max(500_000).optional().describe("Area outdoor air component Ra·Az, cfm."),
    ez: z.number().positive().max(2).optional().describe("Zone air distribution effectiveness Ez (default 1.0)."),
    primary_airflow_vpz_cfm: z.number().positive().max(1_000_000).describe("Zone primary airflow Vpz, cfm."),
    discharge_airflow_vdz_cfm: z.number().positive().max(1_000_000).optional().describe("Zone discharge airflow Vdz, cfm (defaults to Vpz, or Vpz / Ep when Ep is provided)."),
    local_recirculation_er: z.number().min(0).max(1).optional().describe("Secondary recirculation fraction Er in [0, 1] (0 = local zone recirculation; >0..1 = system return plenum fraction)."),
    primary_air_fraction_ep: z.number().positive().max(1).optional().describe("Primary air fraction Ep = Vpz / Vdz in (0, 1] (default 1.0)."),
  })
  .strict();

const input = z
  .object({
    unit_id: z.string().min(1).max(200).optional().describe("Serving unit element id in the model. Omit when supplying explicit zones."),
    system_label: z.string().min(1).max(200).optional().describe("System or equipment label (standalone mode)."),
    standard: z.enum(VENTILATION_STANDARD_IDS).optional().describe("Ventilation standard: ashrae_62_1 or imc."),
    method: z.enum(["simplified", "appendix_a"]).default("appendix_a").describe("appendix_a: ASHRAE 62.1 Normative Appendix A (default). simplified: Table 6-3 / §6.2.5.3.1 (Zpz ≤ 0.55)."),
    occupant_diversity_d: z.number().gt(0).lte(1).optional().describe("System occupant diversity D in (0, 1] for this run. Left out: the value stored on the unit with its reason (mechanical.occupant_diversity), else 1.0."),
    system_primary_airflow_vps_cfm: z.number().positive().max(2_000_000).optional().describe("System primary airflow Vps, cfm (defaults to Σ Vpz)."),
    unit_outdoor_air_cfm: z.number().min(0).max(500_000).nullable().optional().describe("Scheduled/commanded unit outdoor air intake, cfm."),
    unit_min_outdoor_air_cfm: z.number().min(0).max(500_000).nullable().optional().describe("Stated minimum unit outdoor air intake, cfm (surfaced as a conflict if > unit_outdoor_air_cfm)."),
    unit_exhaust_cfm: z.number().min(0).max(500_000).nullable().optional().describe("Serving unit exhaust airflow, cfm."),
    zone_airflows: z.record(z.string(), z.number().positive().max(1_000_000)).optional().describe("Optional per-zone primary airflow Vpz overrides (cfm) keyed by zone element id in model mode."),
    zones: z.array(zoneInputSchema).min(1).optional().describe("Explicit zone inputs for standalone multi-zone evaluation without requiring unit_id."),
  })
  .strict()
  .refine((v) => v.unit_id !== undefined || (v.zones !== undefined && v.zones.length > 0), {
    message: "Give unit_id (to evaluate a serving unit from the model) or zones (for standalone evaluation).",
  });

const asCitation = (c: VentilationCite): Citation => ({
  source: "code",
  code: c.code,
  edition: c.edition,
  clause: c.clause,
  text: c.text,
});

function toCalcOutput(result: MultiZoneVentilationResult): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: MultiZoneVentilationResult;
} {
  const cites = result.cites.map(asCitation);
  const values: CalcValue[] = [
    { key: "system_label", label: "System", value: result.systemLabel, unit: null, cite: [] },
    { key: "standard", label: "Standard", value: result.standardLabel, unit: null, cite: [] },
    { key: "method", label: "Method", value: result.isSingleZone ? "single_zone" : result.method, unit: null, cite: [] },
    { key: "vou_cfm", label: "Uncorrected outdoor air intake (Vou)", value: round(result.vouCfm, 2), unit: "cfm", cite: cites },
    { key: "vps_cfm", label: "System primary airflow (Vps)", value: round(result.vpsCfm, 2), unit: "cfm", cite: cites },
    { key: "xs", label: "Average outdoor air fraction (Xs)", value: result.xs === null ? null : round(result.xs, 4), unit: "ratio", cite: cites },
    { key: "ev", label: "System ventilation efficiency (Ev)", value: result.ev === null ? null : round(result.ev, 4), unit: "ratio", cite: cites },
    { key: "vot_cfm", label: "Required outdoor air intake (Vot)", value: result.votCfm === null ? null : round(result.votCfm, 2), unit: "cfm", cite: cites },
    { key: "critical_zone", label: "Critical zone", value: result.criticalZoneName, unit: null, cite: cites },
    // Only for a system that stores them, so every other run reads as it always did.
    ...(result.occupantDiversity ? [{ key: "occupant_diversity_d", label: "Occupant diversity used (D)", value: result.occupantDiversityD, unit: "ratio", cite: cites } satisfies CalcValue] : []),
    ...(result.ezCases ? [{ key: "governing_supply", label: "Governing supply case", value: result.ezCases.governing, unit: null, cite: cites } satisfies CalcValue] : []),
    { key: "unit_oa_cfm", label: "Serving unit outdoor air", value: result.unitOutdoorAirCfm === null ? null : round(result.unitOutdoorAirCfm, 2), unit: "cfm", cite: [] },
    { key: "unit_comparison", label: "Unit outdoor air check", value: result.unitComparison, unit: null, cite: [] },
  ];
  const steps: CalcStep[] = [
    ...(result.zoningNotes ?? []).map((detail): CalcStep => ({ label: "Ventilation zones", detail, cite: cites })),
    ...result.steps.map((s) => ({ label: s.label, detail: s.detail, cite: s.cite.map(asCitation) })),
  ];
  const issues: CalcIssue[] = result.issues.map((i) => ({
    severity: i.severity,
    message: i.message,
    cite: i.cite.map(asCitation),
  }));
  return { values, steps, issues, detail: result };
}

export const ventilationMultiZoneCalc = defineCalc({
  id: "mech.ventilation_multi_zone",
  version: VENTILATION_PACK_VERSION,
  domain: "mechanical",
  title: "Multi-zone system ventilation efficiency (Ev) and outdoor air intake (Vot)",
  summary:
    "ASHRAE 62.1-2019 §6.2.5 / Normative Appendix A (and IMC 2021 403.3.1.1.2.3.3) multi-zone system ventilation efficiency Ev, critical zone identification, required outdoor air intake Vot = Vou / Ev, and serving unit outdoor-air check with schedule conflict surfacing. Inspects a model unit via unit_id or evaluates an explicit zones array standalone.",
  codeFamily: null,
  needsModel: true,
  input,
  example: { unit_id: "rtu-1", standard: "ashrae_62_1", method: "appendix_a" },
  run: (args, ctx) => {
    if (args.zones && args.zones.length > 0) {
      const zones: MultiZoneZoneInput[] = args.zones.map((z) => ({
        zoneId: z.zone_id,
        name: z.name,
        vozCfm: z.voz_cfm,
        ...(z.vbz_cfm !== undefined ? { vbzCfm: z.vbz_cfm } : {}),
        ...(z.rp_pz_cfm !== undefined ? { rpPzCfm: z.rp_pz_cfm } : {}),
        ...(z.ra_az_cfm !== undefined ? { raAzCfm: z.ra_az_cfm } : {}),
        ...(z.ez !== undefined ? { ez: z.ez } : {}),
        primaryAirflowVpzCfm: z.primary_airflow_vpz_cfm,
        ...(z.discharge_airflow_vdz_cfm !== undefined ? { dischargeAirflowVdzCfm: z.discharge_airflow_vdz_cfm } : {}),
        ...(z.local_recirculation_er !== undefined ? { localRecirculationEr: z.local_recirculation_er } : {}),
        ...(z.primary_air_fraction_ep !== undefined ? { primaryAirFractionEp: z.primary_air_fraction_ep } : {}),
      }));
      const result = evaluateMultiZoneVentilation({
        ...(args.system_label !== undefined ? { systemLabel: args.system_label } : {}),
        ...(args.standard !== undefined ? { standard: args.standard } : {}),
        method: args.method,
        ...(args.occupant_diversity_d !== undefined ? { occupantDiversityD: args.occupant_diversity_d } : {}),
        ...(args.system_primary_airflow_vps_cfm !== undefined ? { systemPrimaryAirflowVpsCfm: args.system_primary_airflow_vps_cfm } : {}),
        ...(args.unit_outdoor_air_cfm !== undefined ? { unitOutdoorAirCfm: args.unit_outdoor_air_cfm } : {}),
        ...(args.unit_min_outdoor_air_cfm !== undefined ? { unitMinOutdoorAirCfm: args.unit_min_outdoor_air_cfm } : {}),
        ...(args.unit_exhaust_cfm !== undefined ? { unitExhaustCfm: args.unit_exhaust_cfm } : {}),
        zones,
      });
      return toCalcOutput(result);
    }

    if (!ctx.model) {
      return {
        values: [],
        steps: [],
        issues: [{ severity: "error", message: "Multi-zone ventilation by unit_id requires a model (or pass explicit zones).", cite: [] }],
        detail: null,
      };
    }

    const result = evaluateMultiZoneSystemFromModel(ctx.model.elements, asElementId(args.unit_id ?? ""), {
      ...(args.standard !== undefined ? { standard: args.standard } : {}),
      method: args.method,
      ...(args.occupant_diversity_d !== undefined ? { occupantDiversityD: args.occupant_diversity_d } : {}),
      ...(args.system_primary_airflow_vps_cfm !== undefined ? { systemPrimaryAirflowVpsCfm: args.system_primary_airflow_vps_cfm } : {}),
      ...(args.zone_airflows !== undefined ? { zoneAirflows: args.zone_airflows } : {}),
    });
    return toCalcOutput(result);
  },
});

export const MULTI_ZONE_VENTILATION_CALCS = [ventilationMultiZoneCalc] as const;
