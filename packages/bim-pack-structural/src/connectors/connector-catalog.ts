// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { catalogSourceSchema, catalogVerificationSchema, comparedOn, type CatalogSource } from "../catalog-source";
import { inputDigest, jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";
import { connectorProductSchema, productProblem, readConnectorSettings, type ConnectorProduct } from "./connector-settings";

/**
 * A connector catalog: the records taken from one manufacturer's document.
 *
 * A `component` of class `struct.connector_catalog` holds which document it
 * is (maker, title, number, revision), how the project came to have its
 * values and may use them, and one record per product. A connector set never
 * reads a catalog's values directly: a record is copied into the set's own
 * library (`adoptedProduct`), with the record's digest, so a later revision
 * of the document changes no design by itself and shows as a finding.
 *
 * No manufacturer's values come with this file, and none is fetched.
 */

type Elements = Readonly<Record<string, BimElement>>;
export const CONNECTOR_CATALOG_CLASS = "struct.connector_catalog";
export const CONNECTOR_CATALOG_CATEGORY = "connector_catalog";

const catalogSource = catalogSourceSchema;
export type ConnectorCatalogSource = CatalogSource;
/** What a record states: a product less what its document says for all of them. */
const record = connectorProductSchema.omit({ origin: true, maker: true, model: true, source: true, revision: true, from: true }).extend({ verification: catalogVerificationSchema.optional() });
export type ConnectorRecord = z.infer<typeof record>;
export type ConnectorRecords = Readonly<Record<string, ConnectorRecord>>;
const model = z.string().trim().min(1).max(60);

const SOURCE: JsonField<ConnectorCatalogSource> = {
  key: "struct.catalog_source", max: 800, label: "Source document", property: "Source", schema: catalogSource,
  description: "JSON: { maker, document, revision, validUntil?, obtained: { how (typed_from_document | file_from_maker | licensed_dataset), statement }, supersededBy? }.",
};
const RECORDS: JsonField<Record<string, ConnectorRecord>> = {
  key: "struct.catalog_records", max: 12000, label: "Records", property: "Records", schema: z.record(model, record),
  description: "JSON object by the maker's model number, each a product of a connector library without its origin, maker, model, source and revision.",
};
export const connectorCatalogParameters = (): PackParameterSet["parameters"] => jsonParameters([SOURCE, RECORDS], { classId: CONNECTOR_CATALOG_CLASS, group: "Connector catalog", pset: "MutinyBIM_ConnectorCatalog" });
export const isConnectorCatalog = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === CONNECTOR_CATALOG_CLASS;
export const connectorCatalogs = (elements: Elements): BimElement[] => elementsOfKind(elements, "component").filter(isConnectorCatalog).sort((a, b) => a.id.localeCompare(b.id));

export interface ConnectorCatalog { readonly source: ConnectorCatalogSource; readonly records: ConnectorRecords }

const reads = new WeakMap<BimElement, { readonly catalog: ConnectorCatalog | null; readonly problems: readonly string[] }>();
export function readConnectorCatalog(el: BimElement): { readonly catalog: ConnectorCatalog | null; readonly problems: readonly string[] } {
  const had = reads.get(el);
  if (had) return had;
  const problems: string[] = [];
  const source = readJson(el, SOURCE, problems);
  const records = readJson(el, RECORDS, problems);
  if (!source && !problems.length) problems.push("its source document is not stated");
  const read = { catalog: source && !problems.length ? { source, records: records ?? {} } : null, problems };
  reads.set(el, read);
  return read;
}

/** The values to store, checked, or why not. */
export function connectorCatalogValues(c: ConnectorCatalog): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const refused = writeJson(SOURCE, c.source, out) ?? writeJson(RECORDS, { ...c.records }, out);
  if (refused) return { refused: refused.startsWith("Records would be") ? `${refused.split(";")[0] ?? refused}; at most ${RECORDS.max}. Keep the products this project may use, or put the rest in another catalog.` : refused };
  for (const [name, r] of Object.entries(c.records)) {
    const why = productProblem(r) ?? (r.capacities.length ? null : "states no capacity");
    if (why) return { refused: `record ${name} ${why}.` };
  }
  return { values: out };
}

/**
 * A record's digest, with the document it is from: a new revision is a new record even where its numbers stay. When
 * the values were compared with the document is left out, so comparing them makes no design stale.
 */
export const recordDigest = (c: ConnectorCatalog, name: string): string => inputDigest([c.source.maker, c.source.document, c.source.revision, valuesOf(c.records[name])]);
const valuesOf = (r: ConnectorRecord | undefined): Omit<ConnectorRecord, "verification"> | null => { if (!r) return null; const { verification: _v, ...rest } = r; return rest; };

