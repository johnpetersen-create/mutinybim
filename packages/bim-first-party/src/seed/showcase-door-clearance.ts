// SPDX-License-Identifier: Apache-2.0
import { BUILTIN_LIBRARY_VERSION, OPENING_ACCESSORY_PARAM, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Keep both approaches clear of G-458 call stands on the same floor.
const SHUTTER_STATION_FT = 2.5;
// Far outside the campus, east of the P-104 moved stacks.
const X0 = 300_000;
const Y0 = 262_000;
const at = (xFt: number, yFt: number) => pt(Math.round(X0 + xFt * FT), Math.round(Y0 + yFt * FT));

export const DOOR_CLEARANCE_SHEET = "sheet-p109-door-clearance";
export const DOOR_CLEARANCE_VIEW = "view-p109-door-clearance";
export const DOOR_CLEARANCE_GROUP = "group-p109-door-clearance";
export const DOOR_CLEARANCE_SYSTEM = "sys-p109-door-clearance";
/** The exterior entry door with a drain stack in its landing (an error). */
export const DOOR_CLEARANCE_ENTRY = "p109-entry-door";
/** The interior door with a sink in its leaf swing (a warning). */
export const DOOR_CLEARANCE_INTERIOR = "p109-interior-door";
/** What the check reports, and what it leaves alone, by element id. */
export const DOOR_CLEARANCE_IDS = {
  stack: "p109-stack-s1",
  overhead: "p109-overhead-s1",
  sinkBeside: "p109-sink-beside",
  sinkInSwing: "p109-sink-swing",
  shutter: "p109-shutter",
  cabinetInApproach: "p109-cabinet-approach",
  /** The entry door's own frame and levers, a separate part mounted at the door: clear. */
  hardware: "p109-entry-hardware",
  /** A steel channel along the wall that stops 2 in. outside the entry door's width: a note, not an error. */
  sill: "p109-sill-channel",
  /** The footing under the entry door and its bars, all below the floor: clear. */
  footing: "p109-entry-footing",
  bars: ["p109-entry-bar-x1", "p109-entry-bar-x2", "p109-entry-bar-y1", "p109-entry-bar-y2"],
} as const;

const SYSTEM = { id: DOOR_CLEARANCE_SYSTEM, kind: "sanitary" as const, name: "Door clearance demo" };
const pipe2 = { shape: "pipe" as const, nominalMm: 2 * IN, material: "pvc" as const };
/**
 * A 24 in. laundry sink cabinet, 36 in. tall: a part with a body (so the IFC export writes one and the door clearance
 * check reads its height), in a generic category so no fixture schedule or legend lists it.
 */
export const DOOR_CLEARANCE_CABINET_TYPE = "showcase:p109-laundry-cabinet@1";
const CABINET: PartTypeDefinition = {
  familyName: "Laundry sink cabinet",
  typeName: "24\" × 24\" floor cabinet",
  category: "generic", hosting: "floor",
  description: "Synthetic P-109 obstruction for the door clearance check.",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, Math.round(18 * IN)], size: [Math.round(24 * IN), Math.round(24 * IN), Math.round(36 * IN)] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [Math.round(24 * IN), Math.round(24 * IN)], pen: "medium" }],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
};

export const DOOR_CLEARANCE_HARDWARE_TYPE = "showcase:p109-frame-and-levers@1";
type Box = readonly [center: readonly [number, number, number], size: readonly [number, number, number]];
/**
 * The entry door's own frame and levers, from the inside face of its 6 in. wall: x along it, y into the room, z up. The
 * 2 in. frame is flush with the 36 x 80 in. opening and 1 1/4 in. proud of both faces; the levers are 39 in. up. The type
 * is declared an opening accessory, which with its mounting at the door says that it is the door's.
 */
const HARDWARE_SOLIDS: readonly Box[] = ([
  [[-17, -3, 40], [2, 8.5, 80]],
  [[17, -3, 40], [2, 8.5, 80]],
  [[0, -3, 79], [32, 8.5, 2]],
  [[13, 1.375, 39], [4.5, 2.75, 1]],
  [[13, -7.375, 39], [4.5, 2.75, 1]],
] as const).map(([c, s]): Box => [[c[0] * IN, c[1] * IN, c[2] * IN], [s[0] * IN, s[1] * IN, s[2] * IN]]);
const HARDWARE: PartTypeDefinition = {
  familyName: "Door frame and levers",
  typeName: "36\" × 80\", 6\" wall",
  category: "generic",
  hosting: "wall_face",
  description: "Synthetic P-109 door hardware drawn as a separate part.",
  typeParams: [OPENING_ACCESSORY_PARAM],
  typeValues: { [OPENING_ACCESSORY_PARAM.name]: true },
  instanceParams: [],
  connectors: [],
  geometry: HARDWARE_SOLIDS.map(([c, s]) => ({ kind: "box", center: [...c], size: [...s] })),
  // The head is above the plan's cut.
  symbol: HARDWARE_SOLIDS.filter((_, i) => i !== 2).map(([c, s]) => ({ kind: "rect", center: [c[0], c[1]], size: [s[0], s[1]], pen: "medium" })),
  tagFields: [],
  source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
};

