// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { WINTER_LIGHT, winterSite } from "./winter-site";

const sheetId = "sheet-g463-winter";
const groupId = "group-g463-winter";
const walkId = "view-g463-winter-walk";
const detailId = "view-g463-winter-office";
const at = (x: number, y: number, z: number) => ({ x: 60_000 + x, y: 900_000 + y, z });
const yard = { minX: 48_000, minY: 890_000, maxX: 72_000, maxY: 910_000 };

/** One yard, seen at eye height in Walk and from above on paper. Only the walk needs to see the whole wood. */
export function showcaseWinterViews(): Command[] {
  const view = (viewId: string, name: string, eye: ReturnType<typeof at>, target: ReturnType<typeof at>): Command[] => [
    {
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
      camera: { eye, target, up: { x: 0, y: 0, z: 1 }, fovDeg: 65, orthoHeightMm: 8000 },
      cropBox: { center: at(0, 0, 2000), halfSize: { x: 15_000, y: 13_000, z: 3000 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId, props: { visualStyle: "realistic", detailLevel: "fine", atmosphere: WINTER_LIGHT, groupDisplay: { [groupId]: "show" } } },
  ];
  return [
    { type: "create_group", groupId, name: "G-463 Winter yard", defaultVisibility: "hide" },
    ...view(walkId, "Winter site, walk", at(-6200, -7800, 1700), at(1000, 2500, 1500)),
    ...view(detailId, "Winter site, office", at(13_000, -25_000, 14_000), at(0, 0, 1200)),
  ];
}

export function showcaseWinterSheet(model: ModelState): Command[] {
  return [
    ...winterSite(model, { id: "g463", levelId: "L1", yard, groupId, viewIds: [walkId], office: { x: 61_000, y: 902_500 } }),
    { type: "create_sheet", sheetId, number: "G-463", name: "WINTER SITE WALK", discipline: "general", group: "Coordination", sortOrder: 8463, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g463-winter-office", sheetId, viewId: detailId, center: { x: 178, y: 144 }, scale: 160 },
    {
      type: "create_text_note", itemId: "note-g463-winter", ownerId: sheetId, at: { x: 22, y: 20 }, width: 300, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "WINTER AFTERNOON AT THE SITE OFFICE", bold: true }] },
        { runs: [{ text: 'Open “Winter site, walk” in 3D and choose Walk. Look across the wet slab toward the office to see the sky in the puddles. Step onto the snow and look up through the low haze. The drawing shows the same slab and office. The pines are scenery and stay off the drawing.' }] },
      ],
    },
  ];
}
