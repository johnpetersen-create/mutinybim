// SPDX-License-Identifier: Apache-2.0
import { fineLengthText } from "@permitzip/bim-kernel";
import { durationRatingHours } from "@permitzip/bim-kernel/rated-routes";
import { z } from "zod";
import { inputDigest } from "../json-parts";

/**
 * Tested and listed assemblies, as someone supplies them: a design number, the
 * document it is in, what it was tested to and the conditions it was tested
 * in. A rated shaft or a penetration of a rated wall or floor stands
 * unverified until one is stated for it, fits what the model shows, and is
 * said to have been compared with the listing (IRC 2021 R302.4). Nothing here
 * works out a rating: hours are only ever read back from what was stated.
 *
 * A listing is good only for what it was tested as: the wall or floor, what
 * runs through it and its size, the gap, the insulation and the sleeve. Each
 * is compared with what is built, and one nobody stated is a problem, never a
 * match. The comparison holds a digest of the listing it was made with, so a
 * listing edited afterwards, or past its date, is out of date and says so.
 */
const source = z.string().trim().min(3).max(160);
const word = z.string().trim().min(2).max(120);
const inches = z.number().min(0).max(120);
const range = z.strictObject({ min: inches, max: inches });
/** A day, as 2026-12-26. */
export const isoDay = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "is a day, as 2026-12-26");
export const ASSEMBLY_STANDARDS = ["ASTM E119", "UL 263", "ASTM E814", "UL 1479"] as const;
export const listedAssembly = z.strictObject({
  id: z.string().regex(/^[\w-]{1,40}$/, "is letters, digits, - and _, 40 at most"),
  /** shaft: the rated enclosure itself. penetration: a firestop system round something passing through a rated wall or floor. */
  kind: z.enum(["shaft", "penetration"]),
  /** What it is for: a rated chase's place key, or the ids of the pipes, ducts or conduits, each alone or as `<id>@<wall or floor id>` where it meets more than one. */
  covers: z.array(z.string().trim().min(1).max(300)).min(1).max(40),
  /** The listing's own identifier, and the document it was read in. */
  design: z.string().trim().min(2).max(80), document: z.string().trim().min(3).max(200),
  standard: z.enum(ASSEMBLY_STANDARDS),
  /** The rating the listing gives: a shaft's hours, or a penetration's F rating. */
  hours: z.number().positive().max(4),
  /** A penetration's T rating, quoted as listed. R302.4.1.2 asks for the F rating only. */
  tHours: z.number().min(0).max(4).optional(),
  /** What the listing allows. */
  permits: z.strictObject({
    host: z.enum(["wall", "floor", "wall_or_floor"]),
    /** The wall and floor constructions it was tested in, in the listing's words. */
    constructions: z.array(word).min(1).max(8).optional(),
    /** The thinnest wall or floor it takes. */
    hostThicknessMinIn: inches.optional(),
    /** The largest thing through it, inches across, and what that may be. */
    penetrant: z.strictObject({ what: z.string().trim().min(3).max(120), maxIn: z.number().positive().max(120), minIn: inches.optional(), /** What it may be made of. */ materials: z.array(word).min(1).max(12).optional() }).optional(),
    /** The gap round it, inches. */
    annularIn: z.strictObject({ min: z.number().min(0).max(24), max: z.number().min(0).max(24) }).optional(),
    /** Insulation on the penetrant. 0 to 0 when it was listed bare. */
    insulationIn: range.optional(),
    sleeve: z.enum(["required", "not_permitted", "either"]).optional(),
  }),
  limits: z.string().trim().min(3).max(240),
  /** The gap left in this building, inches, where the listing limits it. */
  builtAnnularIn: z.number().min(0).max(24).optional(),
  /** What stands in this building, where the listing limits it and the model doesn't say. */
  built: z.strictObject({
    construction: word.optional(), material: word.optional(), sizeIn: inches.optional(), insulationIn: inches.optional(), sleeve: z.boolean().optional(),
  }).optional(),
  /** The last day the listing is good for, where it gives one. */
  expires: isoDay.optional(),
  /** Who compared the listing with this building's condition, and where that is recorded. `on`: the day. `of`: the digest of the listing compared, written when it is stated. */
  matched: z.strictObject({ text: z.string().trim().min(3).max(200), source, on: isoDay.optional(), of: z.string().max(16).optional() }).optional(),
  source,
});
export type ListedAssembly = z.infer<typeof listedAssembly>;

