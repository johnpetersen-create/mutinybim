// SPDX-License-Identifier: Apache-2.0
import {
  describeLayoutBasis, elementsOfKind, formScheduleSupport, layoutBasisOf, layoutCoordinateText,
  layoutPointProblems, layoutPointToSite, readLayoutPoints, type FormScheduleDef, type FormTemplate,
} from "@permitzip/bim-kernel";

const template: FormTemplate = {
  name: "Layout points", title: "Layout points", header: { columns: 1, fields: [] }, notes: [],
  body: { layout: "rows", columns: [
    // The point name is the field key. Leave room for the suffix that distinguishes neighbouring holes.
    { heading: "POINT", value: "{name}", widthMm: 70 },
    { heading: "CODE", value: "{code}", widthMm: 14 },
    { heading: "NORTHING", value: "{northing}", widthMm: 33 },
    { heading: "EASTING", value: "{easting}", widthMm: 33 },
    { heading: "ELEV.", value: "{elevation}", widthMm: 30 },
  ] },
};

/** Re-evaluate against each revision, including the current survey basis.
 * Store only a level binding and the column template on the schedule. */
export const LAYOUT_POINTS_FORM: FormScheduleDef = {
  kind: "architecture.layout_points", label: template.name, template, boundTo: "level",
  subjects: model => elementsOfKind(model.elements, "level").map(({ id, name }) => ({ id, name })),
  readOnlyHint: "Edit the grid, wall opening, run support, slab above or survey basis to change its coordinates.",
  evaluate(model, def) {
    const level = def.elementId ? model.elements[def.elementId] : undefined;
    const problem = (reason: string) => formScheduleSupport.empty(def, "LAYOUT POINTS", reason);
    if (level?.kind !== "level") return problem("Select a level for the points.");
    const found = layoutBasisOf(model);
    if ("problem" in found) return problem(found.problem);
    const sel = def.layoutPoints;
    const { points } = readLayoutPoints(
      model,
      sel
        ? {
            levelId: level.id,
            ...(sel.gridIntersections ? { gridIntersections: true } : {}),
            ...(sel.sleeves ? { sleeves: true } : {}),
            ...(sel.floorSleeves ? { floorSleeves: true } : {}),
            ...(sel.columnCenters ? { columnCenters: sel.columnCenters } : {}),
            ...(sel.wallCorners ? { wallCorners: sel.wallCorners } : {}),
            ...(sel.parts ? { parts: sel.parts } : {}),
            ...(sel.anchors ? { anchors: sel.anchors } : {}),
            ...(sel.bounds ? { bounds: sel.bounds } : {}),
          }
        : { levelId: level.id, gridIntersections: true, sleeves: true, anchors: true },
    );
    const error = layoutPointProblems(points)[0];
    if (error) return problem(error);
    const rows = points.map(p => {
      const site = layoutPointToSite(found.basis, p);
      const cells: Readonly<Record<string, string>> = {
        name: p.name.trim(), code: p.code,
        northing: layoutCoordinateText(site.northing), easting: layoutCoordinateText(site.easting),
        elevation: layoutCoordinateText(site.elevation),
      };
      return { ids: p.sourceIds, value: (key: string) => cells[key] ?? "" };
    });
    const form = formScheduleSupport.listForm(model, def, rows);
    const useTwoCols = sel ? (sel.columns ?? 2) === 2 && rows.length > 1 : true;
    const basisText = describeLayoutBasis(found.basis);
    const rev = "revision" in model && typeof (model as { readonly revision?: unknown }).revision === "number"
      ? (model as { readonly revision: number }).revision
      : undefined;
    const footer = sel && sel.includeRevision !== false && rev !== undefined ? `Rev ${rev} · ${basisText}` : basisText;
    return {
      ...form,
      title: `${form.title} — ${level.name} (${found.basis.linearUnit})`,
      footer,
      grid: useTwoCols ? formScheduleSupport.twoColumnList(form.grid) : form.grid,
    };
  },
};
