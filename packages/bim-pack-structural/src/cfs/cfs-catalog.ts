// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { designationKey, parseCfsDesignation, type CfsParse } from "./cfs-section";

/**
 * What a project knows about who rolls a section. The generic designations need
 * no maker. A maker's own product or roll former is typed in with its document,
 * and stays unverified until someone says they checked it. An unknown answer is
 * "unknown", not "no" and not "yes".
 */

const words = z.string().trim().min(2).max(200);
const inches = z.number().finite().positive().max(24);

/** A maker's own geometry, where it differs from the generic designation. */
export const cfsDimensionsSchema = z.strictObject({ webIn: inches.optional(), flangeIn: inches.optional(), lipIn: inches.optional(), radiusIn: inches.optional(), thicknessIn: inches.optional() });

/**
 * What stands behind a record marked verified: someone read its maker's current document, or put a gauge on the steel or
 * the machine itself. `record` says where that is kept. Without this, "verified" is only a word, and is shown as one.
 */
const checked = z.strictObject({ how: z.enum(["document", "measured"]), record: words, on: z.iso.date() });

/** Gross properties, and one effective one, as a maker's own table prints them. Whatever it gives: one is enough. */
const printed = z.number().finite().positive().max(10_000).optional();
export const cfsPublishedSchema = z.strictObject({
  areaIn2: printed, weightLbPerFt: printed, ixIn4: printed, sxIn3: printed, rxIn: printed, iyIn4: printed, ryIn: printed, jIn4: printed, cwIn6: printed,
  /** Centroid to shear center, as a length. */
  xoIn: printed,
  /** Effective section modulus at the product's yield strength, solid web. */
  sxeIn3: printed,
  /** The edition of S100 the table says it was worked to. Gross properties don't depend on it; an effective one does. */
  edition: z.enum(["S100-07", "S100-12", "S100-16", "S100-24", "not_stated"]),
  source: words,
}).refine((p) => Object.values(p).some((v) => typeof v === "number"), "gives no property");

export const cfsProductSchema = z.strictObject({
  designation: z.string().trim().toUpperCase().min(6).max(20),
  maker: words,
  productId: words.optional(),
  fyKsi: z.number().finite().min(25).max(80),
  coating: words.optional(),
  /** The document, and which issue of it. */
  source: words,
  revision: words.optional(),
  status: z.enum(["verified", "unverified"]),
  dimensions: cfsDimensionsSchema.optional(),
  fuKsi: z.number().finite().min(30).max(100).optional(),
  checked: checked.optional(),
  /** What its maker prints for it. Compared with what its sizes give; never used in a check. */
  published: cfsPublishedSchema.optional(),
  /** This is the product to be bought: its geometry and strength are what is drawn, checked and weighed. */
  selected: z.boolean().default(false),
}).refine((p) => !p.checked || p.status === "verified", "says it was checked, and is unverified");
export type CfsProduct = z.output<typeof cfsProductSchema>;

const range = z.tuple([z.number().finite().nonnegative().max(24), inches]);
/** What a machine makes. A field its document doesn't give is left out, and then nothing is known about it. */
export const cfsRollFormerSchema = z.strictObject({
  machine: words,
  kinds: z.array(z.enum(["stud", "track", "channel"])).min(1),
  /** Webs as a range, or as the list of webs it is tooled for. */
  depthsIn: range.optional(),
  websIn: z.array(inches).min(1).max(24).optional(),
  flangesIn: z.array(inches).min(1).max(12).optional(),
  flangeRangeIn: range.optional(),
  lipIn: inches.optional(),
  mils: z.array(z.number().int().positive()).min(1).max(12).optional(),
  /** Steel thickness, inches, and what the document measures. Base steel unless it says otherwise. */
  thicknessIn: range.optional(),
  thicknessBasis: z.enum(["base", "coated", "not_stated"]).optional(),
  maxFyKsi: z.number().finite().positive().optional(),
  source: words,
  revision: words.optional(),
  status: z.enum(["verified", "unverified"]),
  checked: checked.optional(),
}).refine((m) => !m.checked || m.status === "verified", "says it was checked, and is unverified");
export type CfsRollFormer = z.infer<typeof cfsRollFormerSchema>;

/** The product that stands for a designation in this wall, if one was selected. */
export const selectedProduct = (products: readonly CfsProduct[], designation: string): CfsProduct | undefined =>
  products.find((p) => p.selected && designationKey(p.designation) === designationKey(designation));

/** Designations with two selected products. Which one is drawn and checked would be chance, so neither is. */
export function twiceSelected(products: readonly CfsProduct[]): string[] {
  const seen = products.filter((p) => p.selected).map((p) => designationKey(p.designation));
  return [...new Set(seen.filter((d, i) => seen.indexOf(d) !== i))];
}

/** A designation read with the selected product's own dimensions, or the generic ones. */
export const sectionFor = (products: readonly CfsProduct[], designation: string): CfsParse => parseCfsDesignation(designation, selectedProduct(products, designation)?.dimensions ?? {});

