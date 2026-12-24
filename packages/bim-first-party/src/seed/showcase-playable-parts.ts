// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartInteraction, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";

const sheetId = "sheet-g441-playable-parts";
const planId = "view-g441-playable-parts-plan";
const walkId = "view-g441-playable-parts-walk";
/** Samples, so the building's own schedules leave them out. */
export const EXCLUDE_PLAYABLE_PARTS = { path: "group_id", op: "not_equals", value: "group-g441-playable-parts" } as const;
const groupId = EXCLUDE_PLAYABLE_PARTS.value;
// Keep the yard slab beyond the 200 ft footprint search of the freestanding demos on G-909 through G-911.
const origin = { x: 340_000, y: 780_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

const STEEL = "architecture.charcoal_metal";
const PANEL = "electrical.switchgear_ansi61";

interface Piece {
  readonly id: string;
  /** Plan corners, or a diameter about the part's own centre. */
  readonly plan: readonly [number, number, number, number] | number;
  readonly z: readonly [number, number];
  readonly material?: string;
}

/** The pieces, extruded up from the base, as the solid half of a part that moves. */
function pieces(all: readonly Piece[]): Pick<PartModel3, "sketches" | "profiles" | "features"> {
  return {
    sketches: all.map(({ id, plan }) => typeof plan === "number"
      ? {
          id, name: id, plane: "base", points: [{ id: `${id}_c`, u: 0, v: 0 }],
          entities: [{ kind: "circle", id: `${id}_edge`, center: `${id}_c`, radius: plan / 2 }],
          constraints: [{ kind: "fix", point: `${id}_c`, u: 0, v: 0 }],
        }
      : {
          id, name: id, plane: "base",
          points: [{ id: `${id}_a`, u: plan[0], v: plan[1] }, { id: `${id}_b`, u: plan[2], v: plan[1] }, { id: `${id}_c`, u: plan[2], v: plan[3] }, { id: `${id}_d`, u: plan[0], v: plan[3] }],
          entities: [{ kind: "rectangle", id: `${id}_edge`, corners: [`${id}_a`, `${id}_b`, `${id}_c`, `${id}_d`] }],
          constraints: [{ kind: "fix", point: `${id}_a`, u: plan[0], v: plan[1] }, { kind: "fix", point: `${id}_c`, u: plan[2], v: plan[3] }],
        }),
    profiles: all.map(({ id }) => ({ id: `${id}_outline`, name: id, sketch: id, outer: { edges: [`${id}_edge`] } })),
    features: all.map(({ id, z, material }) => ({ kind: "extrude", id: `${id}_solid`, name: id, operation: "join", profile: `${id}_outline`, start: z[0], end: z[1], ...(material ? { material } : {}) })),
  };
}

type Mover = { readonly id: string; readonly name: string; readonly piece: string; readonly joint: Pick<Extract<PartModel3["joints"][number], { kind: "revolute" | "prismatic" }>, "kind" | "axis" | "value"> };
type Instance = PartTypeDefinition["instanceParams"][number];

function playable(typeName: string, params: readonly Instance[], solids: readonly Piece[], movers: readonly Mover[], interactions: PartInteraction[]): PartTypeDefinition {
  return partDefinition("Play yard", {
    typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams: [...params], connectors: [], geometry: [], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "playable-parts-1" }, interactions,
    model: {
      schema: 3, id: typeName.toLowerCase().replaceAll(" ", "_"), referencePlanes: [], ...pieces(solids), symbols: [], planDisplay: "model", types: [],
      bodies: movers.map(({ id, name, piece }) => ({ id, name, features: [`${piece}_solid`] })),
      joints: movers.map(({ id, name, joint }) => ({ ...joint, id: `${id}_joint`, name: `${name} travel`, parent: "ground", child: id })),
      closures: [],
    },
  });
}

const UP = { at: { x: 0, y: 0, z: 0 }, along: "z" } as const;
const travel = (name: string, label: string, min: number, max: number, start = 0): Instance => ({ name, label, kind: "length", unit: "mm", min, max, default: start });
const LINK: Instance = { name: "link", label: "Works with", kind: "text" };

/** Stand on it and it throws you 2.4 m up. */
function trampoline(): PartTypeDefinition {
  return playable("Trampoline", [travel("sag", "Bed sag", 0, 120)],
    [{ id: "base", plan: 3200, z: [0, 60], material: STEEL }, { id: "bed", plan: 2900, z: [190, 210] }],
    [{ id: "mat", name: "Mat", piece: "bed", joint: { kind: "prismatic", axis: UP, value: { formula: "-sag" } } }],
    [{ id: "bounce", name: "Trampoline", trigger: "stand", body: "mat", bounceMm: 2400, seconds: 0.12, returnAfterSeconds: 0, states: [{ name: "Flat", values: { sag: 0 } }, { name: "Pressed", values: { sag: 120 } }] }]);
}

