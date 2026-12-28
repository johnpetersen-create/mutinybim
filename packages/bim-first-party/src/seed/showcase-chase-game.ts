// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition, WalkGame, WalkPlace } from "@permitzip/bim-kernel";
import { AVATAR_PART_TYPE_ID } from "@permitzip/bim-pack-architecture";
import { PANEL, playable, STEEL } from "./showcase-playable-parts";

const sheetId = "sheet-g448-chase-game";
const planId = "view-g448-chase-game-plan";
const walkId = "view-g448-chase-game";
/** Samples, so the building's own schedules leave them out. */
export const EXCLUDE_CHASE_GAME = { path: "group_id", op: "not_equals", value: "group-g448-chase-game" } as const;
const groupId = EXCLUDE_CHASE_GAME.value;
const origin = { x: 90_000, y: 430_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const FAMILY = "Lights out";
const part = (id: string) => `showcase-chase-${id}`;

/** Big enough to stand in, and it stands open. Its door faces -y. */
const wardrobe = () => playable("Walk-in wardrobe", [{ name: "door", label: "Door angle", kind: "angle", min: 0, max: 105, default: 105 }],
  [
    { id: "left", plan: [-500, -500, -470, 500], z: [0, 2200], material: PANEL },
    { id: "right", plan: [470, -500, 500, 500], z: [0, 2200], material: PANEL },
    { id: "back", plan: [-470, 470, 470, 500], z: [0, 2200], material: PANEL },
    { id: "top", plan: [-500, -500, 500, 500], z: [2200, 2230], material: PANEL },
    { id: "leaf", plan: [-480, -530, 480, -502], z: [30, 2180], material: PANEL },
  ],
  [{ id: "door", name: "Door", piece: "leaf", joint: { kind: "revolute", axis: { at: { x: -480, y: -516, z: 0 }, along: "z" }, value: { formula: "-door" } } }],
  [{ id: "door", name: "Wardrobe door", trigger: "use", body: "door", seconds: 0.45, states: [{ name: "Open", action: "Open", values: { door: 105 } }, { name: "Shut", action: "Hide", values: { door: 0 } }] }], FAMILY);

const mainSwitch = () => playable("Main switch", [{ name: "travel", label: "Travel", kind: "length", unit: "mm", min: 0, max: 180, default: 0 }],
  [
    { id: "case", plan: [-250, 0, 250, 150], z: [0, 1800], material: STEEL },
    { id: "slot", plan: [-60, -15, 60, 0], z: [1150, 1500], material: PANEL },
    { id: "handle", plan: [-100, -90, 100, -20], z: [1180, 1230] },
  ],
  [{ id: "lever", name: "Lever", piece: "handle", joint: { kind: "prismatic", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "travel" } } }],
  [{ id: "main", name: "Main switch", trigger: "use", seconds: 0.3, states: [{ name: "Off", action: "Switch off", values: { travel: 0 } }, { name: "On", action: "Switch on", values: { travel: 180 } }] }], FAMILY);

/** Stand on it and it trembles. A rule lets it go a second later. */
const tiredBed = () => playable("Tired trampoline",
  [{ name: "sag", label: "Mat sag", kind: "length", unit: "mm", min: 0, max: 60, default: 0 }, { name: "drop", label: "Mat drop", kind: "length", unit: "mm", min: 0, max: 420, default: 0 }, { name: "link", label: "Works with", kind: "text" }],
  [
    { id: "west", plan: [-1000, -1000, -900, 1000], z: [0, 450], material: STEEL }, { id: "east", plan: [900, -1000, 1000, 1000], z: [0, 450], material: STEEL },
    { id: "south", plan: [-900, -1000, 900, -900], z: [0, 450], material: STEEL }, { id: "north", plan: [-900, 900, 900, 1000], z: [0, 450], material: STEEL },
    { id: "bed", plan: [-890, -890, 890, 890], z: [425, 440] },
  ],
  [{ id: "mat", name: "Mat", piece: "bed", joint: { kind: "prismatic", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: "-sag - drop" } } }],
  [
    { id: "tremble", name: "Tired trampoline", trigger: "stand", body: "mat", seconds: 0.12, returnAfterSeconds: 0, states: [{ name: "Flat", values: { sag: 0 } }, { name: "Pressed", values: { sag: 60 } }] },
    { id: "give", name: "Springs", trigger: "signal", signal: "link", body: "mat", seconds: 0.35, returnAfterSeconds: 5, clearMm: 1200, states: [{ name: "Holding", values: { drop: 0 } }, { name: "Gone", values: { drop: 420 } }] },
  ], FAMILY);

