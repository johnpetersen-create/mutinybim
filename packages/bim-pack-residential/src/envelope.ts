// SPDX-License-Identifier: Apache-2.0
import { asElementId, DEFAULT_UNIT_SYSTEM, fineLengthText, lengthText, type Opening, type StockPiece, type UnitSystem, type Wall } from "@permitzip/bim-kernel";
import { ARCH_SHARED_PARAM, ENVELOPE_SCREENING_NOTICE, RESIDENTIAL_PARAM } from "./ids";
import {
  elementIndexOf,
  readBooleanValue,
  readNumberValue,
  readStringValue,
  wallBodyExtent,
  wallCornersOf,
  wallLengthMm,
  wallOpeningsOf,
  type Elements,
  type WallOpeningSpan,
} from "./geometry";
import { computeBoardAndBatten, computeLapSiding, computePanelSiding, wallAreas } from "./envelope-cladding";
import { computeRoofEdgeItem } from "./envelope-roof-edges";
import { buildWallOpeningsTrim, computeWrb, planWrbRolls, type WrbRun } from "./envelope-wrb-trim";
import {
  DEFAULT_KERF_MM,
  ENVELOPE_SCREENING_DEFAULTS,
  isCladdingSystem,
  type EnvelopeDefaults,
  type EnvelopeScreeningDefault,
  type EnvelopeTakeoff,
  type GroupedStockSummary,
  type RoofEdgeTakeoffItem,
  type SyntheticWallSpec,
  type WallEnvelopeTakeoff,
  type WrbRollGroup,
} from "./envelope-types";
import { round2, summarizeStockPlan, type StockSummary } from "./shared";

export {
  DEFAULT_KERF_MM,
  isCladdingSystem,
  type EnvelopeDefaults,
  type EnvelopeTakeoff,
  type GroupedStockSummary,
  type OpeningTrimItem,
  type PanelTakeoff,
  type RoofEdgeTakeoffItem,
  type SyntheticWallSpec,
  type WallEnvelopeTakeoff,
  type WrbTakeoff,
} from "./envelope-types";
export { applyWasteCount, type StockSummary } from "./shared";
export { isHeadFlashingSpecified } from "./envelope-wrb-trim";

