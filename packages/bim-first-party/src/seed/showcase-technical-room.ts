// SPDX-License-Identifier: Apache-2.0
import { BUILTIN_LIBRARY_VERSION, type Command, type PartTypeDefinition, type TechnicalRoomFitSpec } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
// Far outside the campus, on Level 2, and hidden in every view but Q-211's.
const X0 = 700_000;
const Y0 = -700_000;
/** A plan point in mm from the plant room's south-west corner. */
const at = (x: number, y: number) => pt(X0 + x, Y0 + y);

export const TECHNICAL_ROOM_GROUP = "group-q211-fit";
export const TECHNICAL_ROOM_IDS = {
  unit: "q211-unit",
  skid: "q211-skid",
  wall: "q211-back-wall",
  door: "q211-door",
  wide: "region-fit-a",
  tight: "region-fit-b",
} as const;

const UNIT_TYPE = "showcase:q211-service-cabinet@1";
const SKID_TYPE = "showcase:q211-pump-skid@1";
/** 1000 x 700 mm, its inlet and an 800 mm service clearance on its front (+x). A generic part, so no equipment schedule lists it. */
const UNIT: PartTypeDefinition = {
  familyName: "Service cabinet",
  typeName: "1000 x 700 mm (Q-211 demo)",
  category: "generic",
  description: "Synthetic Q-211 equipment for the technical room fit and its way out.",
  typeParams: [], typeValues: {}, instanceParams: [],
  geometry: [{ kind: "box", center: [0, 0, 425], size: [1000, 700, 850] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1000, 700], pen: "medium" }],
  clearances: [{ id: "service", name: "Service access", purpose: "service_access", face: "front", depth: 800 }],
  connectors: [{ id: "in", label: "Inlet", shape: "rect", domain: "duct", systemKind: "return_air", position: [500, 0, 425], direction: [1, 0, 0], width: 300, height: 200 }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
};
const SKID: PartTypeDefinition = {
  familyName: "Pump skid",
  typeName: "1950 x 400 mm (Q-211 demo)",
  category: "generic",
  description: "Synthetic Q-211 obstruction between the cabinet and the door.",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [1950, 400, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1950, 400], pen: "medium" }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
};

// The door's leaf is hinged at its west jamb (toward the wall's start) and opens to the wall's right: into the alcoves.
const LEAF = { doorId: TECHNICAL_ROOM_IDS.door, hinge: "start", swingsTo: "right" } as const;
/** Round the skid: only the wide alcove has room for it. */
const WIDE_PATH = [at(1500, 1000), at(2800, 1000), at(2800, 2500), at(1500, 2500), at(1500, 3000)];
/** Straight to the door, across the skid. */
const TIGHT_PATH = [at(1500, 1000), at(1500, 3000)];

export const SHOWCASE_TECHNICAL_ROOM_FIT: TechnicalRoomFitSpec = {
  equipmentId: TECHNICAL_ROOM_IDS.unit,
  drawingBasisIds: ["view-q211-fit"],
  inletIds: ["in"],
  clearanceIds: ["service", "headroom"],
  variants: [
    { name: "Wide alcove", regionId: TECHNICAL_ROOM_IDS.wide, removal: { ...LEAF, path: WIDE_PATH } },
    { name: "Tight alcove", regionId: TECHNICAL_ROOM_IDS.tight, removal: { ...LEAF, path: TIGHT_PATH } },
  ],
};

const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

function optionView(viewId: string, name: string, option: number): readonly Command[] {
  return [
    {
      type: "create_view",
      viewId,
      name,
      viewType: "floor_plan",
      crop: { min: at(-1300, -1850), max: at(4500, 3700) },
      props: { level: "Level 2", scale: 50, discipline: "mechanical", technicalRoomFit: { spec: SHOWCASE_TECHNICAL_ROOM_FIT, option }, groupDisplay: { [TECHNICAL_ROOM_GROUP]: "show" } },
    },
  ];
}

