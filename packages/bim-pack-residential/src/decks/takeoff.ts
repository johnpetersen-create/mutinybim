// SPDX-License-Identifier: Apache-2.0
import { ARCH_STAIR_KIND, ARCH_RAILING_KIND } from "../ids";
import { EPS_MM, ORDER_STANDING, readBooleanValue, readNumberValue, readStringValue, retained, subtractIntervals, wallUnitAxes, type Elements, type Interval } from "../geometry";
import { DEFAULT_KERF_MM } from "../envelope-types";
import { appendTakeoffItems, applyWasteCount, checkedItemCount, TakeoffDimensionError, FT_MM, IN_MM, round2, round4, summarizeStockPlan, type StockSummary } from "../shared";
import { stairMetrics } from "../stairs";
import {
  elementsOfKind,
  levelOf,
  slabTopAt,
  areaConvexPieces,
  distanceToOutline,
  planHostHoles,
  pointSegmentDistanceMm,
  recordsOfKinds,
  signedPolygonArea,
  wallSpan,
  type BimElement,
  type Slab,
  type StockPiece,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { asRailing, asStair, railingSpec, type RailingRecord, type RailingSpec, type StairRecord } from "@permitzip/bim-pack-architecture";
import type { ModelState, PackReadDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { DECK_ATTACHMENTS, DECK_PARAM, DECKING_MATERIALS, type DeckAttachment, type DeckingMaterial } from "./parameters";

export class DeckDimensionError extends TakeoffDimensionError {}

export const DECK_TAKEOFF_READ_ID = "residential.deck_takeoff" as const;

const DEFAULT_BAG_YIELD_FT3 = 0.6;
const DEFAULT_MAX_POST_BAY_MM = 8 * FT_MM;
const DEFAULT_JOIST_THICKNESS_MM = 1.5 * IN_MM;
const DEFAULT_HEEL_ALLOWANCE_MM = 12 * IN_MM;
const STANDARD_STOCK_LENGTHS_MM: readonly number[] = [8, 10, 12, 14, 16, 20].map((f) => f * FT_MM);
const EDGE_PROXIMITY_TOL_MM = 300;
const STAIR_CONTACT_TOL_MM = 500;
/** Corners within half a degree of square still frame as a rectangle. */
const SQUARE_CORNER_MAX_COS = Math.sin((0.5 * Math.PI) / 180);

function readDeckAttachment(elements: Elements, el: BimElement, fallback: DeckAttachment): DeckAttachment {
  const raw = readStringValue(elements, el, DECK_PARAM.deckAttachment);
  return raw === "freestanding" || raw === "ledger" ? raw : fallback;
}

function readDeckingMaterial(elements: Elements, el: BimElement, fallback: DeckingMaterial): DeckingMaterial {
  const raw = readStringValue(elements, el, DECK_PARAM.deckingMaterial);
  return raw === "composite" || raw === "wood" ? raw : fallback;
}

type DeckRailing = RailingSpec & Pick<RailingRecord, "id" | "levelId">;

export interface DeckModelIndex {
  readonly structuralFloors: ReadonlyMap<string, BimElement>;
  readonly slabs: readonly Slab[];
  readonly walls: readonly Wall[];
  readonly stairs: readonly StairRecord[];
  readonly railings: readonly DeckRailing[];
}

const deckIndexCache = new WeakMap<Elements, DeckModelIndex>();

export function deckIndexOf(elements: Elements): DeckModelIndex {
  const cached = deckIndexCache.get(elements);
  if (cached) return cached;
  const slabs = elementsOfKind(elements, "slab").filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const walls = elementsOfKind(elements, "wall").filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const stairs = recordsOfKinds(elements, [ARCH_STAIR_KIND]).filter(retained)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(asStair)
    .filter((s): s is StairRecord => s !== null);
  const railings = recordsOfKinds(elements, [ARCH_RAILING_KIND]).filter(retained)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(asRailing)
    .filter((r): r is RailingRecord => r !== null)
    .map((r) => ({ ...railingSpec(r, elements), id: r.id, levelId: r.levelId }));
  const structuralFloors = new Map<string, BimElement>();
  for (const component of elementsOfKind(elements, "component")) {
    if (!retained(component) || component.classId !== "struct.floor_framing") continue;
    const floorId = readStringValue(elements, component, "struct.floor_framing_floor_id");
    if (floorId) structuralFloors.set(floorId, component);
  }
  const built: DeckModelIndex = { slabs, walls, stairs, railings, structuralFloors };
  deckIndexCache.set(elements, built);
  return built;
}

export function slabElevationMm(elements: Elements, slab: Slab, at: Vec2): number | null {
  const level = levelOf(elements, slab);
  return level ? level.elevationMm + slabTopAt(slab, at) : null;
}

function woodDeckSlabsOf(elements: Elements): readonly Slab[] {
  return deckIndexOf(elements).slabs.filter((slab) => readBooleanValue(elements, slab, DECK_PARAM.isWoodDeck) === true);
}

export function stairContacts(elements: Elements, stair: StairRecord, slab: Slab): Vec2[] {
  const metrics = stairMetrics(elements, stair);
  if (!metrics) return [];
  const contacts = [{ at: stair.start, z: metrics.z0 }, { at: metrics.arrivalPoint, z: metrics.z1 }];
  return contacts.flatMap(({ at, z }) => {
    const deckZ = slabElevationMm(elements, slab, at);
    return z !== null && deckZ !== null && Math.abs(z - deckZ) <= EPS_MM &&
      distanceToOutline(at, slab.outline) <= STAIR_CONTACT_TOL_MM ? [at] : [];
  });
}

export function resolveStairMetrics(elements: Elements, stair: StairRecord) {
  const metrics = stairMetrics(elements, stair);
  if (!metrics) return null;
  const decks = woodDeckSlabsOf(elements);
  const attached = decks.find((s) => s.id === stair.arrivalSlabId)
    ?? decks.find((s) => stairContacts(elements, stair, s).length > 0);
  return { ...metrics, attachedDeckSlabId: attached?.id ?? null };
}

export interface DeckTakeoffDefaults {
  readonly attachment?: DeckAttachment;
  readonly joistSpacingMm?: number;
  readonly joistStockLengthMm?: number;
  readonly beamPlies?: number;
  readonly beamStockLengthMm?: number;
  readonly postHeightMm?: number;
  readonly footingDiameterMm?: number;
  readonly footingDepthMm?: number;
  readonly material?: DeckingMaterial;
  readonly boardWidthMm?: number;
  readonly gapMm?: number;
  readonly deckingStockLengthMm?: number;
  readonly pictureFrame?: boolean;
  readonly deckingAngleDeg?: number;
  readonly wastePct?: number;
  readonly kerfMm?: number;
  readonly stairStringerSpacingMm?: number;
  readonly stairTreadBoardsPerStep?: number;
  readonly bagYieldFt3?: number;
}

export interface DeckPlatformTakeoff {
  readonly framingOwnedByStructural: boolean;
  readonly ledgerFlashingMm: number;
  readonly slabId: string;
  readonly attachment: DeckAttachment;
  readonly material: DeckingMaterial;
  readonly areaMm2: number;
  readonly areaFt2: number;
  readonly widthMm: number;
  readonly spanMm: number;
  readonly holeCount: number;
  readonly joistSpacingMm: number;
  readonly fieldJoistCount: number;
  readonly endRimJoistCount: number;
  readonly totalJoistCount: number;
  readonly joists: StockSummary;
  readonly rimAndLedger: StockSummary;
  readonly pictureFrameBlocking: StockSummary | null;
  readonly hardware: {
    readonly joistHangerCount: number;
    readonly beamSeatCount: number;
    readonly hurricaneTieCount: number;
    readonly postBaseCount: number;
    readonly postCapCount: number;
    readonly hiddenClipCount: number;
    readonly deckScrewCount: number;
  };
  readonly beam: {
    readonly beamLineCount: number;
    readonly plies: number;
    readonly stock: StockSummary;
  };
  readonly posts: {
    readonly count: number;
    readonly heightMm: number;
    readonly stock: StockSummary | null;
  };
  readonly footings: {
    readonly count: number;
    readonly diameterMm: number;
    readonly depthMm: number;
    readonly volumeFt3: number;
    readonly volumeCy: number;
    readonly orderVolumeCy: number;
    readonly bags80Lb: number;
  };
  readonly decking: {
    readonly boardWidthMm: number;
    readonly gapMm: number;
    readonly angleDeg: number;
    readonly pictureFrame: boolean;
    readonly fieldBoards: StockSummary;
    readonly borderBoards: StockSummary | null;
    readonly totalStickCount: number;
    readonly orderStickCount: number;
  };
}

export interface DeckStairTakeoff {
  readonly stairId: string;
  readonly attachedDeckSlabId: string | null;
  readonly material: DeckingMaterial;
  readonly widthMm: number;
  readonly totalRiseMm: number;
  readonly totalRunMm: number;
  readonly risers: number;
  readonly treads: number;
  readonly riserMm: number;
  readonly treadMm: number;
  readonly stringerSpacingMm: number;
  readonly stringerCount: number;
  readonly stringerLengthMm: number;
  readonly stringers: StockSummary;
  readonly treadBoardsPerStep: number;
  readonly treadBoards: StockSummary;
  readonly riserBoards: StockSummary;
  readonly treadFastenerCount: number;
}

export interface DeckTakeoffResult {
  readonly decks: readonly DeckPlatformTakeoff[];
  readonly stairs: readonly DeckStairTakeoff[];
  readonly totals: {
    readonly deckAreaFt2: number;
    readonly joistStickCount: number;
    readonly orderJoistStickCount: number;
    readonly joistHangerCount: number;
    readonly beamSeatCount: number;
    readonly hurricaneTieCount: number;
    readonly postCount: number;
    readonly footingVolumeFt3: number;
    readonly footingVolumeCy: number;
    readonly orderFootingVolumeCy: number;
    readonly footingBags80Lb: number;
    readonly deckingStickCount: number;
    readonly orderDeckingStickCount: number;
    readonly hiddenClipCount: number;
    readonly deckScrewCount: number;
    readonly stairStringerCount: number;
    readonly stairTreadStickCount: number;
    readonly stairRiserStickCount: number;
  };
  readonly notes: readonly string[];
}

function pickStringerStockLengthMm(lengthMm: number): number {
  const hit = STANDARD_STOCK_LENGTHS_MM.find((s) => s >= lengthMm - EPS_MM);
  return hit ?? STANDARD_STOCK_LENGTHS_MM[STANDARD_STOCK_LENGTHS_MM.length - 1] ?? 20 * FT_MM;
}

function intersectLineWithRing(ring: readonly Vec2[], yValue: number): Interval[] {
  const xs: number[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (!a || !b) continue;
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    if (yValue < minY || yValue >= maxY || Math.abs(b.y - a.y) < 1e-9) continue;
    const t = (yValue - a.y) / (b.y - a.y);
    xs.push(a.x + t * (b.x - a.x));
  }
  xs.sort((p, q) => p - q);
  const out: Interval[] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const s = xs[i];
    const e = xs[i + 1];
    if (s !== undefined && e !== undefined && e - s > EPS_MM) out.push({ start: s, end: e });
  }
  return out;
}

function rotatePoint(p: Vec2, angleRad: number): Vec2 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

/** Lengths left on the line at `y` inside the outline, less its holes. */
function lengthsAt(outer: readonly Vec2[], holes: readonly (readonly Vec2[])[], y: number, insetMm: number): readonly number[] {
  const outerSpans = intersectLineWithRing(outer, y).map((sp) => ({
    start: sp.start + insetMm,
    end: sp.end - insetMm,
  })).filter((sp) => sp.end - sp.start > EPS_MM);
  const holeSpans = holes.flatMap((h) => intersectLineWithRing(h, y));
  return subtractIntervals(outerSpans, holeSpans).map((seg) => round2(seg.end - seg.start));
}

/** Board lengths, one course per `spacingMm`, measured along the middle of each course. */
function slicePolygonRuns(
  outer: readonly Vec2[],
  holes: readonly (readonly Vec2[])[],
  angleRad: number,
  spacingMm: number,
  insetMm = 0,
): readonly number[] {
  const rOuter = outer.map((p) => rotatePoint(p, angleRad));
  const rHoles = holes.map((h) => h.map((p) => rotatePoint(p, angleRad)));
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of rOuter) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY) || maxY - minY <= 2 * insetMm + EPS_MM) return [];
  if (!(spacingMm > 0)) throw new DeckDimensionError("Deck course spacing must be positive.");
  const startY = minY + insetMm;
  const endY = maxY - insetMm;
  const courses = Math.ceil((endY - startY) / spacingMm - 1e-9);
  checkedItemCount(courses, "deck courses");
  const runs: number[] = [];
  for (let course = 0; course < courses; course++) {
    const low = startY + course * spacingMm;
    appendTakeoffItems(runs, lengthsAt(rOuter, rHoles, (low + Math.min(endY, low + spacingMm)) / 2, insetMm), "deck cuts");
  }
  return runs;
}