function resolveWallEnvelope(
  wall: Wall,
  spans: readonly WallOpeningSpan[],
  defaults: EnvelopeDefaults,
  elements: Elements,
  notes: string[],
  builtInsUsed: Set<EnvelopeScreeningDefault>,
): WallEnvelopeTakeoff | null {
  const num = (key: string, fallback?: number) => readNumberValue(elements, wall, key) ?? fallback;
  const orBuiltIn = (value: number | undefined, builtIn: EnvelopeScreeningDefault): number => {
    if (value !== undefined) return value;
    builtInsUsed.add(builtIn);
    return ENVELOPE_SCREENING_DEFAULTS[builtIn].mm;
  };

  const explicitSystem = readStringValue(elements, wall, RESIDENTIAL_PARAM.claddingSystem);
  const claddingSystem = isCladdingSystem(explicitSystem) ? explicitSystem : defaults.claddingSystem;
  if (!claddingSystem) return null;

  const wastePct = num(RESIDENTIAL_PARAM.claddingWastePct, defaults.wastePct) ?? 0;
  const kerfMm = orBuiltIn(num(RESIDENTIAL_PARAM.claddingKerfMm, defaults.kerfMm), "kerfMm");
  const len = wallLengthMm(wall);
  const { minBaseMm, maxTopMm } = wallBodyExtent(wall, 0, len) ?? { minBaseMm: 0, maxTopMm: 0 };
  const areas = wallAreas(wall, spans);

  let lapSiding: StockSummary | null = null;
  let boardAndBatten: WallEnvelopeTakeoff["boardAndBatten"] = null;
  let panelSiding: WallEnvelopeTakeoff["panelSiding"] = null;

  if (claddingSystem === "lap_siding") {
    const exposureMm = num(RESIDENTIAL_PARAM.claddingExposureMm, defaults.exposureMm);
    const stockLengthMm = num(RESIDENTIAL_PARAM.claddingStockLengthMm, defaults.stockLengthMm);
    if (exposureMm && exposureMm > 0 && stockLengthMm && stockLengthMm > 0) {
      lapSiding = computeLapSiding(wall, spans, exposureMm, stockLengthMm, kerfMm, wastePct);
    } else {
      notes.push(`Wall ${wall.id} (lap_siding) is missing exposure or stock length.`);
    }
  } else if (claddingSystem === "board_and_batten") {
    const boardWidthMm = num(RESIDENTIAL_PARAM.claddingPanelWidthMm, defaults.panelWidthMm);
    const battenSpacingMm = num(RESIDENTIAL_PARAM.claddingBattenSpacingMm, defaults.battenSpacingMm);
    const battenWidthMm = num(RESIDENTIAL_PARAM.claddingBattenWidthMm, defaults.battenWidthMm);
    const stockLengthMm = num(RESIDENTIAL_PARAM.claddingStockLengthMm, defaults.stockLengthMm);
    if (boardWidthMm && boardWidthMm > 0 && battenSpacingMm && battenSpacingMm > 0 && battenWidthMm && battenWidthMm > 0 && stockLengthMm && stockLengthMm > 0) {
      boardAndBatten = computeBoardAndBatten(wall, spans, boardWidthMm, battenSpacingMm, battenWidthMm, stockLengthMm, kerfMm, wastePct);
    } else {
      notes.push(`Wall ${wall.id} (board_and_batten) is missing board width, batten spacing/width, or stock length.`);
    }
  } else {
    const panelWidthMm = num(RESIDENTIAL_PARAM.claddingPanelWidthMm, defaults.panelWidthMm);
    const panelHeightMm = num(RESIDENTIAL_PARAM.claddingPanelHeightMm, defaults.panelHeightMm);
    if (panelWidthMm && panelWidthMm > 0 && panelHeightMm && panelHeightMm > 0) {
      panelSiding = computePanelSiding(wall, spans, panelWidthMm, panelHeightMm, wastePct);
    } else {
      notes.push(`Wall ${wall.id} (panel_siding) is missing panel width or height.`);
    }
  }

  const wrbRollW = num(RESIDENTIAL_PARAM.wrbRollWidthMm, defaults.wrbRollWidthMm);
  const wrbRollL = num(RESIDENTIAL_PARAM.wrbRollLengthMm, defaults.wrbRollLengthMm);
  const wrb =
    wrbRollW && wrbRollL
      ? computeWrb(
          len,
          Math.max(0, maxTopMm - minBaseMm),
          spans,
          wrbRollW,
          wrbRollL,
          orBuiltIn(num(RESIDENTIAL_PARAM.wrbHorizontalLapMm, defaults.wrbHorizontalLapMm), "wrbHorizontalLapMm"),
          orBuiltIn(num(RESIDENTIAL_PARAM.wrbVerticalLapMm, defaults.wrbVerticalLapMm), "wrbVerticalLapMm"),
          num(RESIDENTIAL_PARAM.wrbBandAllowanceMm, defaults.wrbBandAllowanceMm) ?? 0,
          wastePct,
        )
      : null;
  if (wrbRollW && wrbRollL && !wrb) notes.push(`Wall ${wall.id} WRB is not measured: the roll is no wider than its horizontal lap.`);

  const statedCasingW = num(RESIDENTIAL_PARAM.casingWidthMm, defaults.casingWidthMm);
  const cased = spans.some((sp) => sp.opening.openingType !== "opening" && readNumberValue(elements, sp.opening, RESIDENTIAL_PARAM.casingWidthMm) === undefined);
  const casingW = cased ? orBuiltIn(statedCasingW, "casingWidthMm") : (statedCasingW ?? 0);
  const casingStockLen = num(RESIDENTIAL_PARAM.casingStockLengthMm, defaults.casingStockLengthMm) ?? null;
  const overhang = num(RESIDENTIAL_PARAM.headFlashingOverhangMm, defaults.headFlashingOverhangMm) ?? 0;
  const openings = buildWallOpeningsTrim(wall.id, spans, casingW, casingStockLen, overhang, kerfMm, wastePct, elements);

  return {
    wallId: wall.id,
    claddingSystem,
    lengthMm: round2(len),
    minBaseMm: round2(minBaseMm),
    maxTopMm: round2(maxTopMm),
    grossAreaMm2: areas.grossAreaMm2,
    openingAreaMm2: areas.openingAreaMm2,
    netAreaMm2: areas.netAreaMm2,
    wastePct,
    openingCount: openings.length,
    lapSiding,
    boardAndBatten,
    panelSiding,
    wrb,
    openings,
  };
}

