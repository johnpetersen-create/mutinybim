import { cantBalance } from "./cant";
import { z } from "zod";
import type { Citation } from "@permitzip/bim-calc";
import { fineLengthText, unitSystemOf, type BimElement } from "@permitzip/bim-kernel";
import { defineCalc, type PackReadDef, type PackRefusal } from "@permitzip/bim-pack/runtime";
import {
  decodeRailClearanceEnvelope,
  decodeRailSleeper,
  decodeRailOleStructure,
  decodeRailOleWire,
  decodeRailSignalingAsset,
  decodeRailTrackCorridor,
  decodeRailTurnout,
} from "./elements";
import { RAIL_CALC, RAIL_READ } from "./ids";
import { railShowcaseCommands } from "./showcase";

const EN13803_CITE: Citation = {
  source: "code",
  code: "EN 13803",
  edition: "2017",
  clause: "Track Alignment Design Parameters",
  text: "Equilibrium cant D_eq = 11.8 * V^2 / R and cant deficiency I = D_eq - D_applied.",
};

export interface RailSummary {
  readonly trackCorridorCount: number;
  readonly turnoutCount: number;
  readonly oleStructureCount: number;
  readonly oleWireSpanCount: number;
  readonly signalingAssetCount: number;
  readonly clearanceEnvelopeCount: number;
  readonly totalTrackKm: number;
  readonly totalRailSteelTonnes: number;
  /** Corridor estimates only. Individually modeled sleepers may represent the same track. */
  readonly totalSleepers: number;
  readonly individualSleeperCount: number;
  readonly totalBallastM3: number;
  readonly totalOleWireLengthM: number;
}

export interface RailTrackScheduleRow {
  readonly id: string;
  readonly name: string;
  readonly trackForm: string;
  readonly railProfile: string;
  readonly gaugeMm: number;
  readonly designSpeedKmh: number;
  readonly trackLengthM: number;
  readonly railSteelKg: number;
  readonly sleeperCount: number;
  readonly ballastVolumeM3: number;
  readonly assetId?: string;
}

export interface RailOleScheduleRow {
  readonly id: string;
  readonly mark: string;
  readonly structureType: string;
  readonly voltageKv: number;
  readonly mastHeightMm: number;
  readonly foundationType?: string;
  readonly distanceAlongMm?: number;
  readonly offsetLateralMm?: number;
  readonly assetId?: string;
}

export function buildRailSummary(elements: Readonly<Record<string, BimElement>>): RailSummary {
  let trackCorridorCount = 0;
  let turnoutCount = 0;
  let oleStructureCount = 0;
  let oleWireSpanCount = 0;
  let signalingAssetCount = 0;
  let clearanceEnvelopeCount = 0;
  let totalTrackM = 0;
  let totalRailSteelKg = 0;
  let totalSleepers = 0;
  let individualSleeperCount = 0;
  let totalBallastM3 = 0;
  let totalOleWireLengthM = 0;

  for (const el of Object.values(elements)) {
    const tr = decodeRailTrackCorridor(el);
    if (tr) {
      trackCorridorCount++;
      totalTrackM += tr.railTrack.trackLengthM;
      totalRailSteelKg += tr.railTrack.railSteelKg;
      totalSleepers += tr.railTrack.sleeperCount;
      totalBallastM3 += tr.railTrack.ballastVolumeM3;
      continue;
    }
    if (decodeRailSleeper(el)) {
      individualSleeperCount++;
      continue;
    }
    if (decodeRailTurnout(el)) {
      turnoutCount++;
      continue;
    }
    if (decodeRailOleStructure(el)) {
      oleStructureCount++;
      continue;
    }
    const wire = decodeRailOleWire(el);
    if (wire) {
      oleWireSpanCount++;
      totalOleWireLengthM += wire.railWire.wireLengthM;
      continue;
    }
    if (decodeRailSignalingAsset(el)) {
      signalingAssetCount++;
      continue;
    }
    if (decodeRailClearanceEnvelope(el)) {
      clearanceEnvelopeCount++;
    }
  }

  return {
    trackCorridorCount,
    turnoutCount,
    oleStructureCount,
    oleWireSpanCount,
    signalingAssetCount,
    clearanceEnvelopeCount,
    totalTrackKm: Math.round((totalTrackM / 1000) * 1000) / 1000,
    totalRailSteelTonnes: Math.round((totalRailSteelKg / 1000) * 100) / 100,
    totalSleepers,
    individualSleeperCount,
    totalBallastM3: Math.round(totalBallastM3 * 100) / 100,
    totalOleWireLengthM: Math.round(totalOleWireLengthM * 100) / 100,
  };
}

