// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  adoptedProduct, catalogChanges, catalogIssue, catalogUses, compareConnectors, CONNECTOR_CATALOG_CATEGORY, CONNECTOR_CATALOG_CLASS, capacityWords, fastenerWords, connectorCatalogs, connectorCatalogValues, connectorRecordsFromCsv, connectorRecordsToCsv, comparedOn, connectorSettingValues, isConnectorCatalog, isConnectorSet, readConnectorCatalog, readConnectorSettings,
  type CatalogChange, type ConnectorCatalog, type ConnectorCatalogSource, type ConnectorRecords, type RefusedRecord,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.connectorRecords / connectorCatalog / connectorCatalogChanges /
 * connectorCatalogs / compareConnectors / adoptConnector: a manufacturer's
 * connector document as a project's own records.
 *
 * The engineer types the records, or gives a table the project has the right
 * to use; no values come with the kit. A connector set copies a record into
 * its library (adoptConnector) before it can be chosen, so a new revision of
 * a document never changes a design by itself.
 */

export interface ConnectorCatalogSpec {
  readonly source: ConnectorCatalogSource;
  readonly records: ConnectorRecords;
  /** The level it stands on. Needed for a new one. */
  readonly level?: string;
  /** Rewrite this catalog; leave out to create one. */
  readonly id?: string;
}
export interface ConnectorCatalogInfo {
  readonly id: string;
  readonly source: ConnectorCatalogSource | null;
  readonly records: ConnectorRecords;
  readonly problems: readonly string[];
  readonly uses: readonly { readonly set: string; readonly product: string; readonly model: string; readonly connections: readonly string[]; readonly issue: string | null }[];
}
export interface ConnectorCatalogChangeInfo extends CatalogChange {
  /** The connections, as set/connection, that use a copy of it. */
  readonly affects: readonly string[];
}
export interface ConnectorComparisonInfo {
  /** Its name in the set's library; null when it is only in a catalog. */
  readonly product: string | null;
  readonly catalog: string | null;
  readonly model: string;
  readonly maker: string | null;
  readonly revision: string | null;
  readonly fits: boolean;
  readonly worst: number | null;
  readonly governing: string | null;
  readonly fasteners: number;
  readonly why: readonly string[];
}

export interface ConnectorProductFilter {
  readonly catalogs?: readonly string[];
  /** joist_hanger, hold_down and the rest: any of these. */
  readonly use?: ConnectorUse | readonly ConnectorUse[];
  /** Words in the model, maker, fasteners or restrictions: all of them. */
  readonly text?: string;
  /** Actual sizes it has to take, inches. A record that gives no range for one is left out. */
  readonly fits?: { readonly widthIn?: number; readonly depthIn?: number; readonly ontoIn?: number };
  /** A capacity stated in this direction of at least this much, on this basis. */
  readonly atLeast?: { readonly direction: ConnectorDirection; readonly lb: number; readonly basis: "asd" | "lrfd" };
  /** Only records compared with their document. */
  readonly compared?: boolean;
}
export interface ConnectorProductInfo {
  readonly catalog: string; readonly model: string; readonly maker: string; readonly document: string; readonly revision: string; readonly validUntil: string | null;
  readonly record: ConnectorRecords[string];
  readonly words: string;
  readonly comparedOn: string | null;
  readonly superseded: boolean;
}
type ConnectorUse = ConnectorRecords[string]["use"][number];
type ConnectorDirection = ConnectorRecords[string]["capacities"][number]["direction"];

