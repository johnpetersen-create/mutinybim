// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, GRAVITY_TRANSFER_SHEET_ID, houseFramingCommands, proposeHouseFraming, ROOF_FRAMING_SHEET_ID, transferSettingValues, type HouseRoofStock } from "@permitzip/bim-pack-structural";

/**
 * S-625: framing proposed for a whole house and stored as proposed (structural.proposeHouseFraming). A 40 ft x 24 ft
 * house with a wing whose gable roof crosses the main one: the setup frames the two together with valley rafters, and
 * puts the ridge beams' posts in the end walls and under the crossing. A 24 ft garage on a ridge board, with rafter
 * and collar ties, and a small gable over its door built over the main roof. The walls that carry rafters are framed
 * as bearing. The house's roof load goes to its footings. Stock, spans and loads are synthetic; nothing is sized.
 */
const IN = 25.4;
const X0 = 1_000_000;
const Y0 = 880_000;
const WALL_IN = 96;
const L = 480;
const W = 288;
const [WX0, WX1, WY] = [120, 408, -120];
const G = 720;
const BASE_IN = WALL_IN + 7.25 * Math.sqrt(1.25) - 2 - 6;
const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });

export const HOUSE_SETUP_SHEET = "sheet-s625-house-setup";
export const HOUSE_SETUP_GROUP = "group-s625-house-setup";
export const HOUSE_SETUP_LOADS_GROUP = "group-s625-loads";
export const HOUSE_SETUP_IDS = {
  roofs: ["s625-roof-main", "s625-roof-wing", "s625-roof-garage", "s625-roof-dormer"], house: "s625-framing-roof-main", garage: "s625-framing-roof-garage", transfer: "s625-transfer",
  plan: "view-s625-plan", section: "view-s625-section", threeD: "view-s625-3d",
} as const;
const ids = HOUSE_SETUP_IDS;

const HOUSE_ROOFS: HouseRoofStock = { rafterSize: "2x8", spacingMm: 16 * IN, ridge: "beam", ridgeSize: "3-2x12", ridgePosts: { size: "6x6", maxSpacingMm: 24 * 12 * IN, baseZMm: 0 }, valleySize: "2-2x10" };
const GARAGE_ROOFS: HouseRoofStock = { rafterSize: "2x8", spacingMm: 16 * IN, ridge: "board", ridgeSize: "2x10", valleyPlateSize: "2x8", rafterTies: { size: "2x6", abovePlateMm: 0, every: 1 }, collarTies: { size: "2x4", belowRidgeMm: 18 * IN, every: 3 } };

/** The house and the garage: walls, roofs and the house's footings. */
export function showcaseHouseSetup(): readonly Command[] {
  const wall = (id: string, from: [number, number], to: [number, number]): Command => ({ type: "create_element", elementId: `s625-w-${id}`, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...from), end: at(...to) }, size: { thicknessMm: 5.5 * IN, heightMm: WALL_IN * IN } });
  const roof = (elementId: string, outline: [number, number][], direction: number, mark: string): Command => ({
    type: "create_element", elementId, kind: "architecture.roof", levelId: "L1", placement: { kind: "area", outline: outline.map((p) => at(...p)) }, size: { thicknessMm: Math.round(IN) },
    values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": direction, "architecture.slope_rise": 0.5, "architecture.base_offset_mm": Math.round(BASE_IN * IN * 10) / 10, mark },
  } as Command);
  const footing = (n: number, x: number, y: number, w: number, d: number): Command => ({
    type: "create_element", elementId: `s625-f${n}`, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: at(x, y), rotationDeg: 0 },
    size: { widthMm: Math.round(w * IN), depthMm: Math.round(d * IN) }, values: { "struct.footing_thickness_mm": Math.round(10 * IN) },
  } as Command);
  return [
    wall("north", [0, W - 2.75], [L, W - 2.75]), wall("south-west", [0, 2.75], [WX0 + 5.5, 2.75]), wall("south-east", [WX1 - 5.5, 2.75], [L, 2.75]),
    wall("wing-west", [WX0 + 2.75, WY], [WX0 + 2.75, 0]), wall("wing-east", [WX1 - 2.75, WY], [WX1 - 2.75, 0]),
    wall("west", [2.75, 5.5], [2.75, W - 5.5]), wall("east", [L - 2.75, 5.5], [L - 2.75, W - 5.5]), wall("wing-south", [WX0 + 5.5, WY + 2.75], [WX1 - 5.5, WY + 2.75]),
    footing(1, L / 2, W - 2.75, L + 24, 24), footing(2, WX0 / 2, 2.75, WX0 + 24, 24), footing(3, (WX1 + L) / 2, 2.75, L - WX1 + 24, 24), footing(4, WX0 + 2.75, WY / 2, 24, 24 - WY), footing(5, WX1 - 2.75, WY / 2, 24, 24 - WY),
    footing(6, 2.75, W / 2, 24, W - 24), footing(7, L - 2.75, W / 2, 24, W - 24), footing(8, (WX0 + WX1) / 2, WY + 2.75, WX1 - WX0 - 24, 24), footing(9, (WX0 + WX1) / 2, W / 2, 36, 36),
    roof(ids.roofs[0], [[0, -12], [L, -12], [L, W + 12], [0, W + 12]], 90, "S625 MAIN"), roof(ids.roofs[1], [[WX0 - 12, WY], [WX1 + 12, WY], [WX1 + 12, W / 2], [WX0 - 12, W / 2]], 0, "S625 WING"),
    wall("garage-south", [G, 2.75], [G + W, 2.75]), wall("garage-north", [G, W - 2.75], [G + W, W - 2.75]), wall("garage-west", [G + 2.75, 5.5], [G + 2.75, W - 5.5]), wall("garage-east", [G + W - 2.75, 5.5], [G + W - 2.75, W - 5.5]),
    roof(ids.roofs[2], [[G, -12], [G + W, -12], [G + W, W + 12], [G, W + 12]], 90, "S625 GARAGE"), roof(ids.roofs[3], [[G + 84, -12], [G + 204, -12], [G + 204, 60], [G + 84, 60]], 0, "S625 DORMER"),
  ];
}

