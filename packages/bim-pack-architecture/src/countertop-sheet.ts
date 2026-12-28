// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, isProjectAssetRef, lengthText, materialIn, projectMaterialRecordId, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { measure, measureIn } from "@permitzip/bim-units";
import { countertopLimitProblem, countertopReports, COUNTERTOP_KIND, type CountertopOptions } from "./countertop";

/** `architecture.countertops` as a live block: each top's size, cutouts and what doesn't fit, read each time the sheet draws. */
export const COUNTERTOP_SHEET_ID = "architecture.countertops";
const KEYS: readonly string[] = ["ids", "maxReachMm", "minStripMm"];

export function countertopSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (unknown.length > 0) return { refused: `The countertop list takes ${KEYS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (o.ids !== undefined && typeof o.ids !== "string") return { refused: "ids must be countertop ids with commas between." };
  const problem = countertopLimitProblem({ maxReachMm: o.maxReachMm, minStripMm: o.minStripMm });
  if (problem) return { refused: problem };
  const ids = [...new Set([...(request.subjectId ? [String(request.subjectId)] : []), ...(typeof o.ids === "string" ? o.ids.split(",").map((x) => x.trim()).filter((x) => x !== "") : [])])];
  const options: CountertopOptions = {
    ...(ids.length > 0 ? { ids } : {}), ...(typeof o.maxReachMm === "number" ? { maxReachMm: o.maxReachMm } : {}), ...(typeof o.minStripMm === "number" ? { minStripMm: o.minStripMm } : {}),
  };
  const tops = countertopReports(model, options);
  if ("refused" in tops) return tops;
  if (tops.length === 0) return { refused: "There is no countertop in this model." };
  const units = unitSystemOf(model);
  const long = (mm: number): string => lengthText(mm, units);
  const area = (m2: number): string => (units === "imperial" ? `${measureIn(measure("area", m2, "m2"), "ft2").toFixed(1)} sq ft` : `${m2.toFixed(2)} m²`);
  const nameOf = (id: string): string => { const el = model.elements[id]; const mark = el && "mark" in el && typeof el.mark === "string" ? el.mark.trim() : ""; const label = el?.kind === "component" ? el.typeName?.trim() : ""; return mark || label || id; };
  const name = (t: (typeof tops)[number]): string => t.mark ?? t.id;
  // The material name comes from the project catalog even when the top stays unchanged.
  const materialReads = (id: string | null): ElementId[] => {
    if (!id) return [];
    const ref = id.trim();
    return isProjectAssetRef(ref) ? [asElementId(id), projectMaterialRecordId(ref)] : [asElementId(id)];
  };
  const rows = tops.flatMap((t) => t.problems.map((p) => [name(t), p.message]));
  return {
    template: COUNTERTOP_SHEET_ID,
    title: "Countertops",
    inputs: [
      { key: "tops", label: "Countertops", unit: "1", bind: { from: "typed", value: tops.length }, basis: `${area(tops.reduce((sum, t) => sum + t.areaM2, 0))} after cutouts` },
      { key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: rows.length }, basis: rows.length === 0 ? "nothing found" : "see below" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [{ section: "Read from", note: "The tops, the casework under them and what stands in them. Seams, edge finish, backsplash and strength aren't covered." }],
    sections: [
      { title: "Tops", headers: ["Top", "Material", "Thick", "Height", "Area", "Outer edge"], rows: tops.map((t) => [name(t), t.materialId === null ? "Not given" : materialIn(model.elements, t.materialId)?.name ?? t.materialId, long(t.thicknessMm), long(t.heightMm), area(t.areaM2), long(t.outerEdgeMm)]) },
      { title: "What holds it", headers: ["Top", "Casework under it", "Not over casework", "Furthest from it"], rows: tops.map((t) => [name(t), String(t.onIds.length), area(t.unsupportedM2), t.furthestMm === null ? "Nothing under it" : long(t.furthestMm)]) },
      ...(tops.some((t) => t.cutouts.length > 0) ? [{ title: "Cutouts", headers: ["Top", "No.", "Size", "Narrowest strip", "Holds"], rows: tops.flatMap((t) => t.cutouts.map((c, i) => [name(t), String(i + 1), `${long(c.lengthMm)} x ${long(c.widthMm)}`, long(c.stripMm), c.itemIds.map(nameOf).join(", ") || "Nothing"])) }] : []),
      ...(rows.length > 0 ? [{ title: "To sort out", headers: ["Top", "What"], rows }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>(tops.flatMap((t) => [t.id, t.levelId, ...t.onIds, ...t.standingIds, ...t.cutouts.flatMap((c) => c.itemIds), ...t.problems.flatMap((p) => p.ids), ...materialReads(t.materialId)]))],
  };
}

export const COUNTERTOP_SHEET: CalcSheetTemplateRow = {
  id: COUNTERTOP_SHEET_ID,
  label: "Countertops",
  discipline: "architecture",
  build: (model, request) => countertopSheetSpec(model, request),
  // A cabinet, sink or top added later has no id to watch yet.
  additionalReads: () => (el: BimElement) => isLiveElement(el) && (el.kind === "part" || el.kind === "component" || el.kind === COUNTERTOP_KIND),
};
