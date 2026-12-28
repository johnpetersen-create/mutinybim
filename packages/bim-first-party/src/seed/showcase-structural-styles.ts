// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { STEM_WALLS_GROUP } from "./showcase-stem-walls";

/**
 * S-540: structural drawing styles. One graphic style set draws the S-531 footings and stem wall in a model-derived
 * section as opaque white concrete under a heavy cut outline; three scripted details (a wall on a strip footing, a pad
 * footing with a pedestal, a slab on grade) are native drawing items that name the same styles by id. Nothing here is
 * reinforcement or annotation: the details show concrete, earth and grade only. Synthetic demonstration values.
 */
export const STRUCTURAL_STYLES_SHEET = "sheet-s540";
export const STRUCTURAL_STYLES_SET = "gss-s540-structure";
export const STRUCTURAL_STYLES = { concrete: "gs-s540-concrete", earth: "gs-s540-earth", grade: "gs-s540-grade", center: "gs-s540-center" } as const;
export const STRUCTURAL_STYLES_VIEWS = { section: "view-s540-section", wall: "view-s540-wall", pad: "view-s540-pad", slab: "view-s540-slab" } as const;
/** Element identity, never material: the classes a structural concrete section binds. */
const BOUND_CLASSES = ["struct.footing", "struct.wall", "struct.stem_wall", "struct.footing_pad", "struct.pile_cap", "struct.floor_deck", "struct.roof_deck", "struct.pedestal"];

const IN = 25.4;
const rect = (x: number, y: number, w: number, h: number) => [
  { x: x * IN, y: y * IN }, { x: (x + w) * IN, y: y * IN }, { x: (x + w) * IN, y: (y + h) * IN }, { x: x * IN, y: (y + h) * IN },
];
const line = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1 * IN, y: y1 * IN }, { x: x2 * IN, y: y2 * IN }];

export function showcaseStructuralStyles(): readonly Command[] {
  const S = STRUCTURAL_STYLES;
  const V = STRUCTURAL_STYLES_VIEWS;
  const item = (itemId: string, ownerId: string, shape: "region" | "line", points: ReadonlyArray<{ x: number; y: number }>, styleRef: string): Command =>
    ({ type: "add_drawing_item", itemId, ownerId, shape, points, styleRef }) as Command;
  const detail = (viewId: string, name: string, scale: number, min: [number, number], max: [number, number]): Command =>
    ({ type: "create_view", viewId, name, viewType: "detail", props: { scale, discipline: "structure" }, crop: { min: { x: min[0] * IN, y: min[1] * IN }, max: { x: max[0] * IN, y: max[1] * IN } } }) as Command;
  return [
    { type: "create_graphic_style", styleId: S.concrete, name: "Cast-in-place concrete", fill: "opaque", cutPen: "heavy" },
    { type: "create_graphic_style", styleId: S.earth, name: "Earth", fill: "hatch", hatch: "earth", cutPen: "medium", tone: "halftone" },
    { type: "create_graphic_style", styleId: S.grade, name: "Grade line", projectionPen: "wide" },
    { type: "create_graphic_style", styleId: S.center, name: "Centerline", projectionPen: "thin", linePattern: "center" },
    { type: "create_graphic_style_set", setId: STRUCTURAL_STYLES_SET, name: "Structural concrete sections", version: 1, bindings: [{ match: { classIds: BOUND_CLASSES }, styleId: S.concrete }] },
    // Model-derived: the S-531 footing and stem wall, cut by a section of their own, drawn from the set.
    {
      type: "create_view",
      viewId: V.section,
      name: "SECTION THROUGH WEST WALL AND FOOTING",
      viewType: "section",
      crop: { min: { x: 0, y: -3 * 304.8 }, max: { x: 8 * 304.8, y: 5 * 304.8 } },
      // `showInDisciplines` keeps this section's mark off S-531's structure plan, so S-531 draws exactly as it did.
      props: {
        scale: 24, discipline: "structure", groupDisplay: { [STEM_WALLS_GROUP]: "show" }, graphicStyleSetId: STRUCTURAL_STYLES_SET,
        section: { start: { x: 358780.8, y: 622438.4 }, end: { x: 368534.4, y: 622438.4 }, depthMm: 304.8, direction: 1, showInDisciplines: ["documentation"] },
      },
    } as Command,
    // Scripted: native drawing items that name the styles. Their own pens, patterns and fills would win over a style.
    detail(V.wall, "WALL ON STRIP FOOTING", 24, [-34, -24], [34, 40]),
    item("it-s540-wall-earth", V.wall, "region", rect(-30, -20, 60, 8), S.earth),
    item("it-s540-wall-footing", V.wall, "region", rect(-18, -12, 36, 12), S.concrete),
    item("it-s540-wall-stem", V.wall, "region", rect(-6, 0, 12, 36), S.concrete),
    item("it-s540-wall-grade-w", V.wall, "line", line(-30, 0, -6, 0), S.grade),
    item("it-s540-wall-grade-e", V.wall, "line", line(6, 0, 30, 0), S.grade),
    detail(V.pad, "PAD FOOTING WITH PEDESTAL", 24, [-44, -38], [44, 40]),
    item("it-s540-pad-earth", V.pad, "region", rect(-30, -30, 60, 30), S.earth),
    item("it-s540-pad-footing", V.pad, "region", rect(-24, -18, 48, 18), S.concrete),
    item("it-s540-pad-pedestal", V.pad, "region", rect(-9, 0, 18, 30), S.concrete),
    item("it-s540-pad-grade", V.pad, "line", line(-40, 0, -9, 0), S.grade),
    item("it-s540-pad-center", V.pad, "line", line(0, -34, 0, 36), S.center),
    detail(V.slab, "SLAB ON GRADE", 12, [-40, -16], [40, 4]),
    item("it-s540-slab-fill", V.slab, "region", rect(-36, -12, 72, 8), S.earth),
    item("it-s540-slab-concrete", V.slab, "region", rect(-36, -4, 72, 5), S.concrete),
    { type: "create_sheet", sheetId: STRUCTURAL_STYLES_SHEET, number: "S-540", name: "STRUCTURAL DETAIL STYLES", discipline: "structure", group: "Structural", sortOrder: 381 },
    { type: "place_viewport", viewportId: "vp-s540-section", sheetId: STRUCTURAL_STYLES_SHEET, viewId: V.section, center: { x: 230, y: 190 } },
    { type: "place_viewport", viewportId: "vp-s540-wall", sheetId: STRUCTURAL_STYLES_SHEET, viewId: V.wall, center: { x: 580, y: 190 } },
    { type: "place_viewport", viewportId: "vp-s540-pad", sheetId: STRUCTURAL_STYLES_SHEET, viewId: V.pad, center: { x: 230, y: 390 } },
    { type: "place_viewport", viewportId: "vp-s540-slab", sheetId: STRUCTURAL_STYLES_SHEET, viewId: V.slab, center: { x: 580, y: 390 } },
  ];
}
