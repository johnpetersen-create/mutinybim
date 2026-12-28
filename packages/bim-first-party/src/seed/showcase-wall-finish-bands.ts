// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, quantityRun, unitSystemOf, wallFinishBands, type Command, type ModelState, type WallFinishBandTakeoff } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";

/**
 * A-1131: a tile wainscot on the two block walls of the break room side of office 219, its area and what it leaves
 * above. The height is an example project standard, and the sheet says so. Nothing is added to the campus but a plan
 * and the sheet.
 */
const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const WALL_BANDS_SHEET = "sheet-a1131";
const PLAN = "view-a1131-plan";
const HEIGHT = measure("length", 4, "ft");
const PLACE = { faces: [{ wallId: "w-dh-ops-w", spaceId: "sp-219b" }, { wallId: "w-dh-noc-s", spaceId: "sp-219b" }] };

export function showcaseWallBands(model: ModelState): WallFinishBandTakeoff {
  const takeoff = wallFinishBands(model, {
    bands: [{ id: "wainscot", materialId: "architecture.ceramic_tile", to: HEIGHT, ...PLACE }],
    required: [{ id: "washable", source: "Example project standard", to: HEIGHT, ...PLACE }],
  });
  if (!takeoff.complete || takeoff.rows.length !== 2) throw new Error("A-1131 needs both block walls of 219B measured");
  return takeoff;
}

export function showcaseWallBandsSheet(model: ModelState): readonly Command[] {
  const t = showcaseWallBands(model);
  const units = unitSystemOf(model);
  const runs = (...parts: (string | Measure)[]) => parts.flatMap((part) =>
    typeof part === "string" ? [{ text: part }] : part.kind === "length" ? measuredRuns`${measureIn(part, "mm")}` : [quantityRun(part, units)]);
  const need = (area: Measure | null): Measure => {
    if (!area) throw new Error("A-1131 needs every net area");
    return area;
  };
  const covered = t.cover.filter((c) => c.status === "covered").length;
  const lines = [
    ...t.rows.map((r, i) => runs(`${i + 1}. ${r.wallId === "w-dh-ops-w" ? "WEST" : "NORTH"} WALL: `, r.length, " LONG, TILE ", need(r.netArea), " NET, ", need(t.remainders[i]?.netArea ?? null), " ABOVE IT KEEPS THE WALL'S OWN FINISH.")),
    runs("3. TILE IN ALL: ", need(t.totals[0]?.netArea ?? null), " NET, WITH NO WASTE."),
    runs("4. TILE TO ", HEIGHT, ` IS AN EXAMPLE PROJECT STANDARD, NOT A CODE HEIGHT. ${covered} OF ${t.cover.length} WALLS COVERED.`),
    runs("5. BACKING, WATERPROOFING, TRIM AND OPENING RETURNS ARE NOT INCLUDED OR CHECKED."),
  ];
  return [
    {
      type: "create_view", viewId: PLAN, name: "Office 219 wainscot walls", viewType: "floor_plan", crop: { min: at(208, -7), max: at(236, 27) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "lighting_fixtures", "part_marks"] },
    },
    { type: "create_sheet", sheetId: WALL_BANDS_SHEET, number: "A-1131", name: "PARTIAL-HEIGHT WALL FINISH", discipline: "architecture", group: "Architectural", sortOrder: 1131 },
    { type: "place_viewport", viewportId: "vp-a1131-plan", sheetId: WALL_BANDS_SHEET, viewId: PLAN, center: { x: 190, y: 330 } },
    {
      type: "create_text_note", itemId: "note-a1131-bands", ownerId: WALL_BANDS_SHEET, at: { x: 330, y: 240 }, width: 400, textSize: 2.7,
      paragraphs: [
        { runs: [{ text: "TILE WAINSCOT IN THE BREAK ROOM SIDE OF 219, MEASURED AT SETUP", bold: true }] },
        ...lines.map((line) => ({ runs: line })),
      ],
    },
  ];
}
