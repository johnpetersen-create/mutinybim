// SPDX-License-Identifier: Apache-2.0
import { ANCHOR_EDGE_ZONE_MM, ANCHOR_POINTS_FIELD, ANCHOR_POINTS_HINTS_KEY, formatLengthImperial, supportAnchorPoints, type Command, type ModelState } from "@permitzip/bim-kernel";

/**
 * E-105: where to drill the ceiling anchors for RS-1, the HP-1 feeder saddle
 * on E-104. Its two rods are projected up to the underside of the Level 2
 * slab. Nothing on the sheet is typed in: the reflected ceiling plan rings
 * and numbers each hole with the kernel's anchor points view graphics, and a
 * live field block lists them (`{anchor_points}` on RS-1) in model and site
 * coordinates with the slab edge and beam distances. Move RS-1 and both
 * follow at the next print. The same kernel read runs from a script as
 * `routes.anchorPoints`. Layout data, not anchor design.
 */
export const ANCHOR_POINTS_SHEET = "sheet-e105-anchor-points";
export const ANCHOR_POINTS_PLAN = "view-e105-anchor-points";
export const ANCHOR_POINTS_BLOCK = "block-e105-anchor-points";
const SUPPORT = "hp1-saddle";

export function showcaseAnchorPointsSheet(model: ModelState): Command[] {
  const part = model.elements[SUPPORT];
  if (part?.kind !== "part") return [];
  const set = supportAnchorPoints(model, { supportIds: [SUPPORT] });
  const xs = [part.position.x, ...set.points.map((p) => p.at.x)];
  const ys = [part.position.y, ...set.points.map((p) => p.at.y)];
  // The crop is a framing choice, room around RS-1; the rings and the list are read live.
  const pad = 600;
  return [
    {
      type: "create_view", viewId: ANCHOR_POINTS_PLAN, name: "RS-1 anchor points, Level 1 reflected ceiling", viewType: "ceiling_plan",
      crop: { min: { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad }, max: { x: Math.max(...xs) + pad, y: Math.max(...ys) + pad } },
      props: { level: "Level 1", discipline: "electrical", scale: 8, hiddenCategories: ["run_labels"], [ANCHOR_POINTS_HINTS_KEY]: { supportIds: [SUPPORT] } },
    },
    {
      type: "add_drawing_item", itemId: "tag-e105-rs1", ownerId: ANCHOR_POINTS_PLAN, shape: "tag",
      points: [{ x: part.position.x, y: part.position.y - 350 }], tag: { elementId: SUPPORT, template: "mark", leader: true },
    },
    { type: "create_sheet", sheetId: ANCHOR_POINTS_SHEET, number: "E-105", name: "CEILING ANCHOR DRILL POINTS", discipline: "electrical", group: "Electrical", sortOrder: 506.5 },
    { type: "place_viewport", viewportId: "vp-e105-anchor-points", sheetId: ANCHOR_POINTS_SHEET, viewId: ANCHOR_POINTS_PLAN, center: { x: 230, y: 300 } },
    {
      type: "add_field_block", itemId: ANCHOR_POINTS_BLOCK, sheetId: ANCHOR_POINTS_SHEET, at: { x: 450, y: 200 }, textSize: 2.8,
      block: {
        title: "RS-1 ANCHOR POINTS, CODE \"ANCHOR\"",
        subjectId: SUPPORT,
        template: [
          `Each rod is projected straight up to the underside of the slab, its thickened edge or the beam above. Holes closer than ${formatLengthImperial(ANCHOR_EDGE_ZONE_MM)} to a slab edge, an opening or a beam face are flagged.`,
          `{${ANCHOR_POINTS_FIELD}}`,
          "Layout data only. Anchor type, embedment, capacity and post-tensioned tendons are not checked. Read the same points with routes.anchorPoints.",
        ].join("\n"),
      },
    },
  ];
}
