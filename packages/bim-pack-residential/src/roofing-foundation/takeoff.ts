// SPDX-License-Identifier: Apache-2.0
import { DECK_PARAM } from "../decks/parameters";
import {
  CORNER_TOL_MM,
  EPS_MM,
  levelKeyOf,
  MIN_CORNER_SIN,
  ORDER_STANDING,
  readBooleanValue,
  readNumberValue,
  readStringValue,
  retained,
  wallLengthMm,
  wallUnitAxes,
  type Elements,
} from "../geometry";
import {
  areaConvexPieces,
  elementsOfKind,
  planHostHoles,
  pointInPolygon,
  recordsOfKinds,
  signedPolygonArea,
  type BimElement,
  type Component,
  type ModelState,
  type Slab,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { roofGeometry, totalMm } from "../roof-geometry";
import { applyWasteCount, FT_MM, IN_MM, MM2_PER_FT2, round2, round4 } from "../shared";
import { z } from "zod";
import { computeCrawlspaceVentilationR408, type CrawlspaceVentilationResult } from "./calcs";
import {
  ARCH_ROOF_KIND,
  FOUNDATION_SPACE_KINDS,
  ROOF_FOUNDATION_PARAM,
  ROOF_FOUNDATION_READ,
  ROOFING_KINDS,
  type FoundationSpaceKind,
  type RoofingKind,
} from "./parameters";

export const MM3_PER_CY = 764_554_857.984;
export const IRC_MAX_SILL_ANCHOR_SPACING_MM = 6 * FT_MM; // 1828.8 mm
export const IRC_MAX_SILL_ANCHOR_END_OFFSET_MM = 12 * IN_MM; // 304.8 mm

export const roofingFoundationInputSchema = z
  .strictObject({
    roofingKind: z.enum(ROOFING_KINDS).optional(),
    shingleBundlesPerSquare: z.number().positive().optional(),
    ridgeCapLfPerBundle: z.number().positive().optional(),
    standingSeamCoverageWidthMm: z.number().positive().optional(),
    roofingWastePct: z.number().min(0).max(50).optional(),
    underlaymentRollWidthMm: z.number().positive().optional(),
    underlaymentRollLengthMm: z.number().positive().optional(),
    underlaymentLapMm: z.number().min(0).optional(),
    iceWaterEaveCourses: z.number().int().min(0).optional(),
    iceWaterRollLengthMm: z.number().positive().optional(),
    dripEdgeStockLengthMm: z.number().positive().optional(),
    dripEdgeLapMm: z.number().min(0).optional(),
    valleyFlashingStockLengthMm: z.number().positive().optional(),
    ridgeVentEnabled: z.boolean().optional(),

    vaporBarrierRollAreaFt2: z.number().positive().optional(),
    vaporBarrierSheetWidthMm: z.number().positive().optional(),
    vaporBarrierLapMm: z.number().min(0).optional(),
    vaporBarrierStemTurnupMm: z.number().min(0).optional(),
    crawlVentNetFreeAreaIn2: z.number().positive().optional(),
    sillAnchorSpacingMm: z.number().positive().optional(),
    sillAnchorEndOffsetMm: z.number().min(0).optional(),
    sillSealerRollLengthMm: z.number().positive().optional(),
    continuousRebarRuns: z.number().int().min(0).optional(),
    rebarStockLengthMm: z.number().positive().optional(),
    rebarLapSpliceMm: z.number().min(0).optional(),
    rebarCornerBendAllowanceMm: z.number().min(0).optional(),
    perimeterDrainPipeStockMm: z.number().positive().optional(),
    flatworkWastePct: z.number().min(0).max(50).optional(),
    flatworkBaseGravelDepthMm: z.number().min(0).optional(),
    flatworkGravelTonsPerCy: z.number().positive().optional(),
    flatworkControlJointSpacingMm: z.number().positive().optional(),
  })
  .optional();

export type RoofingFoundationDefaults = z.output<typeof roofingFoundationInputSchema>;

function isRoofingKind(value: string | undefined): value is RoofingKind {
  return value !== undefined && (ROOFING_KINDS as readonly string[]).includes(value);
}

export function readFoundationSpaceKind(elements: Elements, el: BimElement): FoundationSpaceKind | undefined {
  const value = readStringValue(elements, el, ROOF_FOUNDATION_PARAM.foundationSpaceKind);
  return value !== undefined && (FOUNDATION_SPACE_KINDS as readonly string[]).includes(value)
    ? (value as FoundationSpaceKind)
    : undefined;
}

interface RoofFoundationIndex {
  readonly roofs: readonly BimElement[];
  readonly slabs: readonly Slab[];
  readonly walls: readonly Wall[];
  readonly ventsBySlab: ReadonlyMap<string, readonly Component[]>;
}

const indexCache = new WeakMap<Elements, RoofFoundationIndex>();

export function roofFoundationIndexOf(elements: Elements): RoofFoundationIndex {
  const cached = indexCache.get(elements);
  if (cached) return cached;
  const roofs = recordsOfKinds(elements, [ARCH_ROOF_KIND]).filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const slabs = elementsOfKind(elements, "slab").filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const walls = elementsOfKind(elements, "wall").filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const components = elementsOfKind(elements, "component").filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const crawlspaces = slabs.filter((s) => !readBooleanValue(elements, s, DECK_PARAM.isWoodDeck) && readFoundationSpaceKind(elements, s) === "crawlspace")
    .map((slab) => ({ slab, level: levelKeyOf(elements, slab), holes: slabVoidRings(elements, slab) }));
  const ventsBySlab = new Map<string, Component[]>();
  for (const comp of components) {
    if (readFoundationSpaceKind(elements, comp) !== "crawlspace") continue;
    const level = levelKeyOf(elements, comp);
    const matches = crawlspaces.filter((c) => c.level === level && pointInPolygon(comp.position, c.slab.outline, EPS_MM)
      && !c.holes.some((hole) => pointInPolygon(comp.position, hole, EPS_MM)));
    // A vent on a shared boundary cannot establish which space it serves.
    const owner = matches.length === 1 ? matches[0]?.slab : undefined;
    if (!owner) continue;
    const list = ventsBySlab.get(owner.id) ?? [];
    list.push(comp);
    ventsBySlab.set(owner.id, list);
  }
  const built: RoofFoundationIndex = { roofs, slabs, walls, ventsBySlab };
  indexCache.set(elements, built);
  return built;
}

export function slabVoidRings(elements: Elements, slab: Slab): readonly (readonly Vec2[])[] {
  return planHostHoles(elements, slab, ORDER_STANDING);
}

export function slabNetAreaMm2(elements: Elements, slab: Slab): number {
  const holes = slabVoidRings(elements, slab);
  if (holes.length === 0) return Math.abs(signedPolygonArea(slab.outline));
  let total = 0;
  for (const piece of areaConvexPieces(slab.outline, holes)) {
    total += Math.abs(signedPolygonArea(piece));
  }
  return total;
}

function componentVents(elements: Elements, slab: Slab, fallback: number) {
  let count = 0;
  let area = 0;
  let found = false;
  for (const comp of roofFoundationIndexOf(elements).ventsBySlab.get(slab.id) ?? []) {
    const stated = readNumberValue(elements, comp, ROOF_FOUNDATION_PARAM.crawlVentCountInstalled);
    const nfa = readNumberValue(elements, comp, ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2);
    if (stated === undefined && nfa === undefined) continue;
    const units = Math.max(0, Math.floor(stated ?? 1));
    count += units;
    area += units * Math.max(0, nfa ?? fallback);
    found = true;
  }
  return { count: found ? count : null, area };
}

export function installedVentCountFromComponents(elements: Elements, slab: Slab): number | null {
  return componentVents(elements, slab, 0).count;
}

export function crawlspaceVentilation(elements: Elements, slab: Slab, areaFt2: number, defaultArea = 50) {
  const fallback = readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2) ?? defaultArea;
  const explicit = readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.crawlVentCountInstalled);
  const vents = componentVents(elements, slab, fallback);
  const installed = explicit === undefined ? vents.count : Math.max(0, Math.floor(explicit));
  // For mixed vents the weighted mean preserves their combined installed free area.
  const nfa = explicit === undefined && vents.count ? vents.area / vents.count : fallback;
  return computeCrawlspaceVentilationR408({
    crawlspace_area_ft2: areaFt2,
    class_1_vapor_retarder: readBooleanValue(elements, slab, ROOF_FOUNDATION_PARAM.crawlHasClass1VaporRetarder) ?? false,
    vent_net_free_area_in2: nfa,
    ...(installed !== null ? { vent_count_installed: installed } : {}),
    has_mechanical_ventilation: false,
    unvented_conditioned: false,
  });
}