/** A 48 x 3 x 2.5 in. channel on the floor, drawn as a plain box. */
const SILL_TYPE = "showcase:p109-sill-channel@1";
const SILL: PartTypeDefinition = {
  familyName: "Sill channel",
  typeName: "3\" × 2 1/2\", 48\" long",
  category: "generic",
  description: "Synthetic P-109 steel beside a door.",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 1.25 * IN], size: [48 * IN, 3 * IN, 2.5 * IN] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [48 * IN, 3 * IN], pen: "medium" }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
};

/** A 5 ft square, 12 in. pad under the entry door, its top 8 in. below the floor, and two #5 bars each way 3 in. clear of its bottom. */
function entryFooting(): readonly Command[] {
  const [x1, x2, y1, y2] = DOOR_CLEARANCE_IDS.bars;
  const bar = (elementId: string, turned: boolean, offIn: number, upIn: number, mark: string): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "component", category: "rebar", classId: "struct.rebar",
    placement: { kind: "point", position: turned ? at(7 + offIn / 12, 0) : at(7, offIn / 12), rotationDeg: turned ? 90 : 0 },
    size: { widthMm: Math.round(54 * IN), depthMm: 0.625 * IN }, baseOffsetMm: upIn * IN, values: { mark },
  });
  return [
    { type: "create_element", elementId: DOOR_CLEARANCE_IDS.footing, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: at(7, 0) },
      size: { widthMm: Math.round(5 * FT), depthMm: Math.round(5 * FT) }, baseOffsetMm: Math.round(-8 * IN), values: { "struct.footing_thickness_mm": Math.round(12 * IN), mark: "P109-F1" } },
    bar(x1, false, -21, -16.6875, "P109-F1-X1"), bar(x2, false, 21, -16.6875, "P109-F1-X2"),
    bar(y1, true, -24, -16.0625, "P109-F1-Y1"), bar(y2, true, 24, -16.0625, "P109-F1-Y2"),
  ];
}

/**
 * P-109: the door clearance check (`architecture.door_clearance`). An exterior entry door with a 2 in. drain stack
 * 12 in. in front of it, which the hard clash check passes because the pipe never touches the door; a pipe above the
 * door head and a cabinet beside the door, both clear; a steel channel that stops 2 in. beside the door, a note; the door's own frame and levers as a separate part, clear; the footing and bars under that door, clear; and an interior door whose leaf swings into a cabinet. Synthetic, on
 * its own system, far outside the campus and hidden in every other view.
 */
