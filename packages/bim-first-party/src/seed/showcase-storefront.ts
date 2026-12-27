// SPDX-License-Identifier: Apache-2.0
import { commandSchema, MATERIAL_GLAZING_ID_KEY, type Command } from "@permitzip/bim-kernel";
import { BOTTOM_RAIL_KEY, mullionValues, STILE_KEY } from "@permitzip/bim-pack-architecture";

export const STOREFRONT_GROUP = "group-a1111-storefront";

/** A study beside the campus: its wall, door and window stay out of the building's schedules and takeoffs. */
export const EXCLUDE_STOREFRONT = { path: "group_id", op: "not_equals", value: STOREFRONT_GROUP } as const;

/**
 * A-1111: a storefront with a double door and a window in it. Its frame has an upright at each jamb and a bar at each
 * head and raised sill, the bays between are even, and no mullion, track or glass crosses an opening. The plan,
 * elevation, section and 3D view on the sheet all draw one layout.
 */
export function showcaseStorefront(): readonly Command[] {
  const wallId = "showcase-storefront-wall";
  const viewId = "view-a1111-storefront";
  const planId = "view-a1111-storefront-plan";
  const elevationId = "view-a1111-storefront-elevation";
  const sectionId = "view-a1111-storefront-section";
  const sheetId = "sheet-a1111-storefront";
  const groupId = STOREFRONT_GROUP;
  const doorId = "showcase-storefront-door";
  const windowId = "showcase-storefront-window";
  // Away from the campus plans and schedules, past the renovation (A-1103) so its plans don't show this section's mark.
  const placed = (x: number, y: number) => ({ x: 250_000 + x, y: 295_000 + y });
  return [
    { type: "create_group", groupId, name: "A-1111 Storefront", defaultVisibility: "hide" },
    {
      type: "create_element", elementId: wallId, kind: "wall", levelId: "L1", typeId: "type-wall-curtain",
      placement: { kind: "line", start: placed(0, 0), end: placed(9000, 0) },
      size: { heightMm: 3300, thicknessMm: 127 },
    },
    {
      type: "create_hosted", elementId: doorId, kind: "opening", openingType: "door", hostId: wallId,
      s: 3300, side: 1, mark: "SF-1", size: { widthMm: 1830, heightMm: 2134 },
      values: { "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" },
    },
    {
      type: "create_hosted", elementId: windowId, kind: "opening", openingType: "window", hostId: wallId,
      s: 6900, side: 1, mark: "SF-W1", size: { widthMm: 1500, heightMm: 1200 }, values: { "opening.sill_mm": 900 },
    },
    { type: "assign_elements_to_group", groupId, ids: [wallId, doorId, windowId] },
    {
      type: "create_view", viewId, name: "Storefront in 3D", viewType: "three_d",
      props: { discipline: "architecture", visualStyle: "realistic", projection: "perspective", detailLevel: "fine", groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "set_3d_view_camera", viewId,
      camera: {
        eye: { ...placed(-2500, -8000), z: 3200 }, target: { ...placed(4500, 0), z: 1600 },
        up: { x: 0, y: 0, z: 1 }, fovDeg: 55, orthoHeightMm: 5000,
      },
    },
    { type: "set_3d_crop_box", viewId, box: { center: { ...placed(4500, 0), z: 1700 }, halfSize: { x: 4700, y: 600, z: 1800 }, rotationDeg: 0 } },
    {
      type: "create_view", viewId: planId, name: "Storefront plan", viewType: "floor_plan",
      crop: { min: placed(-300, -1500), max: placed(9300, 1500) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_view", viewId: elevationId, name: "Storefront elevation", viewType: "elevation",
      crop: { min: { x: -300, y: -200 }, max: { x: 9300, y: 3600 } },
      props: { section: { start: placed(0, -1500), end: placed(9000, -1500), direction: 1, depthMm: 3000 }, scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    {
      // Through the window, so the sill bar, head bar, rail and both panes are cut.
      type: "create_view", viewId: sectionId, name: "Storefront section", viewType: "section",
      crop: { min: { x: 600, y: -200 }, max: { x: 1800, y: 3600 } },
      props: { section: { start: placed(6900, -1200), end: placed(6900, 1200), direction: -1, depthMm: 1500 }, scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_sheet", sheetId, number: "A-1111", name: "STOREFRONT OPENINGS", discipline: "architecture",
      group: "Architectural", sortOrder: 1111, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1111-storefront", ownerId: sheetId, at: { x: 22, y: 20 },
      width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "A STOREFRONT FRAMES ITS OWN OPENINGS", bold: true }] },
        { runs: [{ text: "A mullion stands at each jamb of door SF-1 and window SF-W1. No bar or glass crosses either one. The door's leaves are glazed." }] },
        { runs: [{ text: "The rest of the wall is split into even bays of 1200 mm or less." }] },
        { runs: [{ text: "The plan, elevation, section and 3D view draw the same bars and glass. At coarse detail an elevation or section draws the wall as one block." }] },
        { runs: [{ text: "Run the example storefront-door to build one with building.curtainWall(ctx, spec)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1111-storefront-plan", sheetId, viewId: planId, center: { x: 125, y: 105 }, scale: 48, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1111-storefront-elevation", sheetId, viewId: elevationId, center: { x: 125, y: 200 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1111-storefront-section", sheetId, viewId: sectionId, center: { x: 285, y: 200 }, scale: 48, titleOffsetMm: { x: -20, y: 0 } },
    { type: "place_viewport", viewportId: "vp-a1111-storefront", sheetId, viewId, center: { x: 285, y: 92 }, scale: 75 },
  ];
}

/**
 * A-1112: a storefront framed by its own settings, stored on its wall type: exact mullion positions, one face width and
 * two transoms, the lower one in line with the bar over a single glazed door. The door has its own bottom rail and stiles. Beside A-1111's, in the same group, so it
 * stays out of the building's schedules too.
 */
export function showcaseMullionSettings(): readonly Command[] {
  const typeId = "type-wall-storefront-set-out";
  const wallId = "showcase-mullions-wall";
  const doorId = "showcase-mullions-door";
  const viewId = "view-a1112-mullions";
  const planId = "view-a1112-mullions-plan";
  const elevationId = "view-a1112-mullions-elevation";
  const sheetId = "sheet-a1112-mullions";
  const show = { discipline: "architecture", groupDisplay: { [STOREFRONT_GROUP]: "show" } } as const;
  const placed = (x: number, y: number) => ({ x: 265_000 + x, y: 295_000 + y });
  const framing = Object.fromEntries(Object.entries(mullionValues({ positionsMm: [900, 1800, 2700, 4950, 5800], widthMm: 50, transomsMm: [2159, 2750] })).flatMap(([k, v]) => (v === null ? [] : [[k, v] as const])));
  return [
    {
      type: "create_element_type", typeId, name: "Storefront with set-out mullions", forKinds: ["wall"],
      values: { "material.id": "architecture.curtain_wall_glass", "architecture.wall_function": "CURTAIN", "architecture.mullion_material": "architecture.charcoal_metal", ...framing },
    },
    {
      type: "create_element", elementId: wallId, kind: "wall", levelId: "L1", typeId,
      placement: { kind: "line", start: placed(0, 0), end: placed(7200, 0) },
      size: { heightMm: 3300, thicknessMm: 127 },
    },
    {
      type: "create_hosted", elementId: doorId, kind: "opening", openingType: "door", hostId: wallId,
      s: 3600, side: 1, mark: "SF-2", size: { widthMm: 1000, heightMm: 2134 },
      values: { "architecture.door_operation": "SINGLE_SWING_RIGHT", [BOTTOM_RAIL_KEY]: 255, [STILE_KEY]: 90 },
    },
    { type: "assign_elements_to_group", groupId: STOREFRONT_GROUP, ids: [wallId, doorId] },
    { type: "create_view", viewId, name: "Mullion settings in 3D", viewType: "three_d", props: { ...show, visualStyle: "realistic", projection: "perspective", detailLevel: "fine" } },
    {
      type: "set_3d_view_camera", viewId,
      camera: { eye: { ...placed(-2000, -7000), z: 3000 }, target: { ...placed(3600, 0), z: 1600 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 55, orthoHeightMm: 5000 },
    },
    { type: "set_3d_crop_box", viewId, box: { center: { ...placed(3600, 0), z: 1700 }, halfSize: { x: 3800, y: 600, z: 1800 }, rotationDeg: 0 } },
    { type: "create_view", viewId: planId, name: "Mullion settings plan", viewType: "floor_plan", crop: { min: placed(-300, -1200), max: placed(7500, 1500) }, props: { ...show, level: "Level 1", scale: 48 } },
    {
      type: "create_view", viewId: elevationId, name: "Mullion settings elevation", viewType: "elevation",
      crop: { min: { x: -300, y: -200 }, max: { x: 9000, y: 3600 } },
      props: { ...show, section: { start: placed(0, -1500), end: placed(7200, -1500), direction: 1, depthMm: 3000 }, scale: 48 },
    },
    { type: "create_sheet", sheetId, number: "A-1112", name: "STOREFRONT MULLIONS", discipline: "architecture", group: "Architectural", sortOrder: 1112, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1112-mullions", ownerId: sheetId, at: { x: 22, y: 20 }, width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "A STOREFRONT TAKES ITS MULLIONS FROM ITS TYPE", bold: true }] },
        { runs: [{ text: "Mullions stand 900, 1800, 2700, 4950 and 5800 mm from the wall's start, and at each side of door SF-2." }] },
        { runs: [{ text: "Exact positions win over a spacing. To use a spacing, clear the positions in the same edit." }] },
        { runs: [{ text: "Every bar is 50 mm wide. The transoms are at 2159 mm, in line with the bar over the door, and 2750 mm." }] },
        { runs: [{ text: "The door's glazed leaf takes the mullions' finish. Its bottom rail is 255 mm high (120 mm if left blank), and its stiles and top rail are 90 mm wide (60 mm if left blank)." }] },
        { runs: [{ text: "Run the example storefront-mullions, or call building.setMullions(ctx, ids, spec) on a wall or a wall type." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1112-mullions-plan", sheetId, viewId: planId, center: { x: 110, y: 105 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1112-mullions-elevation", sheetId, viewId: elevationId, center: { x: 126, y: 200 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1112-mullions", sheetId, viewId, center: { x: 283, y: 150 }, scale: 60 },
  ];
}

export const WINDOW_GLASS_SHEET = "sheet-a1113-window-glass";
export const WINDOW_GLASS_IDS = {
  type: "type-window-clear-glass",
  usual: "showcase-glass-usual",
  clear: "showcase-glass-clear",
  bronze: "showcase-glass-bronze",
  door: "showcase-glass-door",
} as const;
export const BRONZE_GLASS = "project.bronze_glass";

/**
 * A-1113: glass with a material of its own. Three windows and a glazed door in one wall, with an oak wall behind them so
 * each glass shows what it lets through. In A-1111's group, so it stays out of the building's schedules too.
 */
export function showcaseWindowGlass(): readonly Command[] {
  const wallId = "showcase-glass-wall";
  const behindId = "showcase-glass-backdrop";
  const viewId = "view-a1113-glass";
  const planId = "view-a1113-glass-plan";
  const elevationId = "view-a1113-glass-elevation";
  const sheetId = WINDOW_GLASS_SHEET;
  const ids = WINDOW_GLASS_IDS;
  const show = { discipline: "architecture", groupDisplay: { [STOREFRONT_GROUP]: "show" } } as const;
  const placed = (x: number, y: number) => ({ x: 280_000 + x, y: 295_000 + y });
  const glass = (materialId: string) => ({ [MATERIAL_GLAZING_ID_KEY]: materialId });
  const window = (elementId: string, s: number, mark: string, more: { readonly typeId?: string; readonly values?: Readonly<Record<string, string>> } = {}): Command => ({
    type: "create_hosted", elementId, kind: "opening", openingType: "window", hostId: wallId, s, side: 1, mark, size: { widthMm: 1500, heightMm: 1500 },
    ...(more.typeId ? { typeId: more.typeId } : {}), values: { "opening.sill_mm": 900, ...more.values },
  });
  return [
    commandSchema.parse({ type: "save_catalog_entry", entry: { type: "material", id: BRONZE_GLASS, name: "Bronze tinted glass", category: "glazing", color: "#6b4a2f", roughness: 0.05, opacity: 0.55 } }),
    { type: "create_element_type", typeId: ids.type, name: "Window with clear glass", forKinds: ["opening"], size: { widthMm: 1500, heightMm: 1500 }, values: glass("architecture.clear_glazing") },
    {
      type: "create_element", elementId: wallId, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: placed(0, 0), end: placed(9000, 0) }, size: { heightMm: 3000, thicknessMm: 200 },
      values: { "material.id": "architecture.plaster_warm" },
    },
    {
      type: "create_element", elementId: behindId, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: placed(0, 1800), end: placed(9000, 1800) }, size: { heightMm: 3000, thicknessMm: 100 },
      values: { "material.id": "architecture.wood_oak" },
    },
    window(ids.usual, 1300, "WG-1"),
    window(ids.clear, 3300, "WG-2", { typeId: ids.type }),
    window(ids.bronze, 5300, "WG-3", { values: glass(BRONZE_GLASS) }),
    {
      type: "create_hosted", elementId: ids.door, kind: "opening", openingType: "door", hostId: wallId,
      s: 7600, side: -1, mark: "DG-1", size: { widthMm: 1000, heightMm: 2134 },
      values: { "architecture.door_operation": "SINGLE_SWING_RIGHT", "architecture.glazed_leaf": true, ...glass("architecture.clear_glazing") },
    },
    { type: "assign_elements_to_group", groupId: STOREFRONT_GROUP, ids: [wallId, behindId, ids.usual, ids.clear, ids.bronze, ids.door] },
    { type: "create_view", viewId, name: "Glass materials in 3D", viewType: "three_d", props: { ...show, visualStyle: "realistic", projection: "perspective", detailLevel: "fine" } },
    {
      type: "set_3d_view_camera", viewId,
      camera: { eye: { ...placed(3000, -8500), z: 2200 }, target: { ...placed(4500, 0), z: 1500 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 5000 },
    },
    { type: "set_3d_crop_box", viewId, box: { center: { ...placed(4500, 900), z: 1550 }, halfSize: { x: 4600, y: 1200, z: 1600 }, rotationDeg: 0 } },
    { type: "create_view", viewId: planId, name: "Glass materials plan", viewType: "floor_plan", crop: { min: placed(-300, -1300), max: placed(9300, 2100) }, props: { ...show, level: "Level 1", scale: 48 } },
    {
      type: "create_view", viewId: elevationId, name: "Glass materials elevation", viewType: "elevation", crop: { min: { x: -300, y: -200 }, max: { x: 9300, y: 3300 } },
      props: { ...show, section: { start: placed(0, -1500), end: placed(9000, -1500), direction: 1, depthMm: 1600 }, scale: 48 },
    },
    { type: "create_sheet", sheetId, number: "A-1113", name: "GLASS MATERIALS", discipline: "architecture", group: "Architectural", sortOrder: 1113, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1113-glass", ownerId: sheetId, at: { x: 22, y: 20 }, width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "GLASS HAS A MATERIAL OF ITS OWN", bold: true }] },
        { runs: [{ text: "WG-1 names no glass, so it keeps the usual look. WG-2 takes clear glass from its type." }] },
        { runs: [{ text: "WG-3 names a bronze tinted glass saved in this model. The glass in door DG-1 is clear." }] },
        { runs: [{ text: "The frames keep their own finish. Only the look changes: U-value and solar values stay as authored." }] },
        { runs: [{ text: "A sheet prints a 3D view as lines. Open view 3 in the editor, or render a still of it, to see each glass." }] },
        { runs: [{ text: "Run the example window-glass, or call rendering.setFaceMaterials(ctx, ids, { glazing }) on elements or their types." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1113-glass-plan", sheetId, viewId: planId, center: { x: 125, y: 95 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1113-glass-elevation", sheetId, viewId: elevationId, center: { x: 125, y: 206 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1113-glass", sheetId, viewId, center: { x: 283, y: 95 }, scale: 90 },
  ];
}