function ringPerimeterMm(ring: readonly Vec2[]): number {
  let perim = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (a && b) perim += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return perim;
}

function sticksForRun(runMm: number, stockLenMm: number, lapMm: number): number {
  if (runMm <= EPS_MM || stockLenMm <= 0) return 0;
  if (runMm <= stockLenMm + 1e-6) return 1;
  const effective = stockLenMm - Math.max(0, lapMm);
  if (effective <= EPS_MM) return Math.ceil(runMm / stockLenMm - 1e-9);
  return 1 + Math.ceil((runMm - stockLenMm) / effective - 1e-9);
}

export interface RoofPackageTakeoff {
  readonly roofId: string;
  readonly roofingKind: RoofingKind;
  readonly grossPlanAreaFt2: number;
  readonly holePlanAreaFt2: number;
  readonly netPlanAreaFt2: number;
  readonly grossSlopedAreaFt2: number;
  readonly holeSlopedAreaFt2: number;
  readonly netSlopedAreaFt2: number;
  readonly slopeFactorWeighted: number;
  readonly edgesMm: {
    readonly eaveMm: number;
    readonly rakeMm: number;
    readonly highMm: number;
    readonly flatMm: number;
    readonly skewMm: number;
    readonly ridgeMm: number;
    readonly hipMm: number;
    readonly valleyMm: number;
  };
  readonly edgesLf: {
    readonly eaveLf: number;
    readonly rakeLf: number;
    readonly highLf: number;
    readonly flatLf: number;
    readonly skewLf: number;
    readonly ridgeLf: number;
    readonly hipLf: number;
    readonly valleyLf: number;
  };
  readonly squares: number;
  readonly orderSquares: number;
  readonly wastePct: number;
  readonly shingleBundles: number | null;
  readonly starterStripLf: number;
  readonly ridgeHipCapLf: number;
  readonly ridgeHipCapBundles: number | null;
  readonly ridgeVentLf: number;
  readonly standingSeamPanelCount: number | null;
  readonly standingSeamPanelLf: number | null;
  readonly underlayment: {
    readonly rollWidthMm: number;
    readonly rollLengthMm: number;
    readonly lapMm: number;
    readonly coursesTotal: number;
    readonly linearMm: number;
    readonly rollCount: number;
    readonly orderRollCount: number;
  };
  readonly iceAndWater: {
    readonly eaveCourses: number;
    readonly rollLengthMm: number;
    readonly linearMm: number;
    readonly rollCount: number;
  };
  readonly dripEdge: {
    readonly stockLengthMm: number;
    readonly lapMm: number;
    readonly eaveSticks: number;
    readonly rakeSticks: number;
    readonly totalSticks: number;
  };
  readonly valleyFlashingSticks: number;
  readonly skylightOpeningCount: number;
  readonly skylightFlashingKits: number;
}

