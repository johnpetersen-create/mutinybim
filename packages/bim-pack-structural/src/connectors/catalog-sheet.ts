// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { inUnitSystem, printableCalcText as print } from "../calc-words";
import { comparedOn } from "../catalog-source";
import { catalogIssue, catalogUses, connectorCatalogs, isConnectorCatalog, readConnectorCatalog } from "./connector-catalog";
import { capacityWords, fastenerWords, rangeWords } from "./connector-words";
import { isConnectorSet, readConnectorSettings } from "./connector-settings";
import { compareConnectors, connectorSetOf, type ConnectorComparisonRow } from "./connectors-from-model";

/** `struct.connector_catalog`: what a catalog holds and who uses it. `struct.connector_comparison`: every product tried on each connection of a set. */
export const CONNECTOR_CATALOG_SHEET_ID = "struct.connector_catalog";
export const CONNECTOR_COMPARISON_SHEET_ID = "struct.connector_comparison";
const HOW = { typed_from_document: "typed from the document by the engineer", file_from_maker: "a file the maker supplied", licensed_dataset: "a licensed dataset" } as const;

export function connectorCatalogSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!el || !isConnectorCatalog(el)) return { refused: "Pick a connector catalog for this block." };
  const { catalog, problems } = readConnectorCatalog(el);
  if (!catalog) return { refused: `Connector catalog ${el.id} can't be read: ${problems.join("; ")}.` };
  const { source } = catalog;
  const names = Object.keys(catalog.records).sort((a, b) => a.localeCompare(b));
  const uses = catalogUses(model.elements, el.id, isConnectorSet);
  const limits = (name: string) => {
    const r = catalog.records[name];
    return [r?.limits?.skewDeg === undefined ? "" : `skew ${r.limits.skewDeg} deg`, r?.limits?.slopeDeg === undefined ? "" : `slope ${r.limits.slopeDeg} deg`, r?.limits?.service?.length === 0 ? "no permitted service" : r?.limits?.service?.join(", ") ?? "", ...(r?.restrictions ?? [])].filter(Boolean).join("; ") || "none stated";
  };
  return {
    template: CONNECTOR_CATALOG_SHEET_ID,
    title: `Connector catalog ${el.id}: ${print(source.maker)}, ${print(source.document)}, ${print(source.revision)}`,
    inputs: [{ key: "records", label: "Records entered", unit: "1", bind: { from: "typed", value: names.length }, basis: HOW[source.obtained.how] }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: `${print(source.document)}, ${print(source.revision)}`, note: `Values are as entered: ${print(source.obtained.statement)}.${source.validUntil ? ` The document gives ${print(source.validUntil)} as its last date.` : ""}${source.supersededBy ? ` SUPERSEDED BY ${print(source.supersededBy)}.` : ""} Compare them with the document itself.` },
      { section: "Use", note: "A capacity is used only at the load duration, basis and wood it is published for. None is scaled, converted or read between." },
    ],
    sections: [
      { title: "Records (as entered)", headers: ["Model", "Capacities", "Fasteners", "Takes, and its limits", "Compared"], rows: names.map((name) => {
        const r = catalog.records[name];
        return r ? [`${print(name)}, ${r.use.join(", ").replace(/_/g, " ")}`, print(capacityWords(r)), print(fastenerWords(r.fasteners)), `${rangeWords(r.fits)}; ${print(limits(name))}`, `${comparedOn(r.verification) ?? "NOT COMPARED"}${r.page ? `, ${print(r.page)}` : ""}`] : [name];
      }) },
      { title: "Copied into", headers: ["Set", "Product", "Model", "Connections", "Against this catalog"], rows: uses.length ? uses.map((u) => {
        const set = model.elements[u.set];
        const p = set ? readConnectorSettings(set).settings.library[u.product] : undefined;
        return [u.set, print(u.product), print(u.model), u.connections.join(", ") || "none", print((p && catalogIssue(model.elements, u.product, p)?.message) ?? "same as the record")];
      }) : [["-", "none", "-", "-", "-"]] },
    ],
    result: { key: "records", label: "Records entered (a transcription, not a rating by this program)" },
  };
}

