// SPDX-License-Identifier: Apache-2.0
import { asElementId, hostedIds, layerSetOf, catalogLayerMaterials, layerTakeoff, matchCatalogs, projectLayerSetRecordId, projectMaterialRecordId, unitSystemOf, type CatalogMatch, type CatalogMatchStatus, type CatalogPick, type ProductRecord, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { measure, measureIn } from "@permitzip/bim-units";

/**
 * `architecture.catalog_match` as a live block: which record of one product catalog a person picked for each material in the
 * named elements' layers. It reads the elements each time the sheet draws, so a new layer shows up as one to choose for.
 */
export const CATALOG_MATCH_SHEET_ID = "architecture.catalog_match";

const OPTIONS: ReadonlySet<string> = new Set(["catalog", "records", "picks", "pickedFrom", "elementIds"]);
export const CATALOG_STATUS_WORDS: Record<CatalogMatchStatus, string> = {
  chosen: "Chosen",
  revision_changed: "Chosen from another revision",
  doesnt_fit: "The record doesn't list this material",
  not_found: "Not in this catalog",
  to_choose: "To choose",
  missing: "Nothing in this catalog fits",
};

const fields = (text: string, by: string): readonly string[] => text.split(by).map((x) => x.trim());
const rowsOf = (v: unknown): readonly string[] => (typeof v === "string" ? fields(v, ";").filter((r) => r !== "") : []);

/** A block's option holds one value, so a catalog is typed as lines of text. */
export function parseCatalogOptions(o: Readonly<Record<string, unknown>>): { readonly id: string; readonly revision: string; readonly source: string; readonly records: readonly ProductRecord[]; readonly picks: readonly CatalogPick[] } | { readonly refused: string } {
  for (const key of ["picks", "elementIds", "pickedFrom"]) {
    if (o[key] !== undefined && typeof o[key] !== "string") return { refused: `${key} must be text.` };
  }
  const [id, revision, source, ...more] = typeof o.catalog === "string" ? fields(o.catalog, "|") : [];
  if (!id || !revision || !source || more.length > 0) return { refused: 'Give the catalog as "id | revision | where it came from".' };
  const records: ProductRecord[] = [];
  for (const row of rowsOf(o.records)) {
    const [number, name, fits, ...rest] = fields(row, "|");
    if (!number || !fits || rest.length > 0) return { refused: 'Give each record as "number | name | the materials it fits", with semicolons between records and commas between materials.' };
    const materials = fields(fits, ",").filter((f) => f !== "");
    if (!materials.length) return { refused: `Give a material for ${number}.` };
    records.push({ id: number, ...(name ? { name } : {}), fits: materials });
  }
  if (records.length === 0) return { refused: "Give at least one record of the catalog." };
  const picks: CatalogPick[] = [];
  for (const row of rowsOf(o.picks)) {
    const [component, record, ...rest] = fields(row, "=");
    if (!component || !record || rest.length > 0) return { refused: 'Give each pick as "material = record number", with semicolons between.' };
    picks.push({ component, catalog: id, record, revision: typeof o.pickedFrom === "string" ? o.pickedFrom.trim() : "" });
  }
  if (picks.some((p) => p.revision === "")) return { refused: "Say which revision of the catalog the picks were made from, in pickedFrom." };
  return { id, revision, source, records, picks };
}

export function catalogMatchSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !OPTIONS.has(k));
  if (unknown.length > 0) return { refused: `Products from a catalog takes ${[...OPTIONS].join(", ")}; ${unknown.join(", ")} is not an option.` };
  const read = parseCatalogOptions(o);
  if ("refused" in read) return read;
  const elementIds = [...new Set([...(request.subjectId ? [String(request.subjectId)] : []), ...(typeof o.elementIds === "string" ? fields(o.elementIds, ",").filter((x) => x !== "") : [])])];
  if (elementIds.length === 0) return { refused: "Place this block on a wall, slab or roof, or name them in elementIds." };
  const { lines, notMeasured } = layerTakeoff(model.elements, { elementIds });
  const areas = catalogLayerMaterials(lines);
  let report: ReturnType<typeof matchCatalogs>;
  try {
    report = matchCatalogs([...areas.keys()], [read], read.picks);
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }

  const area = (m2: number | null): string => m2 === null ? "-" : (unitSystemOf(model) === "imperial" ? `${measureIn(measure("area", m2, "m2"), "ft2").toFixed(1)} sq ft` : `${m2.toFixed(2)} m²`);
  const nameOf = (id: string): string => areas.get(id)?.name ?? id;
  const open = report.matches.filter((m) => m.status !== "chosen");
  const unsettled = open.length + notMeasured.length;
  const problems = [
    ...notMeasured.map((n) => `${n.elementId} has no layers to read.`),
    ...report.unusedPicks.map((p) => `${p.record} is picked for ${p.component}, which none of these elements has.`),
  ];
  const record = (m: CatalogMatch): string => (m.pick ? [m.pick.record, m.record?.name].filter(Boolean).join(", ") : "-");
  const depends = elementIds.flatMap((id): readonly ElementId[] => {
    const el = model.elements[id];
    if (!el) return [asElementId(id)];
    const set = layerSetOf(model.elements, el);
    return [
      asElementId(id), ...[...hostedIds(model.elements, id)].map(asElementId), ...("typeId" in el && typeof el.typeId === "string" ? [asElementId(el.typeId)] : []),
      ...[set ? projectLayerSetRecordId(set.id) : null, ...(set?.layers ?? []).map((l) => projectMaterialRecordId(l.materialId))].flatMap((r) => (r && model.elements[r] ? [r] : [])),
    ];
  });
  return {
    template: CATALOG_MATCH_SHEET_ID,
    title: "Products from a catalog",
    inputs: [
      { key: "materials", label: "Materials in the layers", unit: "1", bind: { from: "typed", value: report.matches.length }, basis: `in the ${elementIds.length === 1 ? "one element" : `${elementIds.length} elements`} named` },
      { key: "open", label: "Not settled", unit: "1", bind: { from: "typed", value: unsettled }, basis: unsettled === 0 ? "each has a chosen record" : "see the table" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: `${read.id}, revision ${read.revision}`, note: `From ${read.source}. Typed in by the project and not checked against the supplier.` },
      { section: "Picks", note: "Made by a person. Nothing is picked for you, even when one record fits. No prices." },
    ],
    sections: [
      { title: "Materials", headers: ["Material", "Solid area", "Record", "Result"], rows: report.matches.map((m) => [nameOf(m.component), area(areas.get(m.component)?.areaM2 ?? null), record(m), CATALOG_STATUS_WORDS[m.status]]) },
      ...(open.some((m) => m.candidates.length > 0) ? [{ title: "Records that fit", headers: ["Material", "Record", "Name"], rows: open.flatMap((m) => m.candidates.map((c) => [nameOf(m.component), c.record, c.name ?? "-"])) }] : []),
      ...(problems.length > 0 ? [{ title: "Problems", headers: ["No.", "What"], rows: problems.map((w, i) => [String(i + 1), w]) }] : []),
    ],
    result: { key: "open", label: "Not settled" },
    reads: [...new Set(depends)],
  };
}

export const CATALOG_MATCH_SHEET: CalcSheetTemplateRow = {
  id: CATALOG_MATCH_SHEET_ID,
  label: "Products from a catalog",
  discipline: "architecture",
  build: (model, request) => catalogMatchSheetSpec(model, request),
};