export interface CrawlspaceTakeoff {
  readonly slabId: string;
  readonly spaceKind: "crawlspace" | "basement";
  readonly footprintAreaFt2: number;
  readonly perimeterLf: number;
  readonly vaporBarrier: {
    readonly turnupMm: number;
    readonly lapMm: number;
    readonly rollAreaFt2: number;
    readonly courses: number;
    readonly footprintCoverageFt2: number;
    readonly turnupAreaFt2: number;
    readonly seamLapAreaFt2: number;
    readonly totalAreaFt2: number;
    readonly rollCount: number;
  };
  readonly ventilation: CrawlspaceVentilationResult | null;
  readonly drainPipeStockMm: number;
  readonly drainPipeSticks: number;
}

export interface FoundationHardwareTakeoff {
  readonly wallCount: number;
  readonly totalWallLengthLf: number;
  readonly cornerCount: number;
  readonly anchorBolts: {
    readonly maxSpacingMm: number;
    readonly endOffsetMm: number;
    readonly perWall: readonly { readonly wallId: string; readonly lengthMm: number; readonly boltCount: number }[];
    readonly totalBoltCount: number;
    readonly plateWasher3x3Count: number;
  };
  readonly sillSealer: {
    readonly rollLengthMm: number | null;
    readonly rolls: readonly { readonly rollLengthMm: number; readonly rollCount: number }[];
    readonly rollCount: number;
  };
  readonly rebar: {
    readonly schedules: readonly {
      readonly wallIds: readonly string[];
      readonly continuousRuns: number;
      readonly stockLengthMm: number;
      readonly lapSpliceMm: number;
      readonly effectiveRunPerBarMm: number;
      readonly runLengthMm: number;
      readonly barsPerRun: number;
      readonly splicesPerRun: number;
      readonly totalSticks: number;
      readonly totalSplices: number;
    }[];
    readonly cornerBendAllowanceMm: number;
    readonly continuousRuns: number | null;
    readonly stockLengthMm: number | null;
    readonly lapSpliceMm: number | null;
    readonly effectiveRunPerBarMm: number | null;
    readonly runLengthMm: number | null;
    readonly barsPerRun: number | null;
    readonly splicesPerRun: number | null;
    readonly totalSticks: number;
    readonly totalSplices: number;
  };
}

export interface FlatworkTakeoff {
  readonly slabId: string;
  readonly netAreaFt2: number;
  readonly thicknessMm: number;
  readonly wastePct: number;
  readonly netConcreteCy: number;
  readonly orderConcreteCy: number;
  readonly baseGravelDepthMm: number;
  readonly baseGravelCy: number;
  readonly baseGravelTons: number;
  readonly controlJointSpacingMm: number;
  readonly controlJointLf: number;
}

export interface RoofingAndFoundationTakeoff {
  readonly roofs: readonly RoofPackageTakeoff[];
  readonly crawlspaces: readonly CrawlspaceTakeoff[];
  readonly foundationHardware: FoundationHardwareTakeoff | null;
  readonly flatwork: readonly FlatworkTakeoff[];
  readonly notes: readonly string[];
}

