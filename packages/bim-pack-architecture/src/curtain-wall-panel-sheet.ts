// SPDX-License-Identifier: Apache-2.0
import { asElementId, lengthText, materialIn, stockSizeText, unitSystemOf, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { measure, measureIn } from "@permitzip/bim-units";
import { curtainWallPanels, type CurtainWallPanelsProblem } from "./curtain-wall-panels";

/**
 * `architecture.curtain_wall_panels` as a live block: the panes of one storefront by size, and its bars. Built from the
 * wall each time the sheet draws, so moving a mullion or a door reprints it.
 */
export const CURTAIN_WALL_PANELS_SHEET_ID = "architecture.curtain_wall_panels";

const REFUSED: Record<CurtainWallPanelsProblem, string> = {
  not_a_curtain_wall: "is not a storefront or curtain wall. Place this block on one.",
  sloped_or_stepped: "has a base or top that slopes or steps, so its panes are not all rectangles. This block lists rectangles only.",
  no_layout: "is too short to frame.",
  overlapping_glass: "has panes that would overlap with this glass bite. Check the bite or omit it for clear sizes only.",
  opening_not_known: "has a door or window whose size or place isn't known. Fix it first.",
};

export function curtainWallPanelSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "glassBiteMm");
  if (unknown.length > 0) return { refused: `The panel schedule takes glassBiteMm only; ${unknown.join(", ")} is not an option.` };
  const bite = o.glassBiteMm;
  if (bite !== undefined && !(typeof bite === "number" && Number.isFinite(bite) && bite >= 0 && bite <= 100)) return { refused: "glassBiteMm is how far the glass runs into the frame at each edge, from 0 to 100." };
  if (!request.subjectId) return { refused: "Place the panel schedule on a storefront or curtain wall." };
  const wall = model.elements[request.subjectId];
  if (!wall) return { refused: `${request.subjectId} is not in the model (deleted?).` };
  const name = "mark" in wall && typeof wall.mark === "string" && wall.mark.trim() !== "" ? wall.mark : wall.id;
  const t = curtainWallPanels(model.elements, wall, bite === undefined ? {} : { glassBiteMm: bite });
  if ("problem" in t) return { refused: `${name} ${REFUSED[t.problem]}` };

  const units = unitSystemOf(model);
  const len = (mm: number): string => lengthText(mm, units);
  // A whole millimetre or a sixteenth of an inch can hide the difference between cuts.
  const paneSize = (mm: number): string => bite === undefined ? len(mm) : stockSizeText(mm, units);
  const area = (m2: number): string => (units === "imperial" ? `${measureIn(measure("area", m2, "m2"), "ft2").toFixed(1)} sq ft` : `${m2.toFixed(2)} m²`);
  const where = (mark: string): string => t.panels.filter((p) => p.mark === mark).map((p) => p.at).join(", ");
  const barMaterial = materialIn(model.elements, t.mullionMaterialId)?.name ?? t.mullionMaterialId;
  const typeId = "typeId" in wall && typeof wall.typeId === "string" ? [asElementId(wall.typeId)] : [];
  const reads: ElementId[] = [wall.id, ...typeId, ...t.openingIds];
  return {
    template: CURTAIN_WALL_PANELS_SHEET_ID,
    title: `${name}: ${t.panels.length} panes in ${t.sizes.length} sizes`,
    inputs: [{ key: "panes", label: "Panes", unit: "1", bind: { from: "typed", value: t.panels.length }, basis: "from the wall's own bars" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Where", note: "Bay from the wall's start, then pane from the bottom up." },
      { section: "Size", note: `Clear between bars. ${bite === undefined ? "Glass is cut larger, by the frame maker's bite." : `Glass adds ${paneSize(bite)} at each edge, as entered.`}` },
      ...(t.openingIds.length > 0 ? [{ section: "Not listed", note: `The frame and glass of ${t.openingIds.length === 1 ? "the door or window" : `the ${t.openingIds.length} doors and windows`} in it.` }] : []),
    ],
    sections: [
      {
        title: "Panes by size",
        headers: ["Mark", "No.", "Clear width", "Clear height", ...(bite === undefined ? [] : ["Glass width", "Glass height"]), "Clear area each", "Where"],
        rows: t.sizes.map((s) => [
          s.mark, String(s.count), paneSize(s.widthMm), paneSize(s.heightMm),
          ...(s.glassWidthMm === undefined || s.glassHeightMm === undefined ? [] : [paneSize(s.glassWidthMm), paneSize(s.glassHeightMm)]), area(s.areaM2), where(s.mark),
        ]),
      },
      {
        title: "Totals",
        headers: ["Item", "No.", "Amount", "Material"],
        rows: [
          ["Glass, clear area", String(t.panels.length), area(t.clearAreaM2), t.glazing?.name ?? "not named"],
          ["Uprights", String(t.uprights.count), len(t.uprights.lengthMm), barMaterial],
          ["Rails, by bay", String(t.rails.count), len(t.rails.lengthMm), barMaterial],
        ],
      },
    ],
    result: { key: "panes", label: "Panes" },
    reads,
  };
}

export const CURTAIN_WALL_PANELS_SHEET: CalcSheetTemplateRow = {
  id: CURTAIN_WALL_PANELS_SHEET_ID,
  label: "Curtain wall panes by size",
  discipline: "architecture",
  subjectKinds: ["wall"],
  build: (model, request) => curtainWallPanelSheetSpec(model, request),
};
