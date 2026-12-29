// SPDX-License-Identifier: Apache-2.0
import { partBodyPoses, type Command, type ParamValue, type PartTypeDefinition, type ResolvedBody } from "@permitzip/bim-kernel";
import { BIG_MOVER_COUNTERWEIGHT_BRIDGE as BRIDGE, bigMoverCounterweightBridgeType } from "./big-mover-counterweight-bridge";
import { GANTRY_CRANE, GANTRY_CRANE_TYPE_ID, gantryCraneType } from "./big-mover-gantry-crane";
import { HANGAR_DOOR, hangarDoorType } from "./big-mover-hangar-door";
import { BIG_MOVER_JIB_CRANE as JIB, jibCraneType } from "./big-mover-jib-crane";
import { showcaseTable } from "./showcase-table";

const sheetId = "sheet-g454-big-movers";
/** Samples, so the building's own schedules leave them out. */
export const BIG_MOVERS_GROUP = "group-g454-big-movers";
const groupId = BIG_MOVERS_GROUP;
/** The southwest corner of its floor. */
const origin = { x: 60_000, y: 800_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const FLOOR = { x: 52_000, y: 45_000 } as const;
/** The jib crane is placed at this luff, and the sheet says how far out that puts its hook. */
const JIB_LUFF = 60;

type Values = Readonly<Record<string, ParamValue>>;
interface Machine { readonly id: string; readonly mark: string; readonly typeId: string; readonly at: { readonly x: number; readonly y: number }; readonly values: Values }

/**
 * Where a walk starts, the hangar door is straight ahead through the gantry crane, the jib crane is on the left and the
 * bridge is on the right. Every one of them has room to do all it can.
 */
const MACHINES = {
  door: { id: "showcase-mover-hangar-door", mark: HANGAR_DOOR.mark, typeId: HANGAR_DOOR.typeId, at: { x: 33_000, y: 37_000 }, values: {} },
  bridge: { id: "showcase-mover-bridge", mark: "BRIDGE-1", typeId: BRIDGE.typeId, at: { x: 44_000, y: 19_600 }, values: {} },
  // Its load waits at the cab end, clear of the view of the door. All three levers know where they stand.
  gantry: { id: "showcase-mover-gantry-crane", mark: "GANTRY-1", typeId: GANTRY_CRANE_TYPE_ID, at: { x: 33_000, y: 25_500 }, values: { trolley: -4300 } },
  jib: { id: "showcase-mover-jib-crane", mark: "JIB CRANE-1", typeId: JIB.typeId, at: { x: 14_500, y: 28_000 }, values: { luff: JIB_LUFF, slew: -60 } },
} as const satisfies Record<string, Machine>;

/** What the sheet places and where, for its tests and the work-big-machines script's. */
export const SHOWCASE_BIG_MOVERS = {
  origin, floorMm: FLOOR, start: { x: 33_000, y: 3000 }, machines: MACHINES, floor: "showcase-mover-floor", view: "view-g454-big-movers", sheet: sheetId,
} as const;

/**
 * Each machine's one number for the sheet, read off the machine itself with its controls at the ends. The big-movers
 * test works each of them again by hand.
 */
export function bigMoverNumbers() {
  const pose = (type: PartTypeDefinition) => (values: Values, id: string): ResolvedBody => {
    const found = partBodyPoses(type, values).find((one) => one.id === id);
    if (!found) throw new Error(`${type.typeName} has no ${id}`);
    return found;
  };
  /** Where a point drawn on a body has gone. A transform is column by column. */
  const moved = ({ transform: m }: ResolvedBody, x = 0, y = 0, z = 0) =>
    [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]] as const;
  const [door, bridge, gantry, jib] = [hangarDoorType(), bigMoverCounterweightBridgeType(), gantryCraneType(), jibCraneType()].map(pose);
  if (!door || !bridge || !gantry || !jib) throw new Error("four machines");
  /** The furthest a lead leaf reaches toward the middle of the door, on its own side. A leaf only slides. */
  const edge = (open: number, side: "left" | "right") => {
    const leaf = door({ open }, `lead_${side}`), [x] = moved(leaf);
    return side === "left" ? Math.max(...leaf.drawnBounds.map((b) => x + b.max[0])) : Math.min(...leaf.drawnBounds.map((b) => x + b.min[0]));
  };
  const clearWay = (open: number) => edge(open, "right") - edge(open, "left");
  const [open] = HANGAR_DOOR.controls, raise = BRIDGE.controls[0];
  /** How far one of the gantry crane's controls takes its load. */
  const load = (param: string) => {
    const control = GANTRY_CRANE.controls.find((one) => one.param === param);
    if (!control) throw new Error(`the gantry crane has no ${param}`);
    const [from, to] = [control.min, control.max].map((value) => moved(gantry({ [param]: value }, "block")));
    return from && to ? Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) : 0;
  };
  return {
    clearWayMm: clearWay(open.max),
    weightTravelMm: moved(bridge({ raise: raise.min }, "weight"))[2] - moved(bridge({ raise: raise.max }, "weight"))[2],
    loadMovesMm: { travel: load("travel"), trolley: load("trolley"), raise: load("raise") },
    // The hook as drawn, with the jib level and straight ahead.
    hookReachMm: moved(jib({ luff: JIB_LUFF, slew: 0 }, "hook"), 0, JIB.reachMm(0))[1],
  };
}

