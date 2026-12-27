// SPDX-License-Identifier: Apache-2.0
import { extractModelAnalyticalBoundaries, unfilledExteriorOpenings, type AnalyticalSubSurface, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_DOOR_U_SI, evaluateAnalyticalDesignDaySpaces } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { STOREFRONT_GROUP } from "./showcase-storefront";
import { showcaseTable } from "./showcase-table";

/**
 * A-1114: a storefront set in a framed opening of a masonry wall, and a second opening with nothing in it. The sheet
 * draws the walls, storefront, door and holes that are saved. As on M-311, the room behind them is drawn in a copy of
 * the model that is never saved, because every whole-building check would count it. The table is what the energy tools
 * read there. The `storefront-in-wall-opening` example draws the same thing.
 */
export const STOREFRONT_IN_WALL = {
  sheetId: "sheet-a1114-storefront-in-wall", tableId: "note-a1114-read", wallId: "a1114-south", holeId: "a1114-hole", frontId: "a1114-storefront", doorId: "a1114-door", emptyId: "a1114-empty", spaceId: "sp-a1114-shop",
} as const;
const { sheetId, tableId, wallId, holeId, frontId, doorId, emptyId, spaceId } = STOREFRONT_IN_WALL;

/** Applies commands to a model and returns the result, as the seed's own runner does. */
type SeedRunner = (model: ModelState, commands: readonly Command[]) => ModelState;

// In line with A-1111 and A-1112, well past both.
const placed = (x: number, y: number) => ({ x: 300_000 + x, y: 295_000 + y });
const CORNERS = [placed(0, 0), placed(9000, 0), placed(9000, 6000), placed(0, 6000)] as const;

function walls(): readonly Command[] {
  const [sw, se, ne, nw] = CORNERS;
  const edges = [["south", sw, se], ["east", se, ne], ["north", ne, nw], ["west", nw, sw]] as const;
  return [
    ...edges.map(([side, start, end]): Command => ({
      type: "create_element", elementId: `a1114-${side}`, kind: "wall", levelId: "L1",
      placement: { kind: "line", start, end },
      size: { heightMm: 3600, thicknessMm: 300 },
      values: { "material.id": "architecture.brick_red", "architecture.is_external": true },
    })),
    { type: "create_hosted", elementId: holeId, kind: "opening", openingType: "opening", hostId: wallId, s: 3000, side: 1, mark: "SF-WO-1", size: { widthMm: 4000, heightMm: 2700 }, values: { "opening.sill_mm": 0 } },
    { type: "create_hosted", elementId: emptyId, kind: "opening", openingType: "opening", hostId: wallId, s: 7500, side: 1, mark: "SF-WO-2", size: { widthMm: 1200, heightMm: 1200 }, values: { "opening.sill_mm": 900 } },
    {
      type: "create_element", elementId: frontId, kind: "wall", levelId: "L1", typeId: "type-wall-curtain",
      placement: { kind: "line", start: placed(1000, 0), end: placed(5000, 0) }, size: { heightMm: 2700, thicknessMm: 115 },
      values: { "architecture.thermal_transmittance": 1.8, "architecture.shgc": 0.27 },
    },
    { type: "create_hosted", elementId: doorId, kind: "opening", openingType: "door", hostId: frontId, s: 1000, side: 1, mark: "SF-3", size: { widthMm: 1000, heightMm: 2100 }, values: { "architecture.door_operation": "SINGLE_SWING_LEFT" } },
  ];
}

/** What the energy tools read in the south wall, from a copy of `model` with the room drawn in it. */
export function storefrontInWallStudy(model: ModelState, run: SeedRunner) {
  const copy = run(model, [{ type: "create_space", spaces: [{ spaceId, levelId: "L1", number: "SF-101", name: "SHOP", ceilingHeightMm: 3600, outline: [...CORNERS] }] }]);
  const { spaces } = extractModelAnalyticalBoundaries(copy);
  const room = spaces.find((s) => s.spaceId === spaceId);
  const south = room?.surfaces.find((s) => s.sourceElementId === wallId);
  if (!room || !south) throw new Error("Showcase A-1114: the shop has no south wall.");
  const load = evaluateAnalyticalDesignDaySpaces({ model: copy, allowedSpaceIds: new Set([room.spaceId]) }).spaces[0];
  if (!load) throw new Error("Showcase A-1114: the shop has no design-day load.");
  return { south, empty: unfilledExteriorOpenings([room]), load };
}

// Use m² alongside the U-values and include the equivalent area on US prints.
const area = (m2: number): string => `${m2.toFixed(2)} m²[ (${convert(m2, "m2", "ft2").toFixed(1)} {units.ft2|})]`;
const heat = (watts: number): string => `${Math.round(watts)} W (${Math.round(convert(watts, "W", "Btu/h")).toLocaleString("en-US")} Btu/h)`;