export function showcaseDoorClearance(model: ModelState): readonly Command[] {
  const groupId = DOOR_CLEARANCE_GROUP;
  const entryWall = "p109-entry-wall";
  const interiorWall = "p109-interior-wall";
  return [
    { type: "create_group", groupId, name: "P-109 Door Clearance", description: "Pipes and fixtures in front of doors; shown only on P-109.", defaultVisibility: "hide" },
    // An exterior 6 in. wall with a 36 x 80 in. exterior entry door that swings in (to +y).
    { type: "create_element", elementId: entryWall, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(0, 0), end: at(14, 0) },
      size: { heightMm: Math.round(9 * FT), thicknessMm: Math.round(6 * IN) }, values: { "architecture.is_external": true } },
    { type: "create_hosted", elementId: DOOR_CLEARANCE_ENTRY, kind: "opening", openingType: "door", hostId: entryWall, s: Math.round(7 * FT), side: 1,
      mark: "P109-1", size: { widthMm: Math.round(36 * IN), heightMm: Math.round(80 * IN) }, values: { "architecture.is_external": true } },
    // Its frame and levers, mounted on the wall's inside face at the door.
    { type: "place_part", partId: DOOR_CLEARANCE_IDS.hardware, typeId: DOOR_CLEARANCE_HARDWARE_TYPE, ...(model.elements[DOOR_CLEARANCE_HARDWARE_TYPE] ? {} : { partType: HARDWARE }),
      levelId: "L1", position: at(7, 0.25), mark: "P109-H1", discipline: "architecture", host: { kind: "wall_face", elementId: entryWall, stationMm: Math.round(7 * FT), side: 1 } },
    ...entryFooting(),
    // Against the wall's outside face, from 2 in. outside the door's width.
    { type: "place_part", partId: DOOR_CLEARANCE_IDS.sill, typeId: SILL_TYPE, ...(model.elements[SILL_TYPE] ? {} : { partType: SILL }),
      levelId: "L1", position: at(7 + (18 + 2 + 24) / 12, -4.5 / 12), mark: "P109-S1", discipline: "structure" },
    // The live-job case: a 2 in. drain stack 12 in. in front of the wall face, floor to 8 ft 6 in.
    { type: "route_run", domain: "pipe", system: SYSTEM, idPrefix: "p109-stack", levelId: "L1", size: pipe2, elevationMm: 0,
      points: [{ ...pt(at(7, 0).x + Math.round(4 * IN), at(0, 0).y + Math.round(15 * IN)) }, { ...pt(at(7, 0).x + Math.round(4 * IN), at(0, 0).y + Math.round(15 * IN)), elevationMm: Math.round(8.5 * FT) }] },
    // The cleanout at the stack's base (IPC 708.1.4), 1 ft up.
    { type: "place_run_accessory", accessoryId: "p109-stack-co", segmentId: DOOR_CLEARANCE_IDS.stack, atMm: Math.round(1 * FT), family: "dwv.cleanout_tee" },
    // A pipe above the 80 in. head, crossing in front of the door: clear.
    { type: "route_run", domain: "pipe", system: SYSTEM, idPrefix: "p109-overhead", levelId: "L1", size: pipe2, elevationMm: Math.round(8.5 * FT), points: [at(2, 2), at(12, 2)] },
    // An interior 4 1/2 in. wall 12 ft north with a door hinged on the left whose leaf swings into a sink.
    { type: "create_element", elementId: interiorWall, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(0, 12), end: at(14, 12) },
      size: { heightMm: Math.round(9 * FT), thicknessMm: Math.round(4.5 * IN) } },
    { type: "create_hosted", elementId: DOOR_CLEARANCE_INTERIOR, kind: "opening", openingType: "door", hostId: interiorWall, s: Math.round(7 * FT), side: 1,
      mark: "P109-2", size: { widthMm: Math.round(36 * IN), heightMm: Math.round(80 * IN) }, values: { "architecture.door_operation": "SINGLE_SWING_LEFT" } },
    // A rolling service opening and a cabinet clear of the wall, blocking its approach.
    { type: "create_hosted", elementId: DOOR_CLEARANCE_IDS.shutter, kind: "opening", openingType: "door", hostId: interiorWall, s: Math.round(SHUTTER_STATION_FT * FT), side: 1,
      mark: "P109-3", size: { widthMm: Math.round(4 * FT), heightMm: Math.round(7 * FT) }, values: { "architecture.door_operation": "ROLLINGUP" } },
    // The first two laundry sink cabinets: one 4 ft along the wall from the entry door's edge (outside both landings, clear), one
    // in the interior door's leaf swing, its label beyond the arc.
    { type: "place_part", partId: DOOR_CLEARANCE_IDS.sinkBeside, typeId: DOOR_CLEARANCE_CABINET_TYPE, ...(model.elements[DOOR_CLEARANCE_CABINET_TYPE] ? {} : { partType: CABINET }),
      levelId: "L1", position: at(12.5, 1.5), mark: "P109-C1", discipline: "architecture" },
    { type: "place_part", partId: DOOR_CLEARANCE_IDS.sinkInSwing, typeId: DOOR_CLEARANCE_CABINET_TYPE, levelId: "L1",
      position: pt(at(6.25, 12).x, at(0, 12).y + Math.round(25 * IN)), mark: "P109-C2", discipline: "architecture" },
    { type: "place_part", partId: DOOR_CLEARANCE_IDS.cabinetInApproach, typeId: DOOR_CLEARANCE_CABINET_TYPE, levelId: "L1",
      position: at(SHUTTER_STATION_FT, 6.75), mark: "P109-C3", discipline: "architecture" },
  ];
}