/** Sheet Q-211: one cabinet in two alcove options, each with its declared way out through the same door. */
export function showcaseTechnicalRoomPlate(): readonly Command[] {
  const sheetId = "sheet-q211-fit";
  const ids = TECHNICAL_ROOM_IDS;
  return [
    { type: "create_group", groupId: TECHNICAL_ROOM_GROUP, name: "Q-211 Technical Room Fit", description: "A synthetic plant room; shown only on Q-211.", defaultVisibility: "hide" },
    // The back wall's south face, toward the alcoves, is y = 3000. Its 1000 mm door spans x 1000–2000.
    { type: "create_element", elementId: ids.wall, kind: "wall", levelId: "L2", placement: { kind: "line", start: at(-200, 3100), end: at(3400, 3100) },
      size: { heightMm: 3000, thicknessMm: 200 } },
    { type: "create_hosted", elementId: ids.door, kind: "opening", openingType: "door", hostId: ids.wall, s: 1700, side: -1,
      mark: "D-Q211", size: { widthMm: 1000, heightMm: 2100 } },
    { type: "place_part", partId: ids.unit, typeId: UNIT_TYPE, partType: UNIT, levelId: "L2", position: at(1500, 1000), mark: "TF-Q211", discipline: "mechanical" },
    {
      type: "set_saved_operation",
      partId: ids.unit,
      operation: {
        id: "remove-service-module",
        name: "Remove service module from TF-Q211",
        payload: { lengthMm: 500, widthMm: 500, heightMm: 400, startOffsetMm: [0, 0, 425] },
        steps: [
          { label: "Pull east clear of pump skid", deltaMm: [1300, 0, 0] },
          { label: "Slide north along wide aisle", deltaMm: [0, 1500, 0] },
          { label: "Turn west toward door", deltaMm: [-1300, 0, 0] },
          { label: "Exit through door D-Q211", deltaMm: [0, 700, 0], removedElementIds: [ids.door] },
        ],
        destination: { kind: "element", elementId: ids.door },
      },
    },
    // x 300–2250, y 1450–1850. Obstruct the straight path but leave 1150 mm clear at the door for its 44 in. landing.
    { type: "place_part", partId: ids.skid, typeId: SKID_TYPE, partType: SKID, levelId: "L2", position: at(1275, 1650), mark: "P-Q211", discipline: "mechanical" },
    { type: "assign_elements_to_group", ids: [ids.wall, ids.door, ids.unit, ids.skid], groupId: TECHNICAL_ROOM_GROUP },
    { type: "create_zone", zoneId: ids.wide, name: "TF-A Wide alcove", purpose: "firm:fit_review_region", outline: { levelId: "L2", outline: rect(0, -500, 3200, 3000) } },
    { type: "create_zone", zoneId: ids.tight, name: "TF-B Tight alcove", purpose: "firm:fit_review_region", outline: { levelId: "L2", outline: rect(0, -500, 2450, 3000) } },
    {
      type: "create_sheet",
      sheetId,
      number: "Q-211",
      name: "TECHNICAL ROOM PLAN FIT",
      discipline: "general",
      group: "Coordination",
      sortOrder: 811,
      titleBlock: "ansi_b_mutinybim",
    },
    ...optionView("view-q211-fit", "Option A: TF-A Wide alcove", 0),
    ...optionView("view-q211-fit-b", "Option B: TF-B Tight alcove", 1),
    { type: "place_viewport", viewportId: "vp-q211-fit", sheetId, viewId: "view-q211-fit", center: { x: 100, y: 118 } },
    { type: "place_viewport", viewportId: "vp-q211-fit-b", sheetId, viewId: "view-q211-fit-b", center: { x: 256, y: 118 } },
    {
      type: "create_text_note",
      itemId: "note-q211-fit",
      ownerId: sheetId,
      at: { x: 20, y: 15 },
      width: 316,
      textSize: 3.5,
      paragraphs: [
        { runs: [{ text: "TWO PLAN REGIONS  ·  OPTION A vs OPTION B ON ONE FIXED EQUIPMENT BASIS (TF-Q211, LEVEL 2)", bold: true }] },
        { runs: [{ text: "TF-A and TF-B are review regions with the same cabinet, orientation, inlet and plan. Each declares its way out through door D-Q211 (dashed path)." }] },
      ],
    },
    { type: "add_drawing_item", itemId: "q211-top-rule", ownerId: sheetId, shape: "line", points: [pt(20, 38), pt(336, 38)] },
    {
      type: "create_text_note",
      itemId: "note-q211-compare",
      ownerId: sheetId,
      at: { x: 20, y: 214 },
      width: 316,
      textSize: 3.3,
      paragraphs: [
        { runs: [{ text: "PLAN EVIDENCE ONLY", bold: true }] },
        { runs: [{ text: "The dashed lines show each region, the declared removal path and door sweep. The aisle check uses the cabinet’s narrow side. Leaf contacts are listed separately." }] },
        { runs: [{ text: "Headroom, door height, turning space, floor capacity and lifting points are not checked. Run the technical-room-fit script for details. This comparison does not approve installation or code compliance." }] },
      ],
    },
  ];
}
