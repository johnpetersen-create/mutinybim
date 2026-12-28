import { convert } from "@permitzip/bim-units";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { BimElement, ElementId } from "../types";
import { OCCUPANTS_APPROVAL_LABELS, OCCUPANTS_BASIS_SOURCE_LABELS, occupantsBasisOf, type OccupantsApprovalStatus } from "./occupancy-basis";
import { spaceLabel } from "./space-geometry";
import { spaceBasis, tableOccupants } from "./space-density";
import { pinnedUse } from "./space-use";
import type { OccupantsBasis, Space } from "./types";

/**
 * The people a space is designed for, beside the people its use's table
 * density gives. A typed count is allowed to differ either way, but the
 * difference is always read out: more people than the table is a note, fewer
 * needs the approval the code's exception asks for, and a use with no density
 * has nothing to compare with, which is said in words.
 *
 * The table count uses the density pinned with the use, so it is what the
 * space was designed with. This file knows no code: the density's citation
 * and the exception's clause come from the add-on that owns them
 * (`OCCUPANT_DENSITY_SOURCE_POINT`).
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A clause as a person reads it. `verified` is false until it is checked against a code library record. */
export interface OccupancyCite {
  readonly text: string;
  readonly verified: boolean;
}

/** One use of a library, as its density table has it now. */
export interface OccupantDensityRow {
  readonly name: string;
  readonly revision?: number;
  /** People per 1,000 ft² as the table prints it; null: the table gives this use none. */
  readonly per1000Ft2: number | null;
  /** The table row the density comes from; null when there is no density to cite. */
  readonly cite: OccupancyCite | null;
}

/** Where a library's occupant densities come from, and what lets a count fall below them. */
export interface OccupantDensitySource {
  readonly id: string;
  /** The space-use library it answers for (`SpaceUseRef.libraryId`). */
  readonly libraryId: string;
  row(useId: string): OccupantDensityRow | null;
  /** The clause that makes the table count a minimum. */
  readonly minimum: OccupancyCite;
  /** The exception that allows fewer people once approved. */
  readonly exception: OccupancyCite;
}

/** Occupant density tables (v1). The last row for a library is in force, so a model's own add-on overrides the built-in table. */
export const OCCUPANT_DENSITY_SOURCE_POINT = defineExtensionPoint<OccupantDensitySource>({
  id: "kernel.occupant_density_source",
  version: 1,
  label: "Occupant density tables",
  idOf: (source) => source.id,
});

/**
 * `table`: nobody typed a count, so the table's stands. `equal`, `above`,
 * `below`: the typed count beside the table's. A typed 0 is `equal` in a room
 * whose use the table gives no density: both count nobody. `unknown`: there is
 * no table count to compare with; `unknownReason` says why.
 */
export type OccupancyRelation = "table" | "above" | "equal" | "below" | "unknown";

export interface OccupancyDensity {
  /** People per m² as pinned with the use. */
  readonly perM2: number;
  /** The same density per 1,000 ft². */
  readonly per1000Ft2: number;
  /** The table row it comes from; null when the library isn't on file here (`note` says so). */
  readonly cite: OccupancyCite | null;
  readonly note: string | null;
}

export interface SpaceOccupancy {
  readonly spaceId: ElementId;
  readonly label: string;
  /** The use the space was given; null when it has none. */
  readonly category: { readonly name: string; readonly libraryId: string; readonly useId: string } | null;
  readonly areaM2: number | null;
  readonly density: OccupancyDensity | null;
  /** Density × area, rounded up to whole people. */
  readonly tablePeople: number | null;
  /** The count calculations use: the typed number, else the table's. */
  readonly designPeople: number | null;
  readonly typed: boolean;
  readonly relation: OccupancyRelation;
  /** Why there is no table count. Null when there is one. */
  readonly unknownReason: string | null;
  readonly basis: OccupantsBasis | null;
  /** The reason given for a typed count; null when none is recorded. */
  readonly justification: string | null;
  /** Where approval stands now. A lapsed approval reads `required`; `basis.approval` still holds what was recorded. */
  readonly approval: OccupantsApprovalStatus;
  /**
   * Why a recorded approval doesn't cover a count below the table's. `outgrown`: the table gives more people than
   * when it was approved. `unconfirmed`: no table count was recorded with it. Null when it does, or none is recorded.
   */
  readonly approvalLapse: "outgrown" | "unconfirmed" | null;
  /** True for a count below the table's until an approval that covers it is recorded. */
  readonly needsApproval: boolean;
  /** The clause that asks for the approval; null when none is asked for, or no add-on here names it. */
  readonly approvalClause: OccupancyCite | null;
  /** One line for a table's footnote or a check. */
  readonly statement: string;
}

const people = (n: number): string => `${n.toLocaleString("en-US")} ${n === 1 ? "person" : "people"}`;

