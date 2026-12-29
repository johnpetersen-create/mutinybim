// SPDX-License-Identifier: Apache-2.0
import { cameraFrame, OPENING_SILL_KEY, type Command, type WalkProfile } from "@permitzip/bim-kernel";
import { SHOWCASE_CEILING_LEVEL } from "./branch-merge-into-showcase";
import { bigLock, BIG_LOCK, doorAnswers, DOOR_HOLE, DOOR_MM, FREE_PLAY_DEG, LOCK_MM, workingDoor, type HardwareAnswer } from "./showcase-door-hardware-parts";
import { showcaseTable } from "./showcase-table";

const sheetId = "sheet-g455-door-hardware";
const planId = "view-g455-door-hardware-plan";
const insideId = "view-g455-door-hardware-inside";
const lockViewId = "view-g455-door-hardware-lock";
/** Samples, so the building's own schedules leave them out. */
export const DOOR_HARDWARE_GROUP = "group-g455-door-hardware";
const origin = { x: 60_000, y: 900_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** What the sheet, its tests and the script example share. */
export const SHOWCASE_DOOR_HARDWARE = {
  origin, sheet: sheetId, view: "view-g455-door-hardware-walk",
  door: { partId: "showcase-hardware-door", mark: "DOOR-1", x: 0, y: 0 },
  lock: { partId: "showcase-hardware-lock", mark: "LOCK-1", x: 2350, y: 1150 },
} as const;

/** Walking and looking is all this needs. */
const ON_FOOT: WalkProfile = { abilities: { sprint: false, fly: false, changeSpeed: false, jump: false, climb: false } };
const FLOOR = [-3200, -4200, 4600, 4800] as const;
const WALL = { from: -1700, to: 3500, thickness: 130, height: 2700 } as const;

/** Seen from the key side, its hinges are on the left and it opens toward you. */
export const DOOR_HAND = { name: "Left hand reverse", code: "LHR" } as const;

/** What the drawing of the lock names: where its text goes, millimetres of paper from the middle, and the spot it points at, millimetres at full size from the lever's hub (across, up, and out from the back of the case). */
const LOCK_LABELS: readonly { readonly text: string; readonly at: readonly [number, number]; readonly to: readonly [number, number, number] }[] = [
  { text: "BOLT", at: [-54, 30], to: [82, 92, 20] },
  { text: "LATCH", at: [-54, 6], to: [80, 18, 20] },
  { text: "CAM NOTCH ON THE BOLT", at: [28, 34], to: [8, 114, 5.4] },
  { text: "THUMBTURN HUB", at: [28, 26.5], to: [-6, 96, 23] },
  { text: "BOLT PLATE", at: [28, 19], to: [-20, 70, 18] },
  { text: "INSIDE HUB", at: [28, 11.5], to: [-2, 22, 12.5] },
  { text: "OUTSIDE HUB, BEHIND IT", at: [28, 4], to: [-6, 4, 7] },
];

/** The hardware on the door. `bodies` are the pieces of the part it is, so a test can hold the list to what moves. */
export const HARDWARE_LIST: readonly { readonly item: string; readonly count: number; readonly bodies: readonly string[]; readonly moves: string }[] = [
  { item: "Butt hinge, five knuckles", count: 3, bodies: ["leaf"], moves: `Leaf turns ${DOOR_MM.openDeg}° on their pins` },
  { item: "Mortise lock", count: 1, bodies: ["latch", "bolt", "plate"], moves: `Latch ${LOCK_MM.latchTravel} mm, deadbolt ${LOCK_MM.boltTravel} mm` },
  { item: "Lever on a rose", count: 2, bodies: ["lever_in", "lever_out"], moves: `${Math.round(LOCK_MM.leverDeg)}° down, the first ${Math.round(FREE_PLAY_DEG)}° free` },
  { item: "Thumbturn, inside", count: 1, bodies: ["thumb"], moves: "90°, and follows the bolt" },
  { item: "Cylinder and key, outside", count: 1, bodies: ["key"], moves: "Once round, one way to throw and the other to draw" },
  { item: "Surface closer, parallel arm", count: 1, bodies: ["arm", "forearm"], moves: "Both arms follow the leaf" },
  { item: "Strike, in the frame", count: 1, bodies: [], moves: "Fixed, with a pocket each for latch and bolt" },
  { item: "Kick plate, inside", count: 1, bodies: [], moves: "Fixed" },
  { item: "Threshold", count: 1, bodies: [], moves: "Fixed" },
];

/** The lock's drawing on the sheet. */
const LOCK_SCALE = 12;

const mm = (n: number) => `${Math.round(n)} mm`;
const answerRow = ({ control, bolted, latchMm, boltMm, leafDeg }: HardwareAnswer) =>
  `${control} | ${bolted ? "Bolted" : "Latched"} | ${mm(latchMm)} | ${mm(boltMm)} | ${leafDeg > 0 ? `Opens, ${Math.round(leafDeg)}°` : "Stays shut"}`;

/** G-455: a door whose lock, bolt and closer work, and its lock four times size with the works in view. */
export function showcaseDoorHardwareSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [DOOR_HARDWARE_GROUP]: "show" } } as const;
  const { door, lock, view: walkId } = SHOWCASE_DOOR_HARDWARE;
  const floorId = "showcase-hardware-floor", wallId = "showcase-hardware-wall", holeId = "showcase-hardware-hole";
  const middle = { ...at((FLOOR[0] + FLOOR[2]) / 2, (FLOOR[1] + FLOOR[3]) / 2) };
  const wallY = DOOR_MM.frameDepth / 2;
  const scene = (viewId: string, name: string, eye: readonly [number, number, number], to: readonly [number, number, number], fovDeg: number, cropBox: Extract<Command, { type: "create_3d_view" }>["cropBox"], walkProfile?: WalkProfile): Command[] => [
    {
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false, cropBox,
      camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(to[0], to[1]), z: to[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 3000 },
      ...(walkProfile ? { walkProfile } : {}),
    },
    { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
  ];
  const lockCamera = { eye: { ...at(2250, 3600), z: 1500 }, target: { ...at(2350, 1150), z: 1340 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 24, orthoHeightMm: 3000 };
  const lockLabels = LOCK_LABELS.map(({ text, at: [u, v], to: [x, z, y] }, i): Command => {
    const k = BIG_LOCK.scale;
    const spot = cameraFrame(lockCamera).project({ ...at(lock.x + k * x, lock.y + k * (y - 13)), z: BIG_LOCK.hubHeight + k * z });
    return {
      type: "create_text_note", itemId: `note-g455-lock-${i + 1}`, ownerId: lockViewId, at: { x: u * LOCK_SCALE, y: v * LOCK_SCALE }, width: u < 0 ? 12 : 46, textSize: 2,
      paragraphs: [{ runs: [{ text }] }], leaders: [{ to: { x: Math.round(spot.u), y: Math.round(spot.v) } }],
    };
  });
  return [
    { type: "create_group", groupId: DOOR_HARDWARE_GROUP, name: "G-455 Door hardware", description: "Synthetic door; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(FLOOR[0], FLOOR[1]), at(FLOOR[2], FLOOR[1]), at(FLOOR[2], FLOOR[3]), at(FLOOR[0], FLOOR[3])] }, size: { thicknessMm: 150 } },
    { type: "create_element", elementId: wallId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(WALL.from, wallY), end: at(WALL.to, wallY) }, size: { heightMm: WALL.height, thicknessMm: WALL.thickness } },
    { type: "create_hosted", elementId: holeId, kind: "opening", openingType: "opening", hostId: wallId, s: -WALL.from, side: 1, size: { widthMm: DOOR_HOLE.width, heightMm: DOOR_HOLE.height }, values: { [OPENING_SILL_KEY]: 0 } },
    { type: "place_part", partId: door.partId, typeId: `${door.partId}-type`, partType: workingDoor(), levelId: "L1", position: at(door.x, door.y), mark: door.mark },
    { type: "place_part", partId: lock.partId, typeId: `${lock.partId}-type`, partType: bigLock(), levelId: "L1", position: at(lock.x, lock.y), mark: lock.mark },
    { type: "assign_elements_to_group", groupId: DOOR_HARDWARE_GROUP, ids: [floorId, wallId, holeId, door.partId, lock.partId] },
    // A view's box cuts whatever leaves it, so the one to walk in goes past the floor.
    ...scene(walkId, "Try the door hardware", [900, 3900, 1650], [1000, 0, 1150], 60, { center: { ...middle, z: 1900 }, halfSize: { x: 4300, y: 5000, z: 2400 }, rotationDeg: 0 }, ON_FOOT),
    ...scene(lockViewId, "The lock, cover cut away", [2250, 3600, 1500], [2350, 1150, 1340], 24, { center: { ...at(lock.x, lock.y - 224), z: 1340 }, halfSize: { x: 780, y: 262, z: 430 }, rotationDeg: 0 }),
    // Locked, so its labels stay on what they name.
    { type: "set_view_properties", viewId: lockViewId, props: { locked: true } },
    {
      type: "create_view", viewId: insideId, name: "Working door, inside", viewType: "elevation",
      // Wide enough that the levels are marked beside the door.
      crop: { min: { x: 0, y: -100 }, max: { x: 2500, y: 2400 } },
      // The unrelated branch demo adds a long level label that would run into this sheet's title block.
      props: { ...show, scale: 36, hiddenElementIds: [SHOWCASE_CEILING_LEVEL], section: { start: at(900, 900), end: at(-1600, 900), depthMm: 1500, direction: 1 } },
    },
    {
      type: "create_view", viewId: planId, name: "Working door, plan", viewType: "floor_plan",
      crop: { min: at(-900, -1100), max: at(900, 500) }, props: { ...show, level: "Level 1", scale: 30 },
    },
    ...lockLabels,
    {
      type: "create_text_note", itemId: "note-g455-hand", ownerId: planId, at: at(-420, -200), width: 26, textSize: 2.2,
      paragraphs: [{ runs: [{ text: `${DOOR_HAND.code}, KEY SIDE` }] }],
    },
    { type: "create_sheet", sheetId, number: "G-455", name: "WORKING DOOR HARDWARE", discipline: "general", group: "Coordination", sortOrder: 8455, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g455-walk", sheetId, viewId: walkId, center: { x: 84, y: 66 }, scale: 100 },
    { type: "place_viewport", viewportId: "vp-g455-lock", sheetId, viewId: lockViewId, center: { x: 194, y: 66 }, scale: LOCK_SCALE },
    { type: "place_viewport", viewportId: "vp-g455-inside", sheetId, viewId: insideId, center: { x: 305, y: 63 }, scale: 36 },
    { type: "place_viewport", viewportId: "vp-g455-plan", sheetId, viewId: planId, center: { x: 66, y: 164 }, scale: 30 },
    showcaseTable(sheetId, "note-g455-answers", 2.6, 138, 120, 202, "WHAT EACH LEVER DOES, FROM THE DOOR'S OWN FORMULAS", [
      "Turn the | Door is | Latch still out | Bolt still out | Leaf",
      ...doorAnswers().map(answerRow),
    ]),
    showcaseTable(sheetId, "note-g455-hardware", 2.6, 138, 156.5, 202, `HARDWARE, ${DOOR_HAND.name.toUpperCase()} (${DOOR_HAND.code})`, [
      "Item | Count | What moves",
      ...HARDWARE_LIST.map(({ item, count, moves }) => `${item} | ${count} | ${moves}`),
    ]),
    {
      type: "create_text_note", itemId: "note-g455-door-hardware", ownerId: sheetId, at: { x: 24, y: 227 }, width: 312, textSize: 2.55,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: "Open the 3D view Try the door hardware. Face a lever, the thumbturn or the key and press E. The closer shuts the door behind you. Throw the bolt with the key and try the outside lever: the latch draws, and the door stays shut. From inside, one turn of the lever draws both. Throw the bolt with the door open, and the leaf rests on it, ajar." }] },
        { runs: [{ text: `${lock.mark} is ${door.mark}'s lock, ${BIG_LOCK.scale} times size, with the same formulas. The inside hub has one arm for the latch and one that lifts the bolt plate, whose slot draws the bolt. The outside hub has an arm for the latch alone. In the walk: inside hub red, outside hub blue, plate green, cam violet.` }] },
        { runs: [{ text: "Sizes are made up, no maker's. Left out: a deadlatch, forces, springs, wear, how the closer slows the leaf, how well a lock resists picking, fire and exit ratings, listings and code approval. The work-door-hardware script example works each control and reports what moved." }] },
      ],
    },
  ];
}
