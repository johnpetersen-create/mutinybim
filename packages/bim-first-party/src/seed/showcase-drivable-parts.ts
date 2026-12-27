// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type DrivenGrip, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { pieces, type Piece } from "./showcase-playable-parts";

const sheetId = "sheet-g444-drivable-parts";
const planId = "view-g444-drivable-parts-plan";
const walkId = "view-g444-drivable-parts-walk";
/** Samples, so the building's own schedules leave them out. */
export const EXCLUDE_DRIVABLE_PARTS = { path: "group_id", op: "not_equals", value: "group-g444-drivable-parts" } as const;
const groupId = EXCLUDE_DRIVABLE_PARTS.value;
const origin = { x: 60_000, y: 420_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

const STEEL = "architecture.charcoal_metal";
const TRUCK = "electrical.switchgear_ansi61";

export type Parts = Pick<PartModel3, "sketches" | "profiles" | "features">;

/** Wheels: circles seen from the side, extruded across. */
export function wheels(all: readonly { readonly id: string; readonly x: number; readonly y: number; readonly radius: number; readonly width: number }[]): Parts {
  return {
    sketches: all.map(({ id, y, radius }) => ({
      id, name: id, plane: "center_lr", points: [{ id: `${id}_c`, u: y, v: radius }],
      entities: [{ kind: "circle", id: `${id}_edge`, center: `${id}_c`, radius }],
      constraints: [{ kind: "fix", point: `${id}_c`, u: y, v: radius }],
    })),
    profiles: all.map(({ id }) => ({ id: `${id}_outline`, name: id, sketch: id, outer: { edges: [`${id}_edge`] } })),
    features: all.map(({ id, x, width }) => ({ kind: "extrude", id: `${id}_solid`, name: id, operation: "join", profile: `${id}_outline`, start: x - width / 2, end: x + width / 2, material: STEEL })),
  };
}

export interface SteeringWheel { readonly y: number; readonly z: readonly [number, number]; readonly radius: number; readonly grip: number }
const WHEEL: SteeringWheel = { y: 170, z: [1166, 1194], radius: 165, grip: 107 };

/** A wheel to steer by, lying flat: a ring as thick as fingers close round. */
export function steeringWheel({ y, z: [start, end], radius }: SteeringWheel = WHEEL): Parts {
  const id = "steering_wheel";
  const circle = (edge: string, r: number) => ({ kind: "circle", id: edge, center: `${id}_c`, radius: r }) as const;
  return {
    sketches: [{
      id, name: "Steering wheel", plane: "base", points: [{ id: `${id}_c`, u: 0, v: y }],
      entities: [circle(`${id}_rim`, radius), circle(`${id}_inside`, radius - 28)],
      constraints: [{ kind: "fix", point: `${id}_c`, u: 0, v: y }],
    }],
    profiles: [{ id: `${id}_ring`, name: "Steering wheel", sketch: id, outer: { edges: [`${id}_rim`] }, holes: [{ edges: [`${id}_inside`] }] }],
    features: [{ kind: "extrude", id: `${id}_solid`, name: "Steering wheel", operation: "join", profile: `${id}_ring`, start, end, material: STEEL }],
  };
}

function part(typeName: string, solids: readonly Piece[], more: { readonly round?: Parts; readonly moves?: Pick<PartModel3, "bodies" | "joints"> } & Partial<Pick<PartTypeDefinition, "instanceParams" | "behaviors" | "interactions">> = {}): PartTypeDefinition {
  const { round, moves, instanceParams = [], behaviors, interactions } = more;
  const { sketches, profiles, features } = pieces(solids);
  return partDefinition("Warehouse", {
    typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams, connectors: [], geometry: [], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "drivable-parts-1" }, ...(behaviors ? { behaviors } : {}), ...(interactions ? { interactions } : {}),
    model: {
      schema: 3, id: typeName.toLowerCase().replaceAll(" ", "_"), referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      sketches: [...sketches, ...round?.sketches ?? []], profiles: [...profiles, ...round?.profiles ?? []], features: [...features, ...round?.features ?? []],
      bodies: moves?.bodies ?? [], joints: moves?.joints ?? [],
    },
  });
}

export const joined = (a: Parts, b: Parts): Parts => ({ sketches: [...a.sketches, ...b.sketches], profiles: [...a.profiles, ...b.profiles], features: [...a.features, ...b.features] });

