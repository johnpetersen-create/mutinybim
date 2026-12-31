// SPDX-License-Identifier: Apache-2.0
import type { StockPiece, Wall } from "@permitzip/bim-kernel";
import {
  EPS_MM,
  uncutRuns,
  wallBandIntervals,
  wallBodyExtent,
  wallCoversCell,
  wallGrossAreaMm2,
  wallLengthMm,
  type Interval,
  type PieceCut,
  type WallOpeningSpan,
} from "./geometry";
import type { PanelTakeoff } from "./envelope-types";
import { appendTakeoffItems, applyWasteCount, checkedItemCount, round2, summarizeStockPlan, type StockSummary } from "./shared";

/** What is left of a horizontal run between two heights: lap courses, and one row of panels. */
function courseRuns(wall: Wall, spans: readonly WallOpeningSpan[], run: Interval, y0: number, y1: number): readonly Interval[] {
  const cuts: PieceCut[] = spans
    .filter((sp) => sp.hi > y0 + EPS_MM && sp.lo < y1 - EPS_MM)
    .map((sp) => ({ along: { start: sp.a, end: sp.b }, across: { start: sp.lo, end: sp.hi } }));
  return uncutRuns(run, cuts, (stretch) => {
    const body = wallBodyExtent(wall, stretch.start, stretch.end);
    return body ? [{ start: Math.max(y0, body.minBaseMm), end: Math.min(y1, body.maxTopMm) }] : [];
  });
}

/** A vertical board or batten between two stations, cut to its long point. */
function uprightRuns(wall: Wall, spans: readonly WallOpeningSpan[], x0: number, x1: number): readonly Interval[] {
  const body = wallBodyExtent(wall, x0, x1);
  if (!body || body.maxTopMm - body.minBaseMm <= EPS_MM) return [];
  const cuts: PieceCut[] = spans
    .filter((sp) => sp.b > x0 + EPS_MM && sp.a < x1 - EPS_MM)
    .map((sp) => ({ along: { start: sp.lo, end: sp.hi }, across: { start: sp.a, end: sp.b } }));
  return uncutRuns({ start: body.minBaseMm, end: body.maxTopMm }, cuts, (stretch) => wallBandIntervals(wall, stretch.start, stretch.end, x0, x1));
}

const piecesOf = (runs: readonly Interval[], key: string): StockPiece[] =>
  runs.map((run, i) => ({ key: `${key}:s${i}`, lengthMm: round2(run.end - run.start), count: 1 })).filter((p) => p.lengthMm > EPS_MM);

function courses(spanMm: number, pitchMm: number): number {
  const count = Number.isFinite(pitchMm) && pitchMm > 0 ? Math.ceil(Math.max(0, spanMm - EPS_MM) / pitchMm) : NaN;
  return checkedItemCount(count, "siding courses");
}

export function computeLapSiding(
  wall: Wall,
  spans: readonly WallOpeningSpan[],
  exposureMm: number,
  stockLengthMm: number,
  kerfMm: number,
  wastePct: number,
): StockSummary {
  const body = wallBodyExtent(wall, 0, wallLengthMm(wall));
  const pieces: StockPiece[] = [];
  const count = body ? courses(body.maxTopMm - body.minBaseMm, exposureMm) : 0;
  for (let course = 0; body && course < count; course++) {
    const y = body.minBaseMm + course * exposureMm;
    const y1 = Math.min(body.maxTopMm, y + exposureMm);
    const kept = wallBandIntervals(wall, y, y1).flatMap((run) => courseRuns(wall, spans, run, y, y1));
    appendTakeoffItems(pieces, piecesOf(kept, `${wall.id}:c${course}`), "siding cuts");
  }
  return summarizeStockPlan(pieces, stockLengthMm, kerfMm, wastePct);
}