/** Field joist lengths: one joist on each line between bays, cut to the outline it crosses. */
function joistRunsMm(
  outer: readonly Vec2[],
  holes: readonly (readonly Vec2[])[],
  angleRad: number,
  spacingMm: number,
  bays: number,
): readonly number[] {
  const rOuter = outer.map((p) => rotatePoint(p, angleRad));
  const rHoles = holes.map((h) => h.map((p) => rotatePoint(p, angleRad)));
  const minY = Math.min(...rOuter.map((p) => p.y));
  const runs: number[] = [];
  for (let i = 1; i < bays; i++) {
    appendTakeoffItems(runs, lengthsAt(rOuter, rHoles, minY + i * spacingMm, 0), "joist cuts");
  }
  return runs;
}

function isRectangle(ring: readonly Vec2[]): boolean {
  return ring.length === 4 && ring.every((p, i) => {
    const prev = ring[(i + 3) % 4];
    const next = ring[(i + 1) % 4];
    if (!prev || !next) return false;
    const a = { x: prev.x - p.x, y: prev.y - p.y };
    const b = { x: next.x - p.x, y: next.y - p.y };
    const lengths = Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
    return lengths > EPS_MM && Math.abs(a.x * b.x + a.y * b.y) <= SQUARE_CORNER_MAX_COS * lengths;
  });
}