function densitySources(): readonly OccupantDensitySource[] {
  return activePackSet().items(OCCUPANT_DENSITY_SOURCE_POINT);
}

/** People per 1,000 ft² without the noise of its trip through m². */
const per1000 = (perM2: number): number => Math.round(perM2 * convert(1000, "ft2", "m2") * 1e4) / 1e4;

function densityOf(space: Space): OccupancyDensity | null {
  const pinned = pinnedUse(space);
  if (!pinned || pinned.occupantsPerM2 === undefined) return null;
  const perM2 = pinned.occupantsPerM2;
  const per1000Ft2 = per1000(perM2);
  const source = densitySources().filter((s) => s.libraryId === pinned.libraryId).at(-1);
  if (!source) return { perM2, per1000Ft2, cite: null, note: `Its density comes from the library "${pinned.libraryId}", which isn't on file here, so its citation can't be shown.` };
  const row = source.row(pinned.useId);
  if (!row) return { perM2, per1000Ft2, cite: null, note: `"${pinned.name}" isn't in the space-use library any more, so its citation can't be shown.` };
  if (row.per1000Ft2 !== null && Math.abs(row.per1000Ft2 - per1000Ft2) > 1e-3) {
    return { perM2, per1000Ft2, cite: null, note: `The library now gives ${row.per1000Ft2} per 1,000 ft² for "${row.name}". This space keeps the ${per1000Ft2} it was given; set the use again to take the new density.` };
  }
  if (row.per1000Ft2 === null) return { perM2, per1000Ft2, cite: null, note: `The library no longer gives "${row.name}" a density. This space keeps the ${per1000Ft2} per 1,000 ft² it was given.` };
  return { perM2, per1000Ft2, cite: row.cite, note: null };
}

/** Why there is no table count, in words. */
function noTableCount(space: Space, areaM2: number | null, row: OccupantDensityRow | null | undefined): string {
  const pinned = pinnedUse(space);
  if (!space.use) return "No use is set, so there is no table density to compare with.";
  if (!pinned) return `The use "${space.use.name ?? space.use.useId}" has no pinned occupant-density record. Set the use again to check the table count.`;
  if (pinned.occupantsPerM2 === undefined && !row) return `The use "${pinned.name}" has no table row on file here, so its occupant density is unknown.`;
  if (pinned.occupantsPerM2 === undefined) return `The table gives no occupant density for "${pinned.name}", so there is no table count to compare with.`;
  if (areaM2 === null) return "The space isn't drawn yet, so its table count can't be worked out.";
  return "Its table count can't be worked out.";
}

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

function basisWords(basis: OccupantsBasis | null): string {
  if (!basis) return "No justification recorded.";
  return `${OCCUPANTS_BASIS_SOURCE_LABELS[basis.source]}: ${sentence(basis.justification)}${basis.reference ? ` Reference: ${sentence(basis.reference)}` : ""}`;
}

type ApprovalLapse = SpaceOccupancy["approvalLapse"];

function lapseOf(basis: OccupantsBasis | null, below: boolean, tablePeople: number | null): ApprovalLapse {
  const a = basis?.approval;
  if (!below || tablePeople === null || a?.status !== "approved") return null;
  if (a.tablePeople === undefined) return "unconfirmed";
  return tablePeople > a.tablePeople ? "outgrown" : null;
}

const count = (n: number | null | undefined): string => (n ?? 0).toLocaleString("en-US");

function approvalWords(status: OccupantsApprovalStatus, basis: OccupantsBasis | null, clause: OccupancyCite | null, lapse: ApprovalLapse, tablePeople: number | null): string {
  const a = basis?.approval;
  const who = a?.by ? ` ${status === "approved" ? "by" : "from"} ${a.by}` : "";
  const when = a?.date ? ` ${a.date}` : "";
  const under = clause ? ` (${clause.text})` : "";
  const by = a?.by ? ` by ${a.by}` : "";
  if (lapse === "outgrown") return `Approved for a table count of ${count(a?.tablePeople)}${by}${when}; the table now gives ${count(tablePeople)}. Needs approval again${under}.`;
  if (lapse === "unconfirmed") return `Approval recorded${by}${when}, but not the table count it was for. Confirm that it covers the table's ${count(tablePeople)}${under}.`;
  if (status === "approved") return `Approval recorded${who}${when}${under}.`;
  if (status === "requested") return `Approval requested${who}${when}, not granted yet${under}.`;
  return `Needs approval${under}.`;
}

