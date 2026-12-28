// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { inputDigest, jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";
import { memberValueSetSchema, type MemberValueSet } from "../wood-member/member-material";
import { holeTableProblem, holeTableSchema, type HoleRow, type HoleTable } from "./hole-rules";

/**
 * A wood member catalog: the design values taken from one document, a
 * lumber or glulam table or a maker's LVL, PSL, LSL or I-joist report.
 *
 * It reads as the connector catalog does: a `component` that holds which
 * document it is, how the project came to have its values, and one record per
 * grade or product. A design never reads the catalog. A record is copied into
 * the design's `values` (`adoptedValues`) with the record's digest, so a later
 * revision changes no design by itself: it makes the saved one stale.
 *
 * No design values come with this file, and none is fetched.
 */

type Elements = Readonly<Record<string, BimElement>>;
export const MEMBER_CATALOG_CLASS = "struct.wood_member_catalog";
export const MEMBER_CATALOG_CATEGORY = "wood_member_catalog";

const words = (max: number) => z.string().trim().min(3).max(max);
const memberCatalogSource = z.strictObject({
  /** The manufacturer, or who publishes the table. */
  maker: words(60),
  document: words(100),
  revision: z.string().trim().min(1).max(40),
  /** Where the document says it stops being valid. Printed, never compared with today. */
  validUntil: z.string().trim().min(4).max(40).optional(),
  /** Where the values came from, and on what terms the project may hold them. */
  obtained: z.strictObject({ how: z.enum(["typed_from_document", "file_from_maker", "licensed_dataset"]), statement: words(200) }),
  /** The document that takes this one's place, once there is one. */
  supersededBy: words(100).optional(),
});
export type MemberCatalogSource = z.infer<typeof memberCatalogSource>;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "is a date as 2026-01-31").refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; }, { message: "is not a day in the calendar" });
/** Whether the typed values were compared with the document, and when. Says nothing about the product. */
const verification = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("not_compared") }),
  z.strictObject({ status: z.literal("compared_with_document"), on: day, note: words(160).optional() }),
]);
export type MemberVerification = z.infer<typeof verification>;

const record = z.strictObject({
  /** A design's value set, less the id, source and (for a maker's product) manufacturer the catalog gives. */
  values: z.looseObject({ family: z.enum(["sawn_lumber", "lvl", "psl", "lsl", "glulam", "i_joist"]) }),
  /** The table, page or section in the document. */
  table: words(120),
  verification,
  /** What the document limits the product to: "dry service only", "no incising". */
  limitations: z.array(words(200)).max(10).optional(),
  /** The maker's hole table. For I-joists and composite lumber. */
  holes: holeTableSchema.optional(),
});
export type MemberRecord = z.infer<typeof record>;
export type MemberRecords = Readonly<Record<string, MemberRecord>>;
export type WoodProductFamily = MemberRecord["values"]["family"];
const recordName = z.string().trim().min(1).max(80);

const SOURCE: JsonField<MemberCatalogSource> = {
  key: "struct.member_catalog_source", max: 800, label: "Source document", property: "Source", schema: memberCatalogSource,
  description: "JSON: { maker, document, revision, validUntil?, obtained: { how (typed_from_document | file_from_maker | licensed_dataset), statement }, supersededBy? }.",
};
const RECORDS: JsonField<Record<string, MemberRecord>> = {
  key: "struct.member_catalog_records", max: 12000, label: "Records", property: "Records", schema: z.record(recordName, record),
  description: "JSON object by the record's name: { values (a design's value set without id, source and manufacturer), table, verification, limitations?, holes? }.",
};
export const memberCatalogParameters = (): PackParameterSet["parameters"] => jsonParameters([SOURCE, RECORDS], { classId: MEMBER_CATALOG_CLASS, group: "Wood member catalog", pset: "MutinyBIM_WoodMemberCatalog" });
export const isMemberCatalog = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === MEMBER_CATALOG_CLASS;
export const memberCatalogs = (elements: Elements): BimElement[] => elementsOfKind(elements, "component").filter(isMemberCatalog).sort((a, b) => a.id.localeCompare(b.id));

export interface MemberCatalog { readonly source: MemberCatalogSource; readonly records: MemberRecords }

/** Where an adopted value set came from. It stays in the design's own input. */
const fromSchema = z.strictObject({ catalog: z.string().min(1).max(200), record: recordName, digest: z.string().min(1).max(40) });
export type MemberValuesFrom = z.infer<typeof fromSchema>;
export type AdoptedValues = MemberValueSet & { readonly from: MemberValuesFrom };

