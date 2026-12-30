// SPDX-License-Identifier: Apache-2.0
import { evidenceOf, sectionFor, selectedProduct, type CfsProduct } from "./cfs-catalog";
import { cfsGross, designationKey } from "./cfs-section";
import { effectiveBending } from "./cfs-strength";
import { cfsSectionProperties } from "./cfs-thin-wall";

/**
 * A maker's printed properties beside what its stated sizes give. A thickness
 * read from the wrong row, or a flange typed as the wrong size, shows here.
 * The strength checks use the sizes either way. No printed value enters one.
 */

export interface CfsPublishedRow {
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  readonly published: number;
  readonly calculated: number | null;
  /** Published over calculated, less one. */
  readonly difference: number | null;
  readonly tolerance: number;
  readonly status: "agrees" | "differs" | "not_compared";
  readonly why?: string;
}

/** The edition the program works out an effective section to. */
const EDITION = "S100-16";

/**
 * How far apart two honest answers can be. Tables print two or three figures and
 * bends differ, so 3%. J follows the cube of the thickness. A weight may count
 * the zinc. Warping and the shear center are held to the nearer of true bends and
 * square corners, since makers print either. These are this program's own judgment.
 */
const TOLERANCE = { areaIn2: 0.03, weightLbPerFt: 0.07, ixIn4: 0.03, sxIn3: 0.03, rxIn: 0.03, iyIn4: 0.05, ryIn: 0.03, jIn4: 0.09, cwIn6: 0.05, xoIn: 0.03, sxeIn3: 0.05 } as const;
type Key = keyof typeof TOLERANCE;
const LABEL: Readonly<Record<Key, readonly [string, string]>> = {
  areaIn2: ["area", "in2"], weightLbPerFt: ["weight", "lb per ft"], ixIn4: ["Ix", "in4"], sxIn3: ["Sx", "in3"], rxIn: ["rx", "in"], iyIn4: ["Iy", "in4"], ryIn: ["ry", "in"],
  jIn4: ["J", "in4"], cwIn6: ["Cw", "in6"], xoIn: ["xo", "in"], sxeIn3: ["effective Sx", "in3"],
};
const KEYS = Object.keys(TOLERANCE) as Key[];

/** The rows for the last products compared. A model repeats a few on hundreds of walls, and the whole record is the key, so a changed one is worked out again. */
const compared = new Map<string, readonly CfsPublishedRow[]>();
const KEPT = 200;

/** Each printed property against the calculated one. Empty where the record prints none. */
export function comparePublished(p: CfsProduct): readonly CfsPublishedRow[] {
  if (!p.published) return [];
  const key = JSON.stringify(p);
  const before = compared.get(key);
  if (before) return before;
  const rows = compare(p, p.published);
  if (compared.size >= KEPT) compared.clear();
  compared.set(key, rows);
  return rows;
}

function compare(p: CfsProduct, printed: NonNullable<CfsProduct["published"]>): readonly CfsPublishedRow[] {
  const read = sectionFor([{ ...p, selected: true }], p.designation);
  const shape = read.ok ? read.shape : null;
  const worked = shape && (shape.kind === "stud" || shape.kind === "track" || shape.kind === "channel");
  const gross = worked ? cfsGross(shape) : null;
  const bends = worked ? cfsSectionProperties({ kind: "designation", designation: p.designation, ...(p.dimensions ? { dimensions: { ...p.dimensions, source: p.source } } : {}) }) : null;
  const round = bends && !("refused" in bends) ? bends.properties : null;
  return KEYS.flatMap((key): CfsPublishedRow[] => {
    const value = printed[key];
    if (value === undefined) return [];
    const [label, unit] = LABEL[key];
    const row = { key, label, unit, published: value, tolerance: TOLERANCE[key] };
    const left = (why: string): CfsPublishedRow[] => [{ ...row, calculated: null, difference: null, status: "not_compared", why }];
    if (!gross || !shape) return left(read.ok ? "its shape isn't a C-section or a track" : read.reason);
    let options: number[];
    if (key === "sxeIn3") {
      if (shape.kind !== "stud") return left("an effective modulus is worked out for lipped C-sections only");
      if (printed.edition !== EDITION) return left(`it was worked to ${printed.edition === "not_stated" ? "an edition its table doesn't state" : printed.edition}, and this program works to ${EDITION}`);
      const e = effectiveBending(shape, p.fyKsi);
      options = [Math.min(e.sCompressionIn3, e.sTensionIn3)];
    } else if (key === "cwIn6") options = [gross.cwIn6, round?.cwIn6 ?? gross.cwIn6];
    else if (key === "xoIn") options = [Math.abs(gross.xoIn), Math.abs(round?.shearCenterIn.x ?? gross.xoIn)];
    else options = [gross[key]];
    const calculated = options.reduce((a, b) => (Math.abs(value / b - 1) < Math.abs(value / a - 1) ? b : a));
    const difference = value / calculated - 1;
    return [{ ...row, calculated, difference, status: Math.abs(difference) <= TOLERANCE[key] + 1e-9 ? "agrees" : "differs" }];
  });
}

const figure = (v: number) => String(+v.toPrecision(3));

/** Why a product's printed figures and its sizes can't both be right, or null. */
export function publishedConflict(p: CfsProduct): string | null {
  const off = comparePublished(p).filter((r) => r.status === "differs");
  if (!off.length) return null;
  const say = off.slice(0, 3).map((r) => `${r.label} is printed as ${figure(r.published)} ${r.unit} and its sizes give ${figure(r.calculated ?? 0)}`).join("; ");
  return `The product entered for ${designationKey(p.designation)} doesn't match its own table: ${say}${off.length > 3 ? `; and ${off.length - 3} more` : ""}. Compare its sizes and thickness with the document.`;
}

/** Where a product's strength comes from, for a check's material source. */
export const productSource = (p: CfsProduct): string => `${p.maker}${p.productId ? ` ${p.productId}` : ""}, ${p.source}`.slice(0, 200);

/** The selected products a framing uses whose printed figures disagree with their sizes. Each has to be settled before the framing is accepted. */
export const productConflicts = (products: readonly CfsProduct[], used: readonly string[]): readonly { readonly designation: string; readonly message: string }[] =>
  [...new Set(used.map(designationKey))].flatMap((designation) => {
    const p = selectedProduct(products, designation);
    const message = p ? publishedConflict(p) : null;
    return message ? [{ designation, message }] : [];
  });

/** A product's record in words for a drawing: how it was checked, and how its printed figures compare. */
export function productEvidence(p: CfsProduct): string {
  const rows = comparePublished(p);
  const held = rows.filter((r) => r.status !== "not_compared");
  const off = held.filter((r) => r.status === "differs");
  const word = !held.length ? "" : off.length ? `, printed ${off.map((r) => r.label).join(", ")} doesn't match its sizes` : ", printed properties match its sizes";
  return `${evidenceOf(p)}${word}`;
}
