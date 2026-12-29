// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";
import { yardPart, type YardPiece } from "./showcase-yard";

const sheetId = "sheet-g456-carry";
/** Samples, so the building's own schedules leave them out. */
export const CARRY_GROUP = "group-g456-carry";
const origin = { x: 60_000, y: 760_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** The truck starts at zero facing +y: through the gate, up to CRATE-1 and back. */
const FLOOR = [-7400, -4000, 7400, 20_000] as const;
const GATE = { y: 8000, deep: 100, clear: 3400, under: 2300 } as const;
/** The front of the carriage, which a load comes to rest against. */
const FACE = 930;
const LONG = { long: 3800, deep: 1000, high: 700, face: 13_930 } as const;
const SMALL = { long: 1200, deep: 1000, high: 900 } as const;
const HEAVY_KG = 3400;

/** What the sheet says of the drive, checked in bim-viewer-3d's walk and bim-script's showcase-carry test. */
export const SHOWCASE_CARRY = {
  truck: "showcase-carry-truck", crate: "showcase-carry-crate-1", gate: "showcase-carry-gate", floor: "showcase-carry-floor", view: "view-g456-carry",
  origin, gateAt: GATE, long: LONG, faceMm: FACE,
  /** As far in as it goes: the carriage meets the crate. */
  inMm: LONG.face - FACE,
  /** Backing out with the crate on: its near face meets the gate's far one. */
  stopsMm: GATE.y + GATE.deep - FACE,
} as const;

/** A crate on two runners, wide enough apart for the forks. Plain boxes, which Moves reads exactly. */
const crate = (name: string, { long, deep, high }: { readonly long: number; readonly deep: number; readonly high: number }, material: YardPiece["material"], massKg: number): PartTypeDefinition => {
  const [x, y] = [long / 2, deep / 2], runner = Math.min(x - 50, 1150);
  return yardPart(name, [
    ...[-runner, runner].map((at): YardPiece => ({ plan: [at - 50, -y, at + 50, y], z: [0, 110], material: "part.black" })),
    { plan: [-x, -y, x, y], z: [110, high], material },
  ], [{ kind: "load", massKg }]);
};
/** Where a load goes: four blocks round a square, with room for a truck between them. */
const dropZone = () => yardPart("Drop zone", [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x = 1, y = 1]): YardPiece => ({ plan: [x * 1100 - 75, y * 800 - 75, x * 1100 + 75, y * 800 + 75], z: [0, 300], material: "part.green" })));

const mm = (n: number) => n.toLocaleString("en-US");