/** P-109's group, plan, sheet and note. Run after `showcaseDoorClearance`. */
export function showcaseDoorClearanceSheet(model: ModelState): readonly Command[] {
  const groupId = DOOR_CLEARANCE_GROUP;
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("p109-")).map((el) => el.id);
  return [
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: DOOR_CLEARANCE_VIEW,
      name: "Door clearance for pipes and fixtures",
      viewType: "floor_plan",
      crop: { min: at(-2, -5), max: at(16, 17) },
      props: { level: "Level 1", discipline: "plumbing", scale: 24, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    ...[
      { target: DOOR_CLEARANCE_IDS.sinkBeside, point: at(12.5, 4.5) },
      { target: DOOR_CLEARANCE_IDS.sinkInSwing, point: at(6.25, 16) },
      { target: DOOR_CLEARANCE_IDS.cabinetInApproach, point: at(SHUTTER_STATION_FT, 4.5) },
    ].map(({ target, point }): Command => ({
      type: "add_drawing_item", itemId: "tag-" + target, ownerId: DOOR_CLEARANCE_VIEW, shape: "tag", points: [point],
      tag: { elementId: target, template: "fixture", leader: true },
    })),
    { type: "create_sheet", sheetId: DOOR_CLEARANCE_SHEET, number: "P-109", name: "DOOR CLEARANCE FOR PIPES AND FIXTURES", discipline: "plumbing", group: "Plumbing", sortOrder: 609 },
    { type: "place_viewport", viewportId: "vp-p109-door-clearance", sheetId: DOOR_CLEARANCE_SHEET, viewId: DOOR_CLEARANCE_VIEW, center: { x: 300, y: 330 }, scale: 24, title: "none" },
    {
      type: "create_text_note",
      itemId: "note-p109-door-clearance",
      ownerId: DOOR_CLEARANCE_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: PIPES AND FIXTURES IN FRONT OF DOORS (PLAN BELOW)", bold: true }] },
        { runs: [{ text: "A pipe can block a door without touching it. This coordination check screens the native leaf swing to the head and landings on both sides to the lower of the head or 80 in. Landings are 44 in. deep (2021 IBC 1010.1.5) because this model records the IBC as its building code, and as wide as the door, from the wall's face. Up to 3 in. beside a landing is noted, never an error. A model that records the IRC gets 36 in. (R311.3). With no code recorded, 44 in. is used and each finding says it is assumed. Linked doors use an estimated landing frame only. Verify the adopted code, occupancy and accessibility requirements separately." }] },
        { runs: [{ text: "READ IT ON THE PLAN", bold: true }] },
        { runs: [{ text: "1. P109-1, an exterior entry door: the 2\" drain stack 12\" out and its cleanout each cause an ERROR in the leaf swing and landing." }] },
        { runs: [{ text: "2. The 2\" pipe at 8'-6\" crossing in front of P109-1 is above the 6'-8\" head, and the cabinet P109-C1 is 4 ft along the wall from the door: neither is reported." }] },
        { runs: [{ text: "3. P109-2, an interior door: its leaf swings into the laundry sink cabinet P109-C2, a WARNING (in its leaf swing and landing)." }] },
        { runs: [{ text: "4. P109-H1 is P109-1's own frame and levers, drawn as a separate part. Its type is declared an opening accessory and it is mounted on the wall at the door, so it is not reported. A solid of it over 4\" proud of the wall, or in the clear width below 34\", would be." }] },
        { runs: [{ text: "5. Footing P109-F1 and its four bars are under P109-1, below the floor: not reported. A bar or pedestal that stood up through the floor would be, by its mark." }] },
        { runs: [{ text: "6. P109-S1, a steel channel along the wall, stops 2\" outside the door's width: a NOTE (beside its landing). It would be an ERROR if it ran into the 36\" doorway." }] },
        { runs: [{ text: "P109-C3 blocks the 60 in. approach to rolling door P109-3 (warning). Run it: checks.doorClearance(ctx), or checks.clashes(ctx, { types: [\"door_clearance\"] }); preview the door-clearance-mep script to check a low beam across the opposite landing too. The Coordination panel lists the findings." }] },
        { runs: [{ text: "Errors alone: checks.clashes(ctx, { types: [\"door_clearance\"], minSeverity: \"error\" }) keeps P109-1 and drops the P109-2 warning and the P109-3 warning. minSeverity (min_severity in bim_run_script's clashes option) is \"error\", \"warning\" or \"info\". \"hard\" is a clash type, not a severity: it is refused with the values minSeverity takes." }] },
      ],
    },
  ];
}