function detectLedgerFrame(elements: Elements, slab: Slab): {
  readonly widthMm: number;
  readonly spanMm: number;
  readonly u: Vec2;
  readonly v: Vec2;
} {
  const walls = deckIndexOf(elements).walls;
  const edges = slab.outline.flatMap((a, i) => {
    const b = slab.outline[(i + 1) % slab.outline.length];
    const len = b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
    return b && len > EPS_MM ? [{ a, b, len, ux: (b.x - a.x) / len, uy: (b.y - a.y) / len }] : [];
  });
  // Joists run square to the outline, so a side cut on a skew never sets the frame while another two sides agree.
  const squared = edges.filter((e) => edges.some((o) => o !== e
    && Math.min(Math.abs(e.ux * o.ux + e.uy * o.uy), Math.abs(e.ux * o.uy - e.uy * o.ux)) <= SQUARE_CORNER_MAX_COS));
  let longestLen = 0;
  let longestAxis: Vec2 = { x: 1, y: 0 };
  for (const { len, ux, uy } of squared.length > 0 ? squared : edges) {
    // The tolerance keeps the first of two equal sides when rotation leaves rounding noise.
    if (len > longestLen + EPS_MM) {
      longestLen = len;
      longestAxis = { x: ux, y: uy };
    }
  }
  let ledgerLen = 0;
  let ledgerAxis: Vec2 | null = null;
  for (const { a, b, len, ux, uy } of edges) {
    const touchesWall = walls.some((w) => {
      const { tangent, lengthMm } = wallUnitAxes(w);
      if (lengthMm <= EPS_MM || Math.abs(ux * tangent.x + uy * tangent.y) < 0.96) return false;
      const mid: Vec2 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pointSegmentDistanceMm(mid, w.start, w.end) > EDGE_PROXIMITY_TOL_MM) return false;
      const deckZ = slabElevationMm(elements, slab, mid);
      const wLevel = levelOf(elements, w);
      if (deckZ !== null && wLevel !== null) {
        const span = wallSpan(w, mid);
        const wallBase = wLevel.elevationMm + span.base;
        const wallTop = wLevel.elevationMm + span.top;
        if (wallBase > deckZ + 15 * IN_MM || wallTop < deckZ - EPS_MM) return false;
      }
      return true;
    });
    if (touchesWall && len > ledgerLen) {
      ledgerLen = len;
      ledgerAxis = { x: ux, y: uy };
    }
  }
  const u = ledgerAxis ?? longestAxis;
  const v: Vec2 = { x: -u.y, y: u.x };
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of slab.outline) {
    const pu = p.x * u.x + p.y * u.y;
    const pv = p.x * v.x + p.y * v.y;
    minU = Math.min(minU, pu);
    maxU = Math.max(maxU, pu);
    minV = Math.min(minV, pv);
    maxV = Math.max(maxV, pv);
  }
  return { widthMm: round2(maxU - minU), spanMm: round2(maxV - minV), u, v };
}