export function showcaseCarrySheet(): Command[] {
  const placed = new Set<string>(), ids: string[] = [SHOWCASE_CARRY.floor];
  const place = (id: string, mark: string, type: string, x: number, y: number, make?: () => PartTypeDefinition, rotationDeg = 0): Command => {
    const partId = `showcase-carry-${id}`, partType = make && !placed.has(type) ? make() : undefined;
    placed.add(type);
    ids.push(partId);
    return { type: "place_part", partId, typeId: type, levelId: "L1", position: at(x, y), mark, rotationDeg, ...(partType ? { partType } : {}) };
  };
  const long = () => crate("Long crate", LONG, "part.rust", 900), small = () => crate("Small crate", SMALL, "part.blue", 400);
  const parts: Command[] = [
    // The forklift is the one on G-444, and the gate and barriers are the ones on G-452. The barriers stand back, so a wide load meets the gate first.
    place("truck", "FORKLIFT-3", "showcase-drive-truck-type", 0, 0),
    place("gate", "LOWBEAM-2", "showcase-yard-low-beam-type", 0, GATE.y),
    ...[-5450, -3050, 3050, 5450].map((x, i) => place(`barrier-${i + 1}`, `BARRIER-${i + 9}`, "showcase-yard-barrier-type", x, GATE.y - 300)),
    place("crate-1", "CRATE-1", "showcase-carry-long-type", 0, LONG.face + LONG.deep / 2, long),
    place("crate-2", "CRATE-2", "showcase-carry-small-type", -4600, 14_430, small),
    place("crate-3", "CRATE-3", "showcase-carry-small-type", 4600, 14_430, small),
    place("crate-4", "CRATE-4", "showcase-carry-heavy-type", 6300, 2500, () => crate("Steel block", { ...SMALL, high: 700 }, "part.yellow", HEAVY_KG), 90),
    place("drop", "DROP-1", "showcase-carry-drop-type", -4600, 4600, dropZone),
  ];
  const planId = "view-g456-plan";
  const show = { discipline: "architecture", groupDisplay: { [CARRY_GROUP]: "show" } } as const;
  let drawn = 0;
  const draw = (item: Omit<Extract<Command, { type: "add_drawing_item" }>, "type" | "itemId" | "ownerId" | "points">, points: readonly (readonly [number, number])[]): Command =>
    ({ type: "add_drawing_item", itemId: `g456-plan-${++drawn}`, ownerId: planId, ...item, points: points.map(([x, y]) => at(x, y)) });
  const tag = (id: string, x: number, y: number) => draw({ shape: "tag", tag: { elementId: `showcase-carry-${id}`, template: "fields", fields: ["mark"], leader: false, mask: true, textSizeMm: 2.1 } }, [[x, y]]);
  const view = (viewId: string, name: string, eye: readonly [number, number, number], to: readonly [number, number, number], fovDeg: number, box: { readonly by: number; readonly up: number }): Command[] => {
    const [x0, y0, x1, y1] = FLOOR;
    return [
      {
        type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
        camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(to[0], to[1]), z: to[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 20_000 },
        cropBox: { center: { ...at((x0 + x1) / 2, (y0 + y1) / 2), z: box.up - 1000 }, halfSize: { x: (x1 - x0) / 2 + box.by, y: (y1 - y0) / 2 + box.by, z: box.up }, rotationDeg: 0 },
      },
      { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
    ];
  };
  const { inMm, stopsMm } = SHOWCASE_CARRY;
  return [
    { type: "create_group", groupId: CARRY_GROUP, name: "G-456 Pick up a load", description: "Synthetic yard; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: SHOWCASE_CARRY.floor, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(FLOOR[0], FLOOR[1]), at(FLOOR[2], FLOOR[1]), at(FLOOR[2], FLOOR[3]), at(FLOOR[0], FLOOR[3])] }, size: { thicknessMm: 150 } },
    ...parts,
    { type: "assign_elements_to_group", groupId: CARRY_GROUP, ids },
    // The one to walk in goes 4 m past the floor, because a view's box cuts whatever leaves it.
    ...view(SHOWCASE_CARRY.view, "Pick up a load", [-1900, -400, 1700], [0, -300, 1200], 65, { by: 4000, up: 6000 }),
    ...view("view-g456-above", "Pick up a load, from above", [-12_500, -11_500, 13_000], [300, 7300, 0], 42, { by: 400, up: 2600 }),
    {
      type: "create_view", viewId: planId, name: "Pick up a load, plan", viewType: "floor_plan",
      crop: { min: at(FLOOR[0] - 400, FLOOR[1] - 400), max: at(FLOOR[2] + 400, FLOOR[3] + 400) }, props: { ...show, level: "Level 1", scale: 200, hiddenCategories: ["part_marks"] },
    },
    tag("truck", 3300, 0), tag("gate", 0, 7100), tag("crate-1", 0, 12_900), tag("crate-2", -4600, 13_300), tag("crate-3", 4600, 13_300), tag("crate-4", 5500, 1100), tag("drop", -4600, 6100),
    { type: "create_sheet", sheetId, number: "G-456", name: "PICK UP A LOAD", discipline: "general", group: "Coordination", sortOrder: 8456, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g456-above", sheetId, viewId: "view-g456-above", center: { x: 116, y: 78 }, scale: 175 },
    { type: "place_viewport", viewportId: "vp-g456-plan", sheetId, viewId: planId, center: { x: 280, y: 82 }, scale: 200 },
    showcaseTable(sheetId, "note-g456-answers", 2.6, 22, 165, 318, "CONFIRMED CONTACTS, EMPTY AND LOADED", [
      "FORKLIFT-3 | Meets | Moves says | By hand",
      `Ahead from where it stands, empty | Nothing at the gate. Its carriage meets CRATE-1 | ${mm(inMm)} mm | ${mm(LONG.face)} - ${FACE}. The gate is ${mm(GATE.clear)} wide and ${mm(GATE.under)} high, and the truck 1,176 and 2,210`,
      "Back out from there, empty | None found | Not proven | It came in that way",
      `Back out from there with CRATE-1 on its forks | CRATE-1 meets LOWBEAM-2 | ${mm(stopsMm)} mm | ${mm(GATE.y)} + ${GATE.deep} - ${FACE}. The crate is ${mm(LONG.long)} long`,
    ]),
    {
      type: "create_text_note", itemId: "note-g456-carry", ownerId: sheetId, at: { x: 22, y: 216 }, width: 318, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: "Open the 3D view Pick up a load and start a walk. Face FORKLIFT-3, press E and hold W until it stops at CRATE-1. Hold R for a moment: the forks lift it. Now hold S. The truck came in through that gate, but with the crate on it can't go out, and the screen says what met what. Hold F to set the crate down, and the empty truck backs out." }] },
        { runs: [{ text: `The forks lift a load once they are two thirds of the way under it, square to it, level and near its middle. CRATE-2 and CRATE-3 fit through the gate: take them to DROP-1 and stack them. CRATE-4 says it weighs ${mm(HEAVY_KG)} kg and the truck says it lifts 2,000, so it stays.` }] },
        { runs: [{ text: "W A S D drives, Space brakes, R and F work the forks, T and G tilt the mast, and E gets on and off. Nothing here edits the model: leaving the walk puts every load back. Sizes and weights are made up, no maker's. Whether a truck would tip isn't checked. Run carry-a-load for gate clearance. In check-loaded-handover, CRATE-2 moves from stand to forks. A second of overlap passes the timing check. An instant handover fails." }] },
      ],
    },
  ];
}
