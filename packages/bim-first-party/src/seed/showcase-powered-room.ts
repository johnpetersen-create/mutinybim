// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartConnector, type PartInteraction, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { SHOWCASE_DOWNLIGHT_6, SHOWCASE_TROFFER_2X4 } from "./showcase-parts";
import { pieces, type Piece } from "./showcase-playable-parts";

const sheetId = "sheet-g447-powered-room";
const planId = "view-g447-powered-room-plan";
const walkId = "view-g447-powered-room-walk";
/** Samples, so the building's own schedules leave them out. */
export const POWERED_ROOM_GROUP = "group-g447-powered-room";
export const POWERED_ROOM = {
  panel: "showcase-power-panel", wallSwitch: "showcase-power-switch", thermostat: "showcase-power-thermostat", door: "showcase-power-door", flag: "showcase-power-flag", fan: "showcase-power-fan",
  lights: ["showcase-power-light-1", "showcase-power-light-2", "showcase-power-light-3", "showcase-power-light-4"], nightLight: "showcase-power-light-5",
} as const;
const origin = { x: 60_000, y: 442_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

const STEEL = "architecture.charcoal_metal";
const LEVER = "architecture.powder_coat_white";
const PANEL = "electrical.switchgear_ansi61";
const CEILING = 2743;
/** The letter that ties the switch to its lights. The building's own Level 1 uses a to e. */
const LEG = "w";

type Param = PartTypeDefinition["instanceParams"][number];
type Joint = Pick<Extract<PartModel3["joints"][number], { kind: "revolute" | "prismatic" }>, "kind" | "axis" | "value">;
interface Mover { readonly id: string; readonly name: string; readonly solids: readonly string[]; readonly joint: Joint }

const length = (name: string, label: string, min: number, max: number, start = 0): Param => ({ name, label, kind: "length", unit: "mm", min, max, default: start });
const text = (name: string, label: string): Param => ({ name, label, kind: "text" });
const UP = { at: { x: 0, y: 0, z: 0 }, along: "z" } as const;
const ALONG = { at: { x: 0, y: 0, z: 0 }, along: "x" } as const;
const power = (z: number, more: Partial<PartConnector> = {}): PartConnector => ({
  id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, z], direction: [0, 0, 1], shape: "none", voltage: 277, poles: 1, ...more,
});
const signal = (z: number): PartConnector => ({ id: "controls", label: "Control wiring", domain: "electrical", systemKind: "electrical.controls", position: [0, 0, z], direction: [0, 0, 1], shape: "none" });

interface Draft extends Pick<PartTypeDefinition, "typeName" | "category" | "connectors"> {
  readonly family: string;
  readonly params?: readonly Param[];
  readonly type?: Pick<PartTypeDefinition, "typeParams" | "typeValues">;
  readonly solids: readonly Piece[];
  readonly movers?: readonly Mover[];
  readonly interactions?: PartInteraction[];
}

function part({ family, typeName, category, connectors, params = [], type, solids, movers = [], interactions }: Draft): PartTypeDefinition {
  return partDefinition(family, {
    typeName, category, typeParams: [], typeValues: {}, ...type, instanceParams: [...params], connectors, geometry: [], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "powered-room-1" }, ...(interactions ? { interactions } : {}),
    model: {
      schema: 3, id: `power_${typeName.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_")}`, referencePlanes: [], ...pieces(solids), symbols: [], planDisplay: "model", types: [],
      bodies: movers.map(({ id, name, solids: own }) => ({ id, name, features: own.map((s) => `${s}_solid`) })),
      joints: movers.map(({ id, name, joint }) => ({ ...joint, id: `${id}_joint`, name: `${name} travel`, parent: "ground", child: id })),
      closures: [],
    },
  });
}

const CIRCUITS = [1, 2, 3, 4] as const;

