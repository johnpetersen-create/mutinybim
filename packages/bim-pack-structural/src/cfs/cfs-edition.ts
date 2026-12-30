// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { codeOfRecordOf, isDeterminationRecord, type BimElement } from "@permitzip/bim-kernel";
import type { CfsCheck } from "./cfs-check";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";

/**
 * Which editions a steel design was worked out under, and what stops one from
 * standing in for another. AISI S240 and S400 come out together, and each
 * edition of one is written against the same edition of the other, so a year
 * names both. Both years are worked out, alone and in a model, and the year
 * comes from the project's Code of Record there. A year alone never closes a
 * check: what 2020 asks for besides (the finish, the building's lean) is asked
 * for, and what isn't covered says so. docs/review/cfs-verification/EDITIONS.md
 * goes clause by clause.
 *
 * A design under 2015 adds nothing to a fingerprint, so what was accepted
 * before editions were tracked is still accepted. Any other edition is added.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const CFS_S100_RULE = "struct.cfs_member";
export const CFS_FRAMING_EDITIONS = ["2015", "2020"] as const;
export type CfsFramingEdition = (typeof CFS_FRAMING_EDITIONS)[number];
export const cfsFramingEditionSchema = z.enum(CFS_FRAMING_EDITIONS);
const BUILT: CfsFramingEdition = "2015";
export const CFS_IMPLEMENTED = [
  { family: "aisi_s100", edition: "2016", rule: CFS_S100_RULE },
  ...CFS_FRAMING_EDITIONS.flatMap((edition) =>
    (["aisi_s240", "aisi_s400"] as const).map((family) => ({ family, edition, rule: CFS_S100_RULE }))),
] as const;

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
  const framing = edition(s240);
  const seismicEdition = edition(s400);
  const mixed = framing && seismicEdition && framing !== seismicEdition ? `The project records ${cfsStandard("S240", framing)} with ${cfsStandard("S400", seismicEdition)}. Each is written against the other's same edition, so they can't be used together.` : null;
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
    code: first,
    seismicReason: s400 && !s400.ok ? s400.reason : mixed,
    editions: { s100: edition(s100), s240: framing, s400: seismicEdition },
  };
}

/** What S240 and S400 add to a fingerprint: nothing under 2015, or where the record is tracked separately as unavailable. */
export const editionMarks = (e: CfsEditions): readonly string[] =>
  ([["S240", e.s240], ["S400", e.s400]] as const).flatMap(([standard, edition]) => (edition === null || edition === BUILT ? [] : [cfsStandard(standard, edition)]));