const CIRCUITS = [1, 2, 3, 4, 5, 6] as const;

/** Its door opens, and each breaker behind it throws. */
function panelboard(): PartTypeDefinition {
  return playable("Panelboard with door",
    [{ name: "door", label: "Door angle", kind: "angle", min: 0, max: 110, default: 0 }, ...CIRCUITS.map((n) => travel(`ckt_${n}`, `Circuit ${n} handle`, -14, 14, 14))],
    [
      { id: "tub", plan: [-250, -120, 250, -10], z: [0, 1800], material: PANEL },
      { id: "leaf", plan: [-250, 12, 250, 27], z: [1000, 1800], material: PANEL },
      ...CIRCUITS.map((n) => ({ id: `handle_${n}`, plan: [(n % 2 ? -60 : 60) - 35, -10, (n % 2 ? -60 : 60) + 35, 8], z: [1500 - 90 * Math.floor((n - 1) / 2), 1536 - 90 * Math.floor((n - 1) / 2)], material: STEEL }) as const),
    ],
    [
      { id: "door", name: "Door", piece: "leaf", joint: { kind: "revolute", axis: { at: { x: 250, y: 27, z: 0 }, along: "z" }, value: { formula: "-door" } } },
      ...CIRCUITS.map((n): Mover => ({ id: `breaker_${n}`, name: `Breaker ${n}`, piece: `handle_${n}`, joint: { kind: "prismatic", axis: { at: { x: 0, y: 0, z: 0 }, along: "x" }, value: { param: `ckt_${n}` } } })),
    ],
    [
      { id: "door", name: "Panel door", trigger: "use", body: "door", seconds: 0.6, states: [{ name: "Closed", action: "Close", values: { door: 0 } }, { name: "Open", action: "Open", values: { door: 110 } }] },
      ...CIRCUITS.map((n): PartInteraction => ({ id: `breaker_${n}`, name: `Breaker ${n}`, trigger: "use", body: `breaker_${n}`, seconds: 0.08, states: [{ name: "On", action: "Switch on", values: { [`ckt_${n}`]: 14 } }, { name: "Off", action: "Switch off", values: { [`ckt_${n}`]: -14 } }] })),
    ]);
}

/** Pressing it uses every part with the same link value. */
function pushButton(): PartTypeDefinition {
  return playable("Push button", [travel("press", "Press depth", 0, 18), LINK],
    [{ id: "post", plan: [-90, -90, 90, 90], z: [0, 1000], material: STEEL }, { id: "cap", plan: 90, z: [1000, 1030] }],
    [{ id: "button", name: "Cap", piece: "cap", joint: { kind: "prismatic", axis: UP, value: { formula: "-press" } } }],
    [{ id: "press", name: "Gate button", trigger: "use", signal: "link", seconds: 0.08, returnAfterSeconds: 0.1, states: [{ name: "Up", values: { press: 0 } }, { name: "Down", action: "Press", values: { press: 18 } }] }]);
}

function liftGate(): PartTypeDefinition {
  return playable("Lift gate", [travel("raise", "Height raised", 0, 2300), LINK],
    [
      { id: "left", plan: [-1350, -75, -1200, 75], z: [0, 4600], material: STEEL },
      { id: "right", plan: [1200, -75, 1350, 75], z: [0, 4600], material: STEEL },
      { id: "leaf", plan: [-1200, -30, 1200, 30], z: [20, 2220], material: PANEL },
    ],
    [{ id: "panel", name: "Panel", piece: "leaf", joint: { kind: "prismatic", axis: UP, value: { param: "raise" } } }],
    [{ id: "gate", name: "Gate", trigger: "signal", signal: "link", seconds: 1.5, states: [{ name: "Shut", values: { raise: 0 } }, { name: "Open", values: { raise: 2300 } }] }]);
}

