// SPDX-License-Identifier: Apache-2.0
import type { Command, PartInteraction, PartTypeDefinition } from "@permitzip/bim-kernel";
import { PANEL, playable, STEEL, type Mover, type Piece } from "./showcase-playable-parts";
import { showcaseTable } from "./showcase-table";
import { ON_ITS_OWN, yardPart } from "./showcase-yard";

const sheetId = "sheet-g459-service";
/** Samples, so the building's own schedules leave them out. */
export const SERVICE_GROUP = "group-g459-service";
const origin = { x: 60_000, y: 830_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const IN = 25.4;
const id = (name: string) => `showcase-service-${name}`;

/** A small flat roof on Level 2, 12 ft up. The screen's face is on `face`, and each unit stands `gap` inches north of it. */
const ROOF = { wide: 12_000, deep: 6000, topMm: 144 * IN, thickMm: 200 } as const;
const SCREEN = { x: 6000, face: 1500, long: 10_000, deep: 100, high: 1830 } as const;
const UNIT = { deep: 48, long: 84, rack: 22 } as const;
/** Its panel's hinge, from the unit's middle, and how wide the panel is. */
const SWING = { x: -37, wide: 30 } as const;

/** What the sheet says of each, checked in bim-script's showcase-service test. */
export const SHOWCASE_SERVICE = {
  screen: id("screen"), roof: id("roof"), view: "view-g459-walk", origin, roofMm: ROOF,
  units: [{ id: id("unit-1"), mark: "RTU-21", x: 2900, gapIn: 40 }, { id: id("unit-2"), mark: "RTU-22", x: 8300, gapIn: 14 }],
  says: {
    panel: ["The access panel needs 30 in. to open. There is room.", "The access panel needs 30 in. to open. There is 14 in. to SCREEN-1."],
    filters: ["The filter rack needs 22 in. to slide out. There is room.", "The filter rack needs 22 in. to slide out. There is 14 in. to SCREEN-1."],
  },
} as const;

/** Its panel swings on a hinge at its left end, and its filter rack slides out on rails, both to its own south. */
function unit(): PartTypeDefinition {
  const box = (name: string, [x0, y0, x1, y1]: readonly [number, number, number, number], [z0, z1]: readonly [number, number], material: string): Piece => ({ id: name, plan: [x0 * IN, y0 * IN, x1 * IN, y1 * IN], z: [z0 * IN, z1 * IN], material });
  const use = (name: string, label: string, param: string, open: number, action: string): PartInteraction =>
    ({ id: name, name: label, trigger: "use", body: name, seconds: 0.8, states: [{ name: "Shut", action: "Shut", values: { [param]: 0 } }, { name: "Open", action, values: { [param]: open } }] });
  const movers: Mover[] = [
    { id: "panel", name: "Access panel", piece: "cover", joint: { kind: "revolute", axis: { at: { x: SWING.x * IN, y: -24 * IN, z: 0 }, along: "z" }, value: { formula: "-panel" } } },
    { id: "filters", name: "Filter rack", piece: "rack", joint: { kind: "prismatic", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { formula: "-pulled" } } },
  ];
  const made = playable("Side access rooftop unit",
    [{ name: "panel", label: "Access panel angle", kind: "angle", min: 0, max: 120, default: 0 }, { name: "pulled", label: "Filter rack pulled out", kind: "length", unit: "mm", min: 0, max: UNIT.rack * IN, default: 0 }],
    [
      box("curb", [-40, -21, 40, 22], [0, 8], STEEL),
      box("back", [-42, -1, 42, 24], [8, 50], PANEL),
      ...([[-42, -38], [-6, 12], [38, 42]] as const).map(([x0, x1], i) => box(`post_${i + 1}`, [x0, -24, x1, -1], [11, 48], PANEL)),
      box("lid", [-42, -24, 42, -1], [48, 50], PANEL), box("floor", [-42, -24, 42, -1], [8, 11], PANEL),
      box("cover", [SWING.x, -24, SWING.x + SWING.wide, -23], [11.5, 47.5], PANEL),
      box("rack", [13, -24, 37, -2], [14, 34], STEEL),
    ], movers, [use("panel", "The access panel", "panel", 90, "Open"), use("filters", "The filter rack", "pulled", UNIT.rack * IN, "Slide out")], "Service roof");
  // In plan: the unit, and in thin lines where the panel and the rack go.
  const line = (from: readonly [number, number], to: readonly [number, number]): PartTypeDefinition["symbol"][number] => ({ kind: "line", from: [from[0] * IN, from[1] * IN], to: [to[0] * IN, to[1] * IN], pen: "thin" });
  const { x: hinge, wide } = SWING, out = -24 - UNIT.rack;
  return {
    ...made, ...(made.model ? { model: { ...made.model, planDisplay: "symbol" as const } } : {}),
    symbol: [
      { kind: "rect", center: [0, 0], size: [UNIT.long * IN, UNIT.deep * IN] },
      { kind: "arc", center: [hinge * IN, -24 * IN], radius: wide * IN, startDeg: 270, sweepDeg: 90, pen: "thin" }, line([hinge, -24], [hinge, -24 - wide]),
      line([13, -24], [13, out]), line([13, out], [37, out]), line([37, out], [37, -24]),
    ],
  };
}

/** G-459: a screen in front of two of the same unit. One can be opened and the other can't, and the sheet says by how much. */
export function showcaseServiceSheet(): Command[] {
  const show = { discipline: "architecture", groupDisplay: { [SERVICE_GROUP]: "show" } } as const, planId = "view-g459-plan";
  const { units, says } = SHOWCASE_SERVICE, { wide, deep, topMm, thickMm } = ROOF;
  const walls = [["south", at(100, 100), at(wide - 100, 100)], ["east", at(wide - 100, 100), at(wide - 100, deep - 100)], ["north", at(wide - 100, deep - 100), at(100, deep - 100)], ["west", at(100, deep - 100), at(100, 100)]] as const;
  const screen = yardPart("Roof screen", [
    { plan: [-SCREEN.long / 2, -SCREEN.deep, SCREEN.long / 2, 0], z: [150, SCREEN.high], material: "part.blue" },
    ...[-1, -0.33, 0.33, 1].map((s) => ({ plan: [s * (SCREEN.long / 2 - 50) - 50, -SCREEN.deep, s * (SCREEN.long / 2 - 50) + 50, 0] as const, z: [0, 150] as const, material: "part.black" as const })),
  ]);
  const view = (viewId: string, name: string, eye: readonly [number, number, number], to: readonly [number, number, number], fovDeg: number, by: number): Command[] => [
    {
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(to[0], to[1]), z: to[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 9000 },
      cropBox: { center: { ...at(wide / 2, deep / 2), z: 3000 }, halfSize: { x: wide / 2 + by, y: deep / 2 + by, z: 3200 + by / 2 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine", atmosphere: ON_ITS_OWN } },
  ];
  const gap = (x: number, gapIn: number): Command => ({
    type: "add_drawing_item", itemId: `g459-gap-${gapIn}`, ownerId: planId, shape: "dimension", points: [at(x, SCREEN.face), at(x, SCREEN.face + gapIn * IN)], dim: { kind: "aligned", offsetMm: 0 },
  });
  return [
    { type: "create_group", groupId: SERVICE_GROUP, name: "G-459 Room to service", description: "Synthetic roof; show on its own views only.", defaultVisibility: "hide" },
    ...walls.map(([side, start, end]): Command => ({ type: "create_element", elementId: id(`wall-${side}`), levelId: "L1", kind: "wall", placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: topMm - thickMm } })),
    { type: "create_element", elementId: SHOWCASE_SERVICE.roof, levelId: "L2", kind: "slab", placement: { kind: "area", outline: [at(0, 0), at(wide, 0), at(wide, deep), at(0, deep)] }, size: { thicknessMm: thickMm } },
    { type: "place_part", partId: SHOWCASE_SERVICE.screen, typeId: id("screen-type"), partType: screen, levelId: "L2", position: at(SCREEN.x, SCREEN.face), offsetMm: 0, mark: "SCREEN-1" },
    ...units.map(({ id: partId, mark, x, gapIn }, i): Command => ({
      type: "place_part", partId, typeId: id("unit-type"), ...(i === 0 ? { partType: unit() } : {}), levelId: "L2", position: at(x, SCREEN.face + (gapIn + UNIT.deep / 2) * IN), offsetMm: 0, mark,
    })),
    { type: "assign_elements_to_group", groupId: SERVICE_GROUP, ids: [...walls.map(([side]) => id(`wall-${side}`)), SHOWCASE_SERVICE.roof, SHOWCASE_SERVICE.screen, ...units.map((u) => u.id)] },
    ...view(SHOWCASE_SERVICE.view, "Room to service", [1200, 4900, topMm + 1700], [5600, 2100, topMm + 700], 65, 6000),
    ...view("view-g459-above", "Room to service, from above", [-3400, 10_600, topMm + 6200], [5700, 2700, topMm - 900], 44, 300),
    {
      type: "create_view", viewId: planId, name: "Room to service, plan", viewType: "floor_plan",
      crop: { min: at(-300, 900), max: at(wide + 300, 4300) }, props: { ...show, level: "Level 2", scale: 80, cutHeightMm: 900 },
    },
    ...units.map(({ x, gapIn }) => gap(x + UNIT.long / 2 * IN + 250, gapIn)),
    { type: "create_sheet", sheetId, number: "G-459", name: "ROOM TO SERVICE", discipline: "general", group: "Coordination", sortOrder: 8459, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g459-above", sheetId, viewId: "view-g459-above", center: { x: 92, y: 78 }, scale: 115 },
    { type: "place_viewport", viewportId: "vp-g459-plan", sheetId, viewId: planId, center: { x: 250, y: 80 }, scale: 80 },
    showcaseTable(sheetId, "note-g459-answers", 2.6, 22, 160, 318, "CAN IT BE OPENED WHERE IT STANDS", [
      "Unit | Roof alone | Full Showcase | Roof measurement",
      ...units.flatMap(({ mark }, i) => [says.panel[i], says.filters[i]].map((line) => `${mark} | ${i === 0 ? "Opens | Not proven" : "Blocked | Blocked"} | ${line}`)),
    ]),
    {
      type: "create_text_note", itemId: "note-g459-service", ownerId: sheetId, at: { x: 22, y: 206 }, width: 318, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: "The two units are the same. Only the room in front of them differs. The check moves each panel and rack all the way, where it stands, past everything solid in the model, and measures along the way it sets off. Ask it from a script with checks.uses. The arc and the box in the plan are the room they take. Move SCREEN-1 or RTU-22 and ask again." }] },
        { runs: [{ text: "RTU-21 opens on this roof alone. The full Showcase has unloaded links. Check those models before calling it clear. SCREEN-1 blocks RTU-22 either way. Sizes are illustrative." }] },
      ],
    },
  ];
}