const SIDES = [["left", -1], ["right", 1]] as const;
const rail = { at: { x: 0, y: 800, z: 0 }, along: "z" } as const;

const WHEELS = [
  { id: "front_wheel", name: "Front wheel", y: 420, radius: 310, width: 200, on: "ground" },
  { id: "rear_wheel", name: "Rear wheel", y: -880, radius: 230, width: 180, on: "knuckle" },
] as const;
/** Radii 31 to 23: after this far both sizes have gone round a whole number of times. */
const WHOLE_TURNS_MM = 2 * Math.PI * 10 * 31 * 23;

/** A hand over the far side of the wheel, left or right of its middle, closed round its rim. */
export const wheelGrip = (side: -1 | 1, { y, z: [low, high], grip }: SteeringWheel = WHEEL): DrivenGrip => ({ kind: "bar", body: "steering", at: [side * grip, y + grip, (low + high) / 2], out: [0, -0.45, 0.89], along: [0.71, side * -0.71, 0], thicknessMm: 28 });

/** Its front is toward +y. The mast tilts, the inner rails rise half as far as the carriage, and the forks go with the carriage. */
function forklift(): PartTypeDefinition {
  return part("Forklift", [
    { id: "chassis", plan: [-360, -1200, 360, 700], z: [150, 630], material: TRUCK },
    { id: "counterweight", plan: [-520, -1200, 520, -700], z: [630, 1050], material: TRUCK },
    { id: "seat", plan: [-250, -660, 250, -180], z: [630, 930] },
    { id: "backrest", plan: [-250, -695, 250, -605], z: [930, 1410] },
    { id: "dash", plan: [-350, 440, 350, 600], z: [630, 1150], material: TRUCK },
    { id: "column", plan: [-30, 140, 30, 200], z: [630, 1172], material: STEEL },
    { id: "spoke", plan: [-145, 158, 145, 182], z: [1172, 1186], material: STEEL },
    { id: "guard", plan: [-540, -1090, 540, 610], z: [2150, 2210], material: STEEL },
    ...SIDES.flatMap(([side, s]): Piece[] => [
      // The sides stop short of the wheels, so the rear ones have room to steer.
      { id: `skirt_${side}`, plan: [s * 450 - 90, -570, s * 450 + 90, 90], z: [250, 630], material: TRUCK },
      { id: `rear_fender_${side}`, plan: [s * 450 - 90, -1200, s * 450 + 90, -570], z: [490, 630], material: TRUCK },
      ...WHEELS.map(({ id, y, radius, width }): Piece => ({ id: `${id}_hub_${side}`, plan: [s * 480 - width / 2 - 8, y - 35, s * 480 + width / 2 + 8, y + 35], z: [radius * 0.4, radius * 1.6], material: TRUCK })),
      { id: `rear_post_${side}`, plan: [s * 480 - 35, -1085, s * 480 + 35, -1015], z: [630, 2150], material: STEEL },
      { id: `front_post_${side}`, plan: [s * 480 - 35, 525, s * 480 + 35, 595], z: [630, 2150], material: STEEL },
      { id: `outer_${side}`, plan: [s * 330 - 45, 735, s * 330 + 45, 865], z: [100, 2150], material: STEEL },
      { id: `inner_${side}`, plan: [s * 244 - 35, 755, s * 244 + 35, 845], z: [110, 2110], material: STEEL },
      { id: `fork_${side}`, plan: [s * 250 - 60, 930, s * 250 + 60, 2000], z: [50, 95], material: STEEL },
    ]),
    { id: "carriage", plan: [-480, 880, 480, 930], z: [140, 1040], material: STEEL },
  ], {
    round: joined(steeringWheel(), wheels(SIDES.flatMap(([side, s]) => WHEELS.map(({ id, y, radius, width }) => ({ id: `${id}_${side}`, x: s * 480, y, radius, width }))))),
    instanceParams: [
      { name: "lift", label: "Forks raised", kind: "length", unit: "mm", min: 0, max: 3000, default: 0 },
      { name: "tilt", label: "Mast tilted back", kind: "angle", min: -4, max: 8, default: 0 },
      { name: "rolled", label: "Distance rolled", kind: "length", unit: "mm", min: 0, max: WHOLE_TURNS_MM, default: 0 },
      { name: "steer", label: "Steered left", kind: "angle", min: -40, max: 40, default: 0 },
    ],
    moves: {
      bodies: [
        { id: "steering", name: "Steering wheel", features: ["steering_wheel_solid", "spoke_solid"] },
        { id: "mast", name: "Mast", features: ["outer_left_solid", "outer_right_solid"] },
        { id: "inner", name: "Inner rails", features: ["inner_left_solid", "inner_right_solid"] },
        { id: "carriage", name: "Carriage", features: ["carriage_solid"] },
        { id: "forks", name: "Forks", features: ["fork_left_solid", "fork_right_solid"] },
        ...SIDES.flatMap(([side]) => [
          ...WHEELS.map(({ id, name }) => ({ id: `${id}_${side}`, name: `${name}, ${side}`, features: [`${id}_${side}_solid`, `${id}_hub_${side}_solid`] })),
          { id: `knuckle_${side}`, name: `Steering knuckle, ${side}`, features: [] },
        ]),
      ],
      joints: [
        // The wheel goes round further than the tires it steers.
        { kind: "revolute", id: "steering", name: "Steering column", parent: "ground", child: "steering", axis: { at: { x: 0, y: WHEEL.y, z: 0 }, along: "z" }, value: { formula: "1.5 * steer" } },
        { kind: "revolute", id: "tilt", name: "Tilt cylinders", parent: "ground", child: "mast", axis: { at: { x: 0, y: 700, z: 300 }, along: "x" }, value: { param: "tilt" } },
        { kind: "prismatic", id: "inner_lift", name: "Inner lift", parent: "mast", child: "inner", axis: rail, value: { formula: "lift / 2" } },
        { kind: "prismatic", id: "carriage_lift", name: "Carriage lift", parent: "mast", child: "carriage", axis: rail, value: { param: "lift" } },
        { kind: "prismatic", id: "fork_lift", name: "Fork lift", parent: "mast", child: "forks", axis: rail, value: { param: "lift" } },
        ...SIDES.flatMap(([side, s]) => [
          // It steers from the back: to go left, the rear wheels point right.
          { kind: "revolute" as const, id: `steer_${side}`, name: `Kingpin, ${side}`, parent: "ground", child: `knuckle_${side}`, axis: { at: { x: s * 480, y: -880, z: 230 }, along: "z" as const }, value: { formula: "-steer" } },
          ...WHEELS.map(({ id, name, y, radius, on }) => ({
            kind: "revolute" as const, id: `${id}_axle_${side}`, name: `${name} axle, ${side}`, parent: on === "ground" ? on : `${on}_${side}`, child: `${id}_${side}`,
            axis: { at: { x: s * 480, y, z: radius }, along: "x" as const }, value: { formula: `-rolled / ${radius} * 57.29577951` },
          })),
        ]),
      ],
    },
    behaviors: [{
      kind: "drive", name: "Forklift", seat: { x: 0, y: -400, z: 930 }, topSpeedMmPerSec: 6000, accelerationMmPerSec2: 3000, turnDegPerSec: 95, rolled: "rolled", steered: "steer",
      controls: [{ name: "Forks", param: "lift", perSecond: 700 }, { name: "Mast", param: "tilt", perSecond: 8 }],
      grips: { left: wheelGrip(-1), right: wheelGrip(1) },
      forks: { body: "forks", capacityKg: 2000 },
    }],
  });
}