/** Data on the view, the same shape `games.save` writes. */
function lightsOut(): WalkGame {
  const spot = (x: number, y: number, more: Partial<WalkPlace> = {}): WalkPlace => ({ level: "floor", ...at(x, y), ...more });
  const shut = [{ kind: "state", part: "wardrobe", interaction: "door", state: "Shut" }] as const;
  return {
    version: 1, title: "Lights out",
    intro: "Throw the main switch and get back to the mat. If the robot sees you, run behind a wall or shut yourself in the wardrobe.",
    timeLimitSeconds: 180, pointsPerSecondLeft: 1,
    bindings: {
      levels: { floor: "L1" },
      parts: { main: part("switch"), wardrobe: part("wardrobe"), bed: part("bed") },
      places: {
        // `below` is 200 mm under the floor, so only someone on the fallen mat is within 500 mm of it.
        mat: spot(1200, 1200, { radiusMm: 700, turnDeg: 90 }), "by-switch": spot(10_800, 6600), "by-wardrobe": spot(6000, 6000, { turnDeg: 0 }), below: spot(2000, 5000, { z: -200, sizeMm: { x: 1700, y: 1700 } }),
        "in-wardrobe": spot(6000, 7300), south: spot(6000, 1500), east: spot(10_800, 1500),
      },
      aisles: [
        [at(1200, 1200), at(3400, 1200), at(3400, 6000), at(6000, 6000)],
        [at(6000, 6000), at(10_800, 6600), at(10_800, 1500), at(6000, 1500), at(6000, 6000)],
        [at(6000, 6000), at(6000, 7300)],
      ].map((points) => ({ level: "floor", points })),
    },
    counters: [{ id: "tags", label: "Tagged" }],
    roles: [
      { id: "visitor", name: "Visitor", start: "mat" },
      {
        id: "robot", name: "Night robot", start: "by-wardrobe", npc: true, avatar: AVATAR_PART_TYPE_ID.robot, speedMmPerSec: 1000,
        chases: { seesMm: 8000, nearMm: 500, speedMmPerSec: 2400, lookSeconds: 3, avoids: ["mat"] },
        // Round the middle wall, the same way each time: follow it at a distance.
        does: [{ kind: "patrol", places: ["by-switch", "east", "south", "by-wardrobe"] }],
      },
    ],
    objectives: [
      { id: "power", label: "Throw the main switch", role: "visitor", kind: "use", part: "main", interaction: "main", state: "On", at: "by-switch", points: 50 },
      { id: "back", label: "Get back to the mat", role: "visitor", kind: "reach", at: "mat", points: 50, after: ["power"] },
    ],
    hides: [{ place: "in-wardrobe", if: shut }],
    rules: [
      { id: "dark", when: [{ kind: "begin" }], do: [{ kind: "look", atmosphere: { lightingPreset: "night", darkness: 0.8, fog: { visibilityMm: 14_000 }, flashlight: { on: true } } }] },
      { id: "lit", when: [{ kind: "done", objective: "power" }], do: [{ kind: "look", atmosphere: { darkness: 0, fog: null } }, { kind: "say", text: "The lights are back on" }, { kind: "sound", sound: "chime" }] },
      { id: "tagged", when: [{ kind: "near", other: "robot", withinMm: 1000, sees: true }], do: [{ kind: "count", counter: "tags", by: 1 }, { kind: "say", text: "Tag! Back to the mat." }, { kind: "sound", sound: "whoosh" }, { kind: "move", place: "mat" }, { kind: "move", role: "robot", place: "by-wardrobe" }] },
      { id: "creaks", when: [{ kind: "state", part: "bed", interaction: "tremble", state: "Pressed" }], do: [{ kind: "sound", sound: "creak" }] },
      { id: "goes", when: [{ kind: "state", part: "bed", interaction: "tremble", state: "Pressed" }], afterSeconds: 1, do: [{ kind: "set", part: "bed", interaction: "give", state: "Gone" }] },
      { id: "fell", when: [{ kind: "enter", place: "below", role: "visitor" }], do: [{ kind: "sound", sound: "thud" }, { kind: "say", text: "That one was tired. Back to the mat." }, { kind: "move", place: "mat" }] },
    ],
  };
}