/** At most this many products a connection prints: those that pass first. */
const SHOWN = 8;
/** Why a product doesn't pass, without the place and the model its row already gives. */
const reason = (r: ConnectorComparisonRow): string => {
  const why = r.why[0] ?? "not checked";
  const from = why.indexOf(`: ${r.model} `);
  const said = from < 0 ? why : why.slice(from + r.model.length + 3);
  return said.length > 160 ? `${said.slice(0, 157)}...` : said;
};
const comparisonRow = (r: ConnectorComparisonRow, units: ReturnType<typeof unitSystemOf>): string[] => {
  const g = r.governing;
  return [
    `${print(r.model)}, ${r.productId === null ? "catalog only" : r.productId === r.model ? "in library" : `in library as ${print(r.productId)}`}`,
    g ? `${Math.round(g.demand.lb)} lb ${g.demand.direction}, ${print(g.demand.name)}, on ${g.capacity ? `${g.capacity} lb` : "none stated"}` : "-", g?.ratio != null ? g.ratio.toFixed(2) : "-",
    String(r.product.fasteners.reduce((n, f) => n + f.count, 0) || "-"), r.fits ? "PASSES" : print(inUnitSystem(reason(r), units)),
  ];
};

export function connectorComparisonSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const read = el && isConnectorSet(el) ? connectorSetOf(model.elements, el, units) : null;
  if (!el || !read) return { refused: "Pick a wood connector set for this block." };
  const tried = read.connections.map((c) => ({ c, rows: compareConnectors(model.elements, el, c.id, undefined, units) ?? [] }));
  return {
    template: CONNECTOR_COMPARISON_SHEET_ID,
    title: `Connectors compared ${el.id}`,
    inputs: [{ key: "tried", label: "Product and connection pairs tried", unit: "1", bind: { from: "typed", value: tried.reduce((n, t) => n + t.rows.length, 0) }, basis: "the set's library and the project's catalogs" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "How products are compared", note: "Each is tried on every place of the connection with that place's own demands, sizes, skew, slope and wood. Those that pass come first, the most used first. The order is not a recommendation: price, stock and ease of installation are not in the model." },
      { section: "Choosing", note: "Nothing here is chosen. A catalog's record is copied into the set's library, then chosen, each by its own step." },
    ],
    sections: [
      ...tried.map(({ c, rows }) => ({ title: `Products tried on ${c.id}`, headers: ["Product", "Load on capacity", "Ratio", "Fasteners", "Result"], rows: [
        ...rows.slice(0, SHOWN).map(r => comparisonRow(r, units)), ...(rows.length > SHOWN ? [[`and ${rows.length - SHOWN} more`, "", "", "", ""]] : []),
      ] })),
      { title: "Chosen now", headers: ["Mark", "Product", "Status", "Choice"], rows: read.connections.map((c) => [c.id, print(c.product?.model ?? "NOT CHOSEN"), c.status.replace(/_/g, " "), c.choice]) },
    ],
    result: { key: "tried", label: "Pairs tried (a comparison, not a choice)" },
  };
}

export const CONNECTOR_CATALOG_SHEET: CalcSheetTemplateRow = { id: CONNECTOR_CATALOG_SHEET_ID, label: "Connector catalog records and uses", discipline: "structure", subjectKinds: ["component"], build: (model, request) => connectorCatalogSheetSpec(model, request) };
export const CONNECTOR_COMPARISON_SHEET: CalcSheetTemplateRow = { id: CONNECTOR_COMPARISON_SHEET_ID, label: "Wood connectors compared", discipline: "structure", subjectKinds: ["component"], build: (model, request) => connectorComparisonSheetSpec(model, request) };
export const CONNECTOR_CATALOG_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: CONNECTOR_CATALOG_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isConnectorCatalog(el)) return false;
    out.add(el.id);
    for (const u of catalogUses(elements, id, isConnectorSet)) { const set = elements[u.set]; if (set) out.add(set.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isConnectorCatalog(elements[id]) && isConnectorSet(candidate),
};
export const CONNECTOR_COMPARISON_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: CONNECTOR_COMPARISON_SHEET_ID,
  collect(elements, id, out, opts) {
    if (opts?.calc !== CONNECTOR_COMPARISON_SHEET_ID) return false;
    const el = elements[id];
    if (!el || !isConnectorSet(el)) return false;
    out.add(el.id);
    for (const dep of connectorSetOf(elements, el)?.dependsOn ?? []) { const read = elements[dep]; if (read) out.add(read.id); }
    for (const c of connectorCatalogs(elements)) out.add(c.id);
    return true;
  },
  couldRead: (elements, id, candidate, opts) => opts?.calc === CONNECTOR_COMPARISON_SHEET_ID && isConnectorSet(elements[id]) && isConnectorCatalog(candidate),
};