function rack(): PartTypeDefinition {
  return part("Pallet rack bay", [
    ...SIDES.flatMap(([side, s]) => SIDES.map(([end, e]): Piece => ({ id: `post_${side}_${end}`, plan: [s * 1350 - 45, e * 460 - 40, s * 1350 + 45, e * 460 + 40], z: [0, 4200], material: STEEL }))),
    ...[1500, 2900].flatMap((z): Piece[] => [
      ...SIDES.map(([end, e]): Piece => ({ id: `beam_${z}_${end}`, plan: [-1305, e * 460 - 25, 1305, e * 460 + 25], z: [z, z + 120] })),
      ...SIDES.map(([side, s]): Piece => ({ id: `load_${z}_${side}`, plan: [s * 650 - 500, -450, s * 650 + 500, 450], z: [z + 120, z + 1020] })),
    ]),
  ]);
}

function load(): PartTypeDefinition {
  return part("Loaded pallet", [
    ...[-450, 0, 450].map((x, i): Piece => ({ id: `runner_${i + 1}`, plan: [x - 50, -500, x + 50, 500], z: [0, 110] })),
    { id: "goods", plan: [-600, -500, 600, 500], z: [110, 1010] },
  ], {
    // One body, which is what Moves reads exactly.
    moves: { bodies: [{ id: "pallet", name: "Pallet", features: ["runner_1_solid", "runner_2_solid", "runner_3_solid", "goods_solid"] }], joints: [] },
    behaviors: [{ kind: "load", massKg: 600 }],
  });
}