/** A panel whose breakers open the circuits the model connects to them, and whose main opens them all. Odd circuits are on the left as a person faces it. */
function panelboard(): PartTypeDefinition {
  const handles = [
    { id: "main", name: "Main breaker", plan: [-60, -10, 60, 8] as const, z: 1640, turns: { off: "Off" } },
    ...CIRCUITS.map((n) => ({ id: `ckt_${n}`, name: `Breaker ${n}`, plan: [(n % 2 ? 90 : -90) - 55, -10, (n % 2 ? 90 : -90) + 55, 8] as const, z: 1480 - 130 * Math.floor((n - 1) / 2), turns: { off: "Off", position: n } })),
  ];
  return part({
    family: "Panelboard", typeName: "100A 480Y/277V 6 circuit", category: "electrical_equipment",
    connectors: [{ ...power(1800), id: "feeder", label: "Feeder", voltage: 480, poles: 3 }],
    params: [text("panel_name", "Panel name"), ...handles.map(({ id, name }) => length(id, `${name} handle`, -14, 14, 14))],
    type: {
      typeParams: [
        { name: "voltage", label: "Voltage", kind: "number", unit: "v" }, { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] },
        { name: "circuits", label: "Circuits", kind: "number", unit: "count" }, { name: "bus_rating", label: "Bus", kind: "number", unit: "a" }, text("mains", "Mains"),
      ],
      typeValues: { voltage: 480, phases: "3", circuits: 6, bus_rating: 100, mains: "100A MCB" },
    },
    solids: [
      { id: "tub", plan: [-250, -120, 250, -10], z: [0, 1800], material: PANEL },
      ...handles.map(({ id, plan, z }): Piece => ({ id: `handle_${id}`, plan, z: [z, z + 70], material: LEVER })),
    ],
    movers: handles.map(({ id, name }) => ({ id: `lever_${id}`, name, solids: [`handle_${id}`], joint: { kind: "prismatic", axis: ALONG, value: { param: id } } })),
    interactions: handles.map(({ id, name, turns }) => ({
      id, name, trigger: "use", body: `lever_${id}`, seconds: 0.08, turns,
      states: [{ name: "On", action: "Switch on", values: { [id]: 14 } }, { name: "Off", action: "Switch off", values: { [id]: -14 } }],
    })),
  });
}

function wallSwitch(): PartTypeDefinition {
  return part({
    family: "Switch, single pole", typeName: "Toggle 20A 277V", category: "electrical_device", connectors: [power(1140)],
    params: [text("circuit", "Circuit"), text("switch_leg", "Controls"), length("toggle", "Toggle travel", -12, 12, 12)],
    solids: [{ id: "plate", plan: [-40, 0, 40, 6], z: [1080, 1200], material: PANEL }, { id: "lever", plan: [-7, 6, 7, 24], z: [1130, 1150], material: LEVER }],
    movers: [{ id: "toggle", name: "Toggle", solids: ["lever"], joint: { kind: "prismatic", axis: UP, value: { param: "toggle" } } }],
    interactions: [{ id: "toggle", name: "Light switch", trigger: "use", seconds: 0.08, turns: { off: "Off" }, states: [{ name: "On", action: "Switch on", values: { toggle: 12 } }, { name: "Off", action: "Switch off", values: { toggle: -12 } }] }],
  });
}

/** It slides by its motor, so it stays where it is without power. */
function slidingDoor(): PartTypeDefinition {
  return part({
    family: "Power door", typeName: "Sliding 1200 x 2160", category: "generic", connectors: [power(2300)],
    params: [text("circuit", "Circuit"), length("open", "Distance open", 0, 1200)],
    solids: [{ id: "track", plan: [-650, 30, 1900, 90], z: [2180, 2330], material: STEEL }, { id: "leaf", plan: [-640, -25, 640, 25], z: [20, 2180], material: PANEL }, { id: "pull", plan: [540, 25, 570, 60], z: [900, 1200], material: STEEL }],
    movers: [{ id: "leaf", name: "Leaf", solids: ["leaf", "pull"], joint: { kind: "prismatic", axis: ALONG, value: { param: "open" } } }],
    interactions: [{ id: "slide", name: "Power door", trigger: "use", seconds: 1.4, needsSupply: true, states: [{ name: "Shut", action: "Shut", values: { open: 0 } }, { name: "Open", action: "Open", values: { open: 1200 } }] }],
  });
}

/** An arm that stands up while what it follows is on. Nothing in the wiring says so: `use.follows` does. */
function flag(): PartTypeDefinition {
  return part({
    family: "Signal arm", typeName: "Raised while on", category: "generic", connectors: [],
    params: [{ name: "raised", label: "Arm angle", kind: "angle", min: -90, max: 0, default: -90 }],
    solids: [{ id: "box", plan: [-60, 0, 60, 40], z: [-60, 60], material: STEEL }, { id: "arm", plan: [-16, 42, 16, 52], z: [0, 260], material: LEVER }],
    movers: [{ id: "arm", name: "Arm", solids: ["arm"], joint: { kind: "revolute", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { param: "raised" } } }],
    interactions: [{ id: "arm", name: "Signal arm", trigger: "follow", seconds: 0.5, states: [{ name: "Down", values: { raised: -90 } }, { name: "Up", values: { raised: 0 } }] }],
  });
}