function edgeAngleRad(u: Vec2): number {
  return -Math.atan2(u.y, u.x);
}

function computeDeckPlatformTakeoff(
  elements: Elements,
  slab: Slab,
  defaults: DeckTakeoffDefaults,
): DeckPlatformTakeoff {
  const holes = planHostHoles(elements, slab, ORDER_STANDING);
  const areaMm2 = round2(areaConvexPieces(slab.outline, holes).reduce((sum, p) => sum + Math.abs(signedPolygonArea(p)), 0));
  const framing = deckIndexOf(elements).structuralFloors.get(slab.id);
  const framingOwnedByStructural = framing !== undefined;
  const areaFt2 = round2(to(qty("area", areaMm2, "mm2"), "ft2"));
  const { widthMm, spanMm, u } = detectLedgerFrame(elements, slab);

  const attachment = readDeckAttachment(elements, slab, defaults.attachment ?? "ledger");
  const material = readDeckingMaterial(elements, slab, defaults.material ?? "wood");
  const joistSpacingMm = (framing && readNumberValue(elements, framing, "struct.floor_joist_spacing_mm")) ?? readNumberValue(elements, slab, DECK_PARAM.deckJoistSpacingMm) ?? defaults.joistSpacingMm ?? 16 * IN_MM;
  const joistStockLengthMm = readNumberValue(elements, slab, DECK_PARAM.deckJoistStockLengthMm) ?? defaults.joistStockLengthMm ?? 16 * FT_MM;
  const beamPlies = Math.max(1, Math.round(readNumberValue(elements, slab, DECK_PARAM.deckBeamPlies) ?? defaults.beamPlies ?? 2));
  const beamStockLengthMm = defaults.beamStockLengthMm ?? joistStockLengthMm;
  const boardWidthMm = readNumberValue(elements, slab, DECK_PARAM.deckingBoardWidthMm) ?? defaults.boardWidthMm ?? 5.5 * IN_MM;
  const gapMm = readNumberValue(elements, slab, DECK_PARAM.deckingGapMm) ?? defaults.gapMm ?? 0.1875 * IN_MM;
  const deckingStockLengthMm = readNumberValue(elements, slab, DECK_PARAM.deckingStockLengthMm) ?? defaults.deckingStockLengthMm ?? 16 * FT_MM;
  const pictureFrame = readBooleanValue(elements, slab, DECK_PARAM.deckingPictureFrame) ?? defaults.pictureFrame ?? false;
  const angleDeg = readNumberValue(elements, slab, DECK_PARAM.deckingAngleDeg) ?? defaults.deckingAngleDeg ?? 0;
  const wastePct = readNumberValue(elements, slab, DECK_PARAM.deckWastePct) ?? defaults.wastePct ?? 10;
  const kerfMm = defaults.kerfMm ?? DEFAULT_KERF_MM;
  const bagYieldFt3 = defaults.bagYieldFt3 ?? DEFAULT_BAG_YIELD_FT3;

  if (!(boardWidthMm > 0 && gapMm >= 0 && boardWidthMm + gapMm > EPS_MM && joistSpacingMm > EPS_MM)) {
    throw new DeckDimensionError("Deck " + slab.id + " needs positive board width and joist spacing and a nonnegative gap.");
  }
  const bays = Math.max(1, Math.ceil(widthMm / joistSpacingMm - 1e-9));
  checkedItemCount(bays, "deck joist bays");
  const fieldJoistCount = framingOwnedByStructural ? 0 : Math.max(0, bays - 1);
  const endRimJoistCount = framingOwnedByStructural ? 0 : 2;
  const totalJoistCount = fieldJoistCount + endRimJoistCount;

  const baseAngle = edgeAngleRad(u);
  const perpAngle = baseAngle + Math.PI / 2;
  const joistPieces: readonly StockPiece[] = framingOwnedByStructural
    ? []
    : holes.length === 0 && isRectangle(slab.outline)
      ? [{ key: `${slab.id}:joist`, lengthMm: spanMm, count: fieldJoistCount }]
      : joistRunsMm(slab.outline, holes, perpAngle, joistSpacingMm, bays)
        .map((lengthMm, idx) => ({ key: `${slab.id}:joist:${idx}`, lengthMm, count: 1 }));
  const joists = summarizeStockPlan(joistPieces, joistStockLengthMm, kerfMm, wastePct);

  const bandCount = framingOwnedByStructural ? 0 : attachment === "freestanding" ? 2 : 1;
  const rimPieces: StockPiece[] = [
    { key: `${slab.id}:band`, lengthMm: widthMm, count: bandCount },
    { key: `${slab.id}:end_rim`, lengthMm: spanMm, count: endRimJoistCount },
  ];
  const rimAndLedger = summarizeStockPlan(rimPieces, joistStockLengthMm, kerfMm, wastePct);

  let pictureFrameBlocking: StockSummary | null = null;
  if (pictureFrame && !framingOwnedByStructural) {
    const blocksPerSide = Math.max(1, Math.ceil(spanMm / joistSpacingMm - 1e-9));
    const blockLenMm = round2(Math.max(100, joistSpacingMm - DEFAULT_JOIST_THICKNESS_MM));
    pictureFrameBlocking = summarizeStockPlan(
      [
        { key: `${slab.id}:pf_double_joist`, lengthMm: spanMm, count: 2 },
        { key: `${slab.id}:pf_block`, lengthMm: blockLenMm, count: blocksPerSide * 2 },
      ],
      joistStockLengthMm,
      kerfMm,
      wastePct,
    );
  }

  const beamLineCount = attachment === "freestanding" ? 2 : 1;
  const beamStock = summarizeStockPlan(
    [{ key: `${slab.id}:beam`, lengthMm: widthMm, count: framingOwnedByStructural ? 0 : beamLineCount * beamPlies }],
    beamStockLengthMm,
    kerfMm,
    wastePct,
  );

  const derivedPostsPerLine = Math.max(2, Math.ceil(widthMm / DEFAULT_MAX_POST_BAY_MM - 1e-9) + 1);
  const explicitPosts = readNumberValue(elements, slab, DECK_PARAM.deckPostCount);
  const postCount = explicitPosts !== undefined && explicitPosts > 0 ? Math.round(explicitPosts) : beamLineCount * derivedPostsPerLine;
  const postHeightMm =
    readNumberValue(elements, slab, DECK_PARAM.deckPostHeightMm) ??
    readNumberValue(elements, slab, DECK_PARAM.deckHeightAboveGradeMm) ??
    defaults.postHeightMm ??
    0;
  const postStockLengthMm = Math.max(8 * FT_MM, joistStockLengthMm);
  const postStock = !framingOwnedByStructural && postHeightMm > EPS_MM
    ? summarizeStockPlan([{ key: `${slab.id}:post`, lengthMm: round2(postHeightMm), count: postCount }], postStockLengthMm, kerfMm, wastePct)
    : null;

  const footingDiameterMm = readNumberValue(elements, slab, DECK_PARAM.deckFootingDiameterMm) ?? defaults.footingDiameterMm ?? 16 * IN_MM;
  const footingDepthMm = readNumberValue(elements, slab, DECK_PARAM.deckFootingDepthMm) ?? defaults.footingDepthMm ?? 36 * IN_MM;
  const radiusMm = footingDiameterMm / 2;
  const singleVolumeM3 = (Math.PI * radiusMm * radiusMm * footingDepthMm) / 1e9;
  const totalVolumeM3 = singleVolumeM3 * postCount;
  const rawVolumeFt3 = to(qty("volume", totalVolumeM3, "m3"), "ft3");
  const rawVolumeCy = to(qty("volume", totalVolumeM3, "m3"), "yd3");
  const wasteFactor = 1 + Math.max(0, wastePct) / 100;
  const bags80Lb = postCount > 0 ? Math.max(1, Math.ceil((rawVolumeFt3 * wasteFactor) / bagYieldFt3 - 1e-9)) : 0;

  const pitchMm = boardWidthMm + gapMm;
  const insetMm = pictureFrame ? boardWidthMm + gapMm : 0;
  const deckingAngleRad = baseAngle + (angleDeg * Math.PI) / 180;
  const fieldRuns = slicePolygonRuns(slab.outline, holes, deckingAngleRad, pitchMm, insetMm);
  const fieldPieces: StockPiece[] = fieldRuns.map((lengthMm, idx) => ({
    key: `${slab.id}:deck:${idx}`,
    lengthMm,
    count: 1,
  }));
  const fieldBoards = summarizeStockPlan(fieldPieces, deckingStockLengthMm, kerfMm, wastePct);

  let borderBoards: StockSummary | null = null;
  let borderCrossings = 0;
  if (pictureFrame) {
    const borderPieces: StockPiece[] = [];
    for (let i = 0; i < slab.outline.length; i++) {
      const a = slab.outline[i];
      const b = slab.outline[(i + 1) % slab.outline.length];
      if (!a || !b) continue;
      const edgeLen = round2(Math.hypot(b.x - a.x, b.y - a.y));
      if (edgeLen > EPS_MM) {
        borderPieces.push({ key: `${slab.id}:pf_border:${i}`, lengthMm: edgeLen, count: 1 });
        borderCrossings += Math.ceil(edgeLen / joistSpacingMm - 1e-9) + 1;
      }
    }
    borderBoards = summarizeStockPlan(borderPieces, deckingStockLengthMm, kerfMm, wastePct);
  }

  const fieldCrossings = fieldRuns.reduce((sum, lengthMm) => sum + Math.ceil(lengthMm / joistSpacingMm - 1e-9) + 1, 0);
  const hiddenClipCount = material === "composite" ? fieldCrossings : 0;
  const deckScrewCount = material === "composite" ? borderCrossings * 2 : (fieldCrossings + borderCrossings) * 2;
  const joistHangerCount = attachment === "ledger" ? fieldJoistCount * 2 : fieldJoistCount;
  const beamSeatCount = attachment === "freestanding" ? fieldJoistCount : 0;
  const hurricaneTieCount = attachment === "freestanding" ? fieldJoistCount * 2 : fieldJoistCount;
  const totalDeckingSticks = fieldBoards.stickCount + (borderBoards?.stickCount ?? 0);

  return {
    slabId: slab.id,
    framingOwnedByStructural,
    ledgerFlashingMm: attachment === "ledger" && readBooleanValue(elements, slab, DECK_PARAM.ledgerFlashingSpecified) ? widthMm : 0,
    attachment,
    material,
    areaMm2,
    areaFt2,
    widthMm,
    spanMm,
    holeCount: holes.length,
    joistSpacingMm: round2(joistSpacingMm),
    fieldJoistCount,
    endRimJoistCount,
    totalJoistCount,
    joists,
    rimAndLedger,
    pictureFrameBlocking,
    hardware: {
      joistHangerCount,
      beamSeatCount,
      hurricaneTieCount,
      postBaseCount: framingOwnedByStructural ? 0 : postCount,
      postCapCount: framingOwnedByStructural ? 0 : postCount,
      hiddenClipCount,
      deckScrewCount,
    },
    beam: {
      beamLineCount: framingOwnedByStructural ? 0 : beamLineCount,
      plies: beamPlies,
      stock: beamStock,
    },
    posts: {
      count: framingOwnedByStructural ? 0 : postCount,
      heightMm: round2(postHeightMm),
      stock: postStock,
    },
    footings: {
      count: postCount,
      diameterMm: round2(footingDiameterMm),
      depthMm: round2(footingDepthMm),
      volumeFt3: round2(rawVolumeFt3),
      volumeCy: round4(rawVolumeCy),
      orderVolumeCy: round4(rawVolumeCy * wasteFactor),
      bags80Lb,
    },
    decking: {
      boardWidthMm: round2(boardWidthMm),
      gapMm: round2(gapMm),
      angleDeg: round2(angleDeg),
      pictureFrame,
      fieldBoards,
      borderBoards,
      totalStickCount: totalDeckingSticks,
      orderStickCount: applyWasteCount(totalDeckingSticks, wastePct),
    },
  };
}

