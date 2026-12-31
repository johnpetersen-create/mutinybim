// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, RunPoint, RunSize } from "@permitzip/bim-kernel";
import { SHORT_LEG_SHEET } from "./showcase-short-leg-elbows";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
const mm = (v: number) => Math.round(v * 1000) / 1000;
// Far outside the campus, south of the M-209 short duct legs.
const X0 = 420_000;
const Y0 = 235_000;

export const SLOPED_DUCT_EXHAUST = "sys-m209-sloped-grease";
export const SLOPED_DUCT_SUPPLY = "sys-m209-sloped-supply";
export const SLOPED_DUCT_GROUP = "group-m209-sloped-ducts";
export const SLOPED_DUCT_PLAN = "view-m209-sloped-ducts";
export const SLOPED_DUCT_SECTION = "view-m209-sloped-ducts-section";
export const SLOPED_DUCT_3D = "view-m209-sloped-ducts-3d";
export const SLOPED_DUCT_VIEWPORTS = ["vp-m209-sloped-plan", "vp-m209-sloped-section", "vp-m209-sloped-3d"] as const;

export const GREASE_DUCT = "m209-grease";
export const GREASE_DUCT_SIZE: RunSize = { shape: "rect", width: Math.round(16 * IN), height: Math.round(12 * IN) };
/** The rise for each foot along, in plan: 1/4 in. in 12 in. is just over 2%. */
export const GREASE_SLOPE = 0.25 / 12;
/** From its low end by the hood: 10 ft east, then 6 ft north, all of it at `GREASE_SLOPE`. */
export const GREASE_LEGS_FT = [10, 6] as const;
export const GREASE_LOW_MM = 9 * FT;

export const SUPPLY_OFFSET = "m209-offset";
export const SUPPLY_OFFSET_DEG = 20;

const at = (x: number, y: number, z: number) => ({ x: mm(X0 + x), y: mm(Y0 + y), elevationMm: mm(z) });

/** Every point of the two ducts, with its own height above Level 1. */
export function slopedDuctPoints(): { readonly grease: readonly ReturnType<typeof at>[]; readonly offset: readonly ReturnType<typeof at>[] } {
  const [east, north] = [GREASE_LEGS_FT[0] * FT, GREASE_LEGS_FT[1] * FT];
  const rise = Math.tan((SUPPLY_OFFSET_DEG * Math.PI) / 180) * 4 * FT;
  const x = 14 * FT;
  return {
    grease: [at(0, 0, GREASE_LOW_MM), at(east, 0, GREASE_LOW_MM + east * GREASE_SLOPE), at(east, north, GREASE_LOW_MM + (east + north) * GREASE_SLOPE)],
    offset: [at(x, 0, GREASE_LOW_MM), at(x + 3 * FT, 0, GREASE_LOW_MM), at(x + 7 * FT, 0, GREASE_LOW_MM + rise), at(x + 10 * FT, 0, GREASE_LOW_MM + rise)],
  };
}

/**
 * M-209, lower half: ducts at slopes no list holds. A 16"x12" duct rises 1/4 in.
 * per foot from its low end and turns square in plan on the way, and a 12"
 * round duct steps up at 20 degrees. `riseStyle: "vertices"` gives every point
 * its height. Synthetic, on their own systems, hidden in every other view.
 */
export function showcaseSlopedDuctRuns(): readonly Command[] {
  const { grease, offset } = slopedDuctPoints();
  const base = { type: "route_run", levelId: "L1", domain: "duct", insulation: null, riseStyle: "vertices", elevationMm: mm(GREASE_LOW_MM) } as const;
  return [
    { ...base, idPrefix: GREASE_DUCT, size: GREASE_DUCT_SIZE, system: { id: SLOPED_DUCT_EXHAUST, kind: "exhaust_air", name: "Grease exhaust (M-209 demo)" }, points: [...grease] },
    { ...base, idPrefix: SUPPLY_OFFSET, size: { shape: "round", diameter: Math.round(12 * IN) }, system: { id: SLOPED_DUCT_SUPPLY, kind: "supply_air", name: "Supply Air (M-209 slope demo)" }, points: [...offset] },
  ];
}

