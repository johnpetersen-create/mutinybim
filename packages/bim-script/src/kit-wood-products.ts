// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  adoptedValues, holeRulesOf, isMemberCatalog, MEMBER_CATALOG_CATEGORY, MEMBER_CATALOG_CLASS, memberCatalogChanges, memberCatalogs, memberCatalogUses, memberCatalogValues, memberRecordsFromCsv, memberRecordsToCsv, memberValueWords, readMemberCatalog,
  type AdoptedValues, type HoleRulesRead, type MemberCatalog, type MemberCatalogChange, type MemberCatalogSource, type MemberRecord, type MemberRecords, type RefusedMemberRecord, type WoodProductFamily,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf } from "./kit-wall-framing";
import { woodMembers, type PathMemberDesignSpec } from "./kit-wood-member";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.woodProductRecords / woodProductCatalog / woodProductChanges /
 * woodProductCatalogs / findWoodProducts / compareWoodProducts /
 * woodProductValues / woodHoleRules: lumber, LVL, PSL, LSL, glulam and
 * I-joist design values as a project's own records, by the rules the
 * connector catalog has. No values come with the kit. A design gets a copy of
 * a record, so a new revision never changes one by itself.
 */

export interface WoodProductCatalogSpec {
  readonly source: MemberCatalogSource;
  readonly records: MemberRecords;
  /** The level it stands on. Needed for a new one. */
  readonly level?: string;
  /** Rewrite this catalog; leave out to create one. */
  readonly id?: string;
}
export interface WoodProductCatalogInfo {
  readonly id: string;
  readonly source: MemberCatalogSource | null;
  readonly records: MemberRecords;
  readonly problems: readonly string[];
  /** Saved designs with a copy of a record, and what is out of date about it. */
  readonly uses: readonly { readonly design: string; readonly member: string; readonly record: string; readonly status: string; readonly stale: boolean; readonly issue: string | null }[];
}
export interface WoodProductChangeInfo extends MemberCatalogChange {
  /** The saved designs that used the record. */
  readonly affects: readonly string[];
}
export interface WoodProductFilter {
  readonly catalogs?: readonly string[];
  readonly family?: WoodProductFamily | readonly WoodProductFamily[];
  /** Words that all appear in the record's name, maker, product, species, grade, combination or limitations. */
  readonly text?: string;
  /** Made in this depth, in inches. For lumber, its dressed depth isn't looked up: search a nominal size with size. */
  readonly depthIn?: number;
  /** A nominal lumber size the record has size factors for, such as "2x10". */
  readonly size?: string;
  /** Least value by its name in the record: { fb_psi: 2400 }. A record without that value is left out. */
  readonly atLeast?: Readonly<Record<string, number>>;
  /** Only records compared with their document. */
  readonly compared?: boolean;
  /** Only records with a maker's hole table. */
  readonly holes?: boolean;
}
export interface WoodProductInfo {
  readonly catalog: string; readonly record: string; readonly family: WoodProductFamily; readonly maker: string; readonly document: string; readonly revision: string;
  readonly values: MemberRecord["values"]; readonly words: string; readonly limitations: readonly string[]; readonly comparedOn: string | null; readonly superseded: boolean; readonly holes: boolean;
}
export interface WoodProductComparisonInfo extends WoodProductInfo {
  /** How the member does with it; null when no member was given. */
  readonly design: { readonly status: string; readonly size: string | null; readonly maxUtilisation: number | null; readonly governing: string | null; readonly problems: readonly string[] } | null;
}