const DECK = 2900;

/** A storage deck with guard rails, open on its -x side between the ladder's rails. */
function mezzanine(): PartTypeDefinition {
  const rails: readonly (readonly [string, Piece["plan"]])[] = [
    ["front", [-1200, -1200, 1200, -1160]], ["back", [-1200, 1160, 1200, 1200]], ["far", [1160, -1160, 1200, 1160]],
    ["left", [-1200, 300, -1160, 1160]], ["right", [-1200, -1160, -1160, -300]],
  ];
  return part("Storage deck", [
    ...SIDES.flatMap(([side, s]) => SIDES.map(([end, e]): Piece => ({ id: `post_${side}_${end}`, plan: [s * 1130 - 60, e * 1130 - 60, s * 1130 + 60, e * 1130 + 60], z: [0, DECK - 150], material: STEEL }))),
    { id: "deck", plan: [-1200, -1200, 1200, 1200], z: [DECK - 150, DECK] },
    ...rails.flatMap(([id, plan]): Piece[] => [
      { id: `mid_${id}`, plan, z: [DECK + 500, DECK + 540], material: STEEL },
      { id: `top_${id}`, plan, z: [DECK + 1030, DECK + 1070], material: STEEL },
    ]),
    { id: "stored", plan: [200, 200, 1000, 1000], z: [DECK, DECK + 900] },
  ]);
}

/** Rungs every 300 mm. A walker climbs any run of rungs, so it needs nothing that says so. */
export function ladder(): PartTypeDefinition {
  return part("Fixed ladder", [
    ...SIDES.map(([side, s]): Piece => ({ id: `rail_${side}`, plan: [-30, s * 230 - 10, 30, s * 230 + 10], z: [0, DECK + 1070], material: STEEL })),
    ...Array.from({ length: Math.floor(DECK / 300) }, (_, i): Piece => ({ id: `rung_${i + 1}`, plan: [-13, -220, 13, 220], z: [300 * (i + 1) - 25, 300 * (i + 1)], material: STEEL })),
  ]);
}

const WALL = 2700;

/** A wall to climb up its -x side, by blocks that a walker's hands find for themselves, and room to stand on top. */
function climbingWall(): PartTypeDefinition {
  const blocks = Array.from({ length: 10 }, (_, row) => Array.from({ length: 8 }, (_, i) => ({ row, i, y: -1050 + 300 * i + (row % 2 ? 150 : 0) }))).flat().filter(({ y }) => y <= 1100);
  return part("Climbing wall", [
    { id: "wall", plan: [-600, -1200, 600, 1200], z: [0, WALL] },
    ...blocks.map(({ row, i, y }): Piece => ({ id: `block_${row + 1}_${i + 1}`, plan: [-655, y - 60, -600, y + 60], z: [330 + 240 * row, 375 + 240 * row], material: i % 2 ? TRUCK : STEEL })),
  ], { interactions: [{ id: "climb", name: "Climbing wall", trigger: "climb" }] });
}

/** One slim post. Its grip says hands close round it, anywhere along it. */
function climbingPole(): PartTypeDefinition {
  return part("Climbing pole", [{ id: "pole", plan: 44, z: [0, WALL + 900], material: STEEL }], {
    interactions: [{ id: "climb", name: "Climbing pole", trigger: "climb", grip: { kind: "bar", at: [0, 0, 1500], out: [-1, 0, 0], along: [0, 0, 1], thicknessMm: 44 } }],
  });
}