/** The product a record makes in a set's library, or null when the catalog has no such record. */
export function adoptedProduct(catalogId: string, c: ConnectorCatalog, name: string): ConnectorProduct | null {
  const r = valuesOf(c.records[name]);
  return r ? { origin: "manufacturer", maker: c.source.maker, model: name, source: c.source.document, revision: c.source.revision, ...r, from: { catalog: catalogId, model: name, digest: recordDigest(c, name) } } : null;
}

export interface CatalogIssue { readonly code: string; readonly severity: "warning" | "info"; readonly message: string }

/** Whether a library's product still is what its catalog says. */
export function catalogIssue(elements: Elements, name: string, p: ConnectorProduct): CatalogIssue | null {
  if (!p.from) return null;
  const say = (code: string, message: string, severity: CatalogIssue["severity"] = "warning"): CatalogIssue => ({ code, severity, message: `Product ${name}: ${message}` });
  const el = elements[p.from.catalog];
  const c = el && isConnectorCatalog(el) ? readConnectorCatalog(el).catalog : null;
  if (!c) return say("catalog-lost", `the catalog it was copied from (${p.from.catalog}) is gone or can't be read, so its values can't be compared with their source.`);
  const now = adoptedProduct(p.from.catalog, c, p.from.model);
  if (!now) return say("catalog-dropped", `${c.source.document} (${c.source.revision}) no longer lists ${p.from.model}. Choose another product, or state its source.`);
  if (now.from?.digest !== p.from.digest) return say("catalog-revised", `its record in ${c.source.document} has changed since it was copied (was ${p.revision ?? "no revision"}, now ${c.source.revision}). Compare them, copy it again, and check each connection that uses it.`);
  if (inputDigest(sorted(now)) !== inputDigest(sorted(p))) return say("catalog-edited", `its values were changed after they were copied from ${c.source.document} (${c.source.revision}). Copy it again, or state it as the engineer's own.`);
  if (c.source.supersededBy) return say("catalog-superseded", `${c.source.document} (${c.source.revision}) is superseded by ${c.source.supersededBy}.`);
  if (!comparedOn(c.records[p.from.model]?.verification)) return say("catalog-not-compared", `the values of ${p.from.model} were not compared with ${c.source.document} (${c.source.revision}) after they were entered.`, "info");
  return null;
}

/** The same value with every object's keys in order, so two spellings of one record compare equal. */
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)]));
}

export interface CatalogChange { readonly model: string; readonly change: "added" | "removed" | "changed"; readonly fields: readonly string[]; readonly lower: readonly string[] }

/** What a new version of a catalog changes, record by record; `lower` names each capacity that goes down. */
export function catalogChanges(before: ConnectorCatalog, after: ConnectorCatalog): CatalogChange[] {
  const out: CatalogChange[] = [];
  for (const name of [...new Set([...Object.keys(before.records), ...Object.keys(after.records)])].sort((a, b) => a.localeCompare(b))) {
    const a = before.records[name];
    const b = after.records[name];
    if (!a || !b) { out.push({ model: name, change: a ? "removed" : "added", fields: [], lower: [] }); continue; }
    const text = (v: unknown) => JSON.stringify(sorted(v));
    const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== "verification" && text(Reflect.get(a, k)) !== text(Reflect.get(b, k))).sort();
    if (!fields.length) continue;
    const lower = a.capacities.flatMap((c) => {
      const now = b.capacities.find((x) => x.direction === c.direction && x.duration === c.duration && x.timeEffect === c.timeEffect && x.sg === c.sg);
      const at = `${c.direction} at ${c.duration ?? c.timeEffect}${c.sg === undefined ? "" : `, SG ${c.sg}`}`;
      return !now ? [`${at}: ${c.lb} lb, no longer given`] : now.lb < c.lb ? [`${at}: ${c.lb} to ${now.lb} lb`] : [];
    });
    out.push({ model: name, change: "changed", fields, lower });
  }
  return out;
}

export interface CatalogUse { readonly set: string; readonly product: string; readonly model: string; readonly connections: readonly string[] }

/** The set libraries that hold a copy of this catalog's records, and the connections each is on. */
export function catalogUses(elements: Elements, catalogId: string, isSet: (el: BimElement) => boolean): CatalogUse[] {
  return elementsOfKind(elements, "component").filter(isSet).sort((a, b) => a.id.localeCompare(b.id)).flatMap((el) => {
    const { settings } = readConnectorSettings(el);
    return Object.entries(settings.library).flatMap(([name, p]) => (p.from?.catalog === catalogId ? [{ set: el.id, product: name, model: p.from.model, connections: settings.connections.filter((c) => c.product === name).map((c) => c.id) }] : []));
  });
}