function computeDeckStairTakeoff(
  elements: Elements,
  stair: StairRecord,
  defaults: DeckTakeoffDefaults,
): DeckStairTakeoff | null {
  const metrics = resolveStairMetrics(elements, stair);
  const element = elements[stair.id];
  if (!metrics || !element) return null;
  const attachedDeck = metrics.attachedDeckSlabId ? elements[metrics.attachedDeckSlabId] : undefined;
  const deckMaterial =
    attachedDeck && attachedDeck.kind === "slab"
      ? readDeckingMaterial(elements, attachedDeck, defaults.material ?? "wood")
      : defaults.material ?? "wood";
  const material = readDeckingMaterial(elements, element, deckMaterial);
  const defaultSpacingMm = material === "composite" ? 12 * IN_MM : 16 * IN_MM;
  const stringerSpacingMm =
    readNumberValue(elements, element, DECK_PARAM.stairStringerSpacingMm) ??
    defaults.stairStringerSpacingMm ??
    defaultSpacingMm;
  if (!(stringerSpacingMm > EPS_MM)) throw new DeckDimensionError("Stringer spacing must be positive.");
  const stringerCount = Math.max(3, Math.ceil(metrics.widthMm / stringerSpacingMm - 1e-9) + 1);
  const lengths = metrics.flights.map((flight) => round2(Math.hypot(flight.riseMm, flight.runMm) + DEFAULT_HEEL_ALLOWANCE_MM));
  const stringerLengthMm = Math.max(...lengths);
  const wastePct =
    readNumberValue(elements, element, DECK_PARAM.deckWastePct) ??
    (attachedDeck ? readNumberValue(elements, attachedDeck, DECK_PARAM.deckWastePct) : undefined) ??
    defaults.wastePct ??
    10;
  const kerfMm = defaults.kerfMm ?? DEFAULT_KERF_MM;
  const stringerStockMm = pickStringerStockLengthMm(stringerLengthMm);
  const stringers = summarizeStockPlan(
    lengths.map((lengthMm, i) => ({ key: stair.id + ":stringer:" + i, lengthMm, count: stringerCount })),
    stringerStockMm,
    kerfMm,
    wastePct,
  );

  const deckingStockLengthMm =
    readNumberValue(elements, element, DECK_PARAM.deckingStockLengthMm) ??
    (attachedDeck ? readNumberValue(elements, attachedDeck, DECK_PARAM.deckingStockLengthMm) : undefined) ??
    defaults.deckingStockLengthMm ??
    16 * FT_MM;
  const treadBoardsPerStep = Math.max(
    1,
    Math.round(readNumberValue(elements, element, DECK_PARAM.stairTreadBoardsPerStep) ?? defaults.stairTreadBoardsPerStep ?? 2),
  );
  const treadBoards = summarizeStockPlan(
    [{ key: `${stair.id}:tread`, lengthMm: metrics.widthMm, count: metrics.treads * treadBoardsPerStep }],
    deckingStockLengthMm,
    kerfMm,
    wastePct,
  );
  const riserBoards = summarizeStockPlan(
    [{ key: `${stair.id}:riser`, lengthMm: metrics.widthMm, count: metrics.risers }],
    deckingStockLengthMm,
    kerfMm,
    wastePct,
  );
  const treadFastenerCount = metrics.treads * treadBoardsPerStep * stringerCount * 2;

  return {
    stairId: stair.id,
    attachedDeckSlabId: metrics.attachedDeckSlabId,
    material,
    widthMm: metrics.widthMm,
    totalRiseMm: metrics.totalRiseMm,
    totalRunMm: metrics.totalRunMm,
    risers: metrics.risers,
    treads: metrics.treads,
    riserMm: metrics.riserMm,
    treadMm: metrics.treadMm,
    stringerSpacingMm: round2(stringerSpacingMm),
    stringerCount: stringerCount * lengths.length,
    stringerLengthMm,
    stringers,
    treadBoardsPerStep,
    treadBoards,
    riserBoards,
    treadFastenerCount,
  };
}

