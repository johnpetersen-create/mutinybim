// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { codeOfRecordOf, isDeterminationRecord, type BimElement } from "@permitzip/bim-kernel";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";

/**
 * Which editions a steel design was worked out under, and what stops one from
 * standing in for another. AISI S240 and S400 come out together, and each
 * edition of one is written against the same edition of the other, so a year
 * names both. Only 2015 is worked out. 2020 is read, named and refused.
 *
 * A design under 2015 adds nothing to a fingerprint, so what was accepted
 * before editions were tracked is still accepted. Any other edition is added.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const CFS_S100_RULE = "struct.cfs_member";
export const CFS_IMPLEMENTED = [
  { family: "aisi_s100", edition: "2016", rule: CFS_S100_RULE },
  { family: "aisi_s240", edition: "2015", rule: CFS_S100_RULE },
  { family: "aisi_s400", edition: "2015", rule: CFS_S100_RULE },
] as const;

export const CFS_FRAMING_EDITIONS = ["2015", "2020"] as const;
export type CfsFramingEdition = (typeof CFS_FRAMING_EDITIONS)[number];
export const cfsFramingEditionSchema = z.enum(CFS_FRAMING_EDITIONS);
const BUILT: CfsFramingEdition = "2015";
/** Every edition that can be read off a record, built or not: to name the two of a pair that don't match. */
const READABLE = CFS_FRAMING_EDITIONS.flatMap((edition) => (["aisi_s240", "aisi_s400"] as const).map((family) => ({ family, edition, rule: CFS_S100_RULE })));

/** "AISI S400-15" of S400 and 2015. */
export const cfsStandard = (standard: "S240" | "S400", edition: string): string => `AISI ${standard}-${edition.slice(2)}`;

/** The recorded editions a design used. Null: none it could use, or for S400, none it needs. */
export interface CfsEditions { readonly s100: string | null; readonly s240: string | null; readonly s400: string | null }

export interface CfsCodes {
  /** S100's record with S240 beside it. The first that is missing or not implemented is the answer. */
  readonly code: CodeRecordRead;
  /** Why seismic panels can't be checked. Null where there is nothing in the way, or there are none. */
  readonly seismicReason: string | null;
  readonly editions: CfsEditions;
  /** Includes drafts whose confirmation can change this result, only for the standards it uses. */
  readonly records: readonly string[];
  /** An acceptance can explicitly leave checks open. Its digest must distinguish why. */
  readonly unavailable: readonly (readonly string[])[];
}

/** The records a steel wall, floor or roof is designed under. S400's is read only for one with seismic panels. */
export function cfsCodes(elements: Elements, seismic: boolean): CfsCodes {
  const s100 = codeRecordFor(elements, "aisi_s100", CFS_S100_RULE, CFS_IMPLEMENTED);
  const s240 = codeRecordFor(elements, "aisi_s240", CFS_S100_RULE, CFS_IMPLEMENTED);
  const s400 = seismic ? codeRecordFor(elements, "aisi_s400", CFS_S100_RULE, CFS_IMPLEMENTED) : null;
  const edition = (r: CodeRecordRead | null) => (r?.ok ? r.record.edition : null);
  const readable = (family: "aisi_s240" | "aisi_s400", read: CodeRecordRead) =>
    edition(!read.ok && read.state === "unsupported" ? codeRecordFor(elements, family, CFS_S100_RULE, READABLE) : read);
  const a = s400 && readable("aisi_s240", s240);
  const b = s400 && readable("aisi_s400", s400);
  const mixed = a && b && a !== b ? `The project records ${cfsStandard("S240", a)} with ${cfsStandard("S400", b)}. Each is written against the other's same edition, so they can't be used together.` : null;
  const first = s100.ok && !s240.ok ? s240 : s100;
  const records: string[] = [];
  const unavailable: string[][] = [];
  for (const [family, read] of [["aisi_s100", s100], ["aisi_s240", s240], ["aisi_s400", s400]] as const) {
    if (!read) continue;
    const ids = codeRecordIds(elements, family);
    for (const id of ids) records.push(id);
    if (read.ok) continue;
    const status = read.state === "unconfirmed" ? "draft" : "recorded";
    const editions = ids.flatMap((id) => {
      const el = elements[id];
      if (!el || !isDeterminationRecord(el) || el.determination.status !== status) return [];
      const record = codeOfRecordOf(el);
      return record ? [record.edition] : [];
    }).sort();
    unavailable.push([family, read.state, ...editions]);
  }
  return {
    records, unavailable,
    code: mixed && !first.ok && first === s240 ? { ...first, reason: `${first.reason} ${mixed}` } : first,
    seismicReason: mixed && s400 ? [...(s400.ok ? [] : [s400.reason]), mixed].join(" ") : s400 && !s400.ok ? s400.reason : null,
    editions: { s100: edition(s100), s240: edition(s240), s400: edition(s400) },
  };
}

/** What S240 and S400 add to a fingerprint: nothing under 2015, or where the record is tracked separately as unavailable. */
export const editionMarks = (e: CfsEditions): readonly string[] =>
  ([["S240", e.s240], ["S400", e.s400]] as const).flatMap(([standard, edition]) => (edition === null || edition === BUILT ? [] : [cfsStandard(standard, edition)]));

