import { z } from "zod";
import { defineCalc, type PackReadDef } from "@permitzip/bim-pack/runtime";
import { unitSystemOf, type BimElement } from "@permitzip/bim-kernel";
import type { Citation } from "@permitzip/bim-calc";
import { computeConcreteVolumeSummary } from "./concrete";
import { constructionJointsForHost, decodeRebarSet, decodeConcreteStructure, penetrationsForHost, rebarSetsInModel } from "./elements";
import { RC_CALC, RC_READ } from "./ids";
import { DEFAULT_LAP_MULTIPLIER, detailLengthText, meetsLapLength, requiredLapMm } from "./lap";
import { summarizeRebarSet, type RebarCut, type RebarShapeCode } from "./shapes";

/**
 * Deterministic RC engineering calculations (`CALC_POINT`) and model reads (`PACK_READ_POINT`):
 * - `rc.bbs_schedule`: BS 8666:2020 / ISO 3766 Bar Bending Schedule takeoff
 * - `rc.structure_summary`: concrete pour volumes (split at C.J.) + steel mass & kg/m³ ratio
 * - `rc.steel_concrete_ratio`: standalone calc with citation and worked example
 * - `rc.lap_length_check`: lap-length screening against an assumed multiple of bar diameter
 */

export interface BbsScheduleRow {
  readonly elementId: string;
  readonly barMark: string;
  readonly markRange?: string;
  readonly shapeCode: RebarShapeCode;
  readonly steelGrade: string;
  readonly diameterMm: number;
  readonly layer: string;
  readonly barCount: number;
  readonly spacingMm: number;
  readonly exactMeanLengthMm: number;
  /** Only for a uniform set. Use cuts for stepped or individually edited bars. */
  readonly bs8666CutLengthMm: number | null;
  readonly cuts: readonly RebarCut[];
  readonly totalLengthM: number;
  readonly totalMassKg: number;
  readonly inverted: boolean;
}

export interface BbsScheduleResult {
  readonly hostId: string | null;
  readonly rows: readonly BbsScheduleRow[];
  readonly totalBarCount: number;
  readonly totalLengthM: number;
  readonly totalMassKg: number;
}

export function buildBbsSchedule(elements: Readonly<Record<string, BimElement>>, hostId?: string): BbsScheduleResult {
  const sets = rebarSetsInModel(elements, hostId).sort((a, b) => a.spec.barMark.localeCompare(b.spec.barMark) || a.id.localeCompare(b.id));
  const rows: BbsScheduleRow[] = [];
  let totalBarCount = 0;
  let totalLengthM = 0;
  let totalMassKg = 0;

  for (const rec of sets) {
    const {
      barCount, totalLengthMm, totalMassKg: massKg, meanCutLengthMm, cuts, uniformCutLengthMm,
    } = summarizeRebarSet(rec.spec, rec.importedPaths);
    rows.push({
      elementId: rec.id,
      barMark: rec.spec.barMark,
      ...(rec.spec.markRange ? { markRange: rec.spec.markRange } : {}),
      shapeCode: rec.spec.shapeCode,
      steelGrade: rec.spec.steelGrade ?? "Unspecified",
      diameterMm: rec.spec.diameterMm,
      layer: rec.spec.layer,
      barCount,
      spacingMm: rec.spec.spacingMm,
      exactMeanLengthMm: Math.round(meanCutLengthMm * 10) / 10,
      bs8666CutLengthMm: uniformCutLengthMm === null ? null : cuts[0]?.bs8666CutLengthMm ?? null,
      cuts,
      totalLengthM: Math.round(totalLengthMm) / 1000,
      totalMassKg: Math.round(massKg * 1000) / 1000,
      inverted: Boolean(rec.spec.inverted),
    });
    totalBarCount += barCount;
    totalLengthM += totalLengthMm / 1000;
    totalMassKg += massKg;
  }

  return {
    hostId: hostId ?? null,
    rows,
    totalBarCount,
    totalLengthM: Math.round(totalLengthM * 1000) / 1000,
    totalMassKg: Math.round(totalMassKg * 1000) / 1000,
  };
}

export interface StructureSummaryResult {
  readonly hostId: string;
  readonly name: string;
  readonly concreteGrade: string;
  readonly grossVolumeM3: number;
  readonly voidVolumeM3: number;
  readonly netVolumeM3: number;
  readonly lowerPourVolumeM3: number;
  readonly upperPourVolumeM3: number;
  readonly kickerHeightMm: number | null;
  readonly totalBarCount: number;
  readonly totalSteelMassKg: number;
  readonly reinforcementRatioKgPerM3: number;
}