/** Its blades go round while its thermostat calls and its circuit is on. */
function fan(): PartTypeDefinition {
  return part({
    family: "Fan, ceiling", typeName: "1320 sweep", category: "mechanical_equipment", connectors: [power(500), signal(520)],
    params: [text("circuit", "Circuit"), { name: "turn", label: "Blade angle", kind: "angle", min: 0, max: 360, default: 0 }],
    solids: [
      { id: "rod", plan: 40, z: [120, 520], material: STEEL }, { id: "motor", plan: 260, z: [20, 120], material: STEEL },
      { id: "blade_a", plan: [-660, -70, 660, 70], z: [0, 12], material: PANEL }, { id: "blade_b", plan: [-70, -660, 70, 660], z: [12, 24], material: PANEL },
    ],
    movers: [{ id: "blades", name: "Blades", solids: ["blade_a", "blade_b"], joint: { kind: "revolute", axis: UP, value: { param: "turn" } } }],
    interactions: [{ id: "blades", name: "Fan", trigger: "run", seconds: 1.2, states: [{ name: "Start of a turn", values: { turn: 0 } }, { name: "End of a turn", values: { turn: 360 } }] }],
  });
}

function thermostat(): PartTypeDefinition {
  return part({ family: "Thermostat", typeName: "Wall, one stage", category: "electrical_device", connectors: [signal(1500)], solids: [{ id: "body", plan: [-60, 0, 60, 25], z: [1440, 1540], material: PANEL }] });
}