export function buildRailTrackSchedule(elements: Readonly<Record<string, BimElement>>): readonly RailTrackScheduleRow[] {
  const rows: RailTrackScheduleRow[] = [];
  for (const el of Object.values(elements)) {
    const tr = decodeRailTrackCorridor(el);
    if (!tr) continue;
    const t = tr.railTrack;
    rows.push({
      id: tr.id,
      name: t.name,
      trackForm: t.trackForm,
      railProfile: t.railProfile,
      gaugeMm: t.gaugeMm,
      designSpeedKmh: t.designSpeedKmh,
      trackLengthM: t.trackLengthM,
      railSteelKg: t.railSteelKg,
      sleeperCount: t.sleeperCount,
      ballastVolumeM3: t.ballastVolumeM3,
      ...(t.meta?.assetId ? { assetId: t.meta.assetId } : {}),
    });
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}

export function buildRailOleSchedule(elements: Readonly<Record<string, BimElement>>): readonly RailOleScheduleRow[] {
  const rows: RailOleScheduleRow[] = [];
  for (const el of Object.values(elements)) {
    const ole = decodeRailOleStructure(el);
    if (!ole) continue;
    const o = ole.railOle;
    rows.push({
      id: ole.id,
      mark: o.mark,
      structureType: o.structureType,
      voltageKv: o.voltageKv,
      mastHeightMm: o.mastHeightMm,
      ...(o.foundationType ? { foundationType: o.foundationType } : {}),
      ...(o.linearPlacement ? { distanceAlongMm: o.linearPlacement.distanceAlongMm } : {}),
      ...(o.linearPlacement?.offsetLateralMm !== undefined ? { offsetLateralMm: o.linearPlacement.offsetLateralMm } : {}),
      ...(o.meta?.assetId ? { assetId: o.meta.assetId } : {}),
    });
  }
  return rows.sort((a, b) => (a.distanceAlongMm ?? 0) - (b.distanceAlongMm ?? 0) || a.id.localeCompare(b.id));
}

export const RAIL_CALCS = [
  defineCalc({
    id: RAIL_CALC.cantEquilibrium,
    version: "1.1.0",
    domain: "rail",
    title: "Railway equilibrium cant & cant deficiency",
    summary: "Computes equilibrium cant D_eq and cant deficiency I from speed, horizontal curve radius, and applied cant (negative when the inside rail is higher).",
    codeFamily: null,
    needsModel: false,
    input: z
      .object({
        speedKmh: z.number().finite().positive(),
        radiusM: z.number().finite().positive(),
        appliedCantMm: z.number().finite().default(0),
      })
      .strict(),
    example: { speedKmh: 200, radiusM: 2500, appliedCantMm: 100 },
    run(input, ctx) {
      const units = unitSystemOf(ctx.model);
      const balance = cantBalance(input.speedKmh, input.radiusM, input.appliedCantMm);
      const dEq = Math.round(balance.equilibriumMm * 10) / 10;
      const def = Math.round(balance.deficiencyMm * 10) / 10;
      return {
        values: [
          { key: "equilibrium_cant_mm", label: "Equilibrium cant", value: dEq, unit: "mm", cite: [EN13803_CITE] },
          { key: "cant_deficiency_mm", label: "Cant deficiency", value: def, unit: "mm", cite: [EN13803_CITE] },
        ],
        steps: [
          { label: "Equilibrium cant", detail: `D_eq (11.8 × ${input.speedKmh}² / ${input.radiusM} in millimetres) = ${fineLengthText(dEq, units)}`, cite: [EN13803_CITE] },
          { label: "Cant deficiency", detail: `I = ${fineLengthText(dEq, units)} - ${fineLengthText(input.appliedCantMm, units)} = ${fineLengthText(def, units)}`, cite: [EN13803_CITE] },
        ],
        issues: [],
        detail: { equilibriumCantMm: dEq, cantDeficiencyMm: def },
      };
    },
  }),
] as const;

const RAIL_SHOWCASE_INPUT = z.strictObject({
  levelId: z.string().trim().min(1, "a non-blank id"),
  idPrefix: z.string().trim().min(1).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
  includeCheckScenarios: z.boolean().optional(),
});

const refuseRead = (refused: string): PackRefusal => ({ refused });

export const RAIL_PACK_READS: readonly PackReadDef[] = [
  {
    id: RAIL_READ.summary,
    label: "Railway track-km, rail steel tonnage, sleepers, ballast, and OLE QTO summary",
    run: (model) => buildRailSummary(model.elements),
  },
  {
    id: RAIL_READ.trackSchedule,
    label: "Railway track corridor schedule",
    run: (model) => ({ rows: buildRailTrackSchedule(model.elements) }),
  },
  {
    id: RAIL_READ.oleSchedule,
    label: "Overhead line equipment schedule for OLE masts and portal structures",
    run: (model) => ({ rows: buildRailOleSchedule(model.elements) }),
  },
  {
    id: RAIL_READ.showcaseCommands,
    label: "Rail: the commands that add its 360 m curved electrified corridor Showcase and check scenarios on a level (requires @permitzip/bim-pack-bridge for alignments)",
    run(model, input) {
      const parsed = RAIL_SHOWCASE_INPUT.safeParse(input);
      if (!parsed.success) {
        return refuseRead(
          `${RAIL_READ.showcaseCommands} input: ${parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}.`,
        );
      }
      const lvl = model.elements[parsed.data.levelId];
      if (!lvl) {
        return refuseRead(`No level ${parsed.data.levelId} in what this read can see (missing, or outside the script's reads: set reads.levels).`);
      }
      if (lvl.kind !== "level") {
        return refuseRead(`${parsed.data.levelId} is a ${lvl.kind}, not a level.`);
      }
      return { commands: railShowcaseCommands(parsed.data) };
    },
  },
];
