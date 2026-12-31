// SPDX-License-Identifier: Apache-2.0
import { CLADDING_SYSTEMS, type CladdingSystem } from "./ids";
import type { StockSummary } from "./shared";

export const DEFAULT_KERF_MM = 25.4 / 8;

/**
 * Trim and lap sizes used when neither the wall nor the caller states one.
 * Common practice, not a code or manufacturer value: a takeoff that uses one
 * names it in its notes with `ENVELOPE_SCREENING_NOTICE`.
 */
export const ENVELOPE_SCREENING_DEFAULTS = {
  kerfMm: { label: "saw kerf", mm: DEFAULT_KERF_MM },
  casingWidthMm: { label: "casing width", mm: 3.5 * 25.4 },
  wrbHorizontalLapMm: { label: "WRB horizontal lap", mm: 6 * 25.4 },
  wrbVerticalLapMm: { label: "WRB vertical lap", mm: 6 * 25.4 },
} as const;

export type EnvelopeScreeningDefault = keyof typeof ENVELOPE_SCREENING_DEFAULTS;

export interface EnvelopeDefaults {
  readonly claddingSystem?: CladdingSystem;
  readonly exposureMm?: number;
  readonly stockLengthMm?: number;
  readonly panelWidthMm?: number;
  readonly panelHeightMm?: number;
  readonly battenSpacingMm?: number;
  readonly battenWidthMm?: number;
  readonly wastePct?: number;
  readonly kerfMm?: number;
  readonly wrbRollWidthMm?: number;
  readonly wrbRollLengthMm?: number;
  readonly wrbHorizontalLapMm?: number;
  readonly wrbVerticalLapMm?: number;
  readonly wrbBandAllowanceMm?: number;
  readonly casingWidthMm?: number;
  readonly casingStockLengthMm?: number;
  readonly headFlashingOverhangMm?: number;
  readonly cornerBoardWidthMm?: number;
  readonly cornerBoardStockLengthMm?: number;
  readonly soffitDepthMm?: number;
  readonly fasciaHeightMm?: number;
  readonly fasciaStockLengthMm?: number;
  readonly friezeHeightMm?: number;
}

export interface GroupedStockSummary extends StockSummary {
  readonly profileKey: string;
  readonly profileLabel: string;
  readonly widthMm: number | null;
}

export interface PanelTakeoff {
  readonly panelWidthMm: number;
  readonly panelHeightMm: number;
  readonly fullPanelCount: number;
  readonly cutPanelCount: number;
  readonly totalPanelCount: number;
  readonly orderPanelCount: number;
  readonly sheetAreaMm2: number;
}

export interface WrbTakeoff {
  readonly rollWidthMm: number;
  readonly rollLengthMm: number;
  readonly horizontalLapMm: number;
  readonly verticalLapMm: number;
  readonly courseCount: number;
  readonly verticalSpliceCount: number;
  /** Courses times wall length, before vertical laps. */
  readonly fieldRunMm: number;
  readonly fieldAreaMm2: number;
  readonly totalMembraneLengthMm: number;
  readonly rollCount: number;
  readonly orderRollCount: number;
  /** Flashing tape and rough-opening wrap tracked separately from housewrap rolls. */
  readonly flashingTape: {
    readonly perimeterMm: number;
    readonly lapReturnAreaMm2: number;
  };
}

export interface OpeningTrimItem {
  readonly openingId: string;
  readonly hostWallId: string;
  readonly openingType: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly offsetMm: number;
  readonly sillMm: number;
  readonly casingWidthMm: number;
  readonly casingStockLengthMm: number | null;
  readonly kerfMm: number;
  readonly wastePct: number;
  readonly casingPiecesMm: readonly number[];
  readonly headFlashingLengthMm: number;
  readonly headFlashingSpecified: boolean;
}

export interface WallEnvelopeTakeoff {
  readonly wallId: string;
  readonly claddingSystem: CladdingSystem;
  readonly lengthMm: number;
  readonly minBaseMm: number;
  readonly maxTopMm: number;
  readonly grossAreaMm2: number;
  readonly openingAreaMm2: number;
  readonly netAreaMm2: number;
  readonly wastePct: number;
  readonly openingCount: number;
  readonly lapSiding: StockSummary | null;
  readonly boardAndBatten: {
    readonly boards: StockSummary;
    readonly battens: StockSummary;
    readonly boardPieceCount: number;
    readonly battenPieceCount: number;
    readonly boardStickCount: number;
    readonly battenStickCount: number;
  } | null;
  readonly panelSiding: PanelTakeoff | null;
  readonly wrb: WrbTakeoff | null;
  readonly openings: readonly OpeningTrimItem[];
}