/** G-447: a small room that works the way its circuits, switch leg and control link say, away from the building and hidden everywhere but here. */
export function showcasePoweredRoomSheet(): readonly Command[] {
  const show = { discipline: "electrical", groupDisplay: { [POWERED_ROOM_GROUP]: "show" } } as const;
  type More = { readonly rotationDeg?: number; readonly offsetMm?: number; readonly values?: Record<string, string | boolean> };
  const place = (partId: string, partType: PartTypeDefinition, x: number, y: number, mark: string, more: More = {}): Command =>
    ({ type: "place_part", partId, typeId: `${partId}-type`, partType, levelId: "L1", position: at(x, y), mark, ...more });
  const light = (partId: string, typeId: string, x: number, y: number, mark: string, values: Record<string, string | boolean>): Command =>
    ({ type: "place_part", partId, typeId, levelId: "L1", position: at(x, y), offsetMm: CEILING, mark, values });
  const wall = (id: string, from: readonly [number, number], to: readonly [number, number]): Command =>
    ({ type: "create_element", elementId: id, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...from), end: at(...to) }, size: { heightMm: 3000, thicknessMm: 150 } });
  const circuit = (n: number, ids: readonly string[], description: string): Command =>
    ({ type: "create_service_link", linkId: `showcase-power-circuit-${n}`, sourceId: POWERED_ROOM.panel, positions: [n], members: ids.map((elementId) => ({ elementId })), description });
  const walls = ["north", "west", "east-a", "east-b"].map((id) => `showcase-power-wall-${id}`);
  const [north = "", west = "", eastA = "", eastB = ""] = walls;
  const floorId = "showcase-power-floor";
  const ceilingId = "showcase-power-ceiling";
  const lights = POWERED_ROOM.lights.map((id, i) => light(id, SHOWCASE_TROFFER_2X4.id, i % 2 ? 5400 : 1800, i < 2 ? 1400 : 3700, `PWR-L${i + 1}`, { switch_leg: LEG, control_type: "line_voltage" }));
  return [
    { type: "create_group", groupId: POWERED_ROOM_GROUP, name: "G-447 A room that works as it is wired", description: "Synthetic room; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", typeId: "type-slab-civil-concrete", placement: { kind: "area", outline: [at(-1000, -3000), at(9500, -3000), at(9500, 6000), at(-1000, 6000)] }, size: { thicknessMm: 150 } },
    wall(north, [0, 5000], [7000, 5000]),
    wall(west, [0, 0], [0, 5000]),
    // The gap between them is the power door's.
    wall(eastA, [7000, 0], [7000, 1400]),
    wall(eastB, [7000, 2600], [7000, 5000]),
    { type: "create_ceiling", ceilings: [{ ceilingId, levelId: "L1", heightMm: CEILING, form: "flat", outline: [at(75, 0), at(6925, 0), at(6925, 4925), at(75, 4925)] }] },
    place(POWERED_ROOM.panel, panelboard(), 1200, 4805, "PWR-P1", { rotationDeg: 180, values: { panel_name: "PWR-P1" } }),
    place(POWERED_ROOM.wallSwitch, wallSwitch(), 2300, 4925, "PWR-S1", { rotationDeg: 180, values: { switch_leg: LEG } }),
    place(POWERED_ROOM.thermostat, thermostat(), 3000, 4925, "PWR-T1", { rotationDeg: 180 }),
    place(POWERED_ROOM.door, slidingDoor(), 6880, 2000, "PWR-D1", { rotationDeg: 90 }),
    place(POWERED_ROOM.fan, fan(), 3600, 2500, "PWR-F1", { offsetMm: CEILING - 520 }),
    place(POWERED_ROOM.flag, flag(), 6920, 1050, "PWR-I1", { rotationDeg: 90, offsetMm: 1900 }),
    { type: "set_element_values", elementIds: [POWERED_ROOM.flag], values: { "use.follows": POWERED_ROOM.door } },
    ...lights,
    light(POWERED_ROOM.nightLight, SHOWCASE_DOWNLIGHT_6.id, 6200, 2000, "PWR-L5", { emergency: true, "electrical.emergency_mode": "battery_pack" }),
    circuit(1, [POWERED_ROOM.wallSwitch, ...POWERED_ROOM.lights], "Room lights"),
    circuit(2, [POWERED_ROOM.nightLight], "Night light at the door"),
    circuit(3, [POWERED_ROOM.door], "Power door"),
    circuit(4, [POWERED_ROOM.fan], "Ceiling fan"),
    {
      type: "create_service_link", linkId: "showcase-power-call", adapter: "controls", sourceId: POWERED_ROOM.thermostat, sourcePort: "controls", role: "control_signal", description: "Fan call",
      members: [{ elementId: POWERED_ROOM.fan, connector: "controls" }], design: { mechanical: { kind: "control" } },
    },
    {
      type: "assign_elements_to_group", groupId: POWERED_ROOM_GROUP,
      ids: [floorId, ceilingId, ...walls, POWERED_ROOM.panel, POWERED_ROOM.wallSwitch, POWERED_ROOM.thermostat, POWERED_ROOM.door, POWERED_ROOM.flag, POWERED_ROOM.fan, ...POWERED_ROOM.lights, POWERED_ROOM.nightLight],
    },
    {
      type: "create_view", viewId: walkId, name: "A room that works as it is wired", viewType: "three_d",
      // No discipline: an electrical view would draw the walls see-through, and the light on them is the point.
      props: { groupDisplay: show.groupDisplay, visualStyle: "realistic", projection: "perspective", detailLevel: "fine", atmosphere: { lightingPreset: "evening" } },
    },
    {
      type: "set_3d_view_camera", viewId: walkId,
      camera: { eye: { ...at(3300, -2600), z: 1700 }, target: { ...at(3300, 2500), z: 1350 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 7000 },
    },
    { type: "set_3d_crop_box", viewId: walkId, box: { center: { ...at(4250, 1500), z: 1500 }, halfSize: { x: 5250, y: 4500, z: 1700 }, rotationDeg: 0 } },
    {
      type: "create_view", viewId: planId, name: "A room that works as it is wired, plan", viewType: "floor_plan",
      crop: { min: at(-600, -700), max: at(7600, 5600) }, props: { ...show, level: "Level 1", scale: 64 },
    },
    { type: "create_sheet", sheetId, number: "G-447", name: "A ROOM WIRED AS DRAWN", discipline: "general", group: "Coordination", sortOrder: 8447, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g447-powered-room", ownerId: sheetId, at: { x: 22, y: 20 }, width: 300, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC ROOM", bold: true }] },
        { runs: [{ text: `Start a walk in the 3D view and press E at what you face. Switch PWR-S1 works lights L1 to L4: they share switch leg ${LEG}. Panel PWR-P1 has a circuit for the lights, the night light, door PWR-D1 and fan PWR-F1. Open a breaker and what it feeds stops: the door says "No power" and stays put, and the night light goes to its battery. Set thermostat PWR-T1 off 72 and it calls for the fan. All of that is read from the model's circuits, switch leg and control link. Arm PWR-I1 goes up while the door is open, because a script told it to follow the door. It shows how the design is connected. It is no load calculation and no safety check.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g447-walk", sheetId, viewId: walkId, center: { x: 106, y: 150 }, scale: 64 },
    // Keep north below the long heading and clear of the title block on the right.
    { type: "place_viewport", viewportId: "vp-g447-plan", sheetId, viewId: planId, center: { x: 266, y: 150 }, northArrowOffsetMm: { x: -32, y: 10 }, scale: 64 },
  ];
}
