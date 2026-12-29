// SPDX-License-Identifier: Apache-2.0
import type { Command, PartInteraction, PartTypeDefinition, WalkGame, WalkPlace } from "@permitzip/bim-kernel";
import { AVATAR_PART_TYPE_ID } from "@permitzip/bim-pack-architecture";
import { PANEL, playable, STEEL, type Mover, type Piece } from "./showcase-playable-parts";

const sheetId = "sheet-g443-walk-game";
const planId = "view-g443-walk-game-plan";
const walkId = "view-g443-walk-game";
/** Samples, so the building's own schedules leave them out. */
export const EXCLUDE_WALK_GAME = { path: "group_id", op: "not_equals", value: "group-g443-walk-game" } as const;
const groupId = EXCLUDE_WALK_GAME.value;
const origin = { x: 60_000, y: 390_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const FAMILY = "Dinner service";

const fixed = (typeName: string, solids: readonly Piece[]) => playable(typeName, [], solids, [], [], FAMILY);

/** A case with one door hinged at its left. Its use is named after the thing. */
function withDoor(typeName: string, doorName: string, width: number, z: readonly [number, number], solids: readonly Piece[]): PartTypeDefinition {
  const door: Mover = { id: "door", name: "Door", piece: "leaf", joint: { kind: "revolute", axis: { at: { x: -width / 2, y: -350, z: 0 }, along: "z" }, value: { formula: "-door" } } };
  const use: PartInteraction = { id: "door", name: doorName, trigger: "use", body: "door", seconds: 0.5, states: [{ name: "Shut", action: "Shut", values: { door: 0 } }, { name: "Open", action: "Open", values: { door: 100 } }] };
  return playable(typeName, [{ name: "door", label: "Door angle", kind: "angle", min: 0, max: 100, default: 0 }],
    [...solids, { id: "leaf", plan: [-width / 2, -370, width / 2, -330], z, material: PANEL }], [door], [use], FAMILY);
}

/** Open inside, so what goes in shows when the door does. */
const range = () => withDoor("Range with oven", "Oven door", 820, [160, 830], [
  { id: "base", plan: [-450, -330, 450, 370], z: [0, 150], material: STEEL },
  { id: "left", plan: [-450, -330, -410, 370], z: [150, 840], material: STEEL },
  { id: "right", plan: [410, -330, 450, 370], z: [150, 840], material: STEEL },
  { id: "back", plan: [-410, 330, 410, 370], z: [150, 840], material: STEEL },
  { id: "cooktop", plan: [-450, -330, 450, 370], z: [840, 900], material: STEEL },
]);
const reachIn = () => withDoor("Reach-in refrigerator", "Refrigerator door", 740, [100, 1980], [{ id: "case", plan: [-375, -330, 375, 370], z: [0, 2000], material: STEEL }]);
const cabinet = () => withDoor("Wine cabinet", "Wine cabinet", 580, [100, 1780], [{ id: "case", plan: [-300, -330, 300, 370], z: [0, 1800], material: STEEL }]);
const key = () => fixed("Cabinet key", [{ id: "key", plan: [-60, -20, 60, 20], z: [0, 12], material: STEEL }]);
const bell = () => playable("Pass bell", [{ name: "press", label: "Press depth", kind: "length", unit: "mm", min: 0, max: 12, default: 0 }],
  [{ id: "dome", plan: 110, z: [0, 50], material: PANEL }, { id: "knob", plan: 25, z: [50, 75], material: STEEL }],
  [{ id: "button", name: "Button", piece: "knob", joint: { kind: "prismatic", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: "-press" } } }],
  [{ id: "ring", name: "Bell", trigger: "use", seconds: 0.06, returnAfterSeconds: 0.1, states: [{ name: "Up", values: { press: 0 } }, { name: "Down", action: "Ring", values: { press: 12 } }] }], FAMILY);
const counter = () => fixed("Counter", [{ id: "top", plan: [-900, -350, 900, 350], z: [0, 900], material: PANEL }]);
const table = () => fixed("Dining table", [{ id: "stem", plan: 120, z: [0, 720], material: STEEL }, { id: "top", plan: 900, z: [720, 750] }]);
const turkey = () => fixed("Roast turkey", [{ id: "platter", plan: 420, z: [0, 20], material: PANEL }, { id: "bird", plan: 260, z: [20, 190] }]);