export interface RoofEdgeTakeoffItem {
  readonly roofId: string;
  readonly form: string;
  readonly eaveLengthMm: number;
  readonly rakeLengthMm: number;
  /** Level edges at the head of a slope: a shed roof's high side. */
  readonly highEdgeLengthMm: number;
  readonly flatEdgeLengthMm: number;
  readonly skewEdgeLengthMm: number;
  readonly fasciaHeightMm: number | null;
  readonly fasciaLabel: string;
  readonly fasciaLengthMm: number;
  readonly friezeHeightMm: number | null;
  readonly friezeLabel: string;
  readonly friezeLengthMm: number;
  readonly soffitAreaMm2: number;
  readonly fasciaStock: GroupedStockSummary | null;
}

/** Rolls of one size for the whole model: offcuts from one wall carry on to the next. */
export interface WrbRollGroup {
  readonly rollWidthMm: number;
  readonly rollLengthMm: number;
  readonly membraneMm: number;
  readonly rollCount: number;
  readonly orderRollCount: number;
}

export interface EnvelopeTakeoff {
  readonly walls: readonly WallEnvelopeTakeoff[];
  readonly openings: readonly OpeningTrimItem[];
  readonly casingStockGroups: readonly GroupedStockSummary[];
  readonly wrbRollGroups: readonly WrbRollGroup[];
  readonly cornerBoards: {
    /** Outside corners. */
    readonly cornerCount: number;
    /** Inside corners, which take no corner boards. */
    readonly insideCornerCount: number;
    readonly stickCount: number;
    readonly orderStickCount: number;
    readonly stockGroups: readonly GroupedStockSummary[];
  };
  readonly roofs: readonly RoofEdgeTakeoffItem[];
  readonly totals: {
    readonly grossWallAreaMm2: number;
    readonly openingAreaMm2: number;
    readonly netWallAreaMm2: number;
    readonly lapPlankCount: number;
    readonly orderLapPlankCount: number;
    readonly boardStickCount: number;
    readonly orderBoardStickCount: number;
    readonly battenPieceCount: number;
    readonly battenStickCount: number;
    readonly orderBattenStickCount: number;
    readonly panelCount: number;
    readonly orderPanelCount: number;
    readonly wrbRollCount: number;
    readonly orderWrbRollCount: number;
    readonly wrbFlashingTapeMm: number;
    readonly wrbLapReturnAreaMm2: number;
    readonly casingStickCount: number;
    readonly orderCasingStickCount: number;
    readonly casingNetMm: number;
    readonly casingBoughtMm: number;
    readonly headFlashingLengthMm: number;
    readonly cornerBoardStickCount: number;
    readonly orderCornerBoardStickCount: number;
    readonly fasciaLengthMm: number;
    readonly friezeLengthMm: number;
    readonly soffitAreaMm2: number;
  };
  readonly notes: readonly string[];
}

export interface SyntheticWallSpec {
  readonly id: string;
  readonly lengthMm: number;
  readonly heightMm: number;
  readonly baseMm?: number;
  readonly claddingSystem: CladdingSystem;
  readonly exposureMm?: number;
  readonly stockLengthMm?: number;
  readonly panelWidthMm?: number;
  readonly panelHeightMm?: number;
  readonly battenSpacingMm?: number;
  readonly battenWidthMm?: number;
  readonly wastePct?: number;
  readonly kerfMm?: number;
  readonly wrbRollWidthMm?: number;
  readonly wrbRollLengthMm?: number;
  readonly wrbHorizontalLapMm?: number;
  readonly wrbVerticalLapMm?: number;
  readonly wrbBandAllowanceMm?: number;
  readonly casingWidthMm?: number;
  readonly casingStockLengthMm?: number;
  readonly headFlashingOverhangMm?: number;
  readonly openings?: readonly {
    readonly id: string;
    readonly openingType?: "window" | "door";
    readonly offsetMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
    readonly sillMm?: number;
    readonly headFlashingSpecified?: boolean;
  }[];
}

export function isCladdingSystem(value: string | undefined): value is CladdingSystem {
  return value !== undefined && (CLADDING_SYSTEMS as readonly string[]).includes(value);
}
