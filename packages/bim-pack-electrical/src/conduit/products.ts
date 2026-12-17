import { necTables, type ConduitType as AreaTable } from "@permitzip/bim-calc";
import type { ConduitType, RunSize } from "@permitzip/bim-kernel";

/**
 * Raceway products the Electrical add-on routes: which trade sizes each
 * conduit type is listed in, how tight a bend in each size may be, and how
 * much bending one run may have between pull points. Numbers only, no code
 * prose (NFPA 70 text is copyrighted).
 *
 * Built-in values that need checking for permit work (labelled
 * `needs licensed review`):
 * - Trade size ranges: NEC 2023 342.20 (IMC), 344.20 (RMC), 348.20 (FMC;
 *   3/8 is limited to special uses and isn't offered here), 352.20 (PVC),
 *   358.20 (EMT).
 * - Bend radii (to the centreline): NEC 2023 Chapter 9, Table 2, both
 *   columns, as cited by 342.24, 344.24, 348.24, 352.24 and 358.24. Entered
 *   2026-12-07; the 1 in. and 2 in. one-shot values were cross-checked
 *   against ecmweb.com ("Chapter 9 of the NEC, Part 2"). Check every row
 *   against the printed table before relying on it.
 * - 360° of bends between pull points: 342.26, 344.26, 348.26, 352.26,
 *   358.26 (the same rule in each raceway article).
 * - Service-entrance cable (Type SER / SEU): NEC 2023 §338.24. The nominal
 *   routing sizes do not establish a cable's physical outside diameter.
 *   The minimum bend radius remains unknown without that dimension.
 * - Outside diameters: EMT per ANSI C80.3 (cross-checked against
 *   engineeringtoolbox.com); RMC per ANSI C80.1 and PVC schedule 40 per NEMA
 *   TC 2, which share nominal pipe size ODs. IMC is thinner-walled than RMC
 *   and its OD is never larger, so RMC's OD stands in for it as an upper
 *   bound. FMC ODs vary by maker and aren't tabulated.
 */

/** Trade sizes in inches, smallest first, with the metric designator. */
export const CONDUIT_TRADE_SIZES = [
  { inches: 0.5, label: '1/2"', metric: 16 },
  { inches: 0.75, label: '3/4"', metric: 21 },
  { inches: 1, label: '1"', metric: 27 },
  { inches: 1.25, label: '1-1/4"', metric: 35 },
  { inches: 1.5, label: '1-1/2"', metric: 41 },
  { inches: 2, label: '2"', metric: 53 },
  { inches: 2.5, label: '2-1/2"', metric: 63 },
  { inches: 3, label: '3"', metric: 78 },
  { inches: 3.5, label: '3-1/2"', metric: 91 },
  { inches: 4, label: '4"', metric: 103 },
  { inches: 5, label: '5"', metric: 129 },
  { inches: 6, label: '6"', metric: 155 },
] as const;

/** How a bend is made: with a one-shot or full shoe bender, or any other way (the larger radius). */
export const CONDUIT_BEND_METHODS = ["one_shot", "other"] as const;
export type ConduitBendMethod = (typeof CONDUIT_BEND_METHODS)[number];

/** Minimum bend radius to the centreline, inches, per trade size: [one shot and full shoe, other bends]. */
const BEND_RADIUS_IN: Readonly<Record<number, readonly [number, number]>> = {
  0.5: [4, 4],
  0.75: [4.5, 5],
  1: [5.75, 6],
  1.25: [7.25, 8],
  1.5: [8.25, 10],
  2: [9.5, 12],
  2.5: [10.5, 15],
  3: [13, 18],
  3.5: [15, 21],
  4: [16, 24],
  5: [24, 30],
  6: [30, 36],
};

const NPS_OD_IN: Readonly<Record<number, number>> = { 0.5: 0.84, 0.75: 1.05, 1: 1.315, 1.25: 1.66, 1.5: 1.9, 2: 2.375, 2.5: 2.875, 3: 3.5, 3.5: 4, 4: 4.5, 5: 5.563, 6: 6.625 };
const EMT_OD_IN: Readonly<Record<number, number>> = { 0.5: 0.706, 0.75: 0.922, 1: 1.163, 1.25: 1.51, 1.5: 1.74, 2: 2.197, 2.5: 2.875, 3: 3.5, 3.5: 4, 4: 4.5 };