/** How far a product's or machine's record can be relied on, in words for a drawing. */
export const evidenceOf = (r: Pick<CfsProduct, "status" | "checked">): string =>
  r.status === "unverified" ? "unverified" : !r.checked ? "marked verified, no record of how" : `${r.checked.how === "measured" ? "measured" : "checked against its document"} ${r.checked.on}, ${r.checked.record}`;

export type CfsRolling = { answer: "can" | "cannot" | "unverified" | "unknown"; reasons: string[] };

/** Zinc on both faces, inches: 0.90 oz per square foot (G90) is 0.0015. */
const COATING = 0.002;

/** Makers print rounded webs and flanges (89 mm for 3-1/2 in), so a match is within half a millimetre. */
const ROUND = 0.5 / 25.4 + 1e-6;

/**
 * Whether a stated machine makes a section. One fact that rules it out is a
 * no. Otherwise a fact nobody gave, the steel's yield strength included, makes
 * the answer unknown. An unverified record never gives more than "unverified".
 */
export function canRoll(designation: string, fyKsi: number | undefined, machine: CfsRollFormer | undefined, products: readonly CfsProduct[] = []): CfsRolling {
  const p = sectionFor(products, designation);
  if (!p.ok) return { answer: "unknown", reasons: [p.reason] };
  if (!machine) return { answer: "unknown", reasons: ["No roll former is recorded."] };
  const s = p.shape;
  // The product's own web, not the one its name suggests: a machine tooled for 3-1/2 in and one for 90 mm are not the same.
  const depth = s.webIn;
  const no: string[] = [];
  const open: string[] = [];
  const within = (v: number, [lo, hi]: readonly [number, number]) => v >= lo - ROUND && v <= hi + ROUND;
  if (!(machine.kinds as readonly string[]).includes(s.kind)) no.push(`it rolls no ${s.kind}`);
  if (machine.websIn) { if (!machine.websIn.some((w) => Math.abs(w - depth) <= ROUND)) no.push(`no ${depth.toFixed(2)} in web`); }
  else if (machine.depthsIn) { if (!within(depth, machine.depthsIn)) no.push(`depth is outside ${machine.depthsIn.map((v) => +v.toFixed(2)).join(" to ")} in`); }
  else open.push("its webs are not stated");
  if (machine.flangesIn) { if (!machine.flangesIn.some((f) => Math.abs(f - s.flangeIn) <= ROUND)) no.push(`no ${+s.flangeIn.toFixed(3)} in flange`); }
  else if (machine.flangeRangeIn) { if (!within(s.flangeIn, machine.flangeRangeIn)) no.push(`flange is outside ${machine.flangeRangeIn.map((v) => +v.toFixed(2)).join(" to ")} in`); }
  else open.push("its flanges are not stated");
  if (s.kind === "stud") {
    if (machine.lipIn === undefined) open.push("its lip is not stated");
    else if (Math.abs(machine.lipIn - s.lipIn) > ROUND) no.push(`its lip is ${machine.lipIn.toFixed(2)} in, not ${s.lipIn.toFixed(2)} in`);
  }
  // The least base steel: what a designation's mils name, or 0.95 of a product's own design thickness (S100 B7.1).
  const least = s.basis.thickness === "entered" ? 0.95 * s.thicknessIn : s.mils / 1000;
  const steel = `${+(least * 1000).toFixed(1)} mil`;
  if (machine.mils) { if (!machine.mils.some((x) => Math.abs(x / 1000 - least) <= 0.0006)) no.push(`no ${steel} steel`); }
  else if (machine.thicknessIn) {
    const [lo, hi] = machine.thicknessIn;
    // A range that may count the zinc says nothing certain within a coating's thickness of its ends.
    const zinc = (machine.thicknessBasis ?? "base") === "base" ? 0 : COATING;
    if (least < lo - zinc - 1e-4 || least > hi + 1e-4) no.push(`${steel} is outside its steel thickness`);
    else if (zinc && (least < lo - 1e-4 || least > hi - zinc + 1e-4)) open.push(`${steel} is at the end of a thickness range that ${machine.thicknessBasis === "coated" ? "includes the coating" : "may include the coating"}`);
  }
  else open.push("its steel thickness is not stated");
  const fy = selectedProduct(products, designation)?.fyKsi ?? fyKsi;
  if (fy === undefined) open.push("the steel's yield strength is not stated");
  else if (machine.maxFyKsi === undefined) open.push("its yield strength limit is not stated");
  else if (fy > machine.maxFyKsi) no.push(`${fy} ksi is over its ${machine.maxFyKsi} ksi`);
  if (machine.status === "unverified") return { answer: "unverified", reasons: [`${machine.source} has not been verified`, ...no, ...open] };
  return no.length ? { answer: "cannot", reasons: no } : open.length ? { answer: "unknown", reasons: open } : { answer: "can", reasons: [] };
}