/** G-448: a small dark hall with somebody in it who chases whoever they see, away from the building and hidden everywhere but here. */
export function showcaseChaseGameSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const placed: { readonly id: string; readonly partType: PartTypeDefinition; readonly x: number; readonly y: number; readonly mark: string }[] = [
    { id: "switch", partType: mainSwitch(), x: 10_800, y: 7500, mark: "MAIN-1" },
    { id: "wardrobe", partType: wardrobe(), x: 6000, y: 7300, mark: "WARDROBE-1" },
    { id: "bed", partType: tiredBed(), x: 2000, y: 5000, mark: "TIRED-1" },
  ];
  const walls = [["west", at(4500, 0), at(4500, 5000)], ["middle", at(8300, 2800), at(8300, 5000)]] as const;
  const ids = [part("floor"), ...walls.map(([id]) => part(id)), ...placed.map(({ id }) => part(id))];
  return [
    { type: "create_group", groupId, name: "G-448 Game with a chase", description: "Synthetic hall; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: part("floor"), levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(0, 0), at(12_000, 0), at(12_000, 8800), at(0, 8800)] }, size: { thicknessMm: 150 } },
    ...walls.map(([id, start, end]): Command => ({ type: "create_element", elementId: part(id), levelId: "L1", kind: "wall", placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: 2600 } })),
    ...placed.map(({ id, partType, x, y, mark }): Command => ({ type: "place_part", partId: part(id), typeId: `${part(id)}-type`, partType, levelId: "L1", position: at(x, y), mark })),
    { type: "assign_elements_to_group", groupId, ids },
    { type: "create_view", viewId: walkId, name: "Lights out", viewType: "three_d", props: { ...show, visualStyle: "shaded_edges", projection: "perspective", detailLevel: "fine", walkGame: lightsOut() } },
    {
      type: "set_3d_view_camera", viewId: walkId,
      camera: { eye: { ...at(-2500, -4500), z: 6500 }, target: { ...at(6200, 4200), z: 600 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 9000 },
    },
    { type: "set_3d_crop_box", viewId: walkId, box: { center: { ...at(6000, 4400), z: 1300 }, halfSize: { x: 6200, y: 4600, z: 1500 }, rotationDeg: 0 } },
    {
      type: "create_view", viewId: planId, name: "Lights out, plan", viewType: "floor_plan",
      crop: { min: at(-300, -300), max: at(12_300, 9100) }, props: { ...show, level: "Level 1", scale: 96 },
    },
    { type: "create_sheet", sheetId, number: "G-448", name: "GAME WITH A CHASE", discipline: "general", group: "Coordination", sortOrder: 8448, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g448-chase-game", ownerId: sheetId, at: { x: 22, y: 20 }, width: 312, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC GAME WITH A CHASE", bold: true }] },
        { runs: [{ text: "Open the 3D view, start a walk and play the visitor. The night robot walks its round and goes after you while it sees you. Walls and the shut wardrobe hide you. When it loses you it looks about, then goes back to its round. Being tagged puts you back on the mat. The tired trampoline creaks, then lets go. Gentle play softens the sounds and slows changes of light. All of it is data: chases, near, hides, look, move and away are words any script can use through games.save. The haunted-gym and hide-and-seek examples build whole games with them." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g448-walk", sheetId, viewId: walkId, center: { x: 105, y: 145 }, scale: 88 },
    { type: "place_viewport", viewportId: "vp-g448-plan", sheetId, viewId: planId, center: { x: 262, y: 148 }, scale: 96 },
  ];
}
