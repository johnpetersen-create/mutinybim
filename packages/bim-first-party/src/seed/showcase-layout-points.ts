// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const LAYOUT_POINTS_SHOWCASE_SHEET = "sheet-g945-layout-points";
export const LAYOUT_POINTS_SHOWCASE_VIEW = "view-g945-layout-points";

/** G-945 shows the level's live grid, sleeve and ceiling anchor points in two columns. */
export function showcaseLayoutPointsSheet(): Command[] {
  // A2 leaves room for all Level 1 intersections, including the warehouse axes, above the survey footer.
  const kind = "architecture.layout_points";
  const SHEET = LAYOUT_POINTS_SHOWCASE_SHEET;
  return [
    {
      type: "create_view", viewId: LAYOUT_POINTS_SHOWCASE_VIEW, name: "Layout points in site coordinates", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, elementId: "L1", template: builtinFormTemplate(kind), textSizeMm: 2 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-945", name: "LAYOUT POINTS", discipline: "general", group: "General", sortOrder: 945, titleBlock: "iso_a2_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g945-layout-points", ownerId: SHEET, at: { x: 66, y: 31 }, width: 370, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "LAYOUT POINTS FOR THE FIELD CREW: LEVEL 1 GRID INTERSECTIONS, SLEEVES AND CEILING ANCHORS IN SITE COORDINATES.", bold: true }] },
        { runs: [{ text: "Each point is read from the model and turned into the saved survey system: project base point, true north, the combined grid scale factor from the base point, and the coordinate system's unit. Anchor rows (RS-1-A1, RS-1-A2) are the run support's drill holes at the slab underside, the same holes E-105 rings. The layout-points and anchor-layout-points examples write these points as a CSV file (name, northing, easting, elevation, code) for a total station, layout tool or drilling robot. A model with no saved survey basis is refused, never guessed." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g945-layout-points", sheetId: SHEET, viewId: LAYOUT_POINTS_SHOWCASE_VIEW, center: { x: 251, y: 225 }, title: "none" },
  ];
}