export function computeDeckTakeoff(elements: Elements, defaults: DeckTakeoffDefaults = {}): DeckTakeoffResult {
  const index = deckIndexOf(elements);
  const decks = index.slabs
    .filter((slab) => readBooleanValue(elements, slab, DECK_PARAM.isWoodDeck) === true && slab.outline.length >= 3)
    .map((slab) => computeDeckPlatformTakeoff(elements, slab, defaults));
  const woodSlabSet = new Set(decks.map((d) => d.slabId));
  const stairs = index.stairs
    .filter((st) => {
      const element = elements[st.id];
      return (element !== undefined && readBooleanValue(elements, element, DECK_PARAM.isWoodDeck) === true) ||
        (st.arrivalSlabId !== undefined && woodSlabSet.has(st.arrivalSlabId)) ||
        index.slabs.some((slab) => woodSlabSet.has(slab.id) && stairContacts(elements, st, slab).length > 0);
    })
    .map((st) => computeDeckStairTakeoff(elements, st, defaults))
    .filter((s): s is DeckStairTakeoff => s !== null);

  return {
    decks,
    stairs,
    totals: {
      deckAreaFt2: round2(decks.reduce((s, d) => s + d.areaFt2, 0)),
      joistStickCount: decks.reduce((s, d) => s + d.joists.stickCount + d.rimAndLedger.stickCount + (d.pictureFrameBlocking?.stickCount ?? 0), 0),
      orderJoistStickCount: decks.reduce((s, d) => s + d.joists.orderStickCount + d.rimAndLedger.orderStickCount + (d.pictureFrameBlocking?.orderStickCount ?? 0), 0),
      joistHangerCount: decks.reduce((s, d) => s + d.hardware.joistHangerCount, 0),
      beamSeatCount: decks.reduce((s, d) => s + d.hardware.beamSeatCount, 0),
      hurricaneTieCount: decks.reduce((s, d) => s + d.hardware.hurricaneTieCount, 0),
      postCount: decks.reduce((s, d) => s + d.posts.count, 0),
      footingVolumeFt3: round2(decks.reduce((s, d) => s + d.footings.volumeFt3, 0)),
      footingVolumeCy: round4(decks.reduce((s, d) => s + d.footings.volumeCy, 0)),
      orderFootingVolumeCy: round4(decks.reduce((s, d) => s + d.footings.orderVolumeCy, 0)),
      footingBags80Lb: decks.reduce((s, d) => s + d.footings.bags80Lb, 0),
      deckingStickCount: decks.reduce((s, d) => s + d.decking.totalStickCount, 0),
      orderDeckingStickCount: decks.reduce((s, d) => s + d.decking.orderStickCount, 0),
      hiddenClipCount: decks.reduce((s, d) => s + d.hardware.hiddenClipCount, 0),
      deckScrewCount: decks.reduce((s, d) => s + d.hardware.deckScrewCount, 0),
      stairStringerCount: stairs.reduce((s, st) => s + st.stringerCount, 0),
      stairTreadStickCount: stairs.reduce((s, st) => s + st.treadBoards.stickCount, 0),
      stairRiserStickCount: stairs.reduce((s, st) => s + st.riserBoards.stickCount, 0),
    },
    notes: [
      ...decks.filter((d) => d.framingOwnedByStructural).map((d) => "Structural owns floor framing on deck " + d.slabId + "."),
      "Cut-stock stick counts planned with @permitzip/bim-kernel planStock / splitStockLength (no raw area÷board division).",
      "Ledger decks count 2 joist hangers per interior field joist and 1 hurricane tie; freestanding decks count 1 hanger + 1 beam seat and 2 hurricane ties per interior joist.",
      "Screening defaults only — no embedded span tables or pricing; verify local amendments for permit work.",
    ],
  };
}

