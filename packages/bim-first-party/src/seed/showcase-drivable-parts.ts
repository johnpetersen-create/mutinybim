// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartGrip, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { pieces, type Piece } from "./showcase-playable-parts";

const sheetId = "sheet-g444-drivable-parts";
const planId = "view-g444-drivable-parts-plan";
const walkId = "view-g444-drivable-parts-walk";
const groupId = "group-g444-drivable-parts";
const origin = { x: 60_000, y: 420_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

const STEEL = "architecture.charcoal_metal";
const TRUCK = "electrical.switchgear_ansi61";

type Parts = Pick<PartModel3, "sketches" | "profiles" | "features">;

/** Wheels: circles seen from the side, extruded across. */
function wheels(all: readonly { readonly id: string; readonly x: number; readonly y: number; readonly radius: number; readonly width: number }[]): Parts {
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

const WHEEL = { y: 170, z: [1166, 1194], radius: 165, grip: 107 } as const;

/** A wheel to steer by, lying flat: a ring as thick as fingers close round. */
function steeringWheel(): Parts {
  const { y, z: [start, end], radius } = WHEEL;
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

function part(typeName: string, solids: readonly Piece[], more: { readonly round?: Parts; readonly moves?: Pick<PartModel3, "bodies" | "joints"> } & Partial<Pick<PartTypeDefinition, "instanceParams" | "behaviors">> = {}): PartTypeDefinition {
  const { round, moves, instanceParams = [], behaviors } = more;
  const { sketches, profiles, features } = pieces(solids);
  return partDefinition("Warehouse", {
    typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams, connectors: [], geometry: [], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "drivable-parts-1" }, ...(behaviors ? { behaviors } : {}),
    model: {
      schema: 3, id: typeName.toLowerCase().replaceAll(" ", "_"), referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      sketches: [...sketches, ...round?.sketches ?? []], profiles: [...profiles, ...round?.profiles ?? []], features: [...features, ...round?.features ?? []],
      bodies: moves?.bodies ?? [], joints: moves?.joints ?? [],
    },
  });
}

const joined = (a: Parts, b: Parts): Parts => ({ sketches: [...a.sketches, ...b.sketches], profiles: [...a.profiles, ...b.profiles], features: [...a.features, ...b.features] });

const SIDES = [["left", -1], ["right", 1]] as const;
const rail = { at: { x: 0, y: 800, z: 0 }, along: "z" } as const;

/** A hand over the far side of the wheel, left or right of its middle, closed round its rim. */
const wheelGrip = (side: -1 | 1): PartGrip => ({ kind: "bar", at: [side * WHEEL.grip, WHEEL.y + WHEEL.grip, 1180], out: [0, -0.45, 0.89], along: [0.71, side * -0.71, 0], thicknessMm: 28 });

/** Its front is toward +y. The mast tilts, the inner rails rise half as far as the carriage, and the forks go with the carriage. */
function forklift(): PartTypeDefinition {
  return part("Forklift", [
    { id: "chassis", plan: [-540, -1200, 540, 700], z: [150, 630], material: TRUCK },
    { id: "counterweight", plan: [-520, -1200, 520, -700], z: [630, 1050], material: TRUCK },
    { id: "seat", plan: [-250, -660, 250, -180], z: [630, 930] },
    { id: "backrest", plan: [-250, -695, 250, -605], z: [930, 1410] },
    { id: "dash", plan: [-350, 440, 350, 600], z: [630, 1150], material: TRUCK },
    { id: "column", plan: [-30, 140, 30, 200], z: [630, 1172], material: STEEL },
    { id: "spoke", plan: [-145, 158, 145, 182], z: [1172, 1186], material: STEEL },
    { id: "guard", plan: [-540, -1090, 540, 610], z: [2150, 2210], material: STEEL },
    ...SIDES.flatMap(([side, s]): Piece[] => [
      { id: `rear_post_${side}`, plan: [s * 480 - 35, -1085, s * 480 + 35, -1015], z: [630, 2150], material: STEEL },
      { id: `front_post_${side}`, plan: [s * 480 - 35, 525, s * 480 + 35, 595], z: [630, 2150], material: STEEL },
      { id: `outer_${side}`, plan: [s * 330 - 45, 735, s * 330 + 45, 865], z: [100, 2150], material: STEEL },
      { id: `inner_${side}`, plan: [s * 244 - 35, 755, s * 244 + 35, 845], z: [110, 2110], material: STEEL },
      { id: `fork_${side}`, plan: [s * 250 - 60, 930, s * 250 + 60, 2000], z: [50, 95], material: STEEL },
    ]),
    { id: "carriage", plan: [-480, 880, 480, 930], z: [140, 1040], material: STEEL },
  ], {
    round: joined(steeringWheel(), wheels(SIDES.flatMap(([side, s]) => [
      { id: `front_wheel_${side}`, x: s * 480, y: 420, radius: 310, width: 200 },
      { id: `rear_wheel_${side}`, x: s * 480, y: -880, radius: 230, width: 180 },
    ]))),
    instanceParams: [
      { name: "lift", label: "Forks raised", kind: "length", unit: "mm", min: 0, max: 3000, default: 0 },
      { name: "tilt", label: "Mast tilted back", kind: "angle", min: -4, max: 8, default: 0 },
    ],
    moves: {
      bodies: [
        { id: "mast", name: "Mast", features: ["outer_left_solid", "outer_right_solid"] },
        { id: "inner", name: "Inner rails", features: ["inner_left_solid", "inner_right_solid"] },
        { id: "carriage", name: "Carriage", features: ["carriage_solid"] },
        { id: "forks", name: "Forks", features: ["fork_left_solid", "fork_right_solid"] },
      ],
      joints: [
        { kind: "revolute", id: "tilt", name: "Tilt cylinders", parent: "ground", child: "mast", axis: { at: { x: 0, y: 700, z: 300 }, along: "x" }, value: { param: "tilt" } },
        { kind: "prismatic", id: "inner_lift", name: "Inner lift", parent: "mast", child: "inner", axis: rail, value: { formula: "lift / 2" } },
        { kind: "prismatic", id: "carriage_lift", name: "Carriage lift", parent: "mast", child: "carriage", axis: rail, value: { param: "lift" } },
        { kind: "prismatic", id: "fork_lift", name: "Fork lift", parent: "mast", child: "forks", axis: rail, value: { param: "lift" } },
      ],
    },
    behaviors: [{
      kind: "drive", name: "Forklift", seat: { x: 0, y: -400, z: 930 }, topSpeedMmPerSec: 6000, accelerationMmPerSec2: 3000, turnDegPerSec: 95,
      controls: [{ name: "Forks", param: "lift", perSecond: 700 }, { name: "Mast", param: "tilt", perSecond: 8 }],
      grips: { left: wheelGrip(-1), right: wheelGrip(1) },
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
  ]);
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
function ladder(): PartTypeDefinition {
  return part("Fixed ladder", [
    ...SIDES.map(([side, s]): Piece => ({ id: `rail_${side}`, plan: [-30, s * 230 - 10, 30, s * 230 + 10], z: [0, DECK + 1070], material: STEEL })),
    ...Array.from({ length: Math.floor(DECK / 300) }, (_, i): Piece => ({ id: `rung_${i + 1}`, plan: [-13, -220, 13, 220], z: [300 * (i + 1) - 25, 300 * (i + 1)], material: STEEL })),
  ]);
}

/** G-444: a forklift to drive while walking and a ladder to climb, in a small warehouse away from the building and hidden everywhere but here. */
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
    { type: "assign_elements_to_group", groupId, ids: [floorId, "showcase-drive-truck", "showcase-drive-deck", "showcase-drive-ladder", ...racks.map(({ n }) => `showcase-drive-rack-${n}`), ...loads.map(({ n }) => `showcase-drive-load-${n}`)] },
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
        { runs: [{ text: "Open the 3D view, start a walk, face TRUCK-1 and press E. W A S D drives it, Space brakes, R and F raise and lower the forks, T and G tilt the mast, and E gets off beside it. Your hands hold its wheel, and the rungs of the ladder. It stops at the racks, the loads and the edge of the floor. One person drives it at a time, and others in the walk see it move with them in the seat. Driving never edits the model. Leaving the walk puts it back. Walk into LADDER-1 to climb to the deck, and off the open edge above it to climb down. Script your own with PartBuilder.drive." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g444-walk", sheetId, viewId: walkId, center: { x: 98, y: 145 }, scale: 192 },
    { type: "place_viewport", viewportId: "vp-g444-plan", sheetId, viewId: planId, center: { x: 262, y: 145 }, scale: 128 },
  ];
}
