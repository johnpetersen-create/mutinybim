// SPDX-License-Identifier: Apache-2.0
/**
 * How much of a paint or other coating covers a set of measured areas: area × coats ÷ coverage, plus waste, and the
 * whole containers that takes. Plain arithmetic on what the caller states. Coverage, waste and container size have no
 * defaults, because they belong to a product and a surface nobody here has seen.
 */
import { measure, type Kind, type Measure } from "@permitzip/bim-units";
import { completeSum } from "../math/complete-sum";
import { wholePackages } from "./whole-packages";

export interface CoatingArea {
  /** Where it is, such as a room number. */
  readonly label: string;
  /** The measured surface, before any waste. 0 is valid. */
  readonly area: Measure;
}

export interface CoatingProduct {
  /** Its name. Each product is listed once, with every area it covers. */
  readonly product: string;
  readonly areas: readonly CoatingArea[];
  /** A whole number, 1 or more. */
  readonly coats: number;
  /** What one coat covers, from the product's data sheet: this volume covers this area. */
  readonly coverage: { readonly area: Measure; readonly volume: Measure };
  /** Allowance on top of the volume applied, as a ratio: 10 % or 0.1. State 0 for none. */
  readonly waste: Measure;
  /** What one container holds. Absent: no containers are counted. */
  readonly containerVolume?: Measure;
}

export interface CoatingVolumes {
  readonly area: Measure;
  /** `area` × coats ÷ coverage. */
  readonly appliedVolume: Measure;
  readonly wasteVolume: Measure;
  /** `appliedVolume` + `wasteVolume`, not rounded. */
  readonly requiredVolume: Measure;
}

export interface CoatingQuantity extends CoatingVolumes {
  /** The product as given. */
  readonly input: CoatingProduct;
  /** Each area's own share, in the order given. Not rounded: containers are counted once, for the product. */
  readonly areas: readonly (CoatingVolumes & { readonly label: string })[];
  readonly containers?: {
    readonly count: number;
    readonly purchaseVolume: Measure;
    /** `purchaseVolume` less `requiredVolume`. */
    readonly leftoverVolume: Measure;
  };
}

/** Array.isArray without its narrowing to any[]. */
const isList = (value: unknown): boolean => Array.isArray(value);

function valueOf(m: Measure | undefined, kind: Kind, what: string, example: string, min: "positive" | "zero"): number {
  if (!m || typeof m !== "object" || m.kind !== kind) throw new RangeError(`${what} must be ${example}.`);
  if (!Number.isFinite(m.value) || m.value < 0 || (min === "positive" && m.value === 0)) throw new RangeError(`${what} must be ${min === "positive" ? "more than 0" : "0 or more"}.`);
  return m.value;
}

function quantityOf(input: CoatingProduct): CoatingQuantity {
  const name = `"${input.product}"`;
  if (!isList(input.areas) || input.areas.length === 0) throw new RangeError(`${name} needs at least one area.`);
  if (!Number.isSafeInteger(input.coats) || input.coats < 1) throw new RangeError(`${name}: coats must be a whole number, 1 or more.`);
  const covers = valueOf(input.coverage?.area, "area", `${name}: coverage.area`, 'an area, like units.of("area", 10, "m2")', "positive");
  const per = valueOf(input.coverage?.volume, "volume", `${name}: coverage.volume`, 'a volume, like units.of("volume", 1, "L")', "positive");
  const waste = valueOf(input.waste, "ratio", `${name}: waste`, 'a ratio, like units.of("ratio", 10, "%"), and 0 for none', "zero");
  const volumes = (m2: number): CoatingVolumes => {
    const applied = (m2 * input.coats * per) / covers;
    const volume = (m3: number): Measure => measure("volume", m3, "m3");
    return { area: measure("area", m2, "m2"), appliedVolume: volume(applied), wasteVolume: volume(applied * waste), requiredVolume: volume(applied * (1 + waste)) };
  };
  const areas = input.areas.map((a, i) => {
    if (typeof a?.label !== "string" || a.label.trim() === "") throw new RangeError(`${name}: area ${i + 1} needs a label.`);
    return { label: a.label, ...volumes(valueOf(a.area, "area", `${name}: the area of ${a.label}`, 'an area, like units.of("area", 100, "m2")', "zero")) };
  });
  // Repeated decimal areas can otherwise push an exact order into another container.
  const area = completeSum(areas.map((a) => a.area.value));
  if (area === null) throw new RangeError(`${name}: the total coating area is too large.`);
  const total = volumes(area);
  if (input.containerVolume === undefined) return { input, ...total, areas };

  const size = valueOf(input.containerVolume, "volume", `${name}: containerVolume`, 'a volume, like units.of("volume", 5, "L")', "positive");
  const required = total.requiredVolume.value;
  const count = wholePackages(required / size);
  if (!Number.isSafeInteger(count)) throw new RangeError(`${name}: that is too many containers to count.`);
  return {
    input, ...total, areas,
    containers: { count, purchaseVolume: measure("volume", count * size, "m3"), leftoverVolume: measure("volume", Math.max(0, count * size - required), "m3") },
  };
}

/** The volume each product needs. Throws a `RangeError` saying which input is wrong. */
export function coatingQuantities(products: readonly CoatingProduct[]): readonly CoatingQuantity[] {
  if (!isList(products)) throw new RangeError("products must be a list.");
  const seen = new Set<string>();
  for (const [i, p] of products.entries()) {
    if (typeof p?.product !== "string" || p.product.trim() === "") throw new RangeError(`Product ${i + 1} needs a name.`);
    const key = p.product.trim().toLowerCase();
    if (seen.has(key)) {
      throw new RangeError(`"${p.product}" is listed twice. List a product once with all its areas, so its containers are rounded once. Where the coats, coverage or waste differ, give each use its own name.`);
    }
    seen.add(key);
  }
  return products.map(quantityOf);
}