function computeRoofTakeoff(
  roof: BimElement,
  elements: Elements,
  defaults: NonNullable<RoofingFoundationDefaults>,
): RoofPackageTakeoff | string {
  const geometry = roofGeometry(roof, elements);
  if (typeof geometry === "string") return geometry;
  const { faces: facets, holes: uniqueHoles } = geometry;

  const roofingKindRaw = readStringValue(elements, roof, ROOF_FOUNDATION_PARAM.roofingKind);
  const roofingKind: RoofingKind = isRoofingKind(roofingKindRaw)
    ? roofingKindRaw
    : (defaults.roofingKind ?? "architectural_shingle");
  const wastePct = readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.roofingWastePct) ?? defaults.roofingWastePct ?? 0;
  const bundlesPerSquare =
    readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.shingleBundlesPerSquare) ?? defaults.shingleBundlesPerSquare ?? 3;
  const ridgeCapLfPerBundle = defaults.ridgeCapLfPerBundle ?? 25;
  const seamWidthMm =
    readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.standingSeamCoverageWidthMm) ??
    defaults.standingSeamCoverageWidthMm ??
    406.4;
  const ulRollW =
    readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.underlaymentRollWidthMm) ??
    defaults.underlaymentRollWidthMm ??
    1219.2;
  const ulRollL =
    readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.underlaymentRollLengthMm) ??
    defaults.underlaymentRollLengthMm ??
    76200;
  const ulLap = readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.underlaymentLapMm) ?? defaults.underlaymentLapMm ?? 101.6;
  const iwCourses =
    readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.iceWaterEaveCourses) ?? defaults.iceWaterEaveCourses ?? 1;
  const iwRollLen = defaults.iceWaterRollLengthMm ?? 20116.8;
  const dripStock =
    readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.dripEdgeStockLengthMm) ?? defaults.dripEdgeStockLengthMm ?? 3048;
  const dripLap = readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.dripEdgeLapMm) ?? defaults.dripEdgeLapMm ?? 76.2;
  const valleyStock = defaults.valleyFlashingStockLengthMm ?? dripStock;
  const ridgeVentEnabled =
    readBooleanValue(elements, roof, ROOF_FOUNDATION_PARAM.ridgeVentEnabled) ?? defaults.ridgeVentEnabled ?? true;

  let grossPlanMm2 = 0;
  let netPlanMm2 = 0;
  let grossSlopedMm2 = 0;
  let netSlopedMm2 = 0;
  let ulCoursesTotal = 0;
  let ulLinearMm = 0;
  let seamPanels = 0;
  let seamPanelLinearMm = 0;

  for (const f of facets) {
    const fGrossPlan = Math.abs(signedPolygonArea(f.outline));
    let fNetPlan = fGrossPlan;
    if (uniqueHoles.length > 0) {
      fNetPlan = 0;
      for (const piece of areaConvexPieces(f.outline, uniqueHoles)) {
        fNetPlan += Math.abs(signedPolygonArea(piece));
      }
    }
    grossPlanMm2 += fGrossPlan;
    netPlanMm2 += fNetPlan;
    grossSlopedMm2 += fGrossPlan * f.slopeFactor;
    netSlopedMm2 += fNetPlan * f.slopeFactor;

    const gradMag = Math.hypot(f.rise.x, f.rise.y);
    const sx = gradMag > 1e-4 ? f.rise.x / gradMag : 0;
    const sy = gradMag > 1e-4 ? f.rise.y / gradMag : 1;
    const ex = -sy;
    const ey = sx;
    let minS = Infinity;
    let maxS = -Infinity;
    let minE = Infinity;
    let maxE = -Infinity;
    for (const p of f.outline) {
      const s = p.x * sx + p.y * sy;
      const e = p.x * ex + p.y * ey;
      if (s < minS) minS = s;
      if (s > maxS) maxS = s;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
    const slopedH = Math.max(0, maxS - minS) * f.slopeFactor;
    const eaveW = Math.max(0, maxE - minE);
    const effW = Math.max(EPS_MM, ulRollW - Math.max(0, ulLap));
    const courses = slopedH <= ulRollW + 1e-6 ? (slopedH > EPS_MM ? 1 : 0) : 1 + Math.ceil((slopedH - ulRollW) / effW - 1e-9);
    ulCoursesTotal += courses;
    ulLinearMm += courses * eaveW;

    if (roofingKind === "standing_seam_metal" && seamWidthMm > 0) {
      const panels = eaveW > EPS_MM ? Math.ceil(eaveW / seamWidthMm - 1e-9) : 0;
      seamPanels += panels;
      seamPanelLinearMm += panels * slopedH;
    }
  }

  const edges = {
    eaveSegmentsMm: geometry.eave,
    rakeSegmentsMm: geometry.rake,
    valleySegmentsMm: geometry.valley,
    eaveMm: totalMm(geometry.eave),
    rakeMm: totalMm(geometry.rake),
    flatMm: totalMm(geometry.flat),
    skewMm: totalMm(geometry.skew),
    highMm: totalMm(geometry.high),
    ridgeMm: totalMm(geometry.ridge),
    hipMm: totalMm(geometry.hip),
    valleyMm: totalMm(geometry.valley),
  };
  const netSlopedFt2 = netSlopedMm2 / MM2_PER_FT2;
  const squares = netSlopedFt2 / 100;
  const orderSquares = squares * (1 + wastePct / 100);

  const starterStripMm = edges.eaveMm + edges.rakeMm;
  const ridgeHipCapMm = edges.ridgeMm + edges.hipMm;
  const ridgeVentMm = ridgeVentEnabled ? edges.ridgeMm : 0;
  const ridgeHipCapLf = ridgeHipCapMm / FT_MM;

  const ulRolls = ulLinearMm > EPS_MM && ulRollL > 0 ? Math.ceil(ulLinearMm / ulRollL - 1e-9) : 0;
  const ulOrderRolls = applyWasteCount(ulRolls, wastePct);

  const iwLinearMm = edges.eaveMm * Math.max(0, iwCourses) + edges.valleyMm;
  const iwRolls = iwLinearMm > EPS_MM && iwRollLen > 0 ? Math.ceil(iwLinearMm / iwRollLen - 1e-9) : 0;

  let eaveSticks = 0;
  for (const seg of edges.eaveSegmentsMm) eaveSticks += sticksForRun(seg, dripStock, dripLap);
  let rakeSticks = 0;
  for (const seg of edges.rakeSegmentsMm) rakeSticks += sticksForRun(seg, dripStock, dripLap);
  let valleySticks = 0;
  for (const seg of edges.valleySegmentsMm) valleySticks += sticksForRun(seg, valleyStock, dripLap);

  const explicitKits = readNumberValue(elements, roof, ROOF_FOUNDATION_PARAM.skylightFlashingKits);
  const skylightOpeningCount = uniqueHoles.length;
  const skylightFlashingKits = explicitKits !== undefined && explicitKits >= 0 ? Math.round(explicitKits) : skylightOpeningCount;

  return {
    roofId: roof.id,
    roofingKind,
    grossPlanAreaFt2: round4(grossPlanMm2 / MM2_PER_FT2),
    holePlanAreaFt2: round4(Math.max(0, grossPlanMm2 - netPlanMm2) / MM2_PER_FT2),
    netPlanAreaFt2: round4(netPlanMm2 / MM2_PER_FT2),
    grossSlopedAreaFt2: round4(grossSlopedMm2 / MM2_PER_FT2),
    holeSlopedAreaFt2: round4(Math.max(0, grossSlopedMm2 - netSlopedMm2) / MM2_PER_FT2),
    netSlopedAreaFt2: round4(netSlopedFt2),
    slopeFactorWeighted: grossPlanMm2 > 0 ? round4(grossSlopedMm2 / grossPlanMm2) : 1,
    edgesMm: {
      eaveMm: round2(edges.eaveMm),
      rakeMm: round2(edges.rakeMm),
      highMm: round2(edges.highMm),
      flatMm: round2(edges.flatMm),
      skewMm: round2(edges.skewMm),
      ridgeMm: round2(edges.ridgeMm),
      hipMm: round2(edges.hipMm),
      valleyMm: round2(edges.valleyMm),
    },
    edgesLf: {
      eaveLf: round2(edges.eaveMm / FT_MM),
      rakeLf: round2(edges.rakeMm / FT_MM),
      highLf: round2(edges.highMm / FT_MM),
      flatLf: round2(edges.flatMm / FT_MM),
      skewLf: round2(edges.skewMm / FT_MM),
      ridgeLf: round2(edges.ridgeMm / FT_MM),
      hipLf: round2(edges.hipMm / FT_MM),
      valleyLf: round2(edges.valleyMm / FT_MM),
    },
    squares: round4(squares),
    orderSquares: round4(orderSquares),
    wastePct,
    shingleBundles:
      roofingKind === "architectural_shingle" ? Math.ceil(orderSquares * bundlesPerSquare - 1e-9) : null,
    starterStripLf: round2(starterStripMm / FT_MM),
    ridgeHipCapLf: round2(ridgeHipCapLf),
    ridgeHipCapBundles:
      roofingKind === "architectural_shingle" && ridgeHipCapLf > 0
        ? Math.ceil(ridgeHipCapLf / ridgeCapLfPerBundle - 1e-9)
        : roofingKind === "architectural_shingle"
          ? 0
          : null,
    ridgeVentLf: round2(ridgeVentMm / FT_MM),
    standingSeamPanelCount: roofingKind === "standing_seam_metal" ? seamPanels : null,
    standingSeamPanelLf: roofingKind === "standing_seam_metal" ? round2(seamPanelLinearMm / FT_MM) : null,
    underlayment: {
      rollWidthMm: ulRollW,
      rollLengthMm: ulRollL,
      lapMm: ulLap,
      coursesTotal: ulCoursesTotal,
      linearMm: round2(ulLinearMm),
      rollCount: ulRolls,
      orderRollCount: ulOrderRolls,
    },
    iceAndWater: {
      eaveCourses: Math.max(0, iwCourses),
      rollLengthMm: iwRollLen,
      linearMm: round2(iwLinearMm),
      rollCount: iwRolls,
    },
    dripEdge: {
      stockLengthMm: dripStock,
      lapMm: dripLap,
      eaveSticks,
      rakeSticks,
      totalSticks: eaveSticks + rakeSticks,
    },
    valleyFlashingSticks: valleySticks,
    skylightOpeningCount,
    skylightFlashingKits,
  };
}

