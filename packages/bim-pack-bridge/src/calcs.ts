import { z } from "zod";
import type { Citation } from "@permitzip/bim-calc";
import { fineLengthText, unitSystemOf, type BimElement } from "@permitzip/bim-kernel";
import { defineCalc, type PackReadDef, type PackRefusal } from "@permitzip/bim-pack/runtime";
import {
  computePileVolumeM3,
  computeTendonSteelMassKg,
  decodeBridgeBearing,
  decodeBridgeDeckSegment,
  decodeBridgePile,
  decodeBridgeSubstructure,
  decodeBridgeTendon,
  pileLengthMm,
} from "./elements";
import { BRIDGE_CALC, BRIDGE_READ } from "./ids";
import { bridgeShowcaseCommands } from "./showcase";

export interface PileScheduleRow {
  readonly elementId: string;
  readonly mark: string;
  readonly pileType: string;
  readonly diameterMm: number;
  readonly cutOffElevationMm: number;
  readonly designToeElevationMm: number;
  readonly actualToeElevationMm: number | null;
  readonly lengthM: number;
  readonly volumeM3: number;
  readonly eccentricityMm: number | null;
}

export interface BearingScheduleRow {
  readonly elementId: string;
  readonly mark: string;
  readonly bearingType: string;
  readonly dof: string;
  readonly seatingElevationMm: number;
  readonly presetOffsetMm: number | null;
  /** Declared magnitude for the preset check, independent of the signed preset. */
  readonly maxMovementMm: number | null;
  readonly designLoadKn: number | null;
}

