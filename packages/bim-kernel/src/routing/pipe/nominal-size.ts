import { metricStockSizeText, type UnitSystem } from "../../display-units";
import type { RunSize } from "../types";
import { pipeMaterialRow } from "./material-rows";
import { pipeSpec, specOfSize, type PipeProduct, type PipeProductSize } from "./specs";

/**
 * Metric nominal size (DN, ISO 6708) for the inch nominal sizes below 4".
 * From 4" up, a whole inch size is DN = 25 × inches (4" DN100, 15" DN375, 48" DN1200).
 */
const DN_BELOW_4_IN: ReadonlyArray<readonly [inches: number, dn: number]> = [
  [0.125, 6],
  [0.25, 8],
  [0.375, 10],
  [0.5, 15],
  [0.75, 20],
  [1, 25],
  [1.25, 32],
  [1.5, 40],
  [2, 50],
  [2.5, 65],
  [3, 80],
  [3.5, 90],
];

const IN = 25.4;
const NOMINAL_TOLERANCE_IN = 0.001;

/**
 * The DN of a nominal size stored in mm. Sizes are stored as inches × 25.4 (3" is 76.2), so
 * an inch size maps through the ISO 6708 table (3" is DN80, not DN76). A size that is no
 * inch size (a pipe drawn to a metric nominal, such as 110) keeps its own millimetres.
 */
export function nominalDn(nominalMm: number): number {
  const inches = nominalMm / IN;
  const listed = DN_BELOW_4_IN.find(([i]) => Math.abs(i - inches) < NOMINAL_TOLERANCE_IN);
  if (listed) return listed[1];
  const whole = Math.round(inches);
  if (whole >= 4 && Math.abs(whole - inches) < NOMINAL_TOLERANCE_IN) return whole * 25;
  return Math.round(nominalMm);
}

/** The inch nominal a DN names (DN80 is 3"), from the same table; null when DN is no inch size's. */
export function inchesOfDn(dn: number): number | null {
  const listed = DN_BELOW_4_IN.find(([, d]) => d === dn);
  if (listed) return listed[0];
  return dn >= 100 && dn % 25 === 0 ? dn / 25 : null;
}

/** A nominal size as a metric drawing prints it (`DN80`). */
export function nominalDnText(nominalMm: number): string {
  return `DN${nominalDn(nominalMm)}`;
}

/** Read one explicit nominal pipe designation, in inches. A bare dimension
 * or a list of sizes cannot identify a nominal. Decode each printed fraction
 * separately so 1½ becomes 1 1/2, never 11/2. */
export function nominalPipeInches(label: string): number | null {
  const text = label.trim();
  const dn = /^DN\s*(\d+)$/i.exec(text);
  if (dn) return inchesOfDn(Number(dn[1]));
  const expanded = text.replace(/[⅛¼⅜½⅝¾⅞]/g, f => " " + f.normalize("NFKC").replace("⁄", "/")).trim();
  const inch = /^(?:(\d*\.\d+|\d+)|(?:(\d+)(?:\s+|-))?(\d+)\/(\d+))\s*(?:["″]|in\.?)$/i.exec(expanded);
  if (!inch) return null;
  const size = inch[1] !== undefined ? Number(inch[1]) : Number(inch[2] ?? 0) + Number(inch[3]) / Number(inch[4]);
  return size > 0 && Number.isFinite(size * IN) ? size : null;
}

type PipeSize = Extract<RunSize, { shape: "pipe" }>;

/** How far a size written in millimetres may be from the nominal or DN size it means: 2" is written 50, 50.8 and 51 mm. */
const WRITTEN_SIZE_MM = 1;

/**
 * Whether a size written in millimetres means this pipe size: within 1 mm of its nominal or DN size, and no nearer to
 * another size of the same product or of the DN table. Small sizes lie closer together than 1 mm: 6.35 mm is 1/4",
 * though 1/8" is DN6, and 16 mm is 5/8" where a product has it, though 1/2" is DN15.
 */
export function writtenAsSize(mm: number, size: PipeSize): boolean {
  const off = (nominalMm: number): number => Math.min(Math.abs(nominalMm - mm), Math.abs(nominalDn(nominalMm) - mm));
  const own = off(size.nominalMm);
  if (own > WRITTEN_SIZE_MM) return false;
  const others = [...DN_BELOW_4_IN.map(([inches]) => inches * IN), ...(specOfSize(size)?.sizes ?? []).map((row) => row.nominalIn * IN)];
  return others.every((other) => off(other) >= own - 1e-6);
}

/** Resolve both label parts against the exact material. A fallback for hydraulic
 * dimensions cannot supply a different product's size or dimension ratio. */
export function nominalText(size: PipeSize, units: UnitSystem | undefined, inchText: (mm: number) => string, includeSpec = false): string {
  if (units !== "metric" && !(includeSpec && size.spec)) return inchText(size.nominalMm);
  const product = pipeSpec(size.materialId ?? size.material, size.spec);
  const inches = size.nominalMm / IN;
  const row = product?.sizes.find((r) => Math.abs(r.nominalIn - inches) < NOMINAL_TOLERANCE_IN);
  const nominal = units === "metric" ? metricDesignation(size, product, row) : undefined;
  const label = nominal ?? inchText(size.nominalMm);
  if (!includeSpec || !size.spec) return label;
  const spec = row?.designation ?? product?.specLabel ?? size.spec.replace(/_/g, " ");
  return spec ? `${label} ${spec}` : label;
}

function metricDesignation(size: PipeSize, product: PipeProduct | null, row: PipeProductSize | undefined): string | undefined {
  if (row && product?.metricNominal === "dn") return nominalDnText(row.nominalIn * IN);
  if (product?.metricNominal === "label" && row?.label) return row.label;
  const inches = size.nominalMm / IN;
  if (!product && size.materialId !== undefined && size.spec === undefined) {
    const material = pipeMaterialRow(size.materialId);
    if (material?.fallback === size.material) {
      const listed = material.dnSizesIn?.find((n) => Math.abs(n - inches) < NOMINAL_TOLERANCE_IN);
      if (listed !== undefined) return nominalDnText(listed * IN);
    }
  }
  // The inch formatter rounds to eighths. Keep raw metric inputs such as
  // 110 mm exact instead of rounding to 4⅜" or asserting a catalogue DN.
  if (Math.abs(inches - Math.round(inches * 8) / 8) >= NOMINAL_TOLERANCE_IN) return metricStockSizeText(size.nominalMm);
  return undefined;
}