export function computeBoardAndBatten(
  wall: Wall,
  spans: readonly WallOpeningSpan[],
  boardWidthMm: number,
  battenSpacingMm: number,
  battenWidthMm: number,
  stockLengthMm: number,
  kerfMm: number,
  wastePct: number,
): {
  readonly boards: StockSummary;
  readonly battens: StockSummary;
  readonly boardPieceCount: number;
  readonly battenPieceCount: number;
  readonly boardStickCount: number;
  readonly battenStickCount: number;
} {
  const len = wallLengthMm(wall);
  const boardPieces: StockPiece[] = [];
  const battenPieces: StockPiece[] = [];

  const boardsAcross = courses(len, boardWidthMm);
  const bays = courses(len, battenSpacingMm);
  for (let i = 0; i < boardsAcross; i++) {
    const x = i * boardWidthMm;
    appendTakeoffItems(boardPieces, piecesOf(uprightRuns(wall, spans, x, Math.min(len, x + boardWidthMm)), `${wall.id}:bd${i}`), "siding cuts");
  }
  const half = battenWidthMm / 2;
  for (let i = 0; i + 1 < bays; i++) {
    const x = (i + 1) * battenSpacingMm;
    appendTakeoffItems(battenPieces, piecesOf(uprightRuns(wall, spans, Math.max(0, x - half), Math.min(len, x + half)), `${wall.id}:bt${i}`), "siding cuts");
  }

  const boards = summarizeStockPlan(boardPieces, stockLengthMm, kerfMm, wastePct);
  const battens = summarizeStockPlan(battenPieces, stockLengthMm, kerfMm, wastePct);
  return {
    boards,
    battens,
    boardPieceCount: boardPieces.length,
    battenPieceCount: battenPieces.length,
    boardStickCount: boards.stickCount,
    battenStickCount: battens.stickCount,
  };
}

export function computePanelSiding(
  wall: Wall,
  spans: readonly WallOpeningSpan[],
  panelWidthMm: number,
  panelHeightMm: number,
  wastePct: number,
): PanelTakeoff {
  const len = wallLengthMm(wall);
  const body = wallBodyExtent(wall, 0, len);
  let fullPanelCount = 0;
  let cutPanelCount = 0;

  const rows = body ? courses(body.maxTopMm - body.minBaseMm, panelHeightMm) : 0;
  const columns = courses(len, panelWidthMm);
  checkedItemCount(rows * columns, "siding panels");
  for (let row = 0; body && row < rows; row++) {
    const y = body.minBaseMm + row * panelHeightMm;
    const y1 = y + panelHeightMm;
    for (let column = 0; column < columns; column++) {
      const x = column * panelWidthMm;
      const x1 = x + panelWidthMm;
      const onWall = wallBandIntervals(wall, y, y1, x, Math.min(len, x1));
      if (!onWall.some((run) => courseRuns(wall, spans, run, y, y1).length > 0)) continue;
      const opened = spans.some((sp) => Math.min(x1, sp.b) - Math.max(x, sp.a) > EPS_MM && Math.min(y1, sp.hi) - Math.max(y, sp.lo) > EPS_MM);
      if (!opened && x1 <= len + EPS_MM && wallCoversCell(wall, x, Math.min(len, x1), y, y1)) fullPanelCount += 1;
      else cutPanelCount += 1;
    }
  }
  const totalPanelCount = fullPanelCount + cutPanelCount;
  return {
    panelWidthMm,
    panelHeightMm,
    fullPanelCount,
    cutPanelCount,
    totalPanelCount,
    orderPanelCount: applyWasteCount(totalPanelCount, wastePct),
    sheetAreaMm2: round2(totalPanelCount * panelWidthMm * panelHeightMm),
  };
}

export function wallAreas(
  wall: Wall,
  spans: readonly WallOpeningSpan[],
): { readonly grossAreaMm2: number; readonly openingAreaMm2: number; readonly netAreaMm2: number } {
  const len = wallLengthMm(wall);
  const grossAreaMm2 = wallGrossAreaMm2(wall);
  const openingAreaMm2 = spans.reduce((sum, sp) => sum + Math.max(0, Math.min(len, sp.b) - Math.max(0, sp.a)) * Math.max(0, sp.hi - sp.lo), 0);
  return {
    grossAreaMm2: round2(grossAreaMm2),
    openingAreaMm2: round2(openingAreaMm2),
    netAreaMm2: round2(Math.max(0, grossAreaMm2 - openingAreaMm2)),
  };
}