export function buildStructureSummary(elements: Readonly<Record<string, BimElement>>, hostId: string): StructureSummaryResult | null {
  const host = decodeConcreteStructure(elements[hostId]);
  if (!host) return null;
  const pens = penetrationsForHost(elements, hostId);
  const joints = constructionJointsForHost(elements, hostId);
  const vol = computeConcreteVolumeSummary(host, pens, joints[0]);
  const bbs = buildBbsSchedule(elements, hostId);
  const ratio = vol.netVolumeM3 > 0 ? bbs.totalMassKg / vol.netVolumeM3 : 0;
  return {
    hostId,
    name: host.name,
    concreteGrade: host.concreteGrade,
    grossVolumeM3: Math.round(vol.grossVolumeM3 * 1000) / 1000,
    voidVolumeM3: Math.round(vol.voidVolumeM3 * 1000) / 1000,
    netVolumeM3: Math.round(vol.netVolumeM3 * 1000) / 1000,
    lowerPourVolumeM3: Math.round(vol.lowerPourVolumeM3 * 1000) / 1000,
    upperPourVolumeM3: Math.round(vol.upperPourVolumeM3 * 1000) / 1000,
    kickerHeightMm: vol.kickerHeightMm,
    totalBarCount: bbs.totalBarCount,
    totalSteelMassKg: bbs.totalMassKg,
    reinforcementRatioKgPerM3: Math.round(ratio * 100) / 100,
  };
}

const geometryQuery = z.object({ id: z.string().trim().min(1), index: z.number().int().nonnegative().default(0) }).strict();

export const RC_PACK_READS: readonly PackReadDef[] = [
  {
    id: RC_READ.rebarGeometry,
    label: "Read a rebar set's editable layout or one independent IFC path in world millimetres by id and zero-based index",
    run(model, input) {
      const query = geometryQuery.safeParse(input);
      if (!query.success) return { error: "Provide a rebar set id and an optional non-negative integer index." };
      const { id, index } = query.data;
      const record = decodeRebarSet(model.elements[id]);
      if (!record) return { error: "Rebar set not found." };
      const { spec, importedPaths } = record;
      if (!importedPaths) return { mode: "parametric", spec };
      const path = importedPaths[index];
      if (!path) return { error: "Bar index out of range." };
      return { mode: "paths", index, count: importedPaths.length, diameterMm: spec.diameterMm,
        layer: spec.importedCuts?.[index]?.[1] ?? spec.layer, path };
    },
  },
  {
    id: RC_READ.bbsSchedule,
    label: "Rebar schedule and reinforcement takeoff, bar bending schedule and steel mass (BS 8666 / ISO 3766)",
    run(model, input) {
      const args = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : undefined;
      const hostId = typeof args?.hostId === "string" && args.hostId.trim() ? args.hostId.trim() : undefined;
      return buildBbsSchedule(model.elements, hostId);
    },
  },
  {
    id: RC_READ.structureSummary,
    label: "Reinforced concrete structure volume, pour split, and steel ratio summary",
    run(model, input) {
      const args = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : undefined;
      const hostId = typeof args?.hostId === "string" && args.hostId.trim() ? args.hostId.trim() : "";
      if (!hostId) return { error: "Provide hostId of an rc.concrete_structure element." };
      return buildStructureSummary(model.elements, hostId) ?? { error: `Concrete structure "${hostId}" was not found.` };
    },
  },
];

const RC_REVIEW_NOTE = "Verify design lap lengths, bond conditions, and reinforcement ratios before construction.";

const RC_RATIO_CITATION: Citation = {
  source: "method",
  code: "BS 8666",
  edition: "2020",
  clause: "Reinforcement mass ratio",
  text: "BS 8666:2020 bar mass takeoff divided by net cast-in-place concrete volume",
};

const LAP_SCREENING: Citation = {
  source: "design_criteria",
  code: "RC add-on",
  edition: null,
  clause: "Lap screening assumptions",
  text: "Use the greater of the selected multiple of bar diameter and 300 mm for screening.",
};

const ratioInputSchema = z
  .object({
    steelMassKg: z.number().finite().min(0),
    concreteVolumeM3: z.number().finite().positive(),
  })
  .strict();