/** What the listing itself says, without who compared it or what is built. */
export function listingDigest(a: ListedAssembly): string {
  const p = a.permits;
  const r = (x: { readonly min: number; readonly max: number } | undefined) => (x ? [x.min, x.max] : null);
  return inputDigest([a.kind, a.design, a.document, a.standard, a.hours, a.tHours ?? null, p.host, p.constructions ?? null, p.hostThicknessMinIn ?? null, p.penetrant ? [p.penetrant.what, p.penetrant.minIn ?? null, p.penetrant.maxIn, p.penetrant.materials ?? null] : null, r(p.annularIn), r(p.insulationIn), p.sleeve ?? null, a.limits, a.expires ?? null]);
}
/**
 * The listings as they are stored: a new comparison takes the digest of its
 * listing. One already stored keeps the digest it was made with, so changing
 * the listing without comparing it again leaves the comparison out of date.
 */
export function stampComparisons(next: readonly ListedAssembly[], had: readonly ListedAssembly[] = []): ListedAssembly[] {
  return next.map((a) => {
    if (!a.matched) return a;
    const { of: given, ...said } = a.matched;
    const was = had.find((x) => x.id === a.id)?.matched;
    const same = was !== undefined && was.text === said.text && was.source === said.source && was.on === said.on;
    return { ...a, matched: { ...said, of: given ?? (same ? was.of : undefined) ?? listingDigest(a) } };
  });
}

/** Accept one explicit time with a construction label. Keep ranges, negations
 * and competing durations open for review. A bare number only stands alone. */
export function ratingHours(text: string): number | null {
  const exact = durationRatingHours(text, 4);
  if (exact !== null) return exact > 0 ? exact : null;
  const labelled = text.trim()
    .replace(/^(?:shaft|wall|floor|ceiling|assembly|fire rating|rated)\s*:?\s+/i, "")
    .replace(/\s+(?:rated\s+)?(?:shaft|wall|floor|ceiling|assembly|barrier|partition|rated)$/i, "");
  const hours = durationRatingHours(labelled, null);
  return hours !== null && hours > 0 ? hours : null;
}
/** What a listing covers: a place or an element, or an element where it goes through one host, as `<element>@<host>`. */
export const coveredId = (cover: string): string => cover.split("@")[0] ?? cover;
/** The listing for this element through this host: one stated for that host first, then one stated for the element anywhere. */
export const assemblyFor = (assemblies: readonly ListedAssembly[], id: string, hostId: string): ListedAssembly | undefined =>
  assemblies.find((a) => a.covers.includes(`${id}@${hostId}`)) ?? assemblies.find((a) => a.covers.includes(id));

