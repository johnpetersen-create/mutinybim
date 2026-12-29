// SPDX-License-Identifier: Apache-2.0
/**
 * Which product in a supplied catalog each component of a takeoff is. A person picks: a lone candidate is offered, never
 * taken. The catalogs are the caller's. Nothing is downloaded or priced here.
 */
import { canonicalBytes } from "../authorship/canonical";
import { sha384Digest } from "../authorship/sha384";
import { procurementLabel } from "../cost/procurement-label";
import type { LayerTakeoffLine } from "./layer-takeoff";

/** Framing needs a product pick, but only solid layers contribute net material area. */
export function catalogLayerMaterials(lines: readonly Pick<LayerTakeoffLine, "space" | "materialId" | "material" | "areaM2">[]): ReadonlyMap<string, { readonly name: string | null; readonly areaM2: number | null }> {
  const materials = new Map<string, { name: string | null; areaM2: number | null }>();
  for (const line of lines) {
    if (line.space === "cavity") continue;
    const previous = materials.get(line.materialId)?.areaM2 ?? null;
    const areaM2 = line.space === "solid" ? (previous ?? 0) + line.areaM2 : previous;
    materials.set(line.materialId, { name: line.material, areaM2 });
  }
  return materials;
}

export interface ProductRecord {
  /** The product's own number in that catalog. */
  readonly id: string;
  readonly name?: string;
  /** The components it can be, by id: a layer's material, or a paint recipe's product. */
  readonly fits: readonly string[];
}

export interface ProductCatalog {
  readonly id: string;
  readonly revision: string;
  /** Where it came from: a file, a page or a supplier. */
  readonly source: string;
  readonly records: readonly ProductRecord[];
}

export interface CatalogPick {
  readonly component: string;
  readonly catalog: string;
  readonly record: string;
  /** The catalog revision it was picked from. */
  readonly revision: string;
}

/**
 * chosen: the pick is there, at the revision it was picked from, and says it fits. revision_changed: the catalog has moved on.
 * doesnt_fit: the record doesn't list this component. not_found: that catalog or record wasn't given.
 * to_choose: nothing is picked, and `candidates` fit. missing: nothing is picked and nothing fits.
 */
export type CatalogMatchStatus = "chosen" | "revision_changed" | "doesnt_fit" | "not_found" | "to_choose" | "missing";

/** One line of a catalog, in the form a procurement plan cites its sources. */
export interface CatalogCitation {
  readonly id: string;
  readonly revision: string;
  readonly digest: string;
  readonly sourceLine: string;
}

export interface CatalogMatch {
  readonly component: string;
  readonly status: CatalogMatchStatus;
  readonly pick: CatalogPick | null;
  /** The picked record's name and its catalog's source, where the record was found. */
  readonly record: { readonly name: string | null; readonly from: string; readonly citation: CatalogCitation } | null;
  /** Records that say they fit, in catalog order. */
  readonly candidates: readonly { readonly catalog: string; readonly record: string; readonly name: string | null }[];
}

export interface CatalogMatchReport {
  readonly matches: readonly CatalogMatch[];
  /** Picks for components nothing here uses. */
  readonly unusedPicks: readonly CatalogPick[];
  /** Every component is chosen. */
  readonly complete: boolean;
}

/** Throws a `RangeError` saying which input is wrong. */
export function matchCatalogs(components: readonly string[], catalogs: readonly ProductCatalog[], picks: readonly CatalogPick[]): CatalogMatchReport {
  const once = (ids: readonly string[], what: string): void => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) throw new RangeError(`${id} is ${what} twice.`);
      seen.add(id);
    }
  };
  const said = (value: string, what: string): void => {
    if (value.trim() === "") throw new RangeError(`${what} is blank.`);
  };
  once(catalogs.map((c) => c.id), "given as a catalog");
  once(picks.map((p) => p.component), "picked for");
  // A citation is read by procurement, which takes only these labels. Say which value, as given, is the trouble.
  const label = (value: string, what: string): void => {
    if (!procurementLabel.safeParse(value).success) throw new RangeError(`${what} ${JSON.stringify(value)} can't be cited: use 1 to 240 characters, with no space at either end and no control characters.`);
  };
  for (const c of catalogs) {
    said(c.id, "A catalog's id");
    label(c.id, "The catalog id");
    said(c.revision, `${c.id}: the revision`);
    label(c.revision, `${c.id}: the revision`);
    said(c.source, `${c.id}: the source`);
    for (const r of c.records) {
      said(r.id, `${c.id}: the record id`);
      label(r.id, `${c.id}: the record id`);
      for (const component of r.fits) said(component, `${c.id}, ${r.id}: a component`);
    }
    once(c.records.map((r) => r.id), `in ${c.id}`);
  }
  for (const component of components) said(component, "A component id");
  for (const pick of picks) {
    said(pick.component, "A picked component");
    said(pick.catalog, "A picked catalog");
    said(pick.record, "A picked record");
    said(pick.revision, "A picked revision");
  }
  // A caller may store picks beside a catalog. Cite only the supplied catalog itself.
  const books = new Map(catalogs.map(({ id, revision, source, records }) => {
    const catalog = { id, revision, source, records };
    return [id, { catalog, records: new Map(records.map((r) => [r.id, r])), digest: sha384Digest(canonicalBytes(catalog)) }];
  }));
  const fitting = new Map<string, CatalogMatch["candidates"][number][]>();
  for (const c of catalogs) for (const r of c.records) for (const component of new Set(r.fits)) {
    const candidates = fitting.get(component) ?? [];
    candidates.push({ catalog: c.id, record: r.id, name: r.name ?? null });
    fitting.set(component, candidates);
  }
  const pickOf = new Map(picks.map((p) => [p.component, p]));
  const used = new Set(components);
  const matches = [...used].map((component): CatalogMatch => {
    const pick = pickOf.get(component) ?? null, candidates = fitting.get(component) ?? [];
    if (!pick) return { component, status: candidates.length > 0 ? "to_choose" : "missing", pick, record: null, candidates };
    const book = books.get(pick.catalog), found = book?.records.get(pick.record);
    if (!book || !found) return { component, status: "not_found", pick, record: null, candidates };
    const { id, revision, source } = book.catalog;
    const status = revision !== pick.revision ? "revision_changed" : found.fits.includes(component) ? "chosen" : "doesnt_fit";
    return { component, status, pick, record: { name: found.name ?? null, from: source, citation: { id, revision, digest: book.digest, sourceLine: found.id } }, candidates };
  });
  return { matches, unusedPicks: picks.filter((p) => !used.has(p.component)), complete: matches.every((m) => m.status === "chosen") };
}