const SPEC = knownOptionKeys<ConnectorCatalogSpec>({ source: true, records: true, level: true, id: true });
const FILTER = knownOptionKeys<ConnectorProductFilter>({ catalogs: true, use: true, text: true, fits: true, atLeast: true, compared: true });
const FITS = knownOptionKeys<NonNullable<ConnectorProductFilter["fits"]>>({ widthIn: true, depthIn: true, ontoIn: true });
const AT_LEAST = knownOptionKeys<NonNullable<ConnectorProductFilter["atLeast"]>>({ direction: true, lb: true, basis: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };

function catalogAt(ctx: ScriptContext, call: string, id: string): { readonly el: BimElement; readonly catalog: ConnectorCatalog } {
  const el = elementsOf(ctx)[id];
  if (!el || !isConnectorCatalog(el)) return fail(call, `there is no connector catalog ${id}. Read components in the script's reads.`);
  const { catalog, problems } = readConnectorCatalog(el);
  return catalog ? { el, catalog } : fail(call, `${id} can't be read: ${problems.join("; ")}.`);
}
function setAt(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isConnectorSet(el) ? el : fail(call, `there is no wood connector set ${id}. Read components in the script's reads.`);
}
const checked = (call: string, spec: Pick<ConnectorCatalogSpec, "source" | "records">) => {
  const encoded = connectorCatalogValues({ source: spec.source, records: spec.records });
  return "refused" in encoded ? fail(call, encoded.refused) : encoded.values;
};

export const connectorCatalog = {
  /**
   * Read connector records from a CSV table's text: one row for each capacity. A column it doesn't know refuses the
   * file; a record with anything wrong is left out whole and listed in refused with its row and the reason.
   */
  connectorRecords(_ctx: ScriptContext, csv: string): { readonly records: ConnectorRecords; readonly refused: readonly RefusedRecord[] } {
    const r = connectorRecordsFromCsv(csv);
    return "refusedFile" in r ? fail("structural.connectorRecords", r.refusedFile) : r;
  },

  /** A catalog's records as the CSV text connectorRecords reads. leftOut names what a record holds that has no column. */
  connectorRecordsCsv(ctx: ScriptContext, id: string): { readonly csv: string; readonly leftOut: readonly { readonly model: string; readonly what: string }[] } {
    return connectorRecordsToCsv(catalogAt(ctx, "structural.connectorRecordsCsv", id).catalog.records);
  },

  /** Search the connector catalogs by use, words, the sizes a product takes, a least stated capacity, or whether the values were compared with their document. */
  findConnectors(ctx: ScriptContext, filter: ConnectorProductFilter = {}): ConnectorProductInfo[] {
    const call = "structural.findConnectors";
    assertKnownOptions(filter, FILTER, call);
    if (filter.fits) assertKnownOptions(filter.fits, FITS, `${call} fits`);
    if (filter.atLeast) assertKnownOptions(filter.atLeast, AT_LEAST, `${call} atLeast`);
    const uses = filter.use === undefined ? null : typeof filter.use === "string" ? [filter.use] : filter.use;
    const wanted = (filter.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const takes = (range: readonly [number, number] | undefined, size: number | undefined) => size === undefined || (range !== undefined && size >= range[0] - 1e-6 && size <= range[1] + 1e-6);
    const { fits = {}, atLeast } = filter;
    return (filter.catalogs ?? connectorCatalogs(elementsOf(ctx)).map((el) => el.id)).flatMap((id) => {
      const { source, records } = catalogAt(ctx, call, id).catalog;
      return Object.entries(records).flatMap(([model, r]): ConnectorProductInfo[] => {
        const words = `${capacityWords(r)}; ${fastenerWords(r.fasteners)}`;
        const text = [model, source.maker, source.document, words, ...r.use, ...(r.restrictions ?? [])].join(" ").toLowerCase();
        const on = comparedOn(r.verification);
        const out = (uses && !r.use.some((u) => uses.includes(u))) || !wanted.every((w) => text.includes(w)) || (filter.compared === true && !on)
          || !takes(r.fits?.width, fits.widthIn) || !takes(r.fits?.depth, fits.depthIn) || !takes(r.fits?.onto, fits.ontoIn)
          || (atLeast !== undefined && (r.basis !== atLeast.basis || !r.capacities.some((c) => c.direction === atLeast.direction && c.lb >= atLeast.lb)));
        return out ? [] : [{ catalog: id, model, maker: source.maker, document: source.document, revision: source.revision, validUntil: source.validUntil ?? null, record: r, words, comparedOn: on, superseded: source.supersededBy !== undefined }];
      });
    }).sort((a, b) => a.model.localeCompare(b.model) || a.catalog.localeCompare(b.catalog));
  },

  /** State a catalog of one manufacturer's document: the document and its revision, how the project came by its values and may use them, and its records. With the id of a catalog, rewrites it. Returns its id. */
  connectorCatalog(ctx: ScriptContext, spec: ConnectorCatalogSpec): string {
    const call = "structural.connectorCatalog";
    assertKnownOptions(spec, SPEC, call);
    const values = checked(call, spec);
    const elements = elementsOf(ctx);
    if (spec.id !== undefined && elements[spec.id]) {
      if (!isConnectorCatalog(elements[spec.id])) fail(call, `${spec.id} is not a connector catalog.`);
      ctx.edit({ type: "set_element_values", elementIds: [spec.id], values });
      return spec.id;
    }
    if (!spec.level || elements[spec.level]?.kind !== "level") return fail(call, "state the level a new catalog stands on.");
    const id = spec.id ?? ctx.id("connector-catalog");
    ctx.edit({
      type: "create_element", elementId: id, levelId: spec.level, kind: "component", category: CONNECTOR_CATALOG_CATEGORY, classId: CONNECTOR_CATALOG_CLASS,
      placement: { kind: "point", position: { x: 0, y: 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** What new records would change in a catalog, before writing them: each model added, removed or changed, its capacities that go down, and the connections that use a copy of it. It writes nothing. */
  connectorCatalogChanges(ctx: ScriptContext, id: string, next: { readonly source: ConnectorCatalogSource; readonly records: ConnectorRecords }): ConnectorCatalogChangeInfo[] {
    const call = "structural.connectorCatalogChanges";
    assertKnownOptions(next, knownOptionKeys<typeof next>({ source: true, records: true }), call);
    const { catalog } = catalogAt(ctx, call, id);
    checked(call, next);
    const uses = catalogUses(elementsOf(ctx), id, isConnectorSet);
    return catalogChanges(catalog, next).map((c) => ({ ...c, affects: uses.filter((u) => u.model === c.model).flatMap((u) => u.connections.map((x) => `${u.set}/${x}`)) }));
  },

  /** Every connector catalog in the model: its document, its records, and the sets that hold copies, with what is out of date. */
  connectorCatalogs(ctx: ScriptContext): ConnectorCatalogInfo[] {
    const elements = elementsOf(ctx);
    return connectorCatalogs(elements).map((el) => {
      const { catalog, problems } = readConnectorCatalog(el);
      return {
        id: el.id, source: catalog?.source ?? null, records: catalog?.records ?? {}, problems,
        uses: catalogUses(elements, el.id, isConnectorSet).map((u) => {
          const set = elements[u.set];
          const p = set ? readConnectorSettings(set).settings.library[u.product] : undefined;
          return { ...u, issue: p ? catalogIssue(elements, u.product, p)?.message ?? null : null };
        }),
      };
    });
  },

  /** Try the set's library and the catalogs' records side by side on one connection: those that pass first, each with its governing load, its fasteners and why it doesn't pass. It copies and chooses none. */
  compareConnectors(ctx: ScriptContext, id: string, connection: string, options: { readonly catalogs?: readonly string[] } = {}): ConnectorComparisonInfo[] {
    const call = "structural.compareConnectors";
    assertKnownOptions(options, knownOptionKeys<typeof options>({ catalogs: true }), call);
    const set = setAt(ctx, call, id);
    for (const c of options.catalogs ?? []) catalogAt(ctx, call, c);
    const rows = compareConnectors(elementsOf(ctx), set, connection, options.catalogs, unitsOf(ctx)) ?? fail(call, `${id} has no connection ${connection}.`);
    return rows.map((r) => ({
      product: r.productId, catalog: r.catalog, model: r.model, maker: r.product.maker ?? null, revision: r.product.revision ?? null, fits: r.fits, worst: r.worst === null ? null : Math.round(r.worst * 100) / 100,
      governing: r.governing ? `${r.governing.demand.name}: ${Math.round(r.governing.demand.lb)} lb ${r.governing.demand.direction}, ${r.governing.how}` : null, fasteners: r.product.fasteners.reduce((n, f) => n + f.count, 0), why: r.why,
    }));
  },

  /**
   * Copy a catalog's record into a set's library, so it can be chosen. It chooses nothing. A name already in the
   * library is refused unless replace is true; connections that use it then read as stale until they are chosen again.
   * Returns its name there.
   */
  adoptConnector(ctx: ScriptContext, id: string, record: { readonly catalog: string; readonly model: string; readonly as?: string; readonly replace?: boolean }): string {
    const call = "structural.adoptConnector";
    assertKnownOptions(record, knownOptionKeys<typeof record>({ catalog: true, model: true, as: true, replace: true }), call);
    const set = setAt(ctx, call, id);
    const { catalog } = catalogAt(ctx, call, record.catalog);
    const product = adoptedProduct(record.catalog, catalog, record.model) ?? fail(call, `${record.catalog} has no record ${record.model}. It has ${Object.keys(catalog.records).slice(0, 12).join(", ") || "none"}.`);
    const { settings, problems } = readConnectorSettings(set);
    if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
    const name = record.as ?? record.model;
    const had = settings.library[name];
    if (had && record.replace !== true) fail(call, `${id} already has a product ${name}. Give another name in as, or replace: true.`);
    // What was said of the old record's conditions says nothing of new ones.
    const same = JSON.stringify(had?.restrictions ?? []) === JSON.stringify(product.restrictions ?? []);
    const connections = settings.connections.map((c) => { const { restrictionsMet, ...rest } = c; return restrictionsMet && (same || restrictionsMet.product !== name) ? c : rest; });
    const encoded = connectorSettingValues({ ...settings, library: { ...settings.library, [name]: product }, connections });
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [set.id], values: encoded.values });
    return name;
  },
};
