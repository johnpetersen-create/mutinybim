// SPDX-License-Identifier: Apache-2.0
import {
  EPS_MM,
  levelKeyOf,
  mergeIntervals,
  readNumberValue,
  readStringValue,
  wallFaceAreaMm2,
  wallOpeningsOf,
  wallUnitAxes,
  type Elements,
  type Interval,
} from "../geometry";
import { FT_MM, MM2_PER_FT2 } from "../shared";
import { areaConvexPieces, pointInPolygon, type Vec2, lengthText, signedPolygonArea, unitSystemOf, type UnitSystem } from "@permitzip/bim-kernel";
import type { ModelState, PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { computeDrywallAndPaintOrder, type DrywallSheetSize } from "./calcs";
import { CEILING_FINISHES, INTERIOR_PARAM, INTERIOR_READ_ID, type CabinetKind, type CeilingFinish } from "./parameters";
import {
  interiorIndexOf,
  isCeilingFinish,
  isFlooringKind,
  isWetFixture,
  roomClipAreaMm2,
  roomWallSpans,
  shouldDeductFromFlooring,
} from "./takeoff-geometry";

export {
  interiorIndexOf,
  shouldDeductFromFlooring,
  type FootprintRecord,
  type InteriorIndex,
} from "./takeoff-geometry";

const DEFAULT_SHEET_LEN_MM = 2438.4;
const DEFAULT_WET_BACKER_HEIGHT_MM = 1828.8;
const DEFAULT_CASING_WIDTH_MM = 88.9;
const DEFAULT_DRYWALL_WASTE_PCT = 10;
const WET_WALL_TOL_MM = 100;

const BASE_ROLLUP_KINDS: ReadonlySet<CabinetKind> = new Set(["base", "sink_base", "drawer_base", "corner_base"]);

function sheetSizeFromLengthMm(lenMm: number): DrywallSheetSize {
  if (lenMm >= 3352.8) return "4x12";
  if (lenMm >= 2743.2) return "4x10";
  return "4x8";
}

export interface InteriorTakeoffDefaults {
  readonly flooringWastePct?: number;
  readonly flooringCartonAreaFt2?: number;
  readonly drywallSheetLengthMm?: number;
  readonly drywallWastePct?: number;
  readonly ceilingFinish?: CeilingFinish;
  readonly ceilingSlopeFactor?: number;
  readonly paintCoatsPrimer?: number;
  readonly paintCoatsFinish?: number;
  readonly paintCoverageFt2PerGal?: number;
  readonly wetWallBackerHeightMm?: number;
  readonly casingWidthMm?: number;
}

export const interiorReadInput = z
  .strictObject({
    flooringWastePct: z.number().min(0).max(50).optional(),
    flooringCartonAreaFt2: z.number().positive().optional(),
    drywallSheetLengthMm: z.number().positive().optional(),
    drywallWastePct: z.number().min(0).max(50).optional(),
    ceilingFinish: z.enum(CEILING_FINISHES).optional(),
    ceilingSlopeFactor: z.number().min(1).optional(),
    paintCoatsPrimer: z.number().int().min(0).optional(),
    paintCoatsFinish: z.number().int().min(0).optional(),
    paintCoverageFt2PerGal: z.number().positive().optional(),
    wetWallBackerHeightMm: z.number().positive().optional(),
    casingWidthMm: z.number().positive().optional(),
  })
  .optional();

/**
 * Computes reactive interior takeoff directly from live room polygons, hosted
 * wall openings, casework/fixture footprints, vaulted ceiling parameters, and
 * wet-zone tub/shower wall adjacencies.
 */
export function computeModelInteriorTakeoff(elements: Elements, defaults: InteriorTakeoffDefaults = {}, units: UnitSystem = "imperial") {
  const index = interiorIndexOf(elements);
  const casingWidthMm = defaults.casingWidthMm ?? DEFAULT_CASING_WIDTH_MM;
  const defaultSheetLenMm = defaults.drywallSheetLengthMm ?? DEFAULT_SHEET_LEN_MM;
  const defaultDrywallWastePct = defaults.drywallWastePct ?? DEFAULT_DRYWALL_WASTE_PCT;
  const defaultFloorWastePct = defaults.flooringWastePct ?? 0;
  const defaultBackerHeightMm = defaults.wetWallBackerHeightMm ?? DEFAULT_WET_BACKER_HEIGHT_MM;

  const rooms = index.rooms.map((room) => {
    const lvlKey = levelKeyOf(elements, room);
    const grossAreaFt2 = Math.abs(signedPolygonArea(room.outline)) / MM2_PER_FT2;
    const roomPieces = areaConvexPieces(room.outline);
    const levelFootprints = index.footprintsByLevel.get(lvlKey) ?? [];
    const deductedItems: Array<{ readonly id: string; readonly label: string; readonly areaFt2: number }> = [];
    const deductions: (readonly Vec2[])[] = [];
    for (const fp of levelFootprints) {
      if (!shouldDeductFromFlooring(fp)) continue;
      const overlapFt2 = roomClipAreaMm2(roomPieces, fp.outline) / MM2_PER_FT2;
      if (overlapFt2 <= 1e-6) continue;
      deductions.push(fp.outline);
      deductedItems.push({ id: fp.element.id, label: fp.cabinetKind ?? fp.fixtureKind ?? fp.element.kind, areaFt2: overlapFt2 });
    }
    const netFlooringFt2 = deductions.length === 0 ? grossAreaFt2 :
      areaConvexPieces(room.outline, deductions).reduce((sum, piece) => sum + Math.abs(signedPolygonArea(piece)), 0) / MM2_PER_FT2;
    const deductedAreaFt2 = Math.max(0, grossAreaFt2 - netFlooringFt2);
    const floorWastePct = readNumberValue(elements, room, INTERIOR_PARAM.flooringWastePct) ?? defaultFloorWastePct;
    const orderFlooringFt2 = netFlooringFt2 * (1 + floorWastePct / 100);
    const cartonAreaFt2 = readNumberValue(elements, room, INTERIOR_PARAM.flooringCartonAreaFt2) ?? defaults.flooringCartonAreaFt2;
    const cartonCount = cartonAreaFt2 && cartonAreaFt2 > 0 && orderFlooringFt2 > 0 ? Math.ceil(orderFlooringFt2 / cartonAreaFt2 - 1e-9) : null;
    const rawFloorKind = readStringValue(elements, room, INTERIOR_PARAM.flooringKind);
    const flooringKind = isFlooringKind(rawFloorKind) ? rawFloorKind : null;

    const { spans, outsideCornerBeadMm } = roomWallSpans(room, index.wallsByLevel.get(lvlKey) ?? []);
    const wetFixtures = levelFootprints.filter((fp) => isWetFixture(fp) && pointInPolygon(fp.center, room.outline));
    let wallNetAreaFt2 = 0;
    let trimEnamelAreaFt2 = 0;
    let wetBackerAreaFt2 = 0;
    const countedOpenings = new Set<string>();
    const roomBackerHeightMm = readNumberValue(elements, room, INTERIOR_PARAM.wetWallBackerHeightMm) ?? defaultBackerHeightMm;

    for (const { wall, start, end } of spans) {
      const { tangent, normal, lengthMm: wLen } = wallUnitAxes(wall);
      const clippedOpenings = wallOpeningsOf(elements, wall).filter((o) =>
        Math.min(end, o.b) - Math.max(start, o.a) > EPS_MM && o.hi - o.lo > EPS_MM);
      wallNetAreaFt2 += wallFaceAreaMm2(wall, start, end, clippedOpenings) / MM2_PER_FT2;
      for (const op of clippedOpenings) {
        if (countedOpenings.has(op.opening.id)) continue;
        countedOpenings.add(op.opening.id);
        const w = Math.max(0, op.opening.width);
        const h = Math.max(0, op.opening.height);
        const leafMm2 = op.opening.openingType === "door" ? w * h : 0;
        const casingMm = op.opening.openingType === "door" ? 2 * h + w : 2 * h + 2 * w;
        trimEnamelAreaFt2 += (leafMm2 + casingMm * casingWidthMm) / MM2_PER_FT2;
      }

      if (wLen > EPS_MM && wetFixtures.length > 0) {
        const tol = Math.max(0, wall.thickness) / 2 + WET_WALL_TOL_MM;
        const wetSpans: Interval[] = [];
        for (const fix of wetFixtures) {
          let minA = Infinity;
          let maxA = -Infinity;
          let minP = Infinity;
          let maxP = -Infinity;
          for (const pt of fix.outline) {
            const dx = pt.x - wall.start.x;
            const dy = pt.y - wall.start.y;
            const a = dx * tangent.x + dy * tangent.y;
            const p = dx * normal.x + dy * normal.y;
            if (a < minA) minA = a;
            if (a > maxA) maxA = a;
            if (p < minP) minP = p;
            if (p > maxP) maxP = p;
          }
          if (maxP < -tol || minP > tol) continue;
          const s0 = Math.max(start, minA);
          const s1 = Math.min(end, maxA);
          if (s1 - s0 > EPS_MM) wetSpans.push({ start: s0, end: s1 });
        }
        const backerH = readNumberValue(elements, wall, INTERIOR_PARAM.wetWallBackerHeightMm) ?? roomBackerHeightMm;
        for (const wet of mergeIntervals(wetSpans)) {
          wetBackerAreaFt2 += wallFaceAreaMm2(wall, wet.start, wet.end, clippedOpenings, backerH) / MM2_PER_FT2;
        }
      }
    }

    const rawCeil = readStringValue(elements, room, INTERIOR_PARAM.ceilingFinish);
    const ceilingFinish: CeilingFinish = isCeilingFinish(rawCeil) ? rawCeil : (defaults.ceilingFinish ?? "drywall");
    const ceilingSlopeFactor = Math.max(1, readNumberValue(elements, room, INTERIOR_PARAM.ceilingSlopeFactor) ?? defaults.ceilingSlopeFactor ?? 1);
    const sheetLenMm = readNumberValue(elements, room, INTERIOR_PARAM.drywallSheetLengthMm) ?? defaultSheetLenMm;
    const sheetSize = sheetSizeFromLengthMm(sheetLenMm);
    const sheetAreaFt2 = (4 * sheetLenMm) / FT_MM;
    const coatsPrimer = Math.max(0, Math.round(readNumberValue(elements, room, INTERIOR_PARAM.paintCoatsPrimer) ?? defaults.paintCoatsPrimer ?? 1));
    const coatsFinish = Math.max(0, Math.round(readNumberValue(elements, room, INTERIOR_PARAM.paintCoatsFinish) ?? defaults.paintCoatsFinish ?? 2));
    const coverage = readNumberValue(elements, room, INTERIOR_PARAM.paintCoverageFt2PerGal) ?? defaults.paintCoverageFt2PerGal ?? 350;

    const finishOrder = computeDrywallAndPaintOrder(
      {
        wall_net_area_ft2: wallNetAreaFt2,
        ceiling_area_ft2: grossAreaFt2,
        ceiling_finish: ceilingFinish,
        ceiling_slope_factor: ceilingSlopeFactor,
        sheet_size: sheetSize,
        waste_pct: defaultDrywallWastePct,
        paint_waste_pct: 0,
        tape_ft_per_100_ft2: 37,
        tape_roll_length_ft: 250,
        compound_gal_per_1000_ft2: 10,
        compound_pail_gal: 4.5,
        paint_coats_primer: coatsPrimer,
        paint_coats_finish: coatsFinish,
        paint_coverage_ft2_per_gal: coverage,
        trim_enamel_area_ft2: trimEnamelAreaFt2,
        trim_coats_finish: coatsFinish,
        trim_coverage_ft2_per_gal: coverage,
        include_ceiling_paint: true,
      },
      sheetAreaFt2,
    );

    return {
      roomId: room.id,
      name: room.name,
      flooringKind,
      grossAreaFt2,
      deductedAreaFt2,
      netFlooringFt2,
      flooringWastePct: floorWastePct,
      orderFlooringFt2,
      cartonAreaFt2: cartonAreaFt2 ?? null,
      cartonCount,
      deductedItems,
      wallNetAreaFt2,
      ceilingFinish,
      ceilingSlopeFactor,
      ceilingEffectiveAreaFt2: finishOrder.ceilingEffectiveAreaFt2,
      drywallSheetSize: sheetSize,
      drywallRawAreaFt2: finishOrder.drywallRawAreaFt2,
      drywallOrderAreaFt2: finishOrder.drywallOrderAreaFt2,
      drywallSheets: finishOrder.drywallSheets,
      tongueAndGrooveRawAreaFt2: finishOrder.tongueAndGrooveRawAreaFt2,
      tongueAndGrooveOrderAreaFt2: finishOrder.tongueAndGrooveOrderAreaFt2,
      outsideCornerBeadLf: outsideCornerBeadMm / FT_MM,
      outsideCornerBeadLabel: lengthText(outsideCornerBeadMm, units),
      tapeLf: finishOrder.tapeLf,
      tapeRolls: finishOrder.tapeRolls,
      compoundGal: finishOrder.compoundGal,
      compoundPails: finishOrder.compoundPails,
      wetBackerAreaFt2,
      trimEnamelAreaFt2,
      primerGallonsExact: finishOrder.primerGallonsExact,
      wallFinishGallonsExact: finishOrder.wallFinishGallonsExact,
      ceilingFinishGallonsExact: finishOrder.ceilingFinishGallonsExact,
      trimEnamelGallonsExact: finishOrder.trimEnamelGallonsExact,
    };
  });

  const byCabinetKind: Partial<Record<CabinetKind, { count: number; totalLengthMm: number; totalLengthFt: number }>> = {};
  let baseLf = 0;
  let upperLf = 0;
  let tallLf = 0;
  let islandLf = 0;
  let vanityLf = 0;
  let tubShowerLf = 0;
  let applianceLf = 0;
  let doorCount = 0;
  let drawerCount = 0;

  for (const fp of index.allFootprints) {
    doorCount += fp.doorCount;
    drawerCount += fp.drawerCount;
    const kind = fp.cabinetKind;
    if (!kind) continue;
    const cur = byCabinetKind[kind] ?? { count: 0, totalLengthMm: 0, totalLengthFt: 0 };
    const nextMm = cur.totalLengthMm + fp.lengthMm;
    byCabinetKind[kind] = { count: cur.count + 1, totalLengthMm: nextMm, totalLengthFt: nextMm / FT_MM };
    const lf = fp.lengthMm / FT_MM;
    if (BASE_ROLLUP_KINDS.has(kind)) baseLf += lf;
    else if (kind === "wall_upper") upperLf += lf;
    else if (kind === "tall_pantry") tallLf += lf;
    else if (kind === "island_base") islandLf += lf;
    else if (kind === "bath_vanity") vanityLf += lf;
    else if (kind === "tub_shower") tubShowerLf += lf;
    else if (kind === "appliance_floor") applianceLf += lf;
  }

  const sum = (fn: (r: (typeof rooms)[number]) => number): number => rooms.reduce((acc, r) => acc + fn(r), 0);
  const ceilPos = (n: number): number => (n > 0 ? Math.ceil(n - 1e-9) : 0);
  const groups = new Map<string, {
    kind: string; cartonAreaFt2: number | null; net: number; order: number; ids: string[];
  }>();
  for (const r of rooms) {
    if (r.netFlooringFt2 <= 0 && r.orderFlooringFt2 <= 0) continue;
    const kind = r.flooringKind ?? "unspecified";
    const cartonAreaFt2 = r.cartonAreaFt2 && r.cartonAreaFt2 > 0 ? r.cartonAreaFt2 : null;
    const key = kind + "|" + cartonAreaFt2;
    const group = groups.get(key) ?? { kind, cartonAreaFt2, net: 0, order: 0, ids: [] };
    group.net += r.netFlooringFt2;
    group.order += r.orderFlooringFt2;
    group.ids.push(r.roomId);
    groups.set(key, group);
  }
  const flooringGroups = [...groups.values()].map((g) => ({
    ...g, cartons: g.cartonAreaFt2 ? ceilPos(g.order / g.cartonAreaFt2) : null,
  }));
  const consolidatedCartons = flooringGroups.some((g) => g.cartons !== null)
    ? flooringGroups.reduce((total, g) => total + (g.cartons ?? 0), 0) : null;

  return {
    rooms,
    flooringGroups,
    casework: {
      byKind: byCabinetKind,
      linearFeet: { baseLf, upperLf, tallLf, islandLf, vanityLf, tubShowerLf, applianceLf },
      hardware: {
        doorCount,
        drawerCount,
        pullsAndKnobsCount: doorCount + drawerCount,
        hingesCount: 2 * doorCount,
        drawerSlidesCount: drawerCount,
      },
    },
    totals: {
      grossFlooringFt2: sum((r) => r.grossAreaFt2),
      deductedFlooringFt2: sum((r) => r.deductedAreaFt2),
      netFlooringFt2: sum((r) => r.netFlooringFt2),
      orderFlooringFt2: sum((r) => r.orderFlooringFt2),
      cartonCount: consolidatedCartons,
      wallNetAreaFt2: sum((r) => r.wallNetAreaFt2),
      drywallRawAreaFt2: sum((r) => r.drywallRawAreaFt2),
      drywallOrderAreaFt2: sum((r) => r.drywallOrderAreaFt2),
      drywallSheets: sum((r) => r.drywallSheets),
      tongueAndGrooveRawAreaFt2: sum((r) => r.tongueAndGrooveRawAreaFt2),
      tongueAndGrooveOrderAreaFt2: sum((r) => r.tongueAndGrooveOrderAreaFt2),
      outsideCornerBeadLf: sum((r) => r.outsideCornerBeadLf),
      tapeRolls: ceilPos(sum((r) => r.tapeLf) / 250),
      compoundPails: ceilPos(sum((r) => r.compoundGal) / 4.5),
      wetBackerAreaFt2: sum((r) => r.wetBackerAreaFt2),
      primerGallonsExact: sum((r) => r.primerGallonsExact),
      primerGallonsOrder: ceilPos(sum((r) => r.primerGallonsExact)),
      wallFinishGallonsExact: sum((r) => r.wallFinishGallonsExact),
      wallFinishGallonsOrder: ceilPos(sum((r) => r.wallFinishGallonsExact)),
      ceilingFinishGallonsExact: sum((r) => r.ceilingFinishGallonsExact),
      ceilingFinishGallonsOrder: ceilPos(sum((r) => r.ceilingFinishGallonsExact)),
      trimEnamelGallonsExact: sum((r) => r.trimEnamelGallonsExact),
      trimEnamelGallonsOrder: ceilPos(sum((r) => r.trimEnamelGallonsExact)),
    },
  };
}

export const INTERIOR_TAKEOFF_READ: PackReadDef = {
  id: INTERIOR_READ_ID,
  label: "Reactive interior finishes takeoff (net flooring, casework/hardware, drywall, vaulted T&G ceiling, wet-wall backer & paint)",
  run(model: ModelState, raw: unknown, scope) {
    const parsed = interiorReadInput.safeParse(raw);
    if (!parsed.success) {
      return { refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    }
    if (scope && !scope.complete) {
      return { refused: "This takeoff needs the whole model. Set reads: { all: true }." };
    }
    return computeModelInteriorTakeoff(model.elements, parsed.data ?? {}, unitSystemOf(model));
  },
};

export const INTERIOR_READS: readonly PackReadDef[] = [INTERIOR_TAKEOFF_READ];
