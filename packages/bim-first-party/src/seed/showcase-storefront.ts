// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const GROUP = "group-a1111-storefront";

/** A study beside the campus: its wall, door and window stay out of the building's schedules and takeoffs. */
export const EXCLUDE_STOREFRONT = { path: "group_id", op: "not_equals", value: GROUP } as const;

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
  const groupId = GROUP;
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
        { runs: [{ text: "A mullion stands at each jamb of door SF-1 and window SF-W1. No mullion, track or glass crosses either one." }] },
        { runs: [{ text: "The rest of the wall is split into even bays of 1200 mm or less." }] },
        { runs: [{ text: "The plan, elevation, section and 3D view draw the same bars and glass. At coarse detail an elevation or section draws the wall as one block." }] },
        { runs: [{ text: "Run the example storefront-door to build one with building.curtainWall(ctx, spec)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1111-storefront-plan", sheetId, viewId: planId, center: { x: 125, y: 105 }, scale: 48, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1111-storefront-elevation", sheetId, viewId: elevationId, center: { x: 125, y: 200 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1111-storefront-section", sheetId, viewId: sectionId, center: { x: 285, y: 200 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1111-storefront", sheetId, viewId, center: { x: 285, y: 92 }, scale: 75 },
  ];
}
