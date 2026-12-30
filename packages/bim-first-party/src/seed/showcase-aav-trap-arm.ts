// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const IN = 25.4;
const FT = 304.8;
// Far outside the campus, beside the P-001 short takeoff and clear of the G-439 proof crop.
const X0 = 270_000;
const Y = 256_000;

export const AAV_SANITARY_SYSTEM = "sys-p001-aav-sanitary";
export const AAV_VENT_SYSTEM = "sys-p001-aav-vent";
export const AAV_SINK = "p001-aav-sink";
export const AAV_VALVE = "p001-aav-valve";
export const AAV_TRAP_ARM = "p001-aav-arm";
export const AAV_RISER = "p001-aav-vent";
/** The drainage stack the trap arm drains to, its stack vent and the roof the vent goes through (IPC 918.7). */
export const AAV_STACK = "p001-aav-stack";
export const AAV_STACK_VENT = "p001-aav-stack-vent";
export const AAV_ROOF = "p001-aav-roof";
/** A lavatory's 2" drain riser, open at its top, and the 1½" valve straight above it. */
export const AAV_LAV_RISER = "p001-aav-lav";
export const AAV_TOP_VALVE = "p001-aav-valve-top";
export const AAV_TOP_VENT = "p001-aav-top-vent";
/** A second lavatory riser, whose top is an elbow turning into its trap arm, and the 1½" valve over that elbow. */
export const AAV_ELBOW_RISER = "p001-aav-lav2";
export const AAV_ELBOW_VALVE = "p001-aav-valve-tee";
export const AAV_ELBOW_VENT = "p001-aav-tee-vent";
/** A wall lavatory east of the stack and its 1¼" trap arm off the stack's side, routed with no height (#1243). */
export const AAV_SIDE_LAV = "p001-aav-side-lav";
export const AAV_SIDE_ARM = "p001-aav-side-arm";
/** The lavatory riser's open top above the floor: 2'-4 9/16". */
const LAV_TOP = 725.424;
export const AAV_VIEW = "view-p001-aav";
export const AAV_VIEWPORT = "vp-p001-aav";
export const AAV_RISER_VIEW = "view-p001-aav-riser";
export const AAV_RISER_VIEWPORT = "vp-p001-aav-riser";
/** Keep both lavatory valves off the trap arm's vent diagram. All three drains join the same stack. */
export const AAV_TOP_VENT_SYSTEM = "sys-p001-aav-top-vent";
/** The demo systems: hide them on the building's own risers. */
export const AAV_SYSTEMS: readonly string[] = [AAV_SANITARY_SYSTEM, AAV_VENT_SYSTEM, AAV_TOP_VENT_SYSTEM];

const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });

/** An island sink: a 2 in. waste outlet and no vent port of its own. */
const ISLAND_SINK: PartTypeDefinition = {
  familyName: "Kitchen sink",
  typeName: "Island, drain rough-in",
  category: "plumbing_fixture",
  description: "Showcase island sink for the air admittance valve detail: waste outlet only, 2 DFU.",
  typeParams: [{ name: "dfu", label: "DFU", kind: "number", unit: "none" }],
  typeValues: { dfu: 2 },
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", endType: "plumbing_gas.solvent_weld", diameter: 2 * IN, flow: 2, flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, 100], size: [760, 460, 200] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [760, 460] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

/** An air admittance valve: one vent inlet, facing down. */
const AIR_ADMITTANCE_VALVE: PartTypeDefinition = {
  familyName: "Air admittance valve",
  typeName: '2"',
  category: "pipe_accessory",
  description: "Showcase air admittance valve: opens to admit air to the drain it vents, closed otherwise.",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", endType: "plumbing_gas.solvent_weld", diameter: 2 * IN, flowDirection: "in" }],
  geometry: [{ kind: "box", center: [0, 0, 45], size: [80, 80, 90] }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 60 }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

/** The same valve in 1½": its inlet is smaller than the 2" riser it sits on. */
const AIR_ADMITTANCE_VALVE_15: PartTypeDefinition = {
  ...AIR_ADMITTANCE_VALVE,
  typeName: '1-1/2"',
  connectors: AIR_ADMITTANCE_VALVE.connectors.map((c) => ({ ...c, diameter: 1.5 * IN })),
};

export const SHOWCASE_AAV_PART_TYPES = [
  { id: "showcase:aav-island-sink@1", definition: ISLAND_SINK },
  { id: "showcase:air-admittance-valve@1", definition: AIR_ADMITTANCE_VALVE },
  { id: "showcase:air-admittance-valve-15@1", definition: AIR_ADMITTANCE_VALVE_15 },
] as const;

/**
 * P-001: an island sink vented by an air admittance valve (#1112). The 2" vent riser is a
 * `route_run` on the vent system that branches off the top of the sanitary trap arm and ends on
 * the valve's vent inlet (what `routes.branch` sends). The arm drains to a 3" stack whose upright
 * top continues as a stack vent through a roof to the open air, so the drainage system the valve
 * serves has its vent to the outdoors (IPC 918.7). Both lavatory risers drain to the same stack, outside
 * the campus and hidden in every other view.
 */
export function showcaseAavTrapArmRuns(): readonly Command[] {
  const sanitary = { id: AAV_SANITARY_SYSTEM, kind: "sanitary" as const, name: "Sanitary (AAV)" };
  const vent = { id: AAV_VENT_SYSTEM, kind: "vent" as const, name: "Vent (AAV)" };
  const [sink, valve, valve15] = SHOWCASE_AAV_PART_TYPES;
  const stackX = X0 + Math.round(6 * FT);
  // A small flat roof over the stack, its top 10 ft 8 in. above Level 1: the stack vent ends 1 ft 4 in. above it.
  const roofHalf = 150;
  const topVent = { id: AAV_TOP_VENT_SYSTEM, kind: "vent" as const, name: "Vent (AAV on riser top)" };
  const lav = pt(stackX, Y + 480);
  const lav2 = pt(stackX, Y - 480);
  const teeHeight = 2 * FT;
  const armLength = Math.round(1.5 * FT);
  const armSlopeInPerFt = 0.25;
  // A branch into a stack pitches back from its free end. Set that end high enough for the tee to land at 2 ft.
  const armEndHeight = teeHeight + armLength * armSlopeInPerFt / 12;
  const sideLav = pt(stackX + Math.round(1.25 * FT), Y);
  const lavatory = builtinPartType("builtin:lavatory-wall@1");
  if (!lavatory) throw new Error("showcase: missing built-in part type builtin:lavatory-wall@1");
  return [
    {
      type: "create_element",
      elementId: AAV_ROOF,
      levelId: "L1",
      kind: "architecture.roof",
      placement: { kind: "area", outline: [pt(stackX - roofHalf, Y - roofHalf), pt(stackX + roofHalf, Y - roofHalf), pt(stackX + roofHalf, Y + roofHalf), pt(stackX - roofHalf, Y + roofHalf)] },
      size: { thicknessMm: 200 },
      values: { "architecture.base_offset_mm": Math.round(10 * FT) },
    },
    // The 3" stack: up from the building drain 2 ft below the floor to 4 ft above it.
    { type: "route_run", idPrefix: AAV_STACK, levelId: "L1", domain: "pipe", size: pvc(3), elevationMm: Math.round(-2 * FT), flow: "against_points", system: sanitary, points: [pt(stackX + Math.round(3 * FT), Y), { ...pt(stackX, Y), elevationMm: Math.round(4 * FT) }] },
    // IPC 708.1.5: a cleanout on the building drain within 2 ft of the stack's base (1 ft 6 in. from it).
    { type: "place_run_accessory", accessoryId: "p001-aav-co", segmentId: `${AAV_STACK}-s1`, atMm: Math.round(1.5 * FT), family: "dwv.cleanout_wye" },
    // The stack vent: the stack's upright top continues on the vent system, through the roof to the open air.
    { type: "route_run", idPrefix: AAV_STACK_VENT, levelId: "L1", domain: "pipe", size: pvc(3), elevationMm: Math.round(12 * FT), system: vent, from: { kind: "run_end", elementId: `${AAV_STACK}-s2`, port: "end" }, points: [{ ...pt(stackX, Y), elevationMm: Math.round(12 * FT) }] },
    { type: "place_part", partId: AAV_SINK, typeId: sink.id, partType: sink.definition, levelId: "L1", position: pt(X0, Y), offsetMm: Math.round(3 * FT), rotationDeg: 0, mark: "KS-AAV" },
    // The tailpiece drops to the trap arm 18 in. above the floor; the arm runs 6 ft at 1/4 in per ft.
    { type: "route_run", idPrefix: AAV_TRAP_ARM, levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: Math.round(1.5 * FT), slopeInPerFt: 0.25, system: sanitary, from: { kind: "part", partId: AAV_SINK, connectorId: "w" }, points: [pt(X0, Y), pt(stackX, Y)], to: { kind: "run_branch", segmentId: `${AAV_STACK}-s2` } },
    // The valve over the arm, 2 ft along it and about 1 ft above it.
    { type: "place_part", partId: AAV_VALVE, typeId: valve.id, partType: valve.definition, levelId: "L1", position: pt(X0 + Math.round(2 * FT), Y), offsetMm: Math.round(2.5 * FT), rotationDeg: 0, mark: "AAV-1" },
    // The vent riser: off the top of the sanitary trap arm, on the vent system, straight up into the valve.
    { type: "route_run", idPrefix: AAV_RISER, levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: Math.round(2 * FT), system: vent, points: [], from: { kind: "run_branch", segmentId: `${AAV_TRAP_ARM}-s2`, face: "top" }, to: { kind: "part", partId: AAV_VALVE, connectorId: "vent_in" } },
    // The 2" branch falls 10 mm over 480 mm into the stack, below the sink arm. Its far end turns up to the valve.
    { type: "route_run", idPrefix: AAV_LAV_RISER, levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: 6 * IN, slopeInPerFt: 0.25, flow: "against_points", system: sanitary, from: { kind: "run_branch", segmentId: AAV_STACK + "-s2" }, points: [pt(stackX, Y), { ...lav, elevationMm: LAV_TOP }] },
    { type: "place_part", partId: AAV_TOP_VALVE, typeId: valve15.id, partType: valve15.definition, levelId: "L1", position: lav, offsetMm: LAV_TOP + 4 * IN, rotationDeg: 0, mark: "AAV-2" },
    // Straight up from the riser's open top into the valve: no height, no points; a 2" x 1½" reducer at the top (what `routes.along` sends).
    { type: "route_run", idPrefix: AAV_TOP_VENT, levelId: "L1", domain: "pipe", size: pvc(1.5), system: topVent, points: [], from: { kind: "run_end", elementId: `${AAV_LAV_RISER}-s2`, port: "end" }, to: { kind: "part", partId: AAV_TOP_VALVE, connectorId: "vent_in" } },
    // On the opposite side of the shared stack, the branch falls 10 mm in 480 mm.
    // Its riser turns at 2 ft into an 18 in trap arm. The valve sits 10 in above the turn.
    { type: "route_run", idPrefix: AAV_ELBOW_RISER, levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: -6 * IN, slopeInPerFt: armSlopeInPerFt, flow: "against_points", system: sanitary, from: { kind: "run_branch", segmentId: AAV_STACK + "-s2" }, points: [pt(stackX, Y), { ...lav2, elevationMm: armEndHeight }, pt(lav2.x - armLength, lav2.y)] },
    { type: "place_part", partId: AAV_ELBOW_VALVE, typeId: valve15.id, partType: valve15.definition, levelId: "L1", position: lav2, offsetMm: teeHeight + 10 * IN, rotationDeg: 0, mark: "AAV-3" },
    // What `routes.branch({ trunk: <riser>, face: "top", to })` sends: the top elbow becomes the sanitary tee, the riser running on just past the arm's branch, then the vent rises straight into the valve.
    { type: "elbow_to_tee", fittingId: `${AAV_ELBOW_RISER}-f2`, through: "a", idPrefix: `${AAV_ELBOW_VENT}-t`, runOn: "shortest" },
    // Keep the same vent length and leave at least an inch between the tee and reducer hubs.
    { type: "drag_run", elementId: AAV_ELBOW_RISER + "-s2", grip: "end", delta: { x: 0, y: 0, z: 4 * IN } },
    { type: "route_run", idPrefix: AAV_ELBOW_VENT, levelId: "L1", domain: "pipe", size: pvc(1.5), system: topVent, points: [], from: { kind: "run_end", elementId: `${AAV_ELBOW_RISER}-s2`, port: "end" }, to: { kind: "part", partId: AAV_ELBOW_VALVE, connectorId: "vent_in" } },
    // A wall lavatory 15" east of the stack, its waste facing the stack. The 1¼" trap arm leaves the stack's side with no
    // height (what `routes.branch` sends without `height`): it takes the waste's, and the sanitary tee slides down the stack by the fall.
    { type: "place_part", partId: AAV_SIDE_LAV, typeId: lavatory.id, ...(lavatory.definition ? { partType: lavatory.definition } : {}), levelId: "L1", position: sideLav, offsetMm: 0, rotationDeg: 90, mark: "LAV-AAV" },
    { type: "route_run", idPrefix: AAV_SIDE_ARM, levelId: "L1", domain: "pipe", size: pvc(1.25), system: sanitary, from: { kind: "run_branch", segmentId: `${AAV_STACK}-s2` }, points: [pt(stackX, Y), sideLav], to: { kind: "part", partId: AAV_SIDE_LAV, connectorId: "waste" } },
  ];
}

/** The plan, the vent riser diagram and their viewports, with every element of the detail kept to those views. Run after `showcaseAavTrapArmRuns`. */
export function showcaseAavTrapArmSheet(model: ModelState, otherVentSystems: readonly string[]): readonly Command[] {
  const groupId = "group-p001-aav";
  const sideLav = model.elements[AAV_SIDE_LAV];
  if (sideLav?.kind !== "part") throw new Error("Missing P-001 wall lavatory");
  const elbowValve = model.elements[AAV_ELBOW_VALVE];
  if (elbowValve?.kind !== "part") throw new Error("Missing P-001 valve above the sanitary tee");
  const ids = Object.values(model.elements)
    .filter((el) => /^p001-aav-/.test(el.id))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-001 Air Admittance Valve", description: "The island sink, two lavatory risers, a wall lavatory, three valves and shared vented stack, shown only on P-001.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: AAV_VIEW,
      name: "Air admittance valve on a trap arm",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 700, Y - 700), max: pt(X0 + Math.round(6 * FT) + 950, Y + 700) },
      // Include the 6 in. deep valve branch, but keep the 2 ft deep
      // building drain and its pipe size out of the lavatory symbol.
      props: { level: "Level 1", discipline: "plumbing", scale: 25, viewBottomMm: -FT, viewDepthMm: 0, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "add_drawing_item", itemId: "tag-p001-aav-side-lav", ownerId: AAV_VIEW, shape: "tag",
      points: [pt(sideLav.position.x + 225, sideLav.position.y + 360)],
      tag: { elementId: sideLav.id, template: "mark", styleId: "tst-mark-clean", leader: false },
    },
    // The automatic mark sits over the branch to the stack. Keep a live mark beside the valve in this plan.
    {
      type: "add_drawing_item", itemId: "tag-p001-aav-tee", ownerId: AAV_VIEW, shape: "tag",
      points: [pt(elbowValve.position.x + 230, elbowValve.position.y)],
      tag: { elementId: elbowValve.id, template: "mark", styleId: "tst-mark-clean", leader: false },
    },
    {
      type: "create_view",
      viewId: AAV_RISER_VIEW,
      name: "Air admittance valve vent riser",
      viewType: "detail",
      props: { discipline: "plumbing", diagram: { kind: "plumbing_riser", hints: { systemKinds: ["vent"], hidden: [...otherVentSystems, AAV_TOP_VENT_SYSTEM, "ROOF"], pipeLabels: [] } } },
    },
    {
      type: "create_text_note",
      itemId: "note-p001-aav",
      ownerId: "sheet-p001",
      at: { x: 45, y: 138 },
      width: 340,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: AIR ADMITTANCE VALVE ON A TRAP ARM (VIEWS AT RIGHT)", bold: true }] },
        { runs: [{ text: "Island sink KS-AAV has no vent port. Valve AAV-1 is joined to its 2\" sanitary trap arm: a 2\" vent riser branches off the top of the arm (routes.branch on the vent system) and ends on the valve's vent inlet. The takeoff is a vent fitting hosted on the sanitary pipe." }] },
        { runs: [{ text: "AAV-1 vents 2 DFU. AAV-2 sits 4\" above a 2\" lavatory riser. One routes.along call joins the valve through a 2\" x 1-1/2\" reducer without a height or points. The aav-trap-arm example shows all three connections." }] },
        { runs: [{ text: 'AAV-3 sits 10" above the tee on the second lavatory riser. The 2" riser continues past the tee hub before reducing to a 1-1/2" vent to the valve.' }] },
        { runs: [{ text: 'LAV-AAV\'s 1-1/4" trap arm leaves the side of the 3" stack with no height given: it takes the waste\'s height and falls 1/4" per ft to the sanitary tee (routes.branch; example riser-trap-arm).' }] },
        { runs: [{ text: "All three drains join a 3\" stack vented through the roof (IPC 918.7). Check valve listing, access and location (918.1, 918.5, 918.8)." }] },
      ],
    },
    { type: "place_viewport", viewportId: AAV_VIEWPORT, sheetId: "sheet-p001", viewId: AAV_VIEW, center: { x: 450, y: 525 }, scale: 25 },
    { type: "place_viewport", viewportId: AAV_RISER_VIEWPORT, sheetId: "sheet-p001", viewId: AAV_RISER_VIEW, center: { x: 497, y: 265 } },
  ];
}