/** G-454: a hangar door, a counterweight bridge, a gantry crane and a luffing jib crane to walk up to and work. Away from the building and hidden everywhere but here. */
export function showcaseBigMoversSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const { door, bridge, gantry, jib } = MACHINES, { floor, view, start } = SHOWCASE_BIG_MOVERS, planId = "view-g454-plan", printedId = "view-g454-printed";
  const mm = (n: number) => Math.round(n).toLocaleString("en-US");
  const put = ({ id, mark, typeId, at: { x, y }, values }: Machine, partType: PartTypeDefinition | undefined): Command =>
    ({ type: "place_part", partId: id, typeId, levelId: "L1", position: at(x, y), mark, rotationDeg: 0, values, ...(partType ? { partType } : {}) });
  const three = (viewId: string, name: string, eye: readonly [number, number, number], to: readonly [number, number, number], fovDeg: number, [x0, y0, x1, y1]: readonly [number, number, number, number], more: { readonly visualStyle: "realistic" | "hidden_line"; readonly detailLevel: "fine" | "coarse" }): Command[] => [
    {
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(to[0], to[1]), z: to[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 30_000 },
      cropBox: { center: { ...at((x0 + x1) / 2, (y0 + y1) / 2), z: 8000 }, halfSize: { x: (x1 - x0) / 2, y: (y1 - y0) / 2, z: 9000 }, rotationDeg: 0 },
      // A body of its own makes the view open as a walk. This one is quicker than a stroll: the machines stand well apart.
      ...(more.detailLevel === "fine" ? { walkProfile: { walkMmPerSec: 4500 } } : {}),
    },
    { type: "set_view_properties", viewId, props: { ...show, ...more } },
  ];
  const { clearWayMm, weightTravelMm, loadMovesMm, hookReachMm } = bigMoverNumbers();
  return [
    { type: "create_group", groupId, name: "G-454 Big things that move", description: "Synthetic machines; show on their own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floor, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(0, 0), at(FLOOR.x, 0), at(FLOOR.x, FLOOR.y), at(0, FLOOR.y)] }, size: { thicknessMm: 150 } },
    put(door, hangarDoorType()), put(bridge, bigMoverCounterweightBridgeType()), put(gantry, gantryCraneType()), put(jib, jibCraneType()),
    { type: "assign_elements_to_group", groupId, ids: [floor, ...[door, bridge, gantry, jib].map(({ id }) => id)] },
    // One to walk in, and line work for the sheet: at its scale every bolt would be a speck. The jib swings past the floor when its crane is driven to the edge.
    ...three(view, "Work the big machines", [start.x, start.y, 1650], [32_000, 25_000, 4600], 65, [-12_000, -12_000, FLOOR.x + 12_000, FLOOR.y + 12_000], { visualStyle: "realistic", detailLevel: "fine" }),
    ...three(printedId, "The big machines", [9000, -21_000, 21_000], [27_500, 25_000, 4200], 33, [4500, 9500, 49_000, 39_500], { visualStyle: "hidden_line", detailLevel: "coarse" }),
    {
      type: "create_view", viewId: planId, name: "The big machines, plan", viewType: "floor_plan",
      crop: { min: at(8000, 8500), max: at(48_500, 41_500) }, props: { ...show, level: "Level 1", scale: 300, detailLevel: "coarse" },
    },
    { type: "create_sheet", sheetId, number: "G-454", name: "BIG THINGS THAT MOVE", discipline: "general", group: "Coordination", sortOrder: 8454, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g454-3d", sheetId, viewId: printedId, center: { x: 104, y: 80 }, scale: 320 },
    { type: "place_viewport", viewportId: "vp-g454-plan", sheetId, viewId: planId, center: { x: 266, y: 77 }, scale: 300 },
    showcaseTable(sheetId, "note-g454-controls", 2.25, 22, 158, 165, "HOW TO WORK EACH ONE", [
      "Machine | Work it with | What moves | Checked | mm | By hand",
      `${door.mark} | E at a green button or a lead leaf | Lead leaves roll 0 to 6,300 mm. The rest follow by belt, 3 : 2 : 1 | Clear way when open | ${mm(clearWayMm)} | 2 x (1,260 + 6,300 - 1,259)`,
      `${bridge.mark} | E at a lever on either bank, or at the handwheel | Leaf rises 0 to 70 degrees | Drop of each weight | ${mm(weightTravelMm)} | 10,624.4 - 3,843.3 + 47.4: straight rope, then round the sheave`,
      `${gantry.mark} | E at a ground lever. In the cab R F, T G, U J | Travel, trolley and hoist | How far its load goes | ${mm(loadMovesMm.trolley)} x ${mm(loadMovesMm.travel)} x ${mm(loadMovesMm.raise)} | 2 x 4,300, 2 x 4,000, 3,600`,
      `${jib.mark} | E to get in. R F, T G, U J, and W A S D drives | Luff 10 to 75 degrees, slew 180 each way, hook 500 to 10,000 mm up, but never nearer than 2,700 under the jib's head | Hook reach at ${JIB_LUFF} degrees | ${mm(hookReachMm)} | 900 + 10,000 x cos ${JIB_LUFF} + 280`,
    ]),
    {
      type: "create_text_note", itemId: "note-g454-big-movers", ownerId: sheetId, at: { x: 200, y: 160 }, width: 142, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "TRY IT. ", bold: true }, { text: "Open the 3D view Work the big machines and walk up to any of them. Face what works it and press E. Walk through the hangar door and over the bridge." }] },
        { runs: [{ text: "Every rope, belt, wheel and ram goes as far as what it works. Ropes are lengths that slide one inside the next, because a walk moves solids and never redraws them. The hook holds its height while the jib luffs. In the gantry crane's cab, use the keys above: the floor rails stay fixed. None of it edits the model. Sizes are made up, no maker's, and nothing here is a load rating. Run work-big-machines for travel. For a proposed lever return, run check-held-track. A 40 mm crank and 5 mm pin fit a 50 mm half-slot but miss a 42 mm one by 3 mm." }] },
      ],
    },
  ];
}
