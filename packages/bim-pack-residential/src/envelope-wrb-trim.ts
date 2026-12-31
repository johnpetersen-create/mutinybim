// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { RESIDENTIAL_PARAM } from "./ids";
import { readBooleanValue, readNumberValue, type Elements, type WallOpeningSpan } from "./geometry";
import type { OpeningTrimItem, WrbTakeoff } from "./envelope-types";
import { round2 } from "./shared";

/**
 * Resolve whether head flashing / drip cap is specified on an opening.
 * An explicit `residential.head_flashing_specified === false` always wins,
 * even when `residential.head_flashing_overhang_mm` is populated.
 */
export function isHeadFlashingSpecified(elements: Elements, opening: BimElement): boolean {
  const explicit = readBooleanValue(elements, opening, RESIDENTIAL_PARAM.headFlashingSpecified);
  return explicit ?? readNumberValue(elements, opening, RESIDENTIAL_PARAM.headFlashingOverhangMm) !== undefined;
}

/**
 * Casing and head flashing per opening. A plain wall opening has no unit to
 * case or flash. An opening stated to have no head flashing gets no length;
 * one that says nothing is still measured, and lint asks about it.
 */
export function buildWallOpeningsTrim(
  wallId: string,
  spans: readonly WallOpeningSpan[],
  defaultCasingW: number,
  defaultCasingStockLen: number | null,
  defaultOverhang: number,
  wallKerfMm: number,
  wallWastePct: number,
  elements: Elements,
): OpeningTrimItem[] {
  return spans.map((sp) => {
    const op = sp.opening;
    const casingW = readNumberValue(elements, op, RESIDENTIAL_PARAM.casingWidthMm) ?? defaultCasingW;
    const casingStock = readNumberValue(elements, op, RESIDENTIAL_PARAM.casingStockLengthMm) ?? defaultCasingStockLen;
    const overhang = readNumberValue(elements, op, RESIDENTIAL_PARAM.headFlashingOverhangMm) ?? defaultOverhang;
    const widthMm = Math.max(0, sp.b - sp.a);
    const heightMm = Math.max(0, sp.hi - sp.lo);
    const headLen = widthMm + 2 * casingW;
    const plain = op.openingType === "opening";
    const unflashed = plain || readBooleanValue(elements, op, RESIDENTIAL_PARAM.headFlashingSpecified) === false;
    const casingPiecesMm = plain ? [] : [heightMm, heightMm, headLen, ...(op.openingType === "door" ? [] : [headLen])];
    return {
      openingId: op.id,
      hostWallId: wallId,
      openingType: op.openingType,
      widthMm: round2(widthMm),
      heightMm: round2(heightMm),
      offsetMm: round2(op.offset),
      sillMm: round2(sp.sillMm),
      casingWidthMm: round2(casingW),
      casingStockLengthMm: casingStock !== null && casingStock > 0 ? casingStock : null,
      kerfMm: wallKerfMm,
      wastePct: wallWastePct,
      casingPiecesMm: casingPiecesMm.map(round2),
      headFlashingLengthMm: unflashed ? 0 : round2(headLen + 2 * overhang),
      headFlashingSpecified: !plain && isHeadFlashingSpecified(elements, op),
    };
  });
}

export interface WrbRun {
  readonly fieldRunMm: number;
  readonly verticalLapMm: number;
  readonly wastePct: number;
}

/**
 * Rolls for membrane laid end to end. Every roll after the first gives up one
 * vertical lap to its splice, and the count is rounded up once, for the whole
 * run: a part roll left over from one wall starts the next.
 */
export function planWrbRolls(runs: readonly WrbRun[], rollLengthMm: number): { readonly spliceCount: number; readonly membraneMm: number; readonly rollCount: number; readonly orderRollCount: number } {
  const lapMm = Math.max(0, ...runs.map((r) => r.verticalLapMm));
  const gainMm = rollLengthMm > lapMm ? rollLengthMm - lapMm : rollLengthMm;
  const rolls = (runMm: number): number => (runMm <= 0 ? 0 : 1 + Math.max(0, Math.ceil((runMm - rollLengthMm) / gainMm - 1e-9)));
  const fieldRunMm = runs.reduce((sum, r) => sum + r.fieldRunMm, 0);
  const rollCount = rolls(fieldRunMm);
  const spliceCount = Math.max(0, rollCount - 1);
  return {
    spliceCount,
    membraneMm: round2(fieldRunMm + spliceCount * lapMm),
    rollCount,
    orderRollCount: rolls(runs.reduce((sum, r) => sum + r.fieldRunMm * (1 + Math.max(0, r.wastePct) / 100), 0)),
  };
}

/**
 * Compute weather-resistive barrier (WRB) roll membrane separately from
 * opening flashing tape / wrap returns so tape never inflates housewrap rolls.
 */
export function computeWrb(
  lenMm: number,
  heightMm: number,
  spans: readonly WallOpeningSpan[],
  rollWidthMm: number,
  rollLengthMm: number,
  horizontalLapMm: number,
  verticalLapMm: number,
  bandAllowanceMm: number,
  wastePct: number,
): WrbTakeoff | null {
  const safeHLap = Math.max(0, horizontalLapMm);
  const safeVLap = Math.max(0, verticalLapMm);
  if (rollWidthMm <= safeHLap || rollLengthMm <= 0) return null;

  // The first course covers its full width. Only the ones above it lose a lap.
  const coverMm = heightMm + Math.max(0, bandAllowanceMm);
  const courseCount = coverMm <= 0 ? 0 : 1 + Math.max(0, Math.ceil((coverMm - rollWidthMm) / (rollWidthMm - safeHLap) - 1e-9));
  const fieldRunMm = courseCount * lenMm;
  const rolls = planWrbRolls([{ fieldRunMm, verticalLapMm: safeVLap, wastePct }], rollLengthMm);
  const perimeterMm = spans.reduce((sum, sp) => sum + 2 * (Math.max(0, sp.b - sp.a) + Math.max(0, sp.hi - sp.lo)), 0);

  return {
    rollWidthMm,
    rollLengthMm,
    horizontalLapMm: safeHLap,
    verticalLapMm: safeVLap,
    courseCount,
    verticalSpliceCount: rolls.spliceCount,
    fieldRunMm: round2(fieldRunMm),
    fieldAreaMm2: round2(fieldRunMm * rollWidthMm),
    totalMembraneLengthMm: rolls.membraneMm,
    rollCount: rolls.rollCount,
    orderRollCount: rolls.orderRollCount,
    flashingTape: {
      perimeterMm: round2(perimeterMm),
      lapReturnAreaMm2: round2(perimeterMm * safeHLap),
    },
  };
}