export interface AssemblyNeed {
  readonly kind: ListedAssembly["kind"]; readonly host: "wall" | "floor"; readonly rating: string;
  /** What the model draws through it, inches across; null when its body doesn't say. */
  readonly sizeIn: number | null;
  /** From the model, where it says: what the penetrant is made of, its insulation, and the host's thickness. */
  readonly material?: string; readonly insulationIn?: number; readonly hostThicknessIn?: number;
  /** The day the set is issued for. The comparison's own day is used when none is stated. */
  readonly asOf?: string;
}
const same = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/[\s_-]+/g, " ") === b.trim().toLowerCase().replace(/[\s_-]+/g, " ");
const EPS = 1e-6;
/** Whether a listing, or the comparison made with it, is out of date. */
export function assemblyStale(a: ListedAssembly, asOf?: string): string[] {
  const out: string[] = [];
  if (a.matched && a.matched.of !== listingDigest(a)) out.push(a.matched.of === undefined ? "its comparison doesn't record which listing was compared: state it again" : "the listing was changed after it was compared: compare it again");
  if (a.expires !== undefined) {
    const day = asOf ?? a.matched?.on;
    if (day === undefined) out.push(`it is listed until ${a.expires}, and no day is stated to check that against`);
    else if (day > a.expires) out.push(`its listing ran out on ${a.expires}, before ${day}`);
  }
  return out;
}
/** What still stands between a stated assembly and the place it is for. Empty: it is documented for it, fits what the model shows and was compared. */
export function assemblyProblems(a: ListedAssembly, need: AssemblyNeed): string[] {
  const across = (v: number): string => `${fineLengthText(v * 25.4)} (${fineLengthText(v * 25.4, "metric")})`;
  const out: string[] = [...assemblyStale(a, need.asOf)];
  const { permits: p, built } = a;
  if (a.kind !== need.kind) out.push(`it is a ${a.kind}, not a ${need.kind}`);
  const firestop = a.standard === "ASTM E814" || a.standard === "UL 1479";
  if (need.kind === "shaft" && firestop) out.push(`${a.standard} tests firestops, not a shaft's enclosure`);
  const hours = ratingHours(need.rating);
  if (hours === null) out.push(`the rating asked for, "${need.rating}", gives no hours to compare`);
  else if (a.hours < hours - EPS) out.push(`it is listed for ${a.hours} h and ${hours} h is asked for`);
  if (p.host !== "wall_or_floor" && p.host !== need.host) out.push(`it is listed for a ${p.host}, not a ${need.host}`);
  if (!p.constructions) out.push("the wall or floor construction it is listed in is not stated");
  else if (built?.construction === undefined) out.push("the construction built is not stated");
  else if (!p.constructions.some((c) => same(c, built.construction ?? ""))) out.push(`it is listed in ${p.constructions.join(" or ")}, not ${built.construction}`);
  if (p.hostThicknessMinIn !== undefined) {
    if (need.hostThicknessIn === undefined) out.push(`it takes a ${need.host} of ${across(p.hostThicknessMinIn)} or more, and this one's thickness isn't read`);
    else if (need.hostThicknessIn < p.hostThicknessMinIn - 0.02) out.push(`it takes a ${need.host} of ${across(p.hostThicknessMinIn)} or more, and this one is ${across(need.hostThicknessIn)}`);
  }
  if (need.kind === "penetration") {
    // What the model draws, then what is stated where it can't say. Both, and they disagree: neither is a match.
    const size = need.sizeIn ?? built?.sizeIn ?? null;
    if (need.sizeIn !== null && built?.sizeIn !== undefined && Math.abs(need.sizeIn - built.sizeIn) > 0.02) out.push(`${across(built.sizeIn)} across is stated and ${across(need.sizeIn)} is drawn`);
    if (!p.penetrant) out.push("the listing's largest penetrant is not stated");
    else {
      if (size === null) out.push("how big the penetrant is can't be read from the model and is not stated");
      else if (size > p.penetrant.maxIn + 0.02) out.push(`it allows ${across(p.penetrant.maxIn)} across and ${across(size)} is ${need.sizeIn === null ? "stated" : "drawn"}`);
      else if (p.penetrant.minIn !== undefined && size < p.penetrant.minIn - 0.02) out.push(`it takes nothing under ${across(p.penetrant.minIn)} across and ${across(size)} is ${need.sizeIn === null ? "stated" : "drawn"}`);
      const material = need.material ?? built?.material;
      if (need.material !== undefined && built?.material !== undefined && !same(need.material, built.material)) out.push(`${built.material} is stated and the model has ${need.material}`);
      if (!p.penetrant.materials) out.push("the penetrant materials it is listed for are not stated");
      else if (material === undefined) out.push("what the penetrant is made of is not stated");
      else if (!p.penetrant.materials.some((m) => same(m, material))) out.push(`it is listed for ${p.penetrant.materials.join(" or ")}, not ${material}`);
    }
    if (!p.annularIn) out.push("the listing's gap round the penetrant is not stated");
    else if (a.builtAnnularIn === undefined) out.push("the gap built round it is not stated");
    else if (a.builtAnnularIn < p.annularIn.min - EPS || a.builtAnnularIn > p.annularIn.max + EPS) out.push(`it allows a gap of ${across(p.annularIn.min)} to ${across(p.annularIn.max)} and ${across(a.builtAnnularIn)} is built`);
    const wrap = need.insulationIn ?? built?.insulationIn;
    if (!p.insulationIn) out.push("the insulation it is listed with is not stated");
    else if (wrap === undefined) out.push("the insulation on the penetrant is not stated");
    else if (wrap < p.insulationIn.min - EPS || wrap > p.insulationIn.max + EPS) out.push(`it is listed with insulation of ${across(p.insulationIn.min)} to ${across(p.insulationIn.max)} and ${across(wrap)} is on it`);
    if (p.sleeve === undefined) out.push("whether it is listed with a sleeve is not stated");
    else if (p.sleeve !== "either" && built?.sleeve === undefined) out.push("whether a sleeve is built is not stated");
    else if (p.sleeve === "required" && built?.sleeve === false) out.push("it is listed with a sleeve and none is built");
    else if (p.sleeve === "not_permitted" && built?.sleeve === true) out.push("it is listed without a sleeve and one is built");
  }
  if (!a.matched) out.push("nobody is stated to have compared the listing with this condition");
  return out;
}
export const assemblyName = (a: ListedAssembly): string => `${a.design}, ${a.standard}, listed ${a.kind === "penetration" ? `F ${a.hours} h, T ${a.tHours === undefined ? "not stated" : `${a.tHours} h`}` : `${a.hours} h`} (${a.document})`;