/** The group, the three views and the note on M-209. Run after `showcaseShortLegSheet` and `showcaseSlopedDuctRuns`. */
export function showcaseSlopedDuctSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && (el.id.startsWith(`${GREASE_DUCT}-`) || el.id.startsWith(`${SUPPLY_OFFSET}-`)))
    .map((el) => el.id);
  const shown = { discipline: "mechanical", groupDisplay: { [SLOPED_DUCT_GROUP]: "show" } } as const;
  const centre: RunPoint = { x: X0 + 12 * FT, y: Y0 + 2 * FT, z: GREASE_LOW_MM };
  const [planVp, sectionVp, threeVp] = SLOPED_DUCT_VIEWPORTS;
  // On the section, u runs east from the cut's west end and v is the height.
  const west = X0 - 2 * FT;
  const spots = slopedDuctPoints();
  const [low, turn] = spots.grease;
  if (!low || !turn) throw new Error("showcase: the sloped duct has no points");
  return [
    { type: "create_group", groupId: SLOPED_DUCT_GROUP, name: "M-209 Sloped Ducts", description: "A duct rising 1/4 in. per foot and a 20 degree offset; shown only on M-209.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: SLOPED_DUCT_GROUP },
    {
      type: "create_view", viewId: SLOPED_DUCT_PLAN, name: "Sloped ducts", viewType: "floor_plan",
      crop: { min: pt(X0 - 2 * FT, Y0 - 3 * FT), max: pt(X0 + 26 * FT, Y0 + 8 * FT) },
      props: { ...shown, level: "Level 1", scale: 48, showLineCodes: false },
    },
    {
      type: "create_view", viewId: SLOPED_DUCT_SECTION, name: "Sloped ducts, looking north", viewType: "section",
      crop: { min: pt(0, GREASE_LOW_MM - 2 * FT), max: pt(28 * FT, GREASE_LOW_MM + 4 * FT) },
      props: { ...shown, scale: 48, section: { start: pt(west, Y0 - 2 * FT), end: pt(X0 + 26 * FT, Y0 - 2 * FT), depthMm: 10 * FT, direction: 1 } },
    },
    {
      type: "create_3d_view", viewId: SLOPED_DUCT_3D, name: "Sloped ducts in 3D", projection: "orthographic", showCropBox: false,
      cropBox: { center: centre, halfSize: { x: 15 * FT, y: 6 * FT, z: 4 * FT }, rotationDeg: 0 },
      camera: { eye: { x: centre.x - 20 * FT, y: centre.y - 30 * FT, z: centre.z + 18 * FT }, target: centre, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 13 * FT },
    },
    { type: "set_view_properties", viewId: SLOPED_DUCT_3D, props: { ...shown, scale: 48 } },
    ...[[`${GREASE_DUCT}-s1`, 5], [`${SUPPLY_OFFSET}-s3`, 22.5]].map(([elementId, x]): Command => ({
      type: "add_drawing_item", itemId: `tag-${elementId}`, ownerId: SLOPED_DUCT_PLAN, shape: "tag", points: [pt(X0 + Number(x) * FT, Y0 + 2 * FT)],
      tag: { elementId: String(elementId), template: "duct_size", leader: true, anchorT: 0.5, mask: true },
    })),
    { type: "place_viewport", viewportId: planVp, sheetId: SHORT_LEG_SHEET, viewId: SLOPED_DUCT_PLAN, center: { x: 145, y: 500 }, scale: 48 },
    { type: "place_viewport", viewportId: sectionVp, sheetId: SHORT_LEG_SHEET, viewId: SLOPED_DUCT_SECTION, center: { x: 360, y: 500 }, scale: 48 },
    { type: "place_viewport", viewportId: threeVp, sheetId: SHORT_LEG_SHEET, viewId: SLOPED_DUCT_3D, center: { x: 600, y: 500 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-m209-sloped-ducts", ownerId: SHORT_LEG_SHEET, at: { x: 500, y: 425 }, width: 240,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DUCTS AT ANY SLOPE (BELOW)", bold: true }] },
        { runs: [{ text: "16\"x12\" exhaust rises 1/4 in. per foot, just over 2%, along both legs of a square turn. 12\" round supply steps up at 20 degrees. Script: sloped-duct." }] },
      ],
    },
  ];
}