/** Shared single-wall calculation used directly by the `residential.cladding_order` calc. */
export function computeWallEnvelope(spec: SyntheticWallSpec): WallEnvelopeTakeoff {
  const baseMm = spec.baseMm ?? 0;
  const wall: Wall = {
    id: asElementId(spec.id),
    kind: "wall",
    version: 1,
    authoredRev: {},
    start: { x: 0, y: 0 },
    end: { x: spec.lengthMm, y: 0 },
    thickness: 150,
    height: spec.heightMm,
    wallType: "Synthetic",
    ...(baseMm !== 0 ? { placement: { kind: "line", levelId: asElementId("lv"), start: { x: 0, y: 0 }, end: { x: spec.lengthMm, y: 0 }, startOffsetMm: baseMm, endOffsetMm: baseMm, lateral: "center", vertical: "bottom" } } : {}),
  };
  const spans: WallOpeningSpan[] = (spec.openings ?? []).map((o) => {
    const type = o.openingType ?? "window";
    const sillMm = o.sillMm ?? (type === "door" ? 0 : 900);
    const op: Opening = {
      id: asElementId(o.id),
      kind: "opening",
      version: 1,
      authoredRev: {},
      openingType: type,
      mark: o.id,
      hostId: wall.id,
      offset: o.offsetMm,
      width: o.widthMm,
      height: o.heightMm,
      position: { x: o.offsetMm, y: 0 },
      ...(o.headFlashingSpecified === undefined ? {} : { values: { [RESIDENTIAL_PARAM.headFlashingSpecified]: o.headFlashingSpecified } }),
    };
    return {
      opening: op,
      a: o.offsetMm - o.widthMm / 2,
      b: o.offsetMm + o.widthMm / 2,
      lo: baseMm + sillMm,
      hi: baseMm + sillMm + o.heightMm,
      sillMm,
    };
  });
  const result = resolveWallEnvelope(
    wall,
    spans,
    {
      claddingSystem: spec.claddingSystem,
      exposureMm: spec.exposureMm,
      stockLengthMm: spec.stockLengthMm,
      panelWidthMm: spec.panelWidthMm,
      panelHeightMm: spec.panelHeightMm,
      battenSpacingMm: spec.battenSpacingMm,
      battenWidthMm: spec.battenWidthMm,
      wastePct: spec.wastePct,
      kerfMm: spec.kerfMm,
      wrbRollWidthMm: spec.wrbRollWidthMm,
      wrbRollLengthMm: spec.wrbRollLengthMm,
      wrbHorizontalLapMm: spec.wrbHorizontalLapMm,
      wrbVerticalLapMm: spec.wrbVerticalLapMm,
      wrbBandAllowanceMm: spec.wrbBandAllowanceMm,
      casingWidthMm: spec.casingWidthMm,
      casingStockLengthMm: spec.casingStockLengthMm,
      headFlashingOverhangMm: spec.headFlashingOverhangMm,
    },
    {},
    [],
    new Set(),
  );
  if (!result) throw new Error(`Invalid cladding system: ${spec.claddingSystem}`);
  return result;
}