/** A standard OD or conservative spacing envelope, independent of the internal area. */
interface RacewayDimensions {
  readonly outsideInches: Readonly<Record<number, number>>;
  readonly basis: "standard" | "upper_bound";
  readonly source: string;
  /** Chapter 9 Table 4 profiles, without choosing a schedule for an unspecified PVC run. */
  readonly areaTables: readonly AreaTable[];
}

export interface ConduitProduct {
  readonly type: ConduitType;
  readonly name: string;
  /** The raceway or cable article that lists it. */
  readonly article: string;
  /** Smallest and largest trade size listed, inches. */
  readonly minInches: number;
  readonly maxInches: number;
  /** Rigid enough to be encased in a duct bank. */
  readonly ductBank: boolean;
  readonly dimensions?: RacewayDimensions;
  /** True for cable assemblies routed on the conduit domain (Type SER/SEU service-entrance cable, NEC 338) rather than raceways. */
  readonly isCable?: boolean;
  /** Centerline bend multiplier for the verified cable outside diameter, pending licensed review. */
  readonly minBendMultiple?: number;
}

export const CONDUIT_PRODUCTS: readonly ConduitProduct[] = [
  { type: "emt", name: "Electrical metallic tubing (EMT)", article: "358", minInches: 0.5, maxInches: 4, ductBank: false,
    dimensions: { outsideInches: EMT_OD_IN, basis: "standard", source: "ANSI C80.3", areaTables: ["emt"] },
  },
  { type: "rmc", name: "Rigid metal conduit (RMC)", article: "344", minInches: 0.5, maxInches: 6, ductBank: true,
    dimensions: { outsideInches: NPS_OD_IN, basis: "standard", source: "ANSI C80.1", areaTables: [] },
  },
  { type: "imc", name: "Intermediate metal conduit (IMC)", article: "342", minInches: 0.5, maxInches: 4, ductBank: true,
    dimensions: { outsideInches: NPS_OD_IN, basis: "upper_bound", source: "ANSI C80.1 RMC envelope for IMC clearance only", areaTables: [] },
  },
  { type: "pvc", name: "Rigid PVC conduit (PVC)", article: "352", minInches: 0.5, maxInches: 6, ductBank: true,
    dimensions: { outsideInches: NPS_OD_IN, basis: "standard", source: "NEMA TC 2 Schedule 40 PVC", areaTables: ["pvc40", "pvc80"] },
  },
  { type: "fmc", name: "Flexible metal conduit (FMC)", article: "348", minInches: 0.5, maxInches: 4, ductBank: false },
  { type: "ser", name: "Service-entrance cable, round (Type SER)", article: "338", minInches: 0.75, maxInches: 3, ductBank: false, isCable: true, minBendMultiple: 5.5 },
  { type: "seu", name: "Service-entrance cable, unarmored (Type SEU)", article: "338", minInches: 0.75, maxInches: 3, ductBank: false, isCable: true, minBendMultiple: 5.5 },
];

const MM_PER_IN = 25.4;

export function conduitProduct(type: string): ConduitProduct | null {
  return CONDUIT_PRODUCTS.find((p) => p.type === type) ?? null;
}

/** Match the stored nominal size once for routing, product dimensions and code-table reads. */
export function conduitTradeSize(tradeSizeMm: number) {
  return CONDUIT_TRADE_SIZES.find((t) => Math.abs(t.inches * MM_PER_IN - tradeSizeMm) < 0.5) ?? null;
}

/** The listed trade size (inches) a stored size is, or null when it isn't one. */
export function conduitTradeInches(tradeSizeMm: number): number | null {
  return conduitTradeSize(tradeSizeMm)?.inches ?? null;
}

function tradeLabel(inches: number): string {
  return CONDUIT_TRADE_SIZES.find((t) => t.inches === inches)?.label ?? `${inches}"`;
}

/** Why a run of `size` can't be drawn as conduit (a trade size its type isn't made in), or null. */
export function conduitSizeIssue(size: RunSize): string | null {
  if (size.shape !== "conduit") return null;
  const product = conduitProduct(size.conduitType);
  if (!product) return `${size.conduitType.toUpperCase()} isn't a conduit type this add-on routes; use ${CONDUIT_PRODUCTS.map((p) => p.type.toUpperCase()).join(", ")}`;
  const inches = conduitTradeInches(size.tradeSizeMm);
  const sizes = CONDUIT_TRADE_SIZES.filter((t) => t.inches >= product.minInches && t.inches <= product.maxInches);
  const range = `${tradeLabel(product.minInches)} to ${tradeLabel(product.maxInches)}`;
  if (inches === null) return `${Math.round((size.tradeSizeMm / MM_PER_IN) * 1000) / 1000}" isn't a conduit trade size; ${product.type.toUpperCase()} comes in ${sizes.map((t) => t.label).join(", ")}`;
  if (inches < product.minInches || inches > product.maxInches) {
    if (product.isCable) return `${product.type.toUpperCase()} routing supports nominal sizes from ${range}, not ${tradeLabel(inches)}`;
    return `${product.type.toUpperCase()} is listed from ${range} (NEC ${product.article}.20), not ${tradeLabel(inches)}`;
  }
  return null;
}