/** The dinner service itself: data on the view, the same shape `games.save` writes. */
function dinner(): WalkGame {
  const spot = (x: number, y: number, more: Partial<WalkPlace> = {}): WalkPlace => ({ level: "floor", ...at(x, y), ...more });
  const part = (id: string) => `showcase-dinner-${id}`;
  return {
    version: 1, title: "Dinner before the clock",
    intro: "Roast the turkey, plate it and get it to table 2. Keep the refrigerator shut. The key to the wine cabinet and the back door is on table 1.",
    timeLimitSeconds: 120, pointsPerSecondLeft: 1,
    bindings: {
      levels: { floor: "L1" },
      parts: { oven: part("range"), "reach-in": part("reach-in"), bell: part("bell"), wine: part("wine"), key: part("key"), turkey: part("turkey"), "back-door": part("back-door") },
      places: {
        "chef-start": spot(1000, 500), "server-start": spot(-1000, -3000), prep: spot(2200, 1500), cook: spot(0, 1300),
        "in-oven": spot(0, 2400, { radiusMm: 1300 }), pass: spot(1000, -1000, { radiusMm: 1100 }), "by-bell": spot(1700, -200),
        kitchen: spot(1000, 1400, { sizeMm: { x: 7000, y: 2800 }, hearing: { fullWithinMm: 1500, faintFromMm: 8000 } }), "table-1": spot(-900, -5000), "table-2": spot(3500, -4600), "on-table-2": spot(3500, -5500, { radiusMm: 1200 }),
      },
      // Everyone goes around the pass, not through it.
      aisles: [
        [at(-1000, 1300), at(4500, 1300)],
        [at(1000, 1300), at(1000, -200), at(1700, -200)],
        [at(-1000, 1300), at(-1000, -2000), at(3500, -2000), at(3500, -4600)],
      ].map((points) => ({ level: "floor", points })),
    },
    counters: [{ id: "bottles", label: "Bottles found" }],
    roles: [
      { id: "chef", name: "Chef", start: "chef-start" }, { id: "server", name: "Server", start: "server-start" },
      { id: "host", name: "Host", start: "table-1", npc: true, avatar: AVATAR_PART_TYPE_ID.robot, does: [{ kind: "patrol", places: ["table-2", "table-1"] }, { kind: "say", text: "Welcome in" }, { kind: "wait", seconds: 8 }] },
    ],
    items: [{ part: "turkey", name: "Turkey", at: "prep" }, { part: "key", name: "Key", at: "table-1" }],
    objectives: [
      { id: "preheat", label: "Open the oven", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Open", at: "cook", points: 10 },
      { id: "load", label: "Put the turkey in the oven", role: "chef", kind: "bring", part: "turkey", at: "in-oven", heightMm: 150, points: 20, after: ["preheat"] },
      { id: "shut", label: "Shut the oven", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Shut", at: "cook", points: 10, after: ["load"] },
      { id: "set", label: "Set table 2", role: "server", kind: "stay", at: "table-2", seconds: 6, points: 10 },
      { id: "roast", label: "Stay by the oven while it roasts", role: "chef", kind: "stay", at: "cook", seconds: 15, points: 20, after: ["shut"] },
      { id: "check", label: "Open the oven: it's done", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Open", at: "cook", points: 10, after: ["roast"] },
      { id: "plate", label: "Carry the turkey to the pass", role: "chef", kind: "bring", part: "turkey", at: "pass", heightMm: 900, points: 20, after: ["check"] },
      { id: "ring", label: "Ring the bell", role: "chef", kind: "use", part: "bell", interaction: "ring", at: "by-bell", points: 10, after: ["plate"] },
      { id: "serve", label: "Serve table 2 while it's hot", role: "server", kind: "bring", part: "turkey", at: "on-table-2", heightMm: 750, points: 50, after: ["ring", "set"], withinSeconds: 20, latePoints: 25 },
    ],
    penalties: [
      { id: "cold", label: "Opened the refrigerator", points: 5, when: [{ kind: "used", part: "reach-in", interaction: "door", state: "Open" }] },
      { id: "line", label: "Server in the kitchen", role: "server", points: 10, when: [{ kind: "enter", place: "kitchen" }] },
    ],
    // One is a scripted part and the other an ordinary door: a lock holds on anything people use.
    locks: ["wine", "back-door"].map((locked) => ({ part: locked, if: [{ kind: "holds", part: "key" }], say: "Locked. The key is on table 1." })),
    rules: [
      { id: "order-up", when: [{ kind: "state", part: "bell", interaction: "ring", state: "Down" }], do: [{ kind: "sound", sound: "bell", place: "pass" }, { kind: "say", text: "Order up!", place: "pass" }] },
      { id: "left-open", when: [{ kind: "state", part: "reach-in", interaction: "door", state: "Open" }], afterSeconds: 10, if: [{ kind: "state", part: "reach-in", interaction: "door", state: "Open" }], do: [{ kind: "say", text: "The refrigerator is still open" }] },
      { id: "found", when: [{ kind: "state", part: "wine", interaction: "door", state: "Open" }], times: 1, do: [{ kind: "count", counter: "bottles", by: 1 }, { kind: "count", counter: "score", by: 15 }, { kind: "sound", sound: "cheer" }] },
      { id: "delivery", when: [{ kind: "state", part: "back-door", interaction: "door", state: "Open" }], times: 1, do: [{ kind: "say", text: "The bread is here" }, { kind: "count", counter: "score", by: 5 }] },
      { id: "hurry", when: [{ kind: "timer", seconds: 90 }], do: [{ kind: "say", text: "30 seconds left" }, { kind: "sound", sound: "chime" }] },
    ],
  };
}

/** G-443: a kitchen and dining room to play a dinner service in, away from the building and hidden everywhere but here. */
export function showcaseWalkGameSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const floorId = "showcase-dinner-floor";
  const wallId = "showcase-dinner-side-wall";
  const doorId = "showcase-dinner-back-door";
  const placed: { readonly id: string; readonly partType: PartTypeDefinition; readonly x: number; readonly y: number; readonly mark: string; readonly offsetMm?: number }[] = [
    { id: "range", partType: range(), x: 0, y: 2400, mark: "RANGE-1" },
    { id: "prep", partType: counter(), x: 2200, y: 2400, mark: "PREP-1" },
    { id: "reach-in", partType: reachIn(), x: 4500, y: 2400, mark: "REACH-1" },
    { id: "pass", partType: counter(), x: 1000, y: -1000, mark: "PASS-1" },
    { id: "bell", partType: bell(), x: 1700, y: -1000, mark: "BELL-1", offsetMm: 900 },
    { id: "wine", partType: cabinet(), x: -1900, y: 2400, mark: "WINE-1" },
    { id: "key", partType: key(), x: 0, y: -5500, mark: "KEY-1", offsetMm: 750 },
    { id: "table-1", partType: table(), x: 0, y: -5500, mark: "TABLE-1" },
    { id: "table-2", partType: table(), x: 3500, y: -5500, mark: "TABLE-2" },
    { id: "turkey", partType: turkey(), x: 2200, y: 2400, mark: "TURKEY-1", offsetMm: 900 },
  ];
  const typeOf = (id: string) => `showcase-dinner-${id === "pass" || id === "prep" ? "counter" : id.startsWith("table") ? "table" : id}-type`;
  // Level 1 of the Showcase stands at project zero.
  const floor = 0;
  return [
    { type: "create_group", groupId, name: "G-443 Game to play while walking", description: "Synthetic restaurant; show on its own views only.", defaultVisibility: "hide" },
    // It goes on past the back door, so there is somewhere to step out to and the door is no exit from a building.
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-3700, -7000), at(5500, -7000), at(5500, 4000), at(-3700, 4000)] }, size: { thicknessMm: 150 } },
    ...placed.map(({ id, partType, x, y, mark, offsetMm }): Command => ({ type: "place_part", partId: `showcase-dinner-${id}`, typeId: typeOf(id), partType, levelId: "L1", position: at(x, y), mark, ...(offsetMm ? { offsetMm } : {}) })),
    { type: "create_element", elementId: wallId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(-2400, -2200), end: at(-2400, 200) }, size: { heightMm: 2700, thicknessMm: 100 } },
    { type: "create_hosted", elementId: doorId, kind: "opening", openingType: "door", hostId: wallId, s: 1200, side: -1, mark: "BACK-1", size: { widthMm: 915, heightMm: 2134 } },
    { type: "assign_elements_to_group", groupId, ids: [floorId, wallId, doorId, ...placed.map(({ id }) => `showcase-dinner-${id}`)] },
    { type: "create_view", viewId: walkId, name: "Dinner before the clock", viewType: "three_d", props: { ...show, visualStyle: "shaded_edges", projection: "perspective", detailLevel: "fine", walkGame: dinner() } },
    {
      type: "set_3d_view_camera", viewId: walkId,
      camera: { eye: { ...at(-2000, -6500), z: floor + 1700 }, target: { ...at(1500, 500), z: floor + 1000 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 75, orthoHeightMm: 5000 },
    },
    { type: "set_3d_crop_box", viewId: walkId, box: { center: { ...at(900, -1500), z: floor + 1200 }, halfSize: { x: 4600, y: 5500, z: 1400 }, rotationDeg: 0 } },
    {
      type: "create_view", viewId: planId, name: "Dinner before the clock, plan", viewType: "floor_plan",
      crop: { min: at(-4000, -7300), max: at(5800, 4300) }, props: { ...show, level: "Level 1", scale: 96 },
    },
    { type: "create_sheet", sheetId, number: "G-443", name: "GAME TO PLAY WHILE WALKING", discipline: "general", group: "Coordination", sortOrder: 8443, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g443-walk-game", ownerId: sheetId, at: { x: 22, y: 20 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC DINNER SERVICE", bold: true }] },
        { runs: [{ text: "For throwing practice, run the walk-throw example. Pick up with E, aim at the ring and press E again. Only a downward pass scores." }] },
        { runs: [{ text: "Open the 3D view, start a walk and pick a role. The chef roasts a turkey and rings the bell. The server sets table 2 and serves it. An NPC plays whichever role nobody takes, and a host makes the rounds. The wine cabinet and the back door open only while you carry the key. The kitchen is loud: in a meeting where voices fade with distance, come close to be heard there. The summary shows how far each one walked and how long they waited. Playing never edits the model. Script your own with games.save: rules say what happens when. Time a layout with games.simulate, or play the game in another project with games.reuse." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g443-walk", sheetId, viewId: walkId, center: { x: 115, y: 145 }, scale: 72 },
    // Keep north below the long heading and clear of the title block on the right.
    { type: "place_viewport", viewportId: "vp-g443-plan", sheetId, viewId: planId, center: { x: 272, y: 148 }, northArrowOffsetMm: { x: -32, y: 10 }, scale: 96 },
  ];
}