const SPEC = knownOptionKeys<WoodProductCatalogSpec>({ source: true, records: true, level: true, id: true });
const FILTER = knownOptionKeys<WoodProductFilter>({ catalogs: true, family: true, text: true, depthIn: true, size: true, atLeast: true, compared: true, holes: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };

function catalogAt(ctx: ScriptContext, call: string, id: string): { readonly el: BimElement; readonly catalog: MemberCatalog } {
  const el = elementsOf(ctx)[id];
  if (!el || !isMemberCatalog(el)) return fail(call, `there is no wood member catalog ${id}. Read components in the script's reads.`);
  const { catalog, problems } = readMemberCatalog(el);
  return catalog ? { el, catalog } : fail(call, `${id} can't be read: ${problems.join("; ")}.`);
}
const checked = (call: string, spec: Pick<WoodProductCatalogSpec, "source" | "records">) => {
  const encoded = memberCatalogValues({ source: spec.source, records: spec.records });
  return "refused" in encoded ? fail(call, encoded.refused) : encoded.values;
};

function find(ctx: ScriptContext, call: string, filter: WoodProductFilter): WoodProductInfo[] {
  assertKnownOptions(filter, FILTER, call);
  const elements = elementsOf(ctx);
  const ids = filter.catalogs ?? memberCatalogs(elements).map((el) => el.id);
  const families = filter.family === undefined ? null : typeof filter.family === "string" ? [filter.family] : filter.family;
  const wanted = (filter.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return ids.flatMap((id) => {
    const { catalog } = catalogAt(ctx, call, id);
    const { source } = catalog;
    return Object.entries(catalog.records).flatMap(([name, r]): WoodProductInfo[] => {
      const set = adoptedValues(id, catalog, name);
      if (!set) return [];
      const v = r.values;
      const depths = set.family === "sawn_lumber" || set.family === "glulam" ? [] : set.family === "i_joist" ? [set.depth_in] : Object.keys(set.volume_factors).map(Number);
      const text = [name, source.maker, v.product, v.species, v.grade, v.combination, v.manufacturer, v.family, ...(r.limitations ?? [])].filter((x) => typeof x === "string").join(" ").toLowerCase();
      const comparedOn = r.verification.status === "compared_with_document" ? r.verification.on : null;
      const { depthIn, size } = filter;
      const out = (families && !families.includes(v.family)) || !wanted.every((w) => text.includes(w)) || (filter.compared === true && !comparedOn) || (filter.holes === true && !r.holes)
        || (depthIn !== undefined && !depths.some((d) => Math.abs(d - depthIn) < 0.01)) || (size !== undefined && !(set.family === "sawn_lumber" && size in set.size_factors))
        || Object.entries(filter.atLeast ?? {}).some(([k, least]) => { const x = v[k]; return typeof x !== "number" || x < least; });
      return out ? [] : [{ catalog: id, record: name, family: v.family, maker: source.maker, document: source.document, revision: source.revision, values: v, words: memberValueWords(set), limitations: r.limitations ?? [], comparedOn, superseded: source.supersededBy !== undefined, holes: r.holes !== undefined }];
    });
  }).sort((a, b) => a.record.localeCompare(b.record) || a.catalog.localeCompare(b.catalog));
}

function valuesOf(ctx: ScriptContext, call: string, catalogId: string, name: string): AdoptedValues {
  const { catalog } = catalogAt(ctx, call, catalogId);
  return adoptedValues(catalogId, catalog, name) ?? fail(call, `${catalogId} has no record ${name}. It has ${Object.keys(catalog.records).slice(0, 12).join(", ") || "none"}.`);
}

export const woodProducts = {
  /** Read wood member records from a CSV table's text, one row for each. A column it doesn't know refuses the file; a row with anything wrong is left out and listed in refused with its reason. */
  woodProductRecords(_ctx: ScriptContext, csv: string): { readonly records: MemberRecords; readonly refused: readonly RefusedMemberRecord[] } {
    const r = memberRecordsFromCsv(csv);
    return "refusedFile" in r ? fail("structural.woodProductRecords", r.refusedFile) : r;
  },

  /** A catalog's records as the CSV text woodProductRecords reads. leftOut names what a record holds that has no column, such as a hole table. */
  woodProductRecordsCsv(ctx: ScriptContext, id: string): { readonly csv: string; readonly leftOut: readonly { readonly record: string; readonly what: string }[] } {
    return memberRecordsToCsv(catalogAt(ctx, "structural.woodProductRecordsCsv", id).catalog.records);
  },

  /** Keep the design values of one document in the model: which document and revision, how the project came by them and may use them, and its records. With the id of a catalog, rewrites it. Returns its id. */
  woodProductCatalog(ctx: ScriptContext, spec: WoodProductCatalogSpec): string {
    const call = "structural.woodProductCatalog";
    assertKnownOptions(spec, SPEC, call);
    const values = checked(call, spec);
    const elements = elementsOf(ctx);
    if (spec.id !== undefined && elements[spec.id]) {
      if (!isMemberCatalog(elements[spec.id])) fail(call, `${spec.id} is not a wood member catalog.`);
      ctx.edit({ type: "set_element_values", elementIds: [spec.id], values });
      return spec.id;
    }
    if (!spec.level || elements[spec.level]?.kind !== "level") return fail(call, "state the level a new catalog stands on.");
    const id = spec.id ?? ctx.id("wood-member-catalog");
    ctx.edit({
      type: "create_element", elementId: id, levelId: spec.level, kind: "component", category: MEMBER_CATALOG_CATEGORY, classId: MEMBER_CATALOG_CLASS,
      placement: { kind: "point", position: { x: 0, y: 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** What new records would change in a catalog, before writing them: each record added, removed or changed, the values that go down, and the saved designs that used it. It writes nothing. */
  woodProductChanges(ctx: ScriptContext, id: string, next: { readonly source: MemberCatalogSource; readonly records: MemberRecords }): WoodProductChangeInfo[] {
    const call = "structural.woodProductChanges";
    assertKnownOptions(next, knownOptionKeys<typeof next>({ source: true, records: true }), call);
    const { catalog } = catalogAt(ctx, call, id);
    checked(call, next);
    const uses = memberCatalogUses(elementsOf(ctx), id);
    return memberCatalogChanges(catalog, next).map((c) => ({ ...c, affects: uses.filter((u) => u.record === c.record).map((u) => u.design) }));
  },

  /** Every wood member catalog: its document, its records, and the saved designs that used them, with those that used an older record marked stale. */
  woodProductCatalogs(ctx: ScriptContext): WoodProductCatalogInfo[] {
    const elements = elementsOf(ctx);
    return memberCatalogs(elements).map((el) => {
      const { catalog, problems } = readMemberCatalog(el);
      return {
        id: el.id, source: catalog?.source ?? null, records: catalog?.records ?? {}, problems,
        uses: memberCatalogUses(elements, el.id).map((u) => ({ design: u.design, member: u.member, record: u.record, status: u.status, stale: u.issue?.stale ?? false, issue: u.issue?.message ?? null })),
      };
    });
  },

  /** Search the catalogs by family, words, depth or nominal size, least values, whether the values were compared with their document, or whether there is a hole table. */
  findWoodProducts(ctx: ScriptContext, filter: WoodProductFilter = {}): WoodProductInfo[] {
    return find(ctx, "structural.findWoodProducts", filter);
  },

  /**
   * Records side by side. With `member`, a structural.designPathMember spec without its values, each is tried on that
   * member and those that pass come first, the most used first. The order is no recommendation; it saves and chooses none.
   */
  compareWoodProducts(ctx: ScriptContext, records: readonly { readonly catalog: string; readonly record: string; readonly with?: Readonly<Record<string, unknown>> }[], options: { readonly member?: PathMemberDesignSpec } = {}): WoodProductComparisonInfo[] {
    const call = "structural.compareWoodProducts";
    assertKnownOptions(options, knownOptionKeys<typeof options>({ member: true }), call);
    const { member } = options;
    if (member && "values" in member) fail(call, "leave values out of member: each record gives its own.");
    const rows = records.map(({ catalog, record, with: own }): WoodProductComparisonInfo => {
      const values = valuesOf(ctx, call, catalog, record);
      const info = find(ctx, call, { catalogs: [catalog] }).find((x) => x.record === record) ?? fail(call, `${catalog} has no record ${record}.`);
      if (own && !member) fail(call, "with is what else the member needs for one record, such as its size: give member too.");
      const d = member ? woodMembers.designPathMember(ctx, { ...member, ...own, values }) : null;
      return { ...info, design: d ? { status: d.status, size: d.size, maxUtilisation: d.maxUtilisation, governing: d.governing, problems: d.problems } : null };
    });
    const rank = (r: WoodProductComparisonInfo) => (r.design?.status === "passes" ? 0 : r.design?.status === "fails" ? 1 : 2);
    // Of those that pass, the most used first; of those that don't, the nearest to passing.
    return member ? rows.sort((a, b) => rank(a) - rank(b) || ((b.design?.maxUtilisation ?? 0) - (a.design?.maxUtilisation ?? 0)) * (rank(a) ? -1 : 1)) : rows;
  },

  /** A record as a design's values, with where it came from: give it as values (or in value_sets) to a wood design. A saved design that used it reads as stale when the record changes. */
  woodProductValues(ctx: ScriptContext, record: { readonly catalog: string; readonly record: string }): AdoptedValues {
    const call = "structural.woodProductValues";
    assertKnownOptions(record, knownOptionKeys<typeof record>({ catalog: true, record: true }), call);
    return valuesOf(ctx, call, record.catalog, record.record);
  },

  /** The maker's hole table rows for a member designed with a record's values: none, stale or unsupported in words when there is nothing to use. It judges no hole. */
  woodHoleRules(ctx: ScriptContext, values: unknown, member: { readonly depthIn: number; readonly spanFt?: number }): HoleRulesRead {
    assertKnownOptions(member, knownOptionKeys<typeof member>({ depthIn: true, spanFt: true }), "structural.woodHoleRules");
    return holeRulesOf(elementsOf(ctx), values, member);
  },
};