/** The clauses a sheet names. A clause number is listed only for an edition that is worked out. */
const SHEET_CLAUSES: Readonly<Record<CfsFramingEdition, { readonly wall: string; readonly deck: string; readonly seismic: string }>> = {
  "2015": { wall: "S240-15 B1.2.3, B3.2.5, B3.3, B3.4, C3.4.3, B5", deck: "S240-15 B1.3.2", seismic: "S400-15 E1 to E3, E6" },
  "2020": { wall: "S240-20 B1.2.3, B3.2.5, B3.3, B3.4, C3.4.3, B5", deck: "S240-20 B1.3.2", seismic: "S400-20 B3, E1 to E3, E6" },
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

/** S400-20 E3.3.3: the factor's ceiling, and the least a finish counts for, as a share of the bare wall's strength. */
const MOST = 1.8;
const LEAST_FINISH = 0.2;
/** Over this the ceiling is under the strap plus its least finish. The standard's table stops at 1.5. */
export const STRAP_RY_MOST = MOST - LEAST_FINISH;

export interface StrapWallExpected {
  /** Expected strength over nominal, S400-20 Eq. E3.3.3-1. */
  readonly factor: number;
  /** The finish it counts, lb per ft of wall. Less than was stated where the ceiling governs. */
  readonly finishPlf: number;
  /** What set the finish's part: what was stated, the least allowed, or the ceiling. */
  readonly governs: "stated" | "least" | "ceiling";
}
/** S400-20 E3.3.3 for a strap wall of nominal strength `nominalPlf`: its straps' expected yield with the finish, at most 1.8. */
export function strapWallExpected(ry: number, nominalPlf: number, finish: z.output<typeof cfsFinishSchema>): StrapWallExpected {
  const stated = finish.kind === "stated" ? finish.meanPlf : 0;
  const least = LEAST_FINISH * nominalPlf;
  const raw = ry + Math.max(stated, least) / nominalPlf;
  const factor = Math.min(MOST, raw);
  return { factor, finishPlf: (factor - ry) * nominalPlf, governs: raw > MOST ? "ceiling" : stated > least ? "stated" : "least" };
}

/** Left out, a wall is worked out under 2015, as it was before an edition could be stated. */
export const cfsEditionOf = (i: { readonly edition?: CfsFramingEdition | undefined }): CfsFramingEdition => i.edition ?? BUILT;

export interface SheathedWallExpected {
  /** Expected strength over nominal, S400-20 Eq. E1.3.3-1 or E2.3.3-1. */
  readonly factor: number;
  /** The same with the table's strength per foot under the line, as the equation is printed. Less than `factor` where the wall has less than the table. */
  readonly asPrinted: number;
  readonly governs: "stated" | "least" | "ceiling";
}
/** S400-20 Table C-B3.3-1: how much stronger wood panels and steel sheet tested than the tables say, and the least their finish counts for. */
const SHEATHING_BIAS = 1.1;
const LEAST_SHEATHED_FINISH = 0.1;
/**
 * S400-20 E1.3.3 and E2.3.3 for wood panels and steel sheet. The equation
 * divides the finish by the table's strength per foot. A wall that is slender,
 * unblocked or has openings has less than that, and one sheathed on both faces
 * has more. The text doesn't say which counts, so the finish is divided by the
 * least of them: `ownPlf` is one face of this wall after every reduction. That
 * is never under the printed equation, and never over its ceiling.
 */
export function sheathedWallExpected(tablePlf: number, ownPlf: number, finish: z.output<typeof cfsFinishSchema>): SheathedWallExpected {
  const stated = finish.kind === "stated" ? finish.meanPlf : 0;
  const least = LEAST_SHEATHED_FINISH * tablePlf;
  const counts = Math.max(stated, least);
  const raw = SHEATHING_BIAS + counts / Math.min(ownPlf, tablePlf);
  return { factor: Math.min(MOST, raw), asPrinted: Math.min(MOST, SHEATHING_BIAS + counts / tablePlf), governs: raw > MOST ? "ceiling" : stated > least ? "stated" : "least" };
}

/** S240-15 clauses the program uses that say the same, under the same number, in S240-20. One that isn't here was not compared, so it can't be used under 2020. */
const SAME_IN_2020: ReadonlySet<string> = new Set([
  "B1.2.2", "B1.2.2.4", "B1.2.3", "B1.3.1", "B1.3.2", "B1.5.1.3.1", "B1.5.1.3.2", "B2.5.1", "B2.6(b)", "B3.2.1.1(b)", "B3.2.5.1", "B3.2.5.1(c)", "B3.2.5.1(d)", "B3.2.5.1(e)", "B3.2.5.2", "B3.3.1.1", "B3.3.1.5", "B3.3.2.1", "B3.3.2.3", "B3.3.2.5", "B3.4.1", "B3.5", "C3.4.3",
]);

/**
 * Checks written against S240-15, under the edition a project records. Rules
 * that changed are worked out where they are used. The rest keep their numbers
 * and are cited to the edition, and one nobody compared is left open.
 */
export function underEdition(checks: readonly CfsCheck[], edition: CfsFramingEdition): CfsCheck[] {
  if (edition === BUILT) return [...checks];
  const now = (text: string) => text.replaceAll("S240-15", "S240-20");
  return checks.map((c) => {
    const unknown = [...c.clause.matchAll(/S240-15 ([A-Z][\w.]*(?:\(\w\))?)/g)].map((m) => m[1] ?? "").find((x) => !SAME_IN_2020.has(x));
    if (unknown) return { ...c, status: "unsupported" as const, capacity: null, ratio: null, clause: now(c.clause), how: `S240-20 ${unknown} was not compared with the 2015 rule this uses.` };
    // Only the clause is ours to relabel. Narratives can quote a detail or source verbatim.
    return { ...c, clause: now(c.clause) };
  });
}

/** The recorded edition of S240 as a check takes it. Not one that is worked out: 2015's, which never runs, because the record is refused first. */
export const framingEdition = (e: CfsEditions): CfsFramingEdition => cfsFramingEditionSchema.catch(BUILT).parse(e.s240);

/** Why a wall can't be worked out under the edition stated, or null. */
export function editionRefusal(i: WallUnderEdition, wall: { readonly clause: string; /** Its expected strength counts the finish. */ readonly finish: boolean }): string | null {
  const edition = cfsEditionOf(i);
  const over = i.above ? cfsEditionOf(i.above) : edition;
  if (i.above && !i.above.edition && edition !== BUILT) return `State the edition the story above was worked out under (above.edition). Left out it means ${BUILT}, and this wall is ${edition}.`;
  if (over !== edition) return `The story above was worked out under the ${over} edition and this one under ${edition}. Work both out under one.`;
  if (i.finish && edition === "2015") return "S240-15 and S400-15 don't count the wall's finish. Leave finish out, or state the edition that does.";
  if (edition === "2015") return null;
  const standard = cfsStandard(i.basis === "seismic" ? "S400" : "S240", edition);
  if (i.basis === "seismic" && wall.finish && !i.finish) return `State the finish's mean shear strength and its source, or that there is none (finish). ${standard} ${wall.clause} counts it in what the rest of the wall has to hold, and it isn't guessed here.`;
  if (i.basis === "other" && i.finish) return `${standard} doesn't count the finish in a wall that isn't seismic. Leave finish out.`;
  if (i.finish && !wall.finish) return `${standard} ${wall.clause} has one factor for gypsum and fiberboard, with no finish in it. Leave finish out.`;
  return null;
}