/** A shutter's frame and pull bars as a part of their own, the way many models keep them: the shutter opens through them, and the bars go up with it. */
function doorHardware(): PartTypeDefinition {
  const pull = (id: string, v0: number, v1: number): Piece => ({ id, plan: [-300, v0, 300, v1], z: [300, 330], material: STEEL });
  return partDefinition("Play yard", {
    typeName: "Shutter frame and pull bars", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "playable-parts-1" },
    model: {
      schema: 3, id: "shutter_frame_and_pull_bars", referencePlanes: [], symbols: [], planDisplay: "model", types: [], bodies: [], joints: [], closures: [],
      ...pieces([
        { id: "left", plan: [-965, -110, -915, 110], z: [0, 2184], material: STEEL },
        { id: "right", plan: [915, -110, 965, 110], z: [0, 2184], material: STEEL },
        { id: "head", plan: [-915, -110, 915, 110], z: [2134, 2184], material: STEEL },
        pull("pull_in", 30, 70), pull("pull_out", -70, -30),
        { id: "plate", plan: [-280, -30, 280, 30], z: [290, 340], material: STEEL },
      ]),
    },
  });
}

/** G-441: four parts to use while walking, and a shutter, away from the building and hidden everywhere but here. */
export function showcasePlayablePartsSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const place = (id: string, partType: PartTypeDefinition, x: number, y: number, mark: string, more: { readonly rotationDeg?: number; readonly values?: Record<string, string> } = {}): Command =>
    ({ type: "place_part", partId: `showcase-play-${id}`, typeId: `showcase-play-${id}-type`, partType, levelId: "L1", position: at(x, y), mark, ...more });
  const floorId = "showcase-play-floor";
  const wallId = "showcase-play-wall";
  const doorId = "showcase-play-door";
  return [
    { type: "create_group", groupId, name: "G-441 Parts to use while walking", description: "Synthetic play yard; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-3000, -3500), at(9000, -3500), at(9000, 6000), at(-3000, 6000)] }, size: { thicknessMm: 150 } },
    place("trampoline", trampoline(), 0, 2500, "PLAY-1"),
    place("panel", panelboard(), 3000, 4500, "PLAY-2", { rotationDeg: 180 }),
    place("button", pushButton(), 4400, 1200, "PLAY-3", { values: { link: "yard gate" } }),
    place("gate", liftGate(), 6200, 3000, "PLAY-4", { values: { link: "yard gate" } }),
    { type: "create_element", elementId: wallId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(8000, -3000), end: at(8000, 500) }, size: { heightMm: 2700, thicknessMm: 150 } },
    { type: "create_hosted", elementId: doorId, kind: "opening", openingType: "door", hostId: wallId, s: 1750, side: 1, mark: "PLAY-5", size: { widthMm: 1830, heightMm: 2134 }, values: { "architecture.door_operation": "ROLLINGUP" } },
    place("hardware", doorHardware(), 8000, -1250, "PLAY-5H", { rotationDeg: 90 }),
    { type: "assign_elements_to_group", groupId, ids: [floorId, wallId, doorId, ...["trampoline", "panel", "button", "gate", "hardware"].map((id) => `showcase-play-${id}`)] },
    { type: "create_view", viewId: walkId, name: "Parts to use while walking", viewType: "three_d", props: { ...show, visualStyle: "shaded_edges", projection: "perspective", detailLevel: "fine" } },
    {
      type: "set_3d_view_camera", viewId: walkId,
      camera: { eye: { ...at(-1500, -5500), z: 4200 }, target: { ...at(3400, 2600), z: 1200 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 9000 },
    },
    { type: "set_3d_crop_box", viewId: walkId, box: { center: { ...at(3000, 1250), z: 2300 }, halfSize: { x: 6000, y: 4750, z: 2500 }, rotationDeg: 0 } },
    {
      type: "create_view", viewId: planId, name: "Parts to use while walking, plan", viewType: "floor_plan",
      crop: { min: at(-3300, -3800), max: at(9300, 6300) }, props: { ...show, level: "Level 1", scale: 96 },
    },
    { type: "create_sheet", sheetId, number: "G-441", name: "PARTS TO USE WHILE WALKING", discipline: "general", group: "Coordination", sortOrder: 8441, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g441-playable-parts", ownerId: sheetId, at: { x: 22, y: 20 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC PLAY YARD", bold: true }] },
        { runs: [{ text: "Open the 3D view, start a walk and press E at what you face. PLAY-1 throws you 2.4 m up. PLAY-2 opens, and its breakers switch. PLAY-3 opens gate PLAY-4: both hold the link value \"yard gate\". Shutter PLAY-5 opens with its pull bars, which are a part of their own with its frame. Play never edits the model. Leaving the walk puts every part back. Script your own with PartBuilder.interaction." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g441-walk", sheetId, viewId: walkId, center: { x: 106, y: 145 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-g441-plan", sheetId, viewId: planId, center: { x: 266, y: 145 }, scale: 96 },
  ];
}
