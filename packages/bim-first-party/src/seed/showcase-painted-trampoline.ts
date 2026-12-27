// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { SHOWCASE_PAINTED_TRAMPOLINE } from "./showcase-painted-trampoline.recorded";

const sheetId = "sheet-g445-painted-parts";
const viewId = "view-g445-painted-parts-3d";
const closeId = "view-g445-painted-parts-close";
const planId = "view-g445-painted-parts-plan";
const groupId = "group-g445-painted-parts";
const typeId = "showcase-painted-trampoline";
const origin = { x: 60_000, y: 480_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** G-445: a part with everything on it painted, once ready to use and once with its pad up, away from the building and hidden everywhere but here. */
export function showcasePaintedPartsSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const floorId = "showcase-painted-floor";
  const placed = [{ id: "showcase-painted-1", mark: "TR-1", x: 0, values: { lift: 0 } }, { id: "showcase-painted-2", mark: "TR-2", x: 3900, values: { lift: 500 } }];
  return [
    { type: "create_group", groupId, name: "G-445 Painted parts", description: "Synthetic sample; show on its own views only.", defaultVisibility: "hide" },
    // It runs on behind them: a printed 3D view draws whole faces from the furthest to the nearest, so a floor centered under them would show through.
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-2300, -2300), at(6600, -2300), at(6600, 6000), at(-2300, 6000)] }, size: { thicknessMm: 150 } },
    { type: "save_part_types", label: "Painted trampoline (G-445 demo)", types: [{ typeId, definition: SHOWCASE_PAINTED_TRAMPOLINE }] },
    ...placed.map(({ id, mark, x, values }): Command => ({ type: "place_part", partId: id, typeId, levelId: "L1", position: at(x, 0), rotationDeg: -90, mark, values })),
    { type: "assign_elements_to_group", groupId, ids: [floorId, ...placed.map((p) => p.id)] },
    {
      type: "create_3d_view", viewId, name: "Painted trampolines", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(1950, -5600), z: 3300 }, target: { ...at(1950, 0), z: 650 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 52, orthoHeightMm: 5000 },
      cropBox: { center: { ...at(2150, 1850), z: 800 }, halfSize: { x: 4600, y: 4300, z: 1000 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId, props: { ...show, visualStyle: "realistic", detailLevel: "fine" } },
    {
      type: "create_3d_view", viewId: closeId, name: "Springs, stitching and plate", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(3350, -2300), z: 1350 }, target: { ...at(3520, -1250), z: 660 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 48, orthoHeightMm: 1500 },
      cropBox: { center: { ...at(3520, -1250), z: 620 }, halfSize: { x: 470, y: 400, z: 380 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: closeId, props: { ...show, visualStyle: "realistic", detailLevel: "fine" } },
    {
      type: "create_view", viewId: planId, name: "Painted trampolines, plan", viewType: "floor_plan",
      crop: { min: at(-2200, -2200), max: at(6500, 2200) }, props: { ...show, level: "Level 1", scale: 96 },
    },
    { type: "create_sheet", sheetId, number: "G-445", name: "PARTS WITH PAINTED FINISHES", discipline: "general", group: "Coordination", sortOrder: 8445, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g445-painted-parts", ownerId: sheetId, at: { x: 22, y: 20 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC SAMPLE", bold: true }] },
        { runs: [{ text: "The weave, stitching, badge, pad seams and rating plate are drawn by the painted-trampoline script example and saved in the part, so they go with it to any model. TR-2 is the same part with its pad lifted off the springs. In a 3D walk, step onto the mat to bounce, or face the pad and press E to lift it. To draw on it yourself, select it and choose Draw on it under Material, for every copy or only that one. A script does the same with parts.paint. Sheets print the shapes in black and gray. Open the 3D view for the finishes." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g445-3d", sheetId, viewId, center: { x: 112, y: 100 }, scale: 52 },
    { type: "place_viewport", viewportId: "vp-g445-close", sheetId, viewId: closeId, center: { x: 274, y: 155 }, scale: 8 },
    { type: "place_viewport", viewportId: "vp-g445-plan", sheetId, viewId: planId, center: { x: 85, y: 205 }, scale: 96 },
  ];
}