/** G-444: a forklift to drive while walking and a ladder, a wall and a pole to climb, in a small warehouse away from the building and hidden everywhere but here. */
export function showcaseDrivablePartsSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const floorId = "showcase-drive-floor";
  const place = (id: string, type: string, x: number, y: number, mark: string, rotationDeg = 0, partType?: PartTypeDefinition): Command =>
    ({ type: "place_part", partId: `showcase-drive-${id}`, typeId: `showcase-drive-${type}-type`, levelId: "L1", position: at(x, y), mark, rotationDeg, ...(partType ? { partType } : {}) });
  // Two rows with an aisle all round, so there is a lap to drive.
  const racks = [5000, 9800].flatMap((y, row) => [0, 1, 2].map((bay) => ({ n: row * 3 + bay + 1, x: 6700 + 2800 * bay, y })));
  const loads = [{ n: 1, x: 3000, y: 12_000 }, { n: 2, x: 16_500, y: 7400 }];
  return [
    { type: "create_group", groupId, name: "G-444 Parts to drive while walking", description: "Synthetic warehouse; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(0, 0), at(20_000, 0), at(20_000, 14_800), at(0, 14_800)] }, size: { thicknessMm: 150 } },
    place("truck", "truck", 3000, 2400, "TRUCK-1", -90, forklift()),
    ...racks.map(({ n, x, y }) => place(`rack-${n}`, "rack", x, y, `RACK-${n}`, 0, n === 1 ? rack() : undefined)),
    ...loads.map(({ n, x, y }) => place(`load-${n}`, "load", x, y, `LOAD-${n}`, 0, n === 1 ? load() : undefined)),
    place("deck", "deck", 18_200, 13_000, "DECK-1", 0, mezzanine()),
    place("ladder", "ladder", 16_820, 13_000, "LADDER-1", 0, ladder()),
    place("wall", "wall", 18_600, 3200, "WALL-1", 0, climbingWall()),
    place("pole", "pole", 17_650, 4700, "POLE-1", 0, climbingPole()),
    { type: "assign_elements_to_group", groupId, ids: [floorId, "showcase-drive-wall", "showcase-drive-pole", "showcase-drive-truck", "showcase-drive-deck", "showcase-drive-ladder", ...racks.map(({ n }) => `showcase-drive-rack-${n}`), ...loads.map(({ n }) => `showcase-drive-load-${n}`)] },
    { type: "create_view", viewId: walkId, name: "Parts to drive while walking", viewType: "three_d", props: { ...show, visualStyle: "shaded_edges", projection: "perspective", detailLevel: "fine" } },
    {
      type: "set_3d_view_camera", viewId: walkId,
      camera: { eye: { ...at(-700, -1200), z: 2100 }, target: { ...at(5200, 5200), z: 1100 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 65, orthoHeightMm: 8000 },
    },
    { type: "set_3d_crop_box", viewId: walkId, box: { center: { ...at(10_000, 7400), z: 2200 }, halfSize: { x: 10_200, y: 7600, z: 2500 }, rotationDeg: 0 } },
    {
      type: "create_view", viewId: planId, name: "Parts to drive while walking, plan", viewType: "floor_plan",
      crop: { min: at(-400, -400), max: at(20_400, 15_200) }, props: { ...show, level: "Level 1", scale: 128 },
    },
    { type: "create_sheet", sheetId, number: "G-444", name: "PARTS TO DRIVE IN A WALK", discipline: "general", group: "Coordination", sortOrder: 8444, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g444-drivable-parts", ownerId: sheetId, at: { x: 22, y: 20 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC WAREHOUSE", bold: true }] },
        { runs: [{ text: "Open the 3D view, start a walk, face TRUCK-1 and press E. W A S D drives it, Space brakes, R and F raise and lower the forks, which lift LOAD-1 and LOAD-2, T and G tilt the mast, and E gets off beside it. Its wheels turn as it goes, and the rear ones steer. Your hands turn its wheel, and hold whatever you climb. It stops at the racks, the loads and the edge of the floor. One person drives it at a time, and others in the walk see it move with them in the seat. Driving never edits the model. Leaving the walk puts it back. Walk into LADDER-1, WALL-1 or POLE-1 to climb, and off the open edge above the ladder to climb down. Script your own with PartBuilder.drive and interaction." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g444-walk", sheetId, viewId: walkId, center: { x: 98, y: 145 }, scale: 192 },
    { type: "place_viewport", viewportId: "vp-g444-plan", sheetId, viewId: planId, center: { x: 262, y: 145 }, scale: 128 },
  ];
}