/** The proposal for each building, stored, and the house's roof load carried down. Read from `m`, which holds the walls and roofs. */
export function showcaseHouseSetupFraming(m: ModelState): readonly Command[] {
  // Only this sheet's elements and the levels: the rest of the Showcase is another building's business.
  const elements: Record<string, BimElement> = Object.fromEntries([...elementsOfKind(m.elements, "level"), ...Object.values(m.elements).filter((e) => e.id.startsWith("s625-"))].map((e) => [e.id, e]));
  const walls = { studSize: "2x6", spacingMm: 16 * IN, topPlates: 2, headerSize: "2-2x10", jacksPerSide: 1, kingsPerSide: 1 } as const;
  const garage = Object.keys(elements).filter((id) => /garage|dormer/.test(id));
  const items = [
    ...proposeHouseFraming(elements, { roofs: HOUSE_ROOFS, walls, except: garage }, "imperial").filter((i) => i.kind === "roof" || i.because.some((b) => b.startsWith("Bearing"))),
    ...proposeHouseFraming(elements, { roofs: GARAGE_ROOFS, only: garage }, "imperial"),
  ];
  const stuck = items.find((i) => i.kind === "roof" && i.action !== "frame");
  if (stuck) throw new Error(`S-625: ${stuck.key}: ${[...stuck.because, ...stuck.findings.map((f) => f.message)].join(" ")}`);
  const encoded = transferSettingValues({ framing: [ids.house], roofLoads: { dead: { psf: 15, source: "Synthetic roof dead load" }, snow: { psf: 25, source: "Synthetic balanced roof snow" } } });
  if ("refused" in encoded) throw new Error(`S-625: ${encoded.refused}`);
  return [
    ...houseFramingCommands(elements, items, (key) => `s625-framing-${key.replace(/^\w+:s625-/, "")}`, items.filter((i) => i.kind === "wall" && i.values).map((i) => i.key)),
    {
      type: "create_element", elementId: ids.transfer, levelId: "L1", kind: "component", category: GRAVITY_TRANSFER_CATEGORY, classId: GRAVITY_TRANSFER_CLASS, placement: { kind: "point", position: at(-30, -30), rotationDeg: 0 },
      size: { widthMm: 305, depthMm: 305 }, values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Command,
  ];
}

export function showcaseHouseSetupSheet(m: ModelState): readonly Command[] {
  const show = { groupDisplay: { [HOUSE_SETUP_GROUP]: "show" as const }, discipline: "structure" };
  const sheetId = HOUSE_SETUP_SHEET;
  const block = (itemId: string, x: number, y: number, subjectId: string, title: string, template: string, options: Record<string, unknown> = {}): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize: 1.5, block: { template: title, subjectId, title, calc: { template, options } } } as Command);
  const mine = Object.keys(m.elements).filter((id) => id.startsWith("s625-")).sort();
  const loads = (id: string): boolean => id === ids.transfer || /^s625-f\d$/.test(id);
  const [min, max] = [at(-36, WY - 36), at(G + W + 36, W + 36)];
  return [
    { type: "create_group", groupId: HOUSE_SETUP_GROUP, name: "S-625 House Setup", description: "A synthetic house and garage framed by the whole-house setup; shown only on S-625.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: HOUSE_SETUP_GROUP, ids: mine.filter((id) => !loads(id)) },
    // Kept apart: the load arrows and the footings under the walls would crowd the framing plan. S-611 draws a load plan.
    { type: "create_group", groupId: HOUSE_SETUP_LOADS_GROUP, name: "S-625 Loads and Footings", description: "S-625's load path and the footings it ends on, in no view.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: HOUSE_SETUP_LOADS_GROUP, ids: mine.filter(loads) },
    { type: "create_view", viewId: ids.plan, name: "House Setup, Roof Framing", viewType: "floor_plan", crop: { min, max }, props: { ...show, level: "Level 1", scale: 96, detailLevel: "medium" } } as Command,
    { type: "create_view", viewId: ids.section, name: "Garage, Rafter and Collar Ties", viewType: "section", crop: { min: { x: 0, y: -304.8 }, max: { x: 28 * 304.8, y: 16 * 304.8 } }, props: { ...show, scale: 48, section: { start: at(G + 240, -24), end: at(G + 240, W + 24), depthMm: 4 * 304.8, direction: 1, referencingViewId: ids.plan } } } as Command,
    { type: "create_view", viewId: ids.threeD, name: "House Setup, 3D", viewType: "three_d", crop: { min, max }, props: { ...show, scale: 96 } } as Command,
    { type: "set_3d_crop_box", viewId: ids.threeD, box: { center: { ...at((G + W) / 2, (W + WY) / 2), z: 8 * 304.8 }, halfSize: { x: 46 * 304.8, y: 22 * 304.8, z: 10 * 304.8 }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId, number: "S-625", name: "HOUSE FRAMING SETUP", discipline: "structure", group: "Structural", sortOrder: 367.99998 },
    { type: "place_viewport", viewportId: "vp-s625-plan", sheetId, viewId: ids.plan, center: { x: 175, y: 110 } },
    { type: "place_viewport", viewportId: "vp-s625-section", sheetId, viewId: ids.section, center: { x: 130, y: 250 } },
    { type: "place_viewport", viewportId: "vp-s625-3d", sheetId, viewId: ids.threeD, center: { x: 175, y: 445 } },
    block("calc-s625-house", 360, 24, ids.house, "HOUSE: CROSSING GABLES ON VALLEY RAFTERS (LAYOUT, NOT A DESIGN)", ROOF_FRAMING_SHEET_ID),
    block("calc-s625-garage", 360, 300, ids.garage, "GARAGE: RIDGE BOARD, TIES AND A BUILT-OVER GABLE (LAYOUT, NOT A DESIGN)", ROOF_FRAMING_SHEET_ID),
    block("calc-s625-path", 600, 24, ids.transfer, "HOUSE ROOF LOAD TO FOOTINGS, BY CASE (NOT A DESIGN)", GRAVITY_TRANSFER_SHEET_ID, { memberRows: 0 }),
    {
      type: "create_text_note", itemId: "note-s625-basis", ownerId: sheetId, at: { x: 600, y: 360 }, width: 190, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "FRAMED FROM STATED LUMBER", bold: true }] }, ...[
        "1. THE ENGINEER STATES SIZES, SPACINGS AND SPANS. THE SETUP FINDS WHAT CAN CARRY THE FRAMING AND SAYS WHY; IT SIZES NOTHING.",
        "2. ROOFS THAT CROSS ARE FRAMED TOGETHER. A VALLEY RAFTER CARRIES THE JACKS OF BOTH.",
        "3. A RIDGE BOARD CARRIES NOTHING. RAFTER TIES AT THE PLATES HOLD THE RAFTERS' PUSH; COLLAR TIES DO NOT.",
        "4. FRAMING THAT IS THERE ALREADY IS KEPT WHEN THE SETUP RUNS AGAIN.",
        "SYNTHETIC. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