export const deckTakeoffInput = z
  .strictObject({
    attachment: z.enum(DECK_ATTACHMENTS).optional(),
    joistSpacingMm: z.number().positive().optional(),
    joistStockLengthMm: z.number().positive().optional(),
    beamPlies: z.number().int().positive().optional(),
    beamStockLengthMm: z.number().positive().optional(),
    postHeightMm: z.number().nonnegative().optional(),
    footingDiameterMm: z.number().positive().optional(),
    footingDepthMm: z.number().positive().optional(),
    material: z.enum(DECKING_MATERIALS).optional(),
    boardWidthMm: z.number().positive().optional(),
    gapMm: z.number().min(0).optional(),
    deckingStockLengthMm: z.number().positive().optional(),
    pictureFrame: z.boolean().optional(),
    deckingAngleDeg: z.number().finite().optional(),
    wastePct: z.number().min(0).max(50).optional(),
    kerfMm: z.number().min(0).optional(),
    stairStringerSpacingMm: z.number().positive().optional(),
    stairTreadBoardsPerStep: z.number().int().positive().optional(),
    bagYieldFt3: z.number().positive().optional(),
  })
  .optional();

export const DECK_TAKEOFF_READ: PackReadDef = {
  id: DECK_TAKEOFF_READ_ID,
  label: "Wood & composite deck, porch, pier footing & exterior stair cut-stock takeoff",
  run(model: ModelState, raw: unknown, scope) {
    const parsed = deckTakeoffInput.safeParse(raw);
    if (!parsed.success) {
      return { refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    }
    if (scope && !scope.complete) {
      return { refused: "This takeoff needs the whole model. Set reads: { all: true }." };
    }
    const defaults: DeckTakeoffDefaults = parsed.data ?? {};
    try {
      return computeDeckTakeoff(model.elements, defaults);
    } catch (error) {
      if (error instanceof TakeoffDimensionError) return { refused: error.message };
      throw error;
    }
  },
};

export const DECK_READS: readonly PackReadDef[] = [DECK_TAKEOFF_READ];