function slabBoundingAxes(outline: readonly Vec2[]): { readonly spanU: number; readonly spanV: number } {
  let ux = 1;
  let uy = 0;
  let bestLen = 0;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (!a || !b) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      ux = (b.x - a.x) / len;
      uy = (b.y - a.y) / len;
    }
  }
  const vx = -uy;
  const vy = ux;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of outline) {
    const u = p.x * ux + p.y * uy;
    const v = p.x * vx + p.y * vy;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { spanU: Math.max(0, maxU - minU), spanV: Math.max(0, maxV - minV) };
}

function countWallCorners(walls: readonly Wall[]): number {
  interface End {
    readonly wallId: string;
    readonly p: Vec2;
    readonly dir: Vec2;
  }
  const clusters: End[][] = [];
  for (const w of walls) {
    const { tangent: { x: tx, y: ty }, lengthMm } = wallUnitAxes(w);
    if (lengthMm <= EPS_MM) continue;
    const ends: readonly End[] = [
      { wallId: w.id, p: w.start, dir: { x: tx, y: ty } },
      { wallId: w.id, p: w.end, dir: { x: -tx, y: -ty } },
    ];
    for (const end of ends) {
      const hit = clusters.find((c) => {
        const rep = c[0];
        return rep !== undefined && Math.hypot(rep.p.x - end.p.x, rep.p.y - end.p.y) <= CORNER_TOL_MM;
      });
      if (hit) hit.push(end);
      else clusters.push([end]);
    }
  }
  let count = 0;
  for (const ends of clusters) {
    let found = false;
    for (let i = 0; i < ends.length && !found; i++) {
      const a = ends[i];
      if (!a) continue;
      for (let j = i + 1; j < ends.length; j++) {
        const b = ends[j];
        if (!b || a.wallId === b.wallId) continue;
        if (Math.abs(a.dir.x * b.dir.y - a.dir.y * b.dir.x) >= MIN_CORNER_SIN) {
          found = true;
          break;
        }
      }
    }
    if (found) count += 1;
  }
  return count;
}