export function showcaseStorefrontInWall(model: ModelState, run: SeedRunner): readonly Command[] {
  const built = walls();
  const study = run(model, built);
  const { south, empty, load } = storefrontInWallStudy(study, run);
  const opening = study.elements[holeId];
  if (opening?.kind !== "opening") throw new Error("Showcase A-1114: missing storefront opening SF-WO-1.");
  const sum = (id: string): number => south.subSurfaces.reduce((t, s) => t + (s.elementId === id ? s.grossAreaM2 : 0), 0);
  const glass = south.subSurfaces.find((s): s is AnalyticalSubSurface => s.elementId === frontId);
  const hole = empty.find((o) => o.elementId === emptyId);
  if (!glass || !hole) throw new Error("Showcase A-1114: the south wall does not hold the storefront and the empty opening.");
  const holeM2 = convert(opening.width * opening.height, "mm2", "m2");
  const show = { discipline: "architecture", groupDisplay: { [STOREFRONT_GROUP]: "show" } } as const;
  const viewId = "view-a1114-3d";
  const planId = "view-a1114-plan";
  const elevationId = "view-a1114-elevation";
  return [
    ...built,
    { type: "assign_elements_to_group", groupId: STOREFRONT_GROUP, ids: ["a1114-south", "a1114-east", "a1114-north", "a1114-west", holeId, emptyId, frontId, doorId] },
    { type: "create_view", viewId, name: "Storefront in a masonry wall in 3D", viewType: "three_d", props: { ...show, visualStyle: "realistic", projection: "perspective", detailLevel: "fine" } },
    { type: "set_3d_view_camera", viewId, camera: { eye: { ...placed(-1500, -9000), z: 3400 }, target: { ...placed(4400, 0), z: 1500 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 6000 } },
    { type: "set_3d_crop_box", viewId, box: { center: { ...placed(4500, 3000), z: 1850 }, halfSize: { x: 4800, y: 3300, z: 1950 }, rotationDeg: 0 } },
    { type: "create_view", viewId: planId, name: "Storefront in a masonry wall plan", viewType: "floor_plan", crop: { min: placed(-400, -1300), max: placed(9400, 6400) }, props: { ...show, level: "Level 1", scale: 96 } },
    {
      // Wide enough that the level marks stand clear of the wall.
      type: "create_view", viewId: elevationId, name: "Storefront in a masonry wall elevation", viewType: "elevation",
      crop: { min: { x: -400, y: -200 }, max: { x: 11_500, y: 3900 } },
      props: { ...show, section: { start: placed(0, -1500), end: placed(9000, -1500), direction: 1, depthMm: 2500 }, scale: 96 },
    },
    { type: "create_sheet", sheetId, number: "A-1114", name: "STOREFRONT IN BRICK", discipline: "architecture", group: "Architectural", sortOrder: 1114, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1114", ownerId: sheetId, at: { x: 22, y: 20 }, width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "A STOREFRONT IN A WALL OPENING IS THAT WALL'S GLASS", bold: true }] },
        { runs: [{ text: "The storefront is a wall of its own, set in opening SF-WO-1 of the brick wall. The energy tools count its glass once, on the brick wall, with the storefront's own U-value and SHGC. Door SF-3 counts as a door." }] },
        { runs: [{ text: "Nothing stands in opening SF-WO-2. It is not glass. The loads count it as wall, and each energy tool names it until something fills it." }] },
        { runs: [{ text: "Run the example storefront-in-wall-opening, or call building.envelopeAudit(ctx) on your own model." }] },
      ],
    },
    showcaseTable(sheetId, tableId, 2.8, 212, 168, 128, "WHAT THE ENERGY TOOLS READ IN THE SOUTH WALL", [
      "Item | Counts as | Value",
      `Opening SF-WO-1 | The hole | ${area(holeM2)}`,
      `Storefront | Glass, U ${glass.uValue.parsedNumericSi} W/(m²·K), SHGC ${glass.shgc.parsedNumericSi} | ${area(sum(frontId))}`,
      `Door SF-3 | Door, U ${DEFAULT_DOOR_U_SI} W/(m²·K), default | ${area(sum(doorId))}`,
      `Opening SF-WO-2 | Wall, named as empty | ${area(hole.areaM2)}`,
      `Brick around them | Wall | ${area(south.netAreaM2)}`,
      `Sun through glass at the room's peak | Cooling load | ${heat(load.components.glazingSolarW)}`,
    ]),
    { type: "place_viewport", viewportId: "vp-a1114-plan", sheetId, viewId: planId, center: { x: 75, y: 120 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-a1114-elevation", sheetId, viewId: elevationId, center: { x: 86, y: 208 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-a1114-3d", sheetId, viewId, center: { x: 262, y: 112 }, scale: 90 },
  ];
}
