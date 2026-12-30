// SPDX-License-Identifier: Apache-2.0
import { composeViewAnnotations, lengthLabelText, type Command, type LengthLabel, type ModelState } from "@permitzip/bim-kernel";

/**
 * S-543: the structural graphics profile. One pad footing with a pedestal, on a detail view that takes
 * `struct.usgs-1`: its items name built-in structural styles, so bars print 0.50, cut concrete and grade 0.35, the
 * dimension and leaders 0.13 and the earth hatch 0.09 mm. The same detail beside it declines the profile, for comparison.
 * Below them a column base: a grout bed as a trapezoid with a sand stipple, and a break line that stops only the
 * column lines grouped with it. Geometry and wording are illustrations, not a design.
 */
export const STRUCTURAL_GRAPHICS_SHEET = "sheet-s543";
export const STRUCTURAL_GRAPHICS_VIEW = "view-s543-pad";
export const STRUCTURAL_GRAPHICS_PLAIN_VIEW = "view-s543-pad-plain";
export const STRUCTURAL_GRAPHICS_BASE_VIEW = "view-s543-base";

const IN = 25.4;
const PEDESTAL_ELEVATION: LengthLabel = {
  kind: "length", mm: (102 * 12 + 6) * IN, units: "imperial", prefix: "T.O. PEDESTAL EL. ", suffix: "",
};
const pt = (x: number, y: number) => ({ x: x * IN, y: y * IN });
const rect = (x: number, y: number, w: number, h: number) => [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)];

/** The profiled details' notes as the composer lays them out: beside what each points at, no leader crossed. */
export function showcaseStructuralGraphicsMoves(model: ModelState): readonly Command[] {
  return [STRUCTURAL_GRAPHICS_VIEW, STRUCTURAL_GRAPHICS_BASE_VIEW].flatMap((v) => composeViewAnnotations(model, v).moves.map((mv): Command => ({ type: "move_text_note", itemId: mv.itemId, at: mv.at })));
}