const MADE = ["lvl", "psl", "lsl", "i_joist"];
/** The value set a record makes, or what is wrong with it. */
function setOf(source: Pick<MemberCatalogSource, "maker" | "document" | "revision">, name: string, r: MemberRecord): MemberValueSet | string {
  const made = MADE.includes(r.values.family);
  const given = ["id", "source", "from", ...(made ? ["manufacturer"] : [])].filter((k) => k in r.values);
  if (given.length) return `gives ${given.join(", ")} in its values: the catalog states ${given.length > 1 ? "them" : "it"}`;
  const schema = memberValueSetSchema.options.find((o) => o.shape.family.safeParse(r.values.family).success);
  // A value under a misspelt name would otherwise be carried along and never used.
  const unknown = Object.keys(r.values).filter((k) => !schema || !(k in schema.shape));
  if (unknown.length) return `has ${unknown.join(", ")}, which a ${r.values.family.replace("_", " ")} value set doesn't`;
  const parsed = memberValueSetSchema.safeParse({ ...r.values, id: name, ...(made ? { manufacturer: source.maker } : {}), source: { document: source.document, edition: source.revision, table: r.table } });
  return parsed.success ? parsed.data : parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "values"}: ${i.message}`).join("; ");
}

/** The depths a product is made in; null for a family with no hole table. */
function depthsOf(set: MemberValueSet): readonly number[] | null {
  if (set.family === "i_joist") return [set.depth_in];
  return set.family === "sawn_lumber" || set.family === "glulam" ? null : Object.keys(set.volume_factors).map(Number);
}

function recordProblem(source: MemberCatalogSource, name: string, r: MemberRecord): string | null {
  const set = setOf(source, name, r);
  if (typeof set === "string") return `record ${name} ${set}.`;
  if (!r.holes) return null;
  const depths = depthsOf(set);
  const why = depths ? holeTableProblem(r.holes, depths) : "has a hole table: those are for I-joists and composite lumber";
  return why ? `record ${name} ${why}.` : null;
}

const reads = new WeakMap<BimElement, { readonly catalog: MemberCatalog | null; readonly problems: readonly string[] }>();
export function readMemberCatalog(el: BimElement): { readonly catalog: MemberCatalog | null; readonly problems: readonly string[] } {
  const had = reads.get(el);
  if (had) return had;
  const problems: string[] = [];
  const source = readJson(el, SOURCE, problems);
  const records = readJson(el, RECORDS, problems);
  if (!source && !problems.length) problems.push("its source document is not stated");
  // An edit outside the kit can leave a record no design could use: it is said here, not at the design.
  if (source) for (const [name, r] of Object.entries(records ?? {})) { const why = recordProblem(source, name, r); if (why) problems.push(why.replace(/\.$/, "")); }
  const read = { catalog: source && !problems.length ? { source, records: records ?? {} } : null, problems };
  reads.set(el, read);
  return read;
}

/** The values to store, checked, or why not. */
export function memberCatalogValues(c: MemberCatalog): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const refused = writeJson(SOURCE, c.source, out) ?? writeJson(RECORDS, { ...c.records }, out);
  if (refused) return { refused: refused.startsWith("Records would be") ? `${refused.split(";")[0] ?? refused}; at most ${RECORDS.max}. Keep the records this project may use, or put the rest in another catalog.` : refused };
  for (const [name, r] of Object.entries(c.records)) { const why = recordProblem(c.source, name, r); if (why) return { refused: why }; }
  return { values: out };
}

/** The same value with every object's keys in order, so two spellings of one record compare equal. */
function ordered(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(ordered);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, ordered(x)]));
}

/**
 * A record's digest, with the document it is from: a new revision is a new record even where its numbers stay. When
 * the values were compared with the document is left out, so comparing them makes no design stale.
 */
export const memberRecordDigest = (c: MemberCatalog, name: string): string => {
  const { verification: _v, ...r } = c.records[name] ?? { verification: undefined };
  return inputDigest(ordered([c.source.maker, c.source.document, c.source.revision, r]));
};

/** The value set a design takes from a record, or null when the catalog has no such record. */
export function adoptedValues(catalogId: string, c: MemberCatalog, name: string): AdoptedValues | null {
  const r = c.records[name];
  const set = r ? setOf(c.source, name, r) : null;
  return set && typeof set !== "string" ? { ...set, from: { catalog: catalogId, record: name, digest: memberRecordDigest(c, name) } } : null;
}

export interface MemberCatalogIssue { readonly code: "catalog-lost" | "catalog-dropped" | "catalog-revised" | "catalog-edited" | "catalog-superseded" | "catalog-not-compared"; readonly stale: boolean; readonly message: string }

export const valuesFrom = (set: unknown): MemberValuesFrom | null => {
  const r = z.looseObject({ from: fromSchema }).safeParse(set);
  return r.success ? r.data.from : null;
};

/** Whether a design's value set still is what its catalog says. Stated values with no catalog have nothing to compare. */
export function memberValuesIssue(elements: Elements, set: unknown): MemberCatalogIssue | null {
  const held = z.looseObject({ from: z.unknown() }).safeParse(set);
  if (!held.success || held.data.from === undefined) return null;
  const from = valuesFrom(set);
  const say = (code: MemberCatalogIssue["code"], message: string, stale = true): MemberCatalogIssue => ({ code, stale, message });
  if (!from) return say("catalog-lost", "Its design values name a catalog in a form that can't be read, so they can't be compared with their source.");
  const el = elements[from.catalog];
  const c = el && isMemberCatalog(el) ? readMemberCatalog(el).catalog : null;
  if (!c) return say("catalog-lost", `The wood member catalog its values were copied from (${from.catalog}) is gone or can't be read, so they can't be compared with their source.`);
  const doc = `${c.source.document} (${c.source.revision})`;
  const now = adoptedValues(from.catalog, c, from.record);
  if (!now) return say("catalog-dropped", `${doc} no longer lists ${from.record}, whose values it uses.`);
  if (now.from.digest !== from.digest) return say("catalog-revised", `It used an older record of ${from.record}: ${c.source.document} is now ${c.source.revision}, or the record has changed. Compare them, copy the record again and design again.`);
  if (JSON.stringify(ordered(now)) !== JSON.stringify(ordered(set))) return say("catalog-edited", `Its values were changed after they were copied from ${from.record} in ${doc}. Copy the record again, or state them with their own source.`);
  if (c.source.supersededBy) return say("catalog-superseded", `${doc} is superseded by ${c.source.supersededBy}.`, false);
  if (c.records[from.record]?.verification.status === "not_compared") return say("catalog-not-compared", `The values of ${from.record} were not compared with ${doc} after they were entered.`, false);
  return null;
}

/** The value sets in a saved design's input that were copied from a catalog. */
export const copiedValuesIn = (input: Readonly<Record<string, unknown>>): readonly { readonly set: unknown; readonly from: MemberValuesFrom | null }[] =>
  Object.values(input).flatMap((v): readonly unknown[] => (Array.isArray(v) ? v : [v])).flatMap((set) => (typeof set === "object" && set !== null && "family" in set && "from" in set ? [{ set, from: valuesFrom(set) }] : []));

export interface MemberCatalogChange { readonly record: string; readonly change: "added" | "removed" | "changed"; readonly fields: readonly string[]; readonly lower: readonly string[] }

/** What a new version of a catalog changes, record by record; `lower` names each design value or resistance that goes down. */
export function memberCatalogChanges(before: MemberCatalog, after: MemberCatalog): MemberCatalogChange[] {
  const out: MemberCatalogChange[] = [];
  const text = (v: unknown) => JSON.stringify(ordered(v));
  for (const name of [...new Set([...Object.keys(before.records), ...Object.keys(after.records)])].sort((a, b) => a.localeCompare(b))) {
    const a = before.records[name];
    const b = after.records[name];
    if (!a || !b) { out.push({ record: name, change: a ? "removed" : "added", fields: [], lower: [] }); continue; }
    const flatA = numbersIn(a.values);
    const flatB = numbersIn(b.values);
    const fields = [...["table", "verification", "limitations", "holes"].filter((k) => text(Reflect.get(a, k)) !== text(Reflect.get(b, k))), ...[...new Set([...Object.keys(a.values), ...Object.keys(b.values)])].filter((k) => text(a.values[k]) !== text(b.values[k]))].sort();
    if (!fields.length) continue;
    const lower = [...flatA].flatMap(([k, v]) => { const now = flatB.get(k); return now === undefined ? [`${k}: ${v}, no longer given`] : now < v ? [`${k}: ${v} to ${now}`] : []; });
    out.push({ record: name, change: "changed", fields, lower });
  }
  return out;
}

/** Every number in a record's values, by a name that says what it is: a reaction by its bearing length, a factor by its size. */
function numbersIn(values: Readonly<Record<string, unknown>>): Map<string, number> {
  const out = new Map<string, number>();
  const reaction = z.object({ bearing_in: z.number(), web_stiffeners: z.boolean(), lb: z.number() });
  const walk = (at: string, v: unknown): void => {
    if (typeof v === "number") { out.set(at, v); return; }
    if (Array.isArray(v)) {
      for (const x of v) { const r = reaction.safeParse(x); if (r.success) out.set(`${at} at ${r.data.bearing_in} in.${r.data.web_stiffeners ? " with stiffeners" : ""}`, r.data.lb); }
      return;
    }
    if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(`${at} ${k}`, x);
  };
  for (const [k, v] of Object.entries(values)) walk(k, v);
  return out;
}

export interface HoleRules {
  readonly catalog: string;
  readonly record: string;
  readonly family: WoodProductFamily;
  readonly product: string;
  /** The document and revision, then the table. */
  readonly source: string;
  /** The document's revision by itself. */
  readonly revision: string;
  readonly depthIn: number;
  readonly table: Omit<HoleTable, "rows">;
  /** The rows for this depth and span, and no others. */
  readonly rows: readonly HoleRow[];
  readonly limitations: readonly string[];
  readonly compared: boolean;
  /** What was left out of `rows`, in words. */
  readonly notes: readonly string[];
}
export type HoleRulesRead = { readonly state: "stated"; readonly rules: HoleRules } | { readonly state: "none" | "stale" | "unsupported"; readonly why: string };

/**
 * The maker's hole rules for a member designed with values copied from a catalog. `none` when the record has no table
 * for this member, `stale` when the design's copy no longer is the record, `unsupported` for lumber and glulam. Rows for
 * a span limit are left out when the span is longer, or not given, and `notes` says so.
 */
export function holeRulesOf(elements: Elements, values: unknown, member: { readonly depthIn: number; readonly spanFt?: number }): HoleRulesRead {
  const from = valuesFrom(values);
  if (!from) return { state: "none", why: "The design values were stated by hand, not copied from a wood member catalog, so there is no maker's hole table." };
  const issue = memberValuesIssue(elements, values);
  if (issue?.stale) return { state: "stale", why: issue.message };
  const el = elements[from.catalog];
  const c = el ? readMemberCatalog(el).catalog : null;
  const r = c?.records[from.record];
  const set = c && r ? setOf(c.source, from.record, r) : null;
  if (!c || !r || !set || typeof set === "string") return { state: "stale", why: `The record ${from.record} can't be read.` };
  const depths = depthsOf(set);
  if (!depths || !("product" in set)) return { state: "unsupported", why: "A maker's hole table is for I-joists and composite lumber." };
  if (!depths.some((d) => Math.abs(d - member.depthIn) < 0.01)) return { state: "none", why: `${from.record} is not made ${member.depthIn} in. deep.` };
  if (!r.holes) return { state: "none", why: `The record ${from.record} has no hole table: enter the maker's.` };
  const { rows, ...table } = r.holes;
  const deep = rows.filter((x) => x.depthIn === undefined || Math.abs(x.depthIn - member.depthIn) < 0.01);
  const kept = deep.filter((x) => x.maxSpanFt === undefined || (member.spanFt !== undefined && member.spanFt <= x.maxSpanFt + 1e-6));
  if (!kept.length) return { state: "none", why: deep.length ? `The hole table of ${from.record} has no row for ${member.spanFt === undefined ? "a member whose span isn't given" : `a span of ${member.spanFt} ft`}.` : `The hole table of ${from.record} has no row for a depth of ${member.depthIn} in.` };
  const left = deep.length - kept.length;
  const notes = left ? [`${left} row${left > 1 ? "s hold" : " holds"} only up to a shorter span${member.spanFt === undefined ? ", and the member's span isn't given" : ""}.`] : [];
  return { state: "stated", rules: { catalog: from.catalog, record: from.record, family: set.family, product: `${set.manufacturer} ${set.product}`, source: `${c.source.document}, ${c.source.revision}, ${r.holes.source}`, revision: c.source.revision, depthIn: member.depthIn, table, rows: kept, limitations: r.limitations ?? [], compared: r.verification.status === "compared_with_document", notes } };
}