/** The people of a space record: the table's count, the design count, how they compare, and why. Null when the id isn't a space. */
export function occupancyOf(elements: Elements, spaceId: string): SpaceOccupancy | null {
  const space = elements[spaceId];
  if (space?.kind !== "space") return null;
  const { areaM2, occupants: designPeople } = spaceBasis(elements, space);
  const tablePeople = tableOccupants(space, areaM2);
  const typed = space.occupants !== undefined;
  const pinned = pinnedUse(space);
  const library = densitySources().filter((s) => s.libraryId === space.use?.libraryId).at(-1);
  // Only a known row can confirm that the table gives this use no density.
  const row = pinned && pinned.occupantsPerM2 === undefined ? library?.row(pinned.useId) : undefined;
  const relation: OccupancyRelation =
    typed && designPeople === 0 && row?.per1000Ft2 === null ? "equal" : tablePeople === null || designPeople === null ? "unknown" : !typed ? "table" : designPeople === tablePeople ? "equal" : designPeople > tablePeople ? "above" : "below";
  const basis = occupantsBasisOf(space);
  const below = relation === "below";
  const stated = basis?.approval?.status;
  const approvalLapse = lapseOf(basis, below, tablePeople);
  // A count below the table can't be marked as needing no approval, and an approval covers only the shortfall it was recorded for.
  const approval: OccupantsApprovalStatus = approvalLapse ? "required" : below ? (stated === undefined || stated === "not_required" ? "required" : stated) : stated ?? "not_required";
  const needsApproval = below && approval !== "approved";
  const source = library ?? densitySources().at(-1);
  const approvalClause = below ? (source?.exception ?? null) : null;
  const unknownReason = tablePeople === null ? noTableCount(space, areaM2, row) : null;
  const why = `${basisWords(basis)}${approval === "not_required" ? "" : ` ${approvalWords(approval, basis, approvalClause, approvalLapse, tablePeople)}`}`;

  let statement: string;
  if (relation === "unknown") {
    statement = typed && designPeople !== null ? `${people(designPeople)} entered. ${unknownReason ?? ""} ${why}` : `No count. ${unknownReason ?? ""}`;
  } else if (relation === "table") {
    statement = `${people(tablePeople ?? 0)} by the table.`;
  } else if (tablePeople === null) {
    statement = `0 people entered. The table gives no occupant density for "${space.use?.name ?? space.use?.useId ?? ""}", so it counts nobody either.${basis ? ` ${why}` : ""}`;
  } else if (relation === "equal") {
    statement = `${people(designPeople ?? 0)} entered, the same as the table.${basis ? ` ${why}` : ""}`;
  } else {
    const gap = Math.abs((designPeople ?? 0) - (tablePeople ?? 0));
    statement = `${people(designPeople ?? 0)} entered, ${gap.toLocaleString("en-US")} ${below ? "fewer" : "more"} than the table's ${(tablePeople ?? 0).toLocaleString("en-US")}. ${why}`;
  }

  return {
    spaceId: space.id,
    label: spaceLabel(space),
    category: space.use ? { name: pinned?.name ?? space.use.name ?? space.use.useId, libraryId: space.use.libraryId, useId: space.use.useId } : null,
    areaM2,
    density: densityOf(space),
    tablePeople,
    designPeople,
    typed,
    relation,
    unknownReason,
    basis,
    justification: basis?.justification ?? null,
    approval,
    approvalLapse,
    needsApproval,
    approvalClause,
    statement,
  };
}

/** Whether a typed count has to be explained where it is read: it is above or below the table's, or there is no table count to compare with. */
export function departsFromTable(o: SpaceOccupancy): boolean {
  return o.typed && (o.relation === "above" || o.relation === "below" || o.relation === "unknown");
}

/** Where the design count came from, for a schedule column. */
export function occupancyBasisLabel(o: SpaceOccupancy): string | null {
  if (!o.typed) return o.designPeople === null ? null : "Table density";
  return o.basis ? OCCUPANTS_BASIS_SOURCE_LABELS[o.basis.source] : "Entered, no source";
}

/** The approval column: what is recorded, why a recorded approval no longer covers the count, and "Required" for a count below the table with nothing recorded. */
export function occupancyApprovalLabel(o: SpaceOccupancy): string | null {
  if (o.designPeople === null) return null;
  const a = o.basis?.approval;
  if (o.approvalLapse === "outgrown") return `Approved for a table count of ${count(a?.tablePeople)}; the table now gives ${count(o.tablePeople)}`;
  if (o.approvalLapse === "unconfirmed") return "Approved, to be confirmed: no table count recorded";
  if (o.approval !== "approved") return OCCUPANTS_APPROVAL_LABELS[o.approval];
  return ["Approved", a?.by ? `by ${a.by}` : "", a?.date ?? ""].filter((t) => t !== "").join(" ");
}

/** "Below the table by 13", for a schedule column. */
export function occupancyRelationLabel(o: SpaceOccupancy): string {
  const gap = Math.abs((o.designPeople ?? 0) - (o.tablePeople ?? 0));
  switch (o.relation) {
    case "table":
      return "Table count";
    case "equal":
      return "Same as the table";
    case "above":
      return `Above the table by ${gap}`;
    case "below":
      return `Below the table by ${gap}`;
    case "unknown":
      return "Can't be compared";
  }
}