export function isFoundationWall(elements: Elements, wall: Wall): boolean {
  const spaceKind = readFoundationSpaceKind(elements, wall);
  if (spaceKind === "crawlspace" || spaceKind === "basement" || spaceKind === "slab_on_grade") return true;
  return (
    readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm) !== undefined ||
    readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.sillAnchorEndOffsetMm) !== undefined ||
    readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.sillSealerRollLengthMm) !== undefined ||
    readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.continuousRebarRuns) !== undefined ||
    readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.rebarStockLengthMm) !== undefined ||
    readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.rebarLapSpliceMm) !== undefined
  );
}

function computeCrawlspaceTakeoff(
  slab: Slab,
  spaceKind: "crawlspace" | "basement",
  elements: Elements,
  defaults: NonNullable<RoofingFoundationDefaults>,
): CrawlspaceTakeoff {
  const areaMm2 = slabNetAreaMm2(elements, slab);
  const perimMm = ringPerimeterMm(slab.outline);
  const { spanU, spanV } = slabBoundingAxes(slab.outline);
  const shortSpanMm = Math.min(spanU, spanV);
  const longSpanMm = Math.max(spanU, spanV);

  const rollAreaFt2 =
    readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.vaporBarrierRollAreaFt2) ?? defaults.vaporBarrierRollAreaFt2 ?? 1000;
  const lapMm = readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.vaporBarrierLapMm) ?? defaults.vaporBarrierLapMm ?? 304.8;
  const turnupMm =
    readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.vaporBarrierStemTurnupMm) ??
    defaults.vaporBarrierStemTurnupMm ??
    152.4;
  const sheetWidthMm = defaults.vaporBarrierSheetWidthMm ?? 3048; // 10 ft sheet width
  const effSheetWidth = Math.max(EPS_MM, sheetWidthMm - Math.max(0, lapMm));
  const courses =
    shortSpanMm <= sheetWidthMm + 1e-6
      ? shortSpanMm > EPS_MM
        ? 1
        : 0
      : 1 + Math.ceil((shortSpanMm - sheetWidthMm) / effSheetWidth - 1e-9);
  const footprintCoverageMm2 = courses * sheetWidthMm * longSpanMm;
  const turnupAreaMm2 = perimMm * Math.max(0, turnupMm);
  const seamLapAreaMm2 = Math.max(0, footprintCoverageMm2 - areaMm2);
  const totalVaporMm2 = Math.max(areaMm2, footprintCoverageMm2) + turnupAreaMm2;
  const totalVaporFt2 = totalVaporMm2 / MM2_PER_FT2;
  const rollCount = totalVaporFt2 > 0 ? Math.ceil(totalVaporFt2 / rollAreaFt2 - 1e-9) : 0;

  const ventilation = spaceKind === "crawlspace"
    ? crawlspaceVentilation(elements, slab, areaMm2 / MM2_PER_FT2, defaults.crawlVentNetFreeAreaIn2)
    : null;

  const drainStock =
    readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.perimeterDrainPipeStockMm) ??
    defaults.perimeterDrainPipeStockMm ??
    3048;
  const drainPipeSticks = perimMm > EPS_MM ? Math.ceil(perimMm / drainStock - 1e-9) : 0;

  return {
    slabId: slab.id,
    spaceKind,
    footprintAreaFt2: round2(areaMm2 / MM2_PER_FT2),
    perimeterLf: round2(perimMm / FT_MM),
    vaporBarrier: {
      turnupMm,
      lapMm,
      rollAreaFt2,
      courses,
      footprintCoverageFt2: round2(footprintCoverageMm2 / MM2_PER_FT2),
      turnupAreaFt2: round2(turnupAreaMm2 / MM2_PER_FT2),
      seamLapAreaFt2: round2(seamLapAreaMm2 / MM2_PER_FT2),
      totalAreaFt2: round2(totalVaporFt2),
      rollCount,
    },
    ventilation,
    drainPipeStockMm: drainStock,
    drainPipeSticks,
  };
}