/** One order of rolls per roll size, over every wall that uses it. */
function groupWrbRolls(walls: readonly WallEnvelopeTakeoff[]): WrbRollGroup[] {
  const groups = new Map<string, { readonly rollWidthMm: number; readonly rollLengthMm: number; readonly runs: WrbRun[] }>();
  for (const { wrb, wastePct } of walls) {
    if (!wrb) continue;
    const key = `${wrb.rollWidthMm}|${wrb.rollLengthMm}`;
    const group = groups.get(key) ?? { rollWidthMm: wrb.rollWidthMm, rollLengthMm: wrb.rollLengthMm, runs: [] };
    group.runs.push({ fieldRunMm: wrb.fieldRunMm, verticalLapMm: wrb.verticalLapMm, wastePct });
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => a.rollWidthMm - b.rollWidthMm || a.rollLengthMm - b.rollLengthMm)
    .map(({ rollWidthMm, rollLengthMm, runs }) => {
      const { membraneMm, rollCount, orderRollCount } = planWrbRolls(runs, rollLengthMm);
      return { rollWidthMm, rollLengthMm, membraneMm, rollCount, orderRollCount };
    });
}

interface StockBucket {
  readonly profileKey: string;
  readonly profileLabel: string;
  readonly widthMm: number | null;
  readonly stockLengthMm: number;
  readonly kerfMm: number;
  wastePct: number;
  readonly pieces: StockPiece[];
}

function finalizeBuckets(buckets: ReadonlyMap<string, StockBucket>): GroupedStockSummary[] {
  return [...buckets.values()]
    .sort((a, b) => a.profileKey.localeCompare(b.profileKey))
    .map((b) => ({
      profileKey: b.profileKey,
      profileLabel: b.profileLabel,
      widthMm: b.widthMm,
      ...summarizeStockPlan(b.pieces, b.stockLengthMm, b.kerfMm, b.wastePct),
    }));
}

/**
 * Compute live exterior cladding, WRB, opening trim, corner board, and roof
 * edge takeoff straight from indexed `model.elements`. Cut-stock planning is
 * grouped per material profile `(widthMm, stockLengthMm, kerfMm)` so walls
 * with different trim widths, stock lengths, or saw kerfs never mix.
 */