export function showcaseStructuralGraphics(): readonly Command[] {
  /** The same detail on a view of its own, so the sheet shows what the profile changes: widths, nothing else. */
  const detail = (v: string, suffix: string, name: string, graphicsProfile?: string | null): Command[] => {
    /** A built-in structural style says what each item is; a region's hatch is the item's own. */
    const item = (itemId: string, shape: "region" | "line" | "polyline", points: ReadonlyArray<{ x: number; y: number }>, styleRef: string, extra: Record<string, unknown> = {}): Command =>
      ({ type: "add_drawing_item", itemId: itemId + suffix, ownerId: v, shape, points, styleRef, ...extra }) as Command;
    const note = (itemId: string, at: { x: number; y: number }, text: string, to: { x: number; y: number }): Command =>
      ({ type: "create_text_note", itemId: itemId + suffix, ownerId: v, at, width: 40, textSize: 2.38, paragraphs: [{ runs: [{ text }] }], leaders: [{ to, arrow: "filled_arrow", ...(graphicsProfile ? { route: "auto" } : {}) }] }) as Command;
    return [
      { type: "create_view", viewId: v, name, viewType: "detail", props: { scale: 24, discipline: "structure", ...(graphicsProfile !== undefined ? { graphicsProfile } : {}) }, crop: { min: pt(-64, -38), max: pt(132, 44) } } as Command,
      item("it-s543-earth", "region", rect(-48, -30, 96, 30), "struct.secondary", { fill: { pattern: "earth", tone: "halftone" } }),
      item("it-s543-footing", "region", rect(-36, -18, 72, 18), "struct.cut-outline", { fill: { pattern: "solid", grey: 1 } }),
      item("it-s543-pedestal", "region", rect(-12, 0, 24, 30), "struct.cut-outline", { fill: { pattern: "solid", grey: 1 } }),
      item("it-s543-grade-w", "line", [pt(-60, 0), pt(-12, 0)], "struct.finished-grade"),
      item("it-s543-grade-e", "line", [pt(12, 0), pt(60, 0)], "struct.finished-grade"),
      item("it-s543-bar-bottom", "line", [pt(-33, -15), pt(33, -15)], "struct.reinforcement"),
      item("it-s543-dowel-w", "polyline", [pt(-9, 27), pt(-9, -13), pt(-24, -13)], "struct.reinforcement"),
      item("it-s543-dowel-e", "polyline", [pt(9, 27), pt(9, -13), pt(24, -13)], "struct.reinforcement"),
      { type: "add_drawing_item", itemId: "it-s543-dim" + suffix, ownerId: v, shape: "dimension", points: [pt(-36, -30), pt(36, -30)], dim: { kind: "linear", direction: "horizontal", offsetMm: 8 } } as Command,
      { type: "add_drawing_item", itemId: "it-s543-dim-depth" + suffix, ownerId: v, shape: "dimension", points: [pt(-36, -18), pt(-36, 0)], dim: { kind: "linear", direction: "vertical", offsetMm: -16 } } as Command,
      // A native spot elevation with its value stated: a drawn detail has no model height to read.
      { type: "add_drawing_item", itemId: "it-s543-spot" + suffix, ownerId: v, shape: "dimension", points: [pt(-12, 30), pt(-30, 36)], lengthLabel: PEDESTAL_ELEVATION, dim: { kind: "spot_elevation", offsetMm: 0, textOverride: lengthLabelText(PEDESTAL_ELEVATION) } } as Command,
      note("it-s543-note-pedestal", pt(78, 30), "CAST-IN-PLACE CONCRETE PEDESTAL", pt(12, 21)),
      note("it-s543-note-bars", pt(78, -6), "BOTTOM BARS, SEE SCHEDULE", pt(27, -15)),
      // An elevation the civil drawings set: words stand where the value would, and nothing is made up.
      { type: "add_drawing_item", itemId: "it-s543-spot-grade" + suffix, ownerId: v, shape: "dimension", points: [pt(60, 0), pt(62, 0)], dim: { kind: "spot_elevation", offsetMm: 0, textOverride: "FINISHED GRADE\nREF. CIVIL" } } as Command,
    ];
  };
  const columnBase = (): Command[] => {
    const v = STRUCTURAL_GRAPHICS_BASE_VIEW;
    const item = (itemId: string, shape: string, points: ReadonlyArray<{ x: number; y: number }>, extra: Record<string, unknown>): Command =>
      ({ type: "add_drawing_item", itemId, ownerId: v, shape, points, ...extra }) as Command;
    const note = (itemId: string, at: { x: number; y: number }, text: string, to: { x: number; y: number }): Command =>
      ({ type: "create_text_note", itemId, ownerId: v, at, width: 40, textSize: 2.38, paragraphs: [{ runs: [{ text }] }], leaders: [{ to, arrow: "filled_arrow", route: "auto" }] }) as Command;
    const brokenGroup = "s543-column-break";
    const column = (itemId: string, x: number, styleRef: string): Command => item(itemId, "line", [pt(x, 1.25), pt(x, 30)], { styleRef, detailGroup: brokenGroup });
    return [
      { type: "create_view", viewId: v, name: "COLUMN BASE ON A GROUT BED", viewType: "detail", props: { scale: 16, discipline: "structure", graphicsProfile: "struct.usgs-1" }, crop: { min: pt(-56, -22), max: pt(64, 32) } } as Command,
      item("it-s543-base-pier", "region", rect(-14, -16, 28, 14), { styleRef: "struct.cut-outline", fill: { pattern: "concrete" } }),
      // The bed spreads past the plate, so its sides slope out to the concrete.
      item("it-s543-grout", "region", [pt(-9, 0), pt(9, 0), pt(11, -2), pt(-11, -2)], { fill: { pattern: "sand" } }),
      item("it-s543-plate", "region", rect(-9, 0, 18, 1.25), { styleRef: "struct.primary-member", fill: { pattern: "steel_section" } }),
      column("it-s543-flange-w", -4, "struct.primary-member"),
      column("it-s543-flange-e", 4, "struct.primary-member"),
      item("it-s543-column-break", "component", [pt(-9, 22)], { component: { symbolId: "break_line_cut", widthMm: 18 * IN, heightMm: 3.5 * IN }, detailGroup: brokenGroup }),
      note("it-s543-base-note-plate", pt(20, 7), "BASE PLATE", pt(8, 0.6)),
      note("it-s543-base-note-grout", pt(20, -1), "NON-SHRINK GROUT", pt(7, -1.2)),
      note("it-s543-base-note-pier", pt(20, -10), "CONCRETE PIER", pt(12, -10)),
      note("it-s543-base-note-column", pt(20, 18), "STEEL COLUMN", pt(-4, 14)),
    ];
  };
  return [
    ...detail(STRUCTURAL_GRAPHICS_VIEW, "", "PAD FOOTING ON THE STRUCTURAL GRAPHICS PROFILE", "struct.usgs-1"),
    ...detail(STRUCTURAL_GRAPHICS_PLAIN_VIEW, "-plain", "THE SAME FOOTING WITHOUT THE PROFILE", null),
    ...columnBase(),
    { type: "create_sheet", sheetId: STRUCTURAL_GRAPHICS_SHEET, number: "S-543", name: "STRUCTURAL GRAPHICS PROFILE", discipline: "structure", group: "Structural", sortOrder: 543 },
    { type: "place_viewport", viewportId: "vp-s543-pad", sheetId: STRUCTURAL_GRAPHICS_SHEET, viewId: STRUCTURAL_GRAPHICS_VIEW, center: { x: 230, y: 250 } },
    { type: "place_viewport", viewportId: "vp-s543-plain", sheetId: STRUCTURAL_GRAPHICS_SHEET, viewId: STRUCTURAL_GRAPHICS_PLAIN_VIEW, center: { x: 590, y: 250 } },
    { type: "place_viewport", viewportId: "vp-s543-base", sheetId: STRUCTURAL_GRAPHICS_SHEET, viewId: STRUCTURAL_GRAPHICS_BASE_VIEW, center: { x: 230, y: 450 } },
  ];
}