function computeFoundationHardware(
  walls: readonly Wall[],
  elements: Elements,
  defaults: NonNullable<RoofingFoundationDefaults>,
): FoundationHardwareTakeoff | null {
  if (walls.length === 0) return null;
  const defaultSpacing = defaults.sillAnchorSpacingMm ?? IRC_MAX_SILL_ANCHOR_SPACING_MM;
  const defaultEndOffset = defaults.sillAnchorEndOffsetMm ?? IRC_MAX_SILL_ANCHOR_END_OFFSET_MM;

  const perWall: { readonly wallId: string; readonly lengthMm: number; readonly boltCount: number }[] = [];
  let totalWallLenMm = 0;
  let totalBoltCount = 0;

  for (const wall of walls) {
    const lenMm = wallLengthMm(wall);
    if (lenMm <= EPS_MM) continue;
    totalWallLenMm += lenMm;
    const spacing = readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm) ?? defaultSpacing;
    const endOffset = readNumberValue(elements, wall, ROOF_FOUNDATION_PARAM.sillAnchorEndOffsetMm) ?? defaultEndOffset;
    const clearMm = Math.max(0, lenMm - 2 * endOffset);
    const boltCount = Math.max(2, Math.ceil(clearMm / spacing - 1e-9) + 1);
    totalBoltCount += boltCount;
    perWall.push({ wallId: wall.id, lengthMm: round2(lenMm), boltCount });
  }
  if (perWall.length === 0) return null;

  const sealers = new Map<number, number>();
  const groups = new Map<string, { runs: number; stock: number; lap: number; walls: Wall[]; length: number }>();
  for (const w of walls) {
    const length = wallLengthMm(w);
    if (length <= EPS_MM) continue;
    const roll = readNumberValue(elements, w, ROOF_FOUNDATION_PARAM.sillSealerRollLengthMm) ?? defaults.sillSealerRollLengthMm ?? 15240;
    sealers.set(roll, (sealers.get(roll) ?? 0) + length);
    const runs = readNumberValue(elements, w, ROOF_FOUNDATION_PARAM.continuousRebarRuns) ?? defaults.continuousRebarRuns ?? 3;
    const stock = readNumberValue(elements, w, ROOF_FOUNDATION_PARAM.rebarStockLengthMm) ?? defaults.rebarStockLengthMm ?? 6096;
    const lap = readNumberValue(elements, w, ROOF_FOUNDATION_PARAM.rebarLapSpliceMm) ?? defaults.rebarLapSpliceMm ?? 610;
    const key = [levelKeyOf(elements, w), runs, stock, lap].join("|");
    const group = groups.get(key) ?? { runs, stock, lap, walls: [], length: 0 };
    group.length += length;
    group.walls.push(w);
    groups.set(key, group);
  }
  const cornerCount = countWallCorners(walls);
  const cornerBend = defaults.rebarCornerBendAllowanceMm ?? 0;
  const schedules = [...groups.values()].map(({ runs, stock, lap, walls: members, length }) => {
    const runLengthMm = length + countWallCorners(members) * cornerBend;
    const barsPerRun = runs > 0 ? sticksForRun(runLengthMm, stock, lap) : 0;
    const splicesPerRun = Math.max(0, barsPerRun - 1);
    return {
      wallIds: members.map((w) => w.id), continuousRuns: runs, stockLengthMm: stock, lapSpliceMm: lap,
      effectiveRunPerBarMm: Math.max(EPS_MM, stock - lap), runLengthMm: round2(runLengthMm),
      barsPerRun, splicesPerRun, totalSticks: runs * barsPerRun, totalSplices: runs * splicesPerRun,
    };
  });
  const uniform = schedules.length === 1 ? schedules[0] : undefined;
  const rolls = [...sealers].map(([rollLengthMm, length]) => ({ rollLengthMm, rollCount: Math.ceil(length / rollLengthMm - 1e-9) }));

  return {
    wallCount: perWall.length,
    totalWallLengthLf: round2(totalWallLenMm / FT_MM),
    cornerCount,
    anchorBolts: {
      maxSpacingMm: defaultSpacing,
      endOffsetMm: defaultEndOffset,
      perWall,
      totalBoltCount,
      plateWasher3x3Count: totalBoltCount,
    },
    sillSealer: {
      rollLengthMm: rolls.length === 1 ? rolls[0]?.rollLengthMm ?? null : null,
      rollCount: rolls.reduce((sum, r) => sum + r.rollCount, 0),
      rolls,
    },
    rebar: {
      schedules,
      continuousRuns: uniform?.continuousRuns ?? null,
      stockLengthMm: uniform?.stockLengthMm ?? null,
      lapSpliceMm: uniform?.lapSpliceMm ?? null,
      cornerBendAllowanceMm: cornerBend,
      effectiveRunPerBarMm: uniform?.effectiveRunPerBarMm ?? null,
      runLengthMm: uniform?.runLengthMm ?? null,
      barsPerRun: uniform?.barsPerRun ?? null,
      splicesPerRun: uniform?.splicesPerRun ?? null,
      totalSticks: schedules.reduce((sum, g) => sum + g.totalSticks, 0),
      totalSplices: schedules.reduce((sum, g) => sum + g.totalSplices, 0),
    },
  };
}