export function computeModelEnvelopeTakeoff(
  elements: Elements,
  defaults: EnvelopeDefaults = {},
  units: UnitSystem = DEFAULT_UNIT_SYSTEM,
): EnvelopeTakeoff {
  const index = elementIndexOf(elements);
  const notes: string[] = [];
  const builtInsUsed = new Set<EnvelopeScreeningDefault>();
  const cladWalls: Wall[] = [];
  const wallResults: WallEnvelopeTakeoff[] = [];
  const allOpenings: WallEnvelopeTakeoff["openings"][number][] = [];
  const casingBuckets = new Map<string, StockBucket>();

  for (const el of index.walls) {
    const explicitSystem = readStringValue(elements, el, RESIDENTIAL_PARAM.claddingSystem);
    const isExternal = readBooleanValue(elements, el, ARCH_SHARED_PARAM.isExternal) === true;
    if (!isCladdingSystem(explicitSystem) && !(isExternal && defaults.claddingSystem)) continue;

    const spans = wallOpeningsOf(elements, el);
    const res = resolveWallEnvelope(el, spans, defaults, elements, notes, builtInsUsed);
    if (!res) continue;
    cladWalls.push(el);
    wallResults.push(res);
    allOpenings.push(...res.openings);

    for (const op of res.openings) {
      if (op.casingStockLengthMm === null || op.casingPiecesMm.length === 0) continue;
      const key = `${op.casingWidthMm}|${op.casingStockLengthMm}|${op.kerfMm}`;
      const bucket = casingBuckets.get(key) ?? {
        profileKey: key,
        profileLabel: `casing ${lengthText(op.casingWidthMm, units)}`,
        widthMm: op.casingWidthMm,
        stockLengthMm: op.casingStockLengthMm,
        kerfMm: op.kerfMm,
        wastePct: op.wastePct,
        pieces: [],
      };
      bucket.wastePct = Math.max(bucket.wastePct, op.wastePct);
      op.casingPiecesMm.forEach((len, idx) => bucket.pieces.push({ key: `${op.openingId}:trim${idx}`, lengthMm: len, count: 1 }));
      casingBuckets.set(key, bucket);
    }
  }

  const casingStockGroups = finalizeBuckets(casingBuckets);

  const corners = wallCornersOf(elements, cladWalls);
  if (corners.insideCount > 0) {
    notes.push(`${corners.insideCount} inside corner${corners.insideCount === 1 ? "" : "s"} of clad walls take${corners.insideCount === 1 ? "s" : ""} no corner boards. If a wall's exterior is on its other side, set material.exterior_side.`);
  }
  const cornerBuckets = new Map<string, StockBucket>();
  const wallById = new Map(cladWalls.map((w) => [String(w.id), w] as const));
  for (const corner of corners.outside) {
    // Each wall brings its own board: its value first, then its neighbour's, then the caller's default.
    corner.wallIds.forEach((wallId, leg) => {
      const neighbourId = corner.wallIds[1 - leg];
      const stated = (key: string, usable: (v: number) => boolean): number | undefined =>
        [wallId, neighbourId]
          .flatMap((id) => (id === undefined ? [] : (wallById.get(id) ?? [])))
          .map((w) => readNumberValue(elements, w, key))
          .find((v) => v !== undefined && usable(v));
      const positive = (v: number): boolean => v > 0;
      const notNegative = (v: number): boolean => v >= 0;
      const stockLen = stated(RESIDENTIAL_PARAM.cornerBoardStockLengthMm, positive) ?? defaults.cornerBoardStockLengthMm;
      if (stockLen === undefined || stockLen <= 0) return;
      const widthMm = stated(RESIDENTIAL_PARAM.cornerBoardWidthMm, positive) ?? defaults.cornerBoardWidthMm ?? null;
      const kerfMm = stated(RESIDENTIAL_PARAM.claddingKerfMm, notNegative) ?? defaults.kerfMm ?? DEFAULT_KERF_MM;
      const wastePct = stated(RESIDENTIAL_PARAM.claddingWastePct, notNegative) ?? defaults.wastePct ?? 0;
      const key = `${widthMm ?? "unstated"}|${stockLen}|${kerfMm}`;
      const bucket = cornerBuckets.get(key) ?? {
        profileKey: key,
        profileLabel: widthMm !== null ? `corner board ${lengthText(widthMm, units)}` : "corner board (unstated width)",
        widthMm,
        stockLengthMm: stockLen,
        kerfMm,
        wastePct,
        pieces: [],
      };
      bucket.wastePct = Math.max(bucket.wastePct, wastePct);
      bucket.pieces.push({ key: `corner:${corner.key}:${wallId}`, lengthMm: round2(corner.heightMm), count: 1 });
      cornerBuckets.set(key, bucket);
    });
  }
  const cornerStockGroups = finalizeBuckets(cornerBuckets);

  const roofs: RoofEdgeTakeoffItem[] = [];
  for (const roof of index.roofs) {
    const item = computeRoofEdgeItem(roof, elements, defaults, units);
    if (typeof item === "string") notes.push(item);
    else roofs.push(item);
  }

  const wrbRollGroups = groupWrbRolls(wallResults);
  if (builtInsUsed.size > 0) {
    const used = [...builtInsUsed].map((key) => `${ENVELOPE_SCREENING_DEFAULTS[key].label} ${fineLengthText(ENVELOPE_SCREENING_DEFAULTS[key].mm, units)}`);
    notes.push(`Not stated on every wall, so assumed: ${used.join(", ")}. ${ENVELOPE_SCREENING_NOTICE}`);
  }

  return {
    walls: wallResults,
    openings: allOpenings,
    casingStockGroups,
    wrbRollGroups,
    cornerBoards: {
      cornerCount: corners.outside.length,
      insideCornerCount: corners.insideCount,
      stickCount: cornerStockGroups.reduce((s, g) => s + g.stickCount, 0),
      orderStickCount: cornerStockGroups.reduce((s, g) => s + g.orderStickCount, 0),
      stockGroups: cornerStockGroups,
    },
    roofs,
    totals: {
      grossWallAreaMm2: round2(wallResults.reduce((s, w) => s + w.grossAreaMm2, 0)),
      openingAreaMm2: round2(wallResults.reduce((s, w) => s + w.openingAreaMm2, 0)),
      netWallAreaMm2: round2(wallResults.reduce((s, w) => s + w.netAreaMm2, 0)),
      lapPlankCount: wallResults.reduce((s, w) => s + (w.lapSiding?.stickCount ?? 0), 0),
      orderLapPlankCount: wallResults.reduce((s, w) => s + (w.lapSiding?.orderStickCount ?? 0), 0),
      boardStickCount: wallResults.reduce((s, w) => s + (w.boardAndBatten?.boardStickCount ?? 0), 0),
      orderBoardStickCount: wallResults.reduce((s, w) => s + (w.boardAndBatten?.boards.orderStickCount ?? 0), 0),
      battenPieceCount: wallResults.reduce((s, w) => s + (w.boardAndBatten?.battenPieceCount ?? 0), 0),
      battenStickCount: wallResults.reduce((s, w) => s + (w.boardAndBatten?.battenStickCount ?? 0), 0),
      orderBattenStickCount: wallResults.reduce((s, w) => s + (w.boardAndBatten?.battens.orderStickCount ?? 0), 0),
      panelCount: wallResults.reduce((s, w) => s + (w.panelSiding?.totalPanelCount ?? 0), 0),
      orderPanelCount: wallResults.reduce((s, w) => s + (w.panelSiding?.orderPanelCount ?? 0), 0),
      wrbRollCount: wrbRollGroups.reduce((s, g) => s + g.rollCount, 0),
      orderWrbRollCount: wrbRollGroups.reduce((s, g) => s + g.orderRollCount, 0),
      wrbFlashingTapeMm: round2(wallResults.reduce((s, w) => s + (w.wrb?.flashingTape.perimeterMm ?? 0), 0)),
      wrbLapReturnAreaMm2: round2(wallResults.reduce((s, w) => s + (w.wrb?.flashingTape.lapReturnAreaMm2 ?? 0), 0)),
      casingStickCount: casingStockGroups.reduce((s, g) => s + g.stickCount, 0),
      orderCasingStickCount: casingStockGroups.reduce((s, g) => s + g.orderStickCount, 0),
      casingNetMm: round2(casingStockGroups.reduce((s, g) => s + g.netMm, 0)),
      casingBoughtMm: round2(casingStockGroups.reduce((s, g) => s + g.boughtMm, 0)),
      headFlashingLengthMm: round2(allOpenings.reduce((s, o) => s + o.headFlashingLengthMm, 0)),
      cornerBoardStickCount: cornerStockGroups.reduce((s, g) => s + g.stickCount, 0),
      orderCornerBoardStickCount: cornerStockGroups.reduce((s, g) => s + g.orderStickCount, 0),
      fasciaLengthMm: round2(roofs.reduce((s, r) => s + r.fasciaLengthMm, 0)),
      friezeLengthMm: round2(roofs.reduce((s, r) => s + r.friezeLengthMm, 0)),
      soffitAreaMm2: round2(roofs.reduce((s, r) => s + r.soffitAreaMm2, 0)),
    },
    notes,
  };
}