export interface BridgeSummary {
  readonly deckSegmentCount: number;
  readonly substructureCount: number;
  readonly pileCount: number;
  readonly bearingCount: number;
  readonly tendonCount: number;
  readonly superstructureConcreteM3: number;
  readonly substructureConcreteM3: number;
  readonly pileConcreteM3: number;
  readonly totalConcreteM3: number;
  readonly totalTendonSteelKg: number;
  readonly totalPileLengthM: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function buildPileSchedule(elements: Readonly<Record<string, BimElement>>): PileScheduleRow[] {
  const rows: PileScheduleRow[] = [];
  for (const el of Object.values(elements)) {
    const rec = decodeBridgePile(el);
    if (!rec) continue;
    const p = rec.bridgePile;
    const lengthM = round3(pileLengthMm(p) / 1000);
    rows.push({
      elementId: rec.id,
      mark: p.mark,
      pileType: p.pileType,
      diameterMm: p.diameterMm,
      cutOffElevationMm: p.cutOffElevationMm,
      designToeElevationMm: p.designToeElevationMm,
      actualToeElevationMm: p.actualToeElevationMm ?? null,
      lengthM,
      volumeM3: computePileVolumeM3(p),
      eccentricityMm: p.asBuiltEccentricityMm ?? null,
    });
  }
  return rows.sort((a, b) => a.mark.localeCompare(b.mark) || a.elementId.localeCompare(b.elementId));
}

export function buildBearingSchedule(elements: Readonly<Record<string, BimElement>>): BearingScheduleRow[] {
  const rows: BearingScheduleRow[] = [];
  for (const el of Object.values(elements)) {
    const rec = decodeBridgeBearing(el);
    if (!rec) continue;
    const b = rec.bridgeBearing;
    rows.push({
      elementId: rec.id,
      mark: b.mark,
      bearingType: b.bearingType,
      dof: b.dof ?? "unspecified",
      seatingElevationMm: b.seatingElevationMm,
      presetOffsetMm: b.presetOffsetMm ?? null,
      maxMovementMm: b.maxMovementMm ?? null,
      designLoadKn: b.designLoadKn ?? null,
    });
  }
  return rows.sort((a, b) => a.mark.localeCompare(b.mark) || a.elementId.localeCompare(b.elementId));
}

export function buildBridgeSummary(elements: Readonly<Record<string, BimElement>>): BridgeSummary {
  let deckSegmentCount = 0;
  let substructureCount = 0;
  let pileCount = 0;
  let bearingCount = 0;
  let tendonCount = 0;
  let superstructureConcreteM3 = 0;
  let substructureConcreteM3 = 0;
  let pileConcreteM3 = 0;
  let totalTendonSteelKg = 0;
  let totalPileLengthM = 0;

  for (const el of Object.values(elements)) {
    const deck = decodeBridgeDeckSegment(el);
    if (deck) {
      deckSegmentCount++;
      superstructureConcreteM3 += deck.bridgeDeck.volumeM3 ?? 0;
      continue;
    }
    const sub = decodeBridgeSubstructure(el);
    if (sub) {
      substructureCount++;
      const vol = typeof sub.values["bridge.volume_m3"] === "number" ? sub.values["bridge.volume_m3"] : 0;
      substructureConcreteM3 += vol;
      continue;
    }
    const pile = decodeBridgePile(el);
    if (pile) {
      pileCount++;
      pileConcreteM3 += computePileVolumeM3(pile.bridgePile);
      totalPileLengthM += pileLengthMm(pile.bridgePile) / 1000;
      continue;
    }
    if (decodeBridgeBearing(el)) {
      bearingCount++;
      continue;
    }
    const tendon = decodeBridgeTendon(el);
    if (tendon) {
      tendonCount++;
      totalTendonSteelKg += computeTendonSteelMassKg(tendon.bridgeTendon);
    }
  }

  return {
    deckSegmentCount,
    substructureCount,
    pileCount,
    bearingCount,
    tendonCount,
    superstructureConcreteM3: round3(superstructureConcreteM3),
    substructureConcreteM3: round3(substructureConcreteM3),
    pileConcreteM3: round3(pileConcreteM3),
    totalConcreteM3: round3(superstructureConcreteM3 + substructureConcreteM3 + pileConcreteM3),
    totalTendonSteelKg: Math.round(totalTendonSteelKg * 100) / 100,
    totalPileLengthM: round3(totalPileLengthM),
  };
}

const EN1992_BRIDGE_CITE: Citation = {
  source: "code",
  code: "BS EN 1992-2",
  edition: "2005",
  clause: "5.10 / 6",
  text: "Eurocode 2 — Design of Concrete Bridges",
};

export const BRIDGE_CALCS = [
  defineCalc({
    id: BRIDGE_CALC.superstructureVolume,
    version: "1.0.0",
    domain: "bridge",
    title: "Bridge superstructure prismoidal concrete volume",
    summary: "Computes net concrete volume for a haunched hollow box girder span using Simpson's prismoidal rule.",
    codeFamily: null,
    needsModel: false,
    input: z
      .object({
        spanLengthM: z.number().finite().positive(),
        endAreaM2: z.number().finite().positive(),
        midAreaM2: z.number().finite().positive(),
      })
      .strict(),
    example: { spanLengthM: 40, endAreaM2: 16, midAreaM2: 11.7 },
    run(input) {
      const vol = round3((input.spanLengthM / 6) * (input.endAreaM2 + 4 * input.midAreaM2 + input.endAreaM2));
      return {
        values: [{ key: "concrete_volume_m3", label: "Prismoidal concrete volume", value: vol, unit: "m3", cite: [EN1992_BRIDGE_CITE] }],
        steps: [{ label: "Prismoidal volume", detail: `V = (${input.spanLengthM} / 6) × (${input.endAreaM2} + 4×${input.midAreaM2} + ${input.endAreaM2}) = ${vol} m³`, cite: [EN1992_BRIDGE_CITE] }],
        issues: [],
        detail: { volumeM3: vol },
      };
    },
  }),
  defineCalc({
    id: BRIDGE_CALC.tendonSteelMass,
    version: "1.0.0",
    domain: "bridge",
    title: "Post-tensioning strand steel mass",
    summary: "Computes prestressing steel mass from nominal strand diameter, strand count, and tendon length.",
    codeFamily: null,
    needsModel: false,
    input: z
      .object({
        lengthM: z.number().finite().positive(),
        strandDiameterMm: z.number().finite().positive(),
        strandCount: z.number().int().min(1).max(100),
      })
      .strict(),
    example: { lengthM: 45, strandDiameterMm: 15.7, strandCount: 19 },
    run(input, ctx) {
      const areaMm2 = Math.PI * (input.strandDiameterMm / 2) ** 2 * input.strandCount;
      const massKg = Math.round(input.lengthM * 1000 * areaMm2 * 7.85e-6 * 100) / 100;
      return {
        values: [{ key: "tendon_mass_kg", label: "Prestressing steel mass", value: massKg, unit: "kg", cite: [EN1992_BRIDGE_CITE] }],
        steps: [{ label: "Tendon steel mass", detail: `${input.strandCount} × Ø${fineLengthText(input.strandDiameterMm, unitSystemOf(ctx.model))} × ${input.lengthM} m = ${massKg} kg`, cite: [EN1992_BRIDGE_CITE] }],
        issues: [],
        detail: { massKg },
      };
    },
  }),
] as const;

const BRIDGE_SHOWCASE_INPUT = z
  .strictObject({
    levelId: z.string().trim().min(1, "a non-blank id"),
    idPrefix: z.string().trim().min(1).optional(),
    origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
    includeCheckScenarios: z.boolean().optional(),
  });

const refuseRead = (refused: string): PackRefusal => ({ refused });

export const BRIDGE_PACK_READS: readonly PackReadDef[] = [
  {
    id: BRIDGE_READ.bridgeSummary,
    label: "Bridge concrete volume, tendon steel mass, and asset counts summary",
    run: (model) => buildBridgeSummary(model.elements),
  },
  {
    id: BRIDGE_READ.pileSchedule,
    label: "Bridge pile foundation & as-built driven toe schedule",
    run: (model) => ({ rows: buildPileSchedule(model.elements) }),
  },
  {
    id: BRIDGE_READ.bearingSchedule,
    label: "Bridge bearing schedule with restraint, seating elevation, preset, movement limit and design load",
    run: (model) => ({ rows: buildBearingSchedule(model.elements) }),
  },
  {
    id: BRIDGE_READ.showcaseCommands,
    label: "Bridge: the commands that add its 3-span curved viaduct Showcase and check scenarios on a level",
    run(model, input) {
      const parsed = BRIDGE_SHOWCASE_INPUT.safeParse(input);
      if (!parsed.success) {
        return refuseRead(
          `${BRIDGE_READ.showcaseCommands} input: ${parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}.`,
        );
      }
      const lvl = model.elements[parsed.data.levelId];
      if (!lvl) {
        return refuseRead(`No level ${parsed.data.levelId} in what this read can see (missing, or outside the script's reads: set reads.levels).`);
      }
      if (lvl.kind !== "level") {
        return refuseRead(`${parsed.data.levelId} is a ${lvl.kind}, not a level.`);
      }
      return { commands: bridgeShowcaseCommands(parsed.data) };
    },
  },
];