function computeFlatworkTakeoff(
  slab: Slab,
  elements: Elements,
  defaults: NonNullable<RoofingFoundationDefaults>,
): FlatworkTakeoff {
  const areaMm2 = slabNetAreaMm2(elements, slab);
  const wastePct = defaults.flatworkWastePct ?? 5;
  const netConcreteCy = (areaMm2 * Math.max(0, slab.thickness)) / MM3_PER_CY;
  const orderConcreteCy = netConcreteCy * (1 + wastePct / 100);

  const gravelDepthMm =
    readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.flatworkBaseGravelDepthMm) ??
    defaults.flatworkBaseGravelDepthMm ??
    101.6;
  const baseGravelCy = (areaMm2 * Math.max(0, gravelDepthMm)) / MM3_PER_CY;
  const gravelTonsPerCy = defaults.flatworkGravelTonsPerCy ?? 1.35;

  const jointSpacing =
    readNumberValue(elements, slab, ROOF_FOUNDATION_PARAM.flatworkControlJointSpacingMm) ??
    defaults.flatworkControlJointSpacingMm ??
    2438.4;
  const { spanU, spanV } = slabBoundingAxes(slab.outline);
  const nU = jointSpacing > EPS_MM ? Math.max(0, Math.ceil(spanU / jointSpacing - 1e-9) - 1) : 0;
  const nV = jointSpacing > EPS_MM ? Math.max(0, Math.ceil(spanV / jointSpacing - 1e-9) - 1) : 0;
  const jointMm = nU * spanV + nV * spanU;

  return {
    slabId: slab.id,
    netAreaFt2: round2(areaMm2 / MM2_PER_FT2),
    thicknessMm: slab.thickness,
    wastePct,
    netConcreteCy: round2(netConcreteCy),
    orderConcreteCy: round2(orderConcreteCy),
    baseGravelDepthMm: gravelDepthMm,
    baseGravelCy: round2(baseGravelCy),
    baseGravelTons: round2(baseGravelCy * gravelTonsPerCy),
    controlJointSpacingMm: jointSpacing,
    controlJointLf: round2(jointMm / FT_MM),
  };
}

export function computeRoofingAndFoundationTakeoff(
  elements: Elements,
  defaults: RoofingFoundationDefaults = {},
): RoofingAndFoundationTakeoff {
  const opts = defaults ?? {};
  const idx = roofFoundationIndexOf(elements);
  const notes: string[] = [];

  const roofs: RoofPackageTakeoff[] = [];
  for (const roof of idx.roofs) {
    const item = computeRoofTakeoff(roof, elements, opts);
    if (typeof item === "string") notes.push(`Roof ${roof.id} is not measured: ${item}.`);
    else roofs.push(item);
  }

  const crawlspaces: CrawlspaceTakeoff[] = [];
  const flatwork: FlatworkTakeoff[] = [];
  for (const slab of idx.slabs) {
    if (readBooleanValue(elements, slab, DECK_PARAM.isWoodDeck) === true) continue;
    const kind = readFoundationSpaceKind(elements, slab);
    if (kind === "crawlspace" || kind === "basement") {
      crawlspaces.push(computeCrawlspaceTakeoff(slab, kind, elements, opts));
    } else if (kind === "flatwork") {
      flatwork.push(computeFlatworkTakeoff(slab, elements, opts));
    }
  }

  const foundationWalls = idx.walls.filter((w) => isFoundationWall(elements, w));
  const foundationHardware = computeFoundationHardware(foundationWalls, elements, opts);

  return { roofs, crawlspaces, foundationHardware, flatwork, notes };
}

export const ROOFING_AND_FOUNDATION_TAKEOFF_READ: PackReadDef = {
  id: ROOF_FOUNDATION_READ.roofingAndFoundationTakeoff,
  label: "Reactive residential roofing package, crawlspace hardware and concrete flatwork takeoff",
  run(model: ModelState, raw: unknown, scope) {
    const parsed = roofingFoundationInputSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
      };
    }
    if (scope && !scope.complete) {
      return { refused: "This takeoff needs the whole model. Set reads: { all: true }." };
    }
    return computeRoofingAndFoundationTakeoff(model.elements, parsed.data ?? {});
  },
};

export const ROOF_FOUNDATION_READS: readonly PackReadDef[] = [ROOFING_AND_FOUNDATION_TAKEOFF_READ];