export const RC_STEEL_CONCRETE_RATIO_CALC = defineCalc({
  id: RC_CALC.steelConcreteRatio,
  version: "1.0.0",
  domain: "rc",
  title: "Reinforcement ratio (kg steel per m³ concrete)",
  summary: "Computes total reinforcing steel mass per cubic metre of net cast-in-place concrete.",
  codeFamily: null,
  needsModel: false,
  input: ratioInputSchema,
  example: { steelMassKg: 1250, concreteVolumeM3: 10 },
  run(input) {
    const ratio = input.steelMassKg / input.concreteVolumeM3;
    const rounded = Math.round(ratio * 100) / 100;
    return {
      values: [
        { key: "steel_mass_kg", label: "Total steel mass", value: input.steelMassKg, unit: "kg", cite: [RC_RATIO_CITATION] },
        { key: "concrete_volume_m3", label: "Net concrete volume", value: input.concreteVolumeM3, unit: "m3", cite: [RC_RATIO_CITATION] },
        { key: "ratio_kg_per_m3", label: "Reinforcement ratio (kg/m³)", value: rounded, unit: "1", cite: [RC_RATIO_CITATION] },
      ],
      steps: [
        {
          label: "Steel-to-concrete ratio",
          detail: `ratio = steelMassKg / concreteVolumeM3 = ${input.steelMassKg.toFixed(1)} kg / ${input.concreteVolumeM3.toFixed(3)} m³ = ${rounded.toFixed(2)} kg/m³`,
          cite: [RC_RATIO_CITATION],
        },
      ],
      issues: [{ severity: "info", message: RC_REVIEW_NOTE, cite: [RC_RATIO_CITATION] }],
      detail: { ratioKgPerM3: rounded },
    };
  },
});

const lapInputSchema = z
  .object({
    diameterMm: z.number().finite().min(6).max(50),
    multiplierD: z.number().finite().min(20).max(80).default(DEFAULT_LAP_MULTIPLIER),
    providedLapMm: z.number().finite().min(0),
  })
  .strict();

export const RC_LAP_LENGTH_CALC = defineCalc({
  id: RC_CALC.lapLengthCheck,
  version: "1.0.0",
  domain: "rc",
  title: "Reinforcement lap-length screening",
  summary: "Screens a lap against an assumed length (default 40 bar diameters, at least 300 mm). Verify the design length separately.",
  codeFamily: null,
  needsModel: false,
  input: lapInputSchema,
  example: { diameterMm: 16, multiplierD: 40, providedLapMm: 700 },
  run(input, ctx) {
    // A standalone metric-input calculation has no model display preference.
    const units = ctx.model ? unitSystemOf(ctx.model) : "metric";
    const length = (mm: number) => detailLengthText(mm, units);
    const requiredMm = requiredLapMm(input.diameterMm, input.multiplierD);
    const marginMm = input.providedLapMm - requiredMm;
    const pass = meetsLapLength(input.providedLapMm, requiredMm);
    return {
      values: [
        { key: "required_lap", label: "Lap screening threshold", value: requiredMm, unit: "mm", cite: [LAP_SCREENING] },
        { key: "provided_lap", label: "Provided lap length", value: input.providedLapMm, unit: "mm", cite: [LAP_SCREENING] },
        { key: "margin", label: "Margin", value: marginMm, unit: "mm", cite: [LAP_SCREENING] },
      ],
      steps: [
        {
          label: "Lap screening by bar diameter",
          detail: `Threshold = max(${input.multiplierD} × ${length(input.diameterMm)}, ${length(300)}) = ${length(requiredMm)}. Provided ${length(input.providedLapMm)} (${pass ? `meets screening threshold, ${marginMm >= 0 ? "+" : ""}${length(marginMm)}` : `below screening threshold, ${length(marginMm)}`})`,
          cite: [LAP_SCREENING],
        },
      ],
      issues: [
        ...(pass
          ? []
          : [
              {
                severity: "error" as const,
                message: `Provided lap ${length(input.providedLapMm)} is ${length(Math.abs(marginMm))} shorter than the screening threshold of ${length(requiredMm)}.`,
                cite: [LAP_SCREENING],
              },
            ]),
        { severity: "info" as const, message: "Calculate the design lap separately before construction. For EN 1992-1-1:2004 §8.7.3, check bar stress, bond, confinement and the proportion of bars lapped. This screen omits those inputs.", cite: [LAP_SCREENING] },
      ],
      detail: { requiredMm, providedMm: input.providedLapMm, marginMm, pass },
    };
  },
});

export const RC_CALCS = [RC_STEEL_CONCRETE_RATIO_CALC, RC_LAP_LENGTH_CALC] as const;
