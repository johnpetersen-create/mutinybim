// SPDX-License-Identifier: Apache-2.0
/**
 * Whole boards, boxes or rolls for the material layers `layerTakeoff` measures. What one covers and the waste are the
 * caller's: nothing here knows a product, and nothing is assumed or priced.
 */
import type { BimElement } from "../types";
import { layerTakeoff, type LayerNotMeasuredReason, type LayerTakeoffLine } from "./layer-takeoff";
import { wholePackages } from "./whole-packages";

export interface LayerProduct {
  readonly materialId: string;
  /** Only layers this thick, mm. Needed when one material comes in two thicknesses. */
  readonly thicknessMm?: number;
  /** What one board, box or roll covers, m². */
  readonly coversM2: number;
  /** Added to the measured area: 0.1 is 10%. */
  readonly wasteRatio: number;
}

export interface LayerPackages {
  readonly materialId: string;
  readonly material: string | null;
  readonly thicknessMm: number;
  readonly coversM2: number;
  /** Net of openings, every layer counted: board on both faces is two layers. */
  readonly areaM2: number;
  readonly wasteM2: number;
  readonly count: number;
  /** What the whole packages cover beyond the area and its waste. */
  readonly spareM2: number;
  readonly elementIds: readonly string[];
}

export interface LayerPackageTakeoff {
  readonly packages: readonly LayerPackages[];
  /** Products no measured element has a layer of. */
  readonly unused: readonly LayerProduct[];
  /** Layers measured that no product covers, framing and air gaps left out. */
  readonly unordered: readonly Pick<LayerTakeoffLine, "materialId" | "material" | "function" | "thicknessMm" | "kind" | "areaM2">[];
  readonly notMeasured: readonly { readonly elementId: string; readonly reason: LayerNotMeasuredReason }[];
}

export interface LayerPackageOptions {
  readonly products: readonly LayerProduct[];
  /** Only these elements. Absent: every wall, slab and roof. */
  readonly elementIds?: readonly string[];
}

/** Layers this close in thickness are one product, mm: 5/8 in is entered as 16 as often as 15.875. */
const SAME_THICKNESS_MM = 0.2;

const matches = (p: LayerProduct, l: { readonly materialId: string; readonly thicknessMm: number }): boolean =>
  p.materialId === l.materialId && (p.thicknessMm === undefined || Math.abs(p.thicknessMm - l.thicknessMm) <= SAME_THICKNESS_MM);

/** Whole packages for each product. Throws a `RangeError` saying which input is wrong. */
export function layerPackageTakeoff(elements: Readonly<Record<string, BimElement>>, options: LayerPackageOptions): LayerPackageTakeoff {
  const { products, elementIds } = options;
  if (products.length === 0) throw new RangeError("Name at least one product.");
  products.forEach((p, i) => {
    if (!(Number.isFinite(p.coversM2) && p.coversM2 > 0)) throw new RangeError(`${p.materialId}: what one covers must be an area above 0.`);
    if (!(Number.isFinite(p.wasteRatio) && p.wasteRatio >= 0 && p.wasteRatio <= 10)) throw new RangeError(`${p.materialId}: waste must be 0 to 1000 %.`);
    if (p.thicknessMm !== undefined && !(Number.isFinite(p.thicknessMm) && p.thicknessMm > 0)) throw new RangeError(`${p.materialId}: the thickness must be more than 0.`);
    const again = products.slice(0, i).some((q) => q.materialId === p.materialId && (q.thicknessMm === undefined || p.thicknessMm === undefined || q.thicknessMm === p.thicknessMm));
    if (again) throw new RangeError(`${p.materialId} is listed twice for the same thickness, so its area would be ordered twice.`);
  });
  const { lines, notMeasured } = layerTakeoff(elements, elementIds ? { elementIds } : {});

  // Two tolerance ranges may overlap without any measured layer falling in both.
  const claimed = new Set<LayerTakeoffLine>();
  const packages: LayerPackages[] = [];
  const unused: LayerProduct[] = [];
  for (const p of products) {
    const mine = lines.filter((l) => matches(p, l));
    const [first] = mine;
    if (!first) {
      unused.push(p);
      continue;
    }
    let thinnest = first.thicknessMm;
    let thickest = first.thicknessMm;
    for (const line of mine) {
      if (claimed.has(line)) throw new RangeError(`${p.materialId} has a layer that matches more than one product. Check the product thicknesses.`);
      claimed.add(line);
      thinnest = Math.min(thinnest, line.thicknessMm);
      thickest = Math.max(thickest, line.thicknessMm);
    }
    if (thickest - thinnest > SAME_THICKNESS_MM) {
      throw new RangeError(`${p.materialId} is used in more than one thickness here. List each as its own product, with its thickness. The layer takeoff shows them.`);
    }
    const areaM2 = mine.reduce((sum, l) => sum + l.areaM2, 0);
    const wasteM2 = areaM2 * p.wasteRatio;
    const count = wholePackages((areaM2 + wasteM2) / p.coversM2);
    packages.push({
      materialId: p.materialId, material: first.material, thicknessMm: p.thicknessMm ?? first.thicknessMm, coversM2: p.coversM2, areaM2, wasteM2, count,
      spareM2: Math.max(0, count * p.coversM2 - areaM2 - wasteM2),
      elementIds: [...new Set(mine.flatMap((l) => l.elementIds))].sort(),
    });
  }
  return {
    packages, unused, notMeasured,
    unordered: lines.filter((l) => l.space === "solid" && !claimed.has(l))
      .map(({ materialId, material, function: use, thicknessMm, kind, areaM2 }) => ({ materialId, material, function: use, thicknessMm, kind, areaM2 })),
  };
}