/** Minimum bend radius to the centreline in millimetres, or null for a size Table 2 doesn't list. */
export function conduitBendRadiusMm(tradeSizeMm: number, method: ConduitBendMethod = "other"): number | null {
  const inches = conduitTradeInches(tradeSizeMm);
  const row = inches === null ? undefined : BEND_RADIUS_IN[inches];
  if (!row) return null;
  return (method === "one_shot" ? row[0] : row[1]) * MM_PER_IN;
}

/**
 * Code citation for the minimum bend radius of `conduitType`:
 * - `ser` / `seu`: NEC 2023 §338.24 (`5×D` inner-edge = `5.5×D` centerline radius `R_cl`)
 * - raceways (`emt`, `rmc`, `imc`, `pvc`, `fmc`): NEC 2023 Ch. 9 Table 2
 */
export function racewayBendCodeCitation(conduitType: ConduitType): string {
  const product = conduitProduct(conduitType);
  return product?.isCable ? "NEC 2023 §338.24" : "NEC 2023 Ch. 9 Table 2";
}

/**
 * Minimum centerline bend radius in millimetres for any routed raceway or SE cable size:
 * - Type SER / SEU service-entrance cable: null until the cable outside diameter is known.
 * - Raceways (EMT, RMC, IMC, PVC, FMC): NEC 2023 Ch. 9 Table 2 via `conduitBendRadiusMm`.
 */
export function racewayMinBendRadiusMm(size: RunSize, method: ConduitBendMethod = "other"): number | null {
  if (size.shape !== "conduit") return null;
  const product = conduitProduct(size.conduitType);
  if (product?.isCable) {
    const diameterMm = conduitOutsideDiameterMm(size);
    if (diameterMm === null || product.minBendMultiple === undefined) return null;
    return product.minBendMultiple * diameterMm;
  }
  return conduitBendRadiusMm(size.tradeSizeMm, method);
}

function sizedProduct(size: RunSize) {
  if (size.shape !== "conduit") return null;
  const product = conduitProduct(size.conduitType);
  const trade = conduitTradeSize(size.tradeSizeMm);
  if (!trade || !product?.dimensions || trade.inches < product.minInches || trade.inches > product.maxInches) return null;
  return { trade, dimensions: product.dimensions };
}

/** Routed outside diameter and its evidence. A clearance bound cannot establish physical fit. */
export function conduitEnvelope(size: RunSize): { readonly diameterMm: number; readonly basis: "standard" | "upper_bound" } | null {
  const row = sizedProduct(size);
  if (!row) return null;
  const { outsideInches, basis } = row.dimensions;
  const od = outsideInches[row.trade.inches];
  if (od === undefined || (basis !== "standard" && basis !== "upper_bound")) return null;
  const diameterMm = Math.round(od * MM_PER_IN * 1000) / 1000;
  return Number.isFinite(diameterMm) && diameterMm > 0 ? { diameterMm, basis } : null;
}

/** The spacing envelope, including conservative bounds where supported. */
export function conduitOutsideDiameterMm(size: RunSize): number | null {
  return conduitEnvelope(size)?.diameterMm ?? null;
}

/** Full tabulated areas in square inches. These are neither allowed fill nor a manufacturer's measured bore. */
export function conduitInternalAreas(size: RunSize): readonly { readonly type: AreaTable; readonly totalIn2: number }[] {
  const row = sizedProduct(size);
  if (!row) return [];
  return row.dimensions.areaTables.flatMap((type) => {
    const area = necTables.CONDUIT_AREAS[type].find((candidate) => candidate.metric === row.trade.metric);
    return area ? [{ type, totalIn2: area.totalIn2 }] : [];
  });
}

/** The most bending a run may have between pull points, degrees. */
export const CONDUIT_MAX_BENDS_DEG = 360;