/** The clauses a sheet names. A clause number is listed only for an edition that is worked out. */
const SHEET_CLAUSES: Readonly<Record<CfsFramingEdition, { readonly wall: string; readonly deck: string; readonly seismic: string }>> = {
  "2015": { wall: "S240-15 B1.2.3, B3.2.5, B3.3, B3.4, C3.4.3, B5", deck: "S240-15 B1.3.2", seismic: "S400-15 E1 to E3, E6" },
  "2020": { wall: "S240-20", deck: "S240-20", seismic: "S400-20" },
};
export function sheetClauses(e: CfsEditions, of: "wall" | "deck"): string {
  const edition = cfsFramingEditionSchema.safeParse(e.s240);
  if (e.s100 !== "2016" || !edition.success) return "Steel strength checks unavailable";
  const clauses = SHEET_CLAUSES[edition.data];
  const seismic = of === "wall" && e.s400 === edition.data ? `; ${clauses.seismic}` : "";
  return `AISI S100-16 (2020) with S2-20; ${clauses[of]}${seismic}`;
}

const words = z.string().trim().min(3).max(300);
/** Mean shear strength of all the finish on a wall, both faces, as S400-20 asks for it. "none" is an answer too: silence is not. */
export const cfsFinishSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("stated"), meanPlf: z.number().finite().positive().max(5000), source: words }),
  z.strictObject({ kind: z.literal("none"), source: words }),
]);

interface WallUnderEdition {
  readonly edition?: CfsFramingEdition | undefined;
  readonly basis: "seismic" | "other";
  readonly finish?: z.output<typeof cfsFinishSchema> | undefined;
  readonly above?: { readonly edition?: CfsFramingEdition | undefined } | undefined;
}

/** Left out, a wall is worked out under 2015, as it was before an edition could be stated. */
export const cfsEditionOf = (i: { readonly edition?: CfsFramingEdition | undefined }): CfsFramingEdition => i.edition ?? BUILT;

/**
 * What S400-20 would divide by for this sheathed wall, and why it can't be used
 * yet. Its factor adds the finish to the table's strength per foot, which is
 * the wall's own strength only for a blocked Type I wall no more than twice as
 * tall as long, sheathed on one face. Elsewhere the text and the wall part.
 */
export function sheathedNotSettled(i: { readonly type: "I" | "II"; readonly blocked: boolean; readonly faces: 1 | 2; readonly aspect: number; readonly material: "wood" | "steel" | "gypsum" | "fiberboard" }): string | null {
  // Gypsum and fiberboard keep one flat factor, 1.5, with no finish in it.
  if (i.material === "gypsum" || i.material === "fiberboard") return null;
  const at = i.material === "wood" ? "E1.3.3" : "E2.3.3";
  if (i.type === "II") return `S400-20 ${at} divides by the table's strength, and a Type II wall has less than that after its openings`;
  if (i.aspect > 2 + 1e-9) return `S400-20 ${at} divides by the table's strength, and a wall over twice as tall as it is long has less`;
  if (!i.blocked) return `S400-20 ${at} divides by the table's strength, and an unblocked wall has less`;
  if (i.faces === 2) return `S400-20 ${at} doesn't say whether its strength per foot is one face's or both`;
  if (i.material === "steel") return "S400-20 E2.3.3 names the wood panels' table for a steel sheet wall, and its commentary names the steel sheet table";
  return null;
}

/** Why a stand-alone wall can't be worked out under the edition stated, or null. */
export function editionRefusal(i: WallUnderEdition, wall: { readonly clause: string; /** Its expected strength counts the finish. */ readonly finish: boolean; readonly notSettled?: string | null }): string | null {
  const edition = cfsEditionOf(i);
  const over = i.above ? cfsEditionOf(i.above) : edition;
  if (i.above && !i.above.edition && edition !== BUILT) return `State the edition the story above was worked out under (above.edition). Left out it means ${BUILT}, and this wall is ${edition}.`;
  if (over !== edition) return `The story above was worked out under the ${over} edition and this one under ${edition}. Work both out under one.`;
  if (i.finish && edition === "2015") return "S240-15 and S400-15 don't count the wall's finish. Leave finish out, or state the edition that does.";
  if (edition === "2015") return null;
  const standard = cfsStandard(i.basis === "seismic" ? "S400" : "S240", edition);
  if (i.basis === "seismic" && wall.finish && !i.finish) return `State the finish's mean shear strength and its source, or that there is none (finish). ${standard} ${wall.clause} counts it in what the rest of the wall has to hold, and it isn't guessed here.`;
  if (i.basis === "other" && i.finish) return `${standard} doesn't count the finish in a wall that isn't seismic. Leave finish out.`;
  if (i.basis === "seismic" && wall.notSettled) return `Not covered: ${wall.notSettled}.`;
  return `${standard} ${wall.clause} is not worked out here yet, and the ${BUILT} edition's result doesn't stand in for it.`;
}
