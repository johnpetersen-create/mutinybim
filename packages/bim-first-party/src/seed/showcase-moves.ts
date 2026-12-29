// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { pieces, STEEL } from "./showcase-playable-parts";
import { showcaseTable } from "./showcase-table";

const sheetId = "sheet-g451-moves";
/** Samples, so the building's own schedules leave them out. */
export const MOVES_GROUP = "group-g451-moves";
const groupId = MOVES_GROUP;
const origin = { x: 60_000, y: 560_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const TRUCK = "electrical.switchgear_ansi61";
const TIMBER = "architecture.wood_door";

/**
 * Where `checks.move` says each one meets something, for the copy that stands there and for the table. This package runs
 * no checks, so bim-script's showcase-moves test asks for real in this Showcase and fails when one of these is off.
 */
export const SHOWCASE_MOVES = {
  forklift: { partId: "showcase-moves-forklift", meets: "showcase-moves-rail", travelMm: 7000, stopsMm: 6000 },
  door: { partId: "showcase-moves-door", meets: "showcase-moves-column", travelDeg: 90, stopsDeg: 50.194 },
  truck: { partId: "showcase-moves-truck", meets: "showcase-moves-pallet-1", stopsMm: 1930.482 },
  trolley: { partId: "showcase-moves-trolley", meets: "showcase-moves-door", openDeg: 50, travelMm: 2100, stopsMm: 760 },
  floor: "showcase-moves-floor",
} as const;
/** The truck's drive: ahead, then left about a centre 1,800 mm to its side. It is measured from its front axle, where the part's own origin is. */
export const SHOWCASE_MOVES_DRIVE = { from: at(22_000, 0), aheadMm: 1500, radiusMm: 1800, deg: 90, outMm: 1000 } as const;

/** Plain solids, which Moves reads exactly: a hit on one is a proven hit. */
function part(typeName: string, solids: readonly Piece[]): PartTypeDefinition {
  const boxes = solids.map(({ plan: [x0, y0, x1, y1], z: [z0, z1], material }) => ({
    center: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2] as [number, number, number], size: [x1 - x0, y1 - y0, z1 - z0] as [number, number, number], ...(material ? { material } : {}),
  }));
  return partDefinition("Moves", {
    typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: boxes.map((box) => ({ kind: "box", ...box })),
    symbol: boxes.map(({ center: [x, y], size: [w, d] }) => ({ kind: "rect", center: [x, y], size: [w, d] })),
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-moves-1" },
  });
}

type Piece = { readonly plan: readonly [number, number, number, number]; readonly z: readonly [number, number]; readonly material?: string };

/** A rail the forks pass under, at the height of the carriage behind them. */
const rail = () => part("Raised rail", [
  { plan: [-1500, 0, 1500, 100], z: [500, 620], material: STEEL },
  ...[-1, 1].map((s): Piece => ({ plan: [s * 1500 - 60, -10, s * 1500 + 60, 110], z: [0, 900], material: STEEL })),
]);

/** Hung on its lower left corner in plan, so turning the part swings the leaf. */
const leaf = () => part("Door leaf", [
  { plan: [0, -40, 900, 0], z: [10, 2110], material: TIMBER },
  // Only the pivot shoe touches the slab. The leaf retains its 10 mm clearance.
  { plan: [0, -40, 40, 0], z: [0, 10], material: STEEL },
]);
const column = () => part("Column", [{ plan: [-150, -150, 150, 150], z: [0, 2700] }]);
const pallet = () => part("Pallet of goods", [
  ...[-450, 0, 450].map((x): Piece => ({ plan: [x - 50, -500, x + 50, 500], z: [0, 110], material: TIMBER })),
  { plan: [-600, -500, 600, 500], z: [110, 1010] },
]);

/** Narrow enough to pass DOOR-A at 50 degrees. Its front is toward +y. */
const trolley = () => part("Hand trolley", [
  { plan: [-110, -200, 110, 200], z: [0, 180], material: STEEL },
  { plan: [-110, -200, 110, -170], z: [180, 950], material: STEEL },
  { plan: [-100, -160, 100, 190], z: [180, 620], material: TIMBER },
]);

/** The small arm beside the door. At 45 and -45 degrees the outer link
 * stays level in plan and its last 30 mm cross the post. */
function jointedArm(): PartTypeDefinition {
  const links = [{ id: "boom", x: 0, end: 480, parent: "ground" }, { id: "stick", x: 480, end: 720, parent: "boom" }];
  return partDefinition("Moves", {
    typeName: "Jointed arm", category: "generic", typeParams: [], typeValues: {},
    instanceParams: links.map(({ id }) => ({ name: id + "_turn", label: id + " turn", kind: "angle" as const, default: 0 })),
    connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-moves-1" },
    model: {
      schema: 3, id: "arm", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      ...pieces(links.map(({ id, x, end }) => ({ id, plan: [x, -20, end, 20], z: [720, 820], material: STEEL }))),
      bodies: links.map(({ id }) => ({ id, name: id, features: [id + "_solid"] })),
      joints: links.map(({ id, x, parent }) => ({
        kind: "revolute" as const, id: id + "_pin", name: id + " pin", parent, child: id,
        axis: { at: { x, y: 0, z: 0 }, along: "z" as const }, value: { param: id + "_turn" },
      })),
    },
  });
}

/** Its front is toward +y and its origin is under the middle of its front axle. Every solid lies inside the boxes the script gives for it. */
const truck = () => part("Counterbalance truck", [
  { plan: [-560, -1900, 560, 230], z: [130, 620], material: TRUCK }, // chassis
  { plan: [-570, -2100, 570, -1450], z: [200, 1050], material: TRUCK }, // counterweight
  { plan: [-250, -1250, 250, -750], z: [620, 940] }, // seat
  { plan: [-545, 60, 545, 200], z: [620, 960], material: TRUCK }, // dash
  { plan: [-540, -1520, 540, 180], z: [2090, 2150], material: STEEL }, // overhead guard
  { plan: [-450, 400, 450, 450], z: [100, 700], material: STEEL }, // carriage
  ...[-1, 1].flatMap((s) => ([
    { plan: [s * 500 - 40, -1520, s * 500 + 40, -1450], z: [1050, 2090] }, // rear post
    { plan: [s * 500 - 40, 110, s * 500 + 40, 180], z: [960, 2090] }, // front post
    { plan: [s * 400 - 60, 240, s * 400 + 60, 390], z: [100, 2100] }, // mast
    { plan: [s * 230 - 60, 450, s * 230 + 60, 1520], z: [10, 50] }, // fork
    { plan: [s * 470 - 80, -210, s * 470 + 80, 210], z: [10, 130] }, // front wheel
    { plan: [s * 300 - 70, -1830, s * 300 + 70, -1470], z: [10, 130] }, // rear wheel
  ] as const).map((solid): Piece => ({ ...solid, material: STEEL }))),
]);

/** Where the truck is, and which way it faces, once it has driven this far into its turn. */
function drivenTo(mm: number) {
  const { aheadMm, radiusMm } = SHOWCASE_MOVES_DRIVE;
  const turned = Math.max(0, mm - aheadMm) / radiusMm;
  return { x: Math.min(mm, aheadMm) + radiusMm * Math.sin(turned), y: radiusMm * (1 - Math.cos(turned)), deg: turned * 180 / Math.PI };
}

/** G-451: a forklift, a door and a truck, each before its move and where Moves finds it meets something. Away from the building and hidden everywhere but here. */
export function showcaseMovesSheet(): readonly Command[] {
  const { forklift, door, truck: lorry, trolley: cart, floor } = SHOWCASE_MOVES;
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const ids: string[] = [];
  const placed = new Set<string>();
  const place = (partId: string, type: string, x: number, y: number, mark: string, rotationDeg = 0, make?: () => PartTypeDefinition): Command => {
    const partType = make && !placed.has(type) ? make() : undefined;
    placed.add(type);
    ids.push(partId);
    return { type: "place_part", partId, typeId: type, levelId: "L1", position: at(x, y), mark, rotationDeg, ...(partType ? { partType } : {}) };
  };
  const wall = (id: string, x: number, y: number, long: number): Command => {
    ids.push(id);
    return { type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(x, y), end: at(x + long, y) }, size: { heightMm: 2700, thicknessMm: 100 } };
  };
  const slab = (id: string, y: number): Command => {
    ids.push(id);
    return { type: "create_element", elementId: id, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-3000, y - 4000), at(28_000, y - 4000), at(28_000, y + 6000), at(-3000, y + 6000)] }, size: { thicknessMm: 150 } };
  };
  // The same three bays twice: as they are checked, and with each machine where it stops. The second row is out of reach of the first.
  const rows = [{ y: 0, tag: "", stopped: false }, { y: 20_000, tag: "-stopped", stopped: true }].flatMap(({ y, tag, stopped }): Command[] => {
    const end = stopped ? drivenTo(lorry.stopsMm) : { x: 0, y: 0, deg: 0 };
    const n = stopped ? "B" : "A";
    return [
      slab(`${floor}${tag}`, y),
      place(`${forklift.partId}${tag}`, "showcase-drive-truck-type", stopped ? forklift.stopsMm : 0, y, `FORKLIFT-${n}`, -90),
      place(`${forklift.meets}${tag}`, "showcase-moves-rail-type", 6930, y, `RAIL-${n}`, -90, rail),
      wall(`showcase-moves-wall-hinge${tag}`, 12_005, y - 50, 1990),
      wall(`showcase-moves-wall-strike${tag}`, 14_905, y - 50, 1995),
      place(`${door.partId}${tag}`, "showcase-moves-door-type", 14_000, y, `DOOR-${n}`, stopped ? door.stopsDeg : 0, leaf),
      ...(!stopped ? [
        place("showcase-moves-arm", "showcase-moves-arm-type", 13_050, 875, "ARM-A", 0, jointedArm),
        place("showcase-moves-peg", "showcase-moves-peg-type", 13_619, 1214, "PEG-A", 0,
          () => part("Arm stop", [{ plan: [-20, -20, 20, 20], z: [0, 960] }])),
        place(cart.partId, "showcase-moves-trolley-type", 14_760, -1000, "TROLLEY-A", 0, trolley),
        // Two shoes turn at radii of 200 and 500 mm. The outer shoe sits 35 mm higher.
        place("showcase-moves-stand", "showcase-moves-stand-type", 15_100, 250, "STAND-A", 0,
          () => part("Turning stand", [
            { plan: [190, -10, 210, 10], z: [100, 200], material: STEEL },
            { plan: [490, -10, 510, 10], z: [135, 200], material: STEEL },
            { plan: [180, -20, 520, 20], z: [200, 210], material: TIMBER },
          ])),
        place("showcase-moves-low", "showcase-moves-low-type", 15_100, 250, "LOW-A", 0,
          () => part("Low support", [{ plan: [70, -20, 220, 210], z: [0, 100] }])),
        place("showcase-moves-high", "showcase-moves-high-type", 15_100, 250, "HIGH-A", 0,
          () => part("High support", [{ plan: [230, -20, 520, 460], z: [0, 135] }])),
        place("showcase-moves-post", "showcase-moves-post-type", 15_350, 683, "POST-A", 0,
          () => part("Stand stop", [{ plan: [-10, -10, 10, 10], z: [135, 240], material: STEEL }])),
      ] : []),
      place(`${door.meets}${tag}`, "showcase-moves-column-type", 14_350, y + 750, `COLUMN-${n}`, 0, column),
      place(`${lorry.partId}${tag}`, "showcase-moves-truck-type", 22_000 + end.x, y + end.y, `TRUCK-${n}`, -90 + end.deg, truck),
      ...[400, 1700].map((x, i) => place(`showcase-moves-pallet-${i + 1}${tag}`, "showcase-moves-pallet-type", 22_000 + x, y - 1500, `PALLET-${n}${i + 1}`, 0, pallet)),
    ];
  });
  const bays = [
    { id: "forklift", name: "Forklift", look: { from: [10_600, -6200, 3600], to: [6300, 0, 800] }, box: [3300, -1900, 8300, 1900], drawnAt: 72, crop: [-1500, -1900, 8300, 1900], scale: 96, x: 73 },
    { id: "door", name: "Door", look: { from: [12_700, 3900, 6200], to: [14_400, 200, 900] }, box: [12_800, -300, 15_900, 1200], drawnAt: 64, crop: [12_800, -1300, 15_900, 1200], scale: 48, x: 184 },
    { id: "truck", name: "Truck", look: { from: [18_900, -5400, 6200], to: [22_900, 0, 700] }, box: [19_600, -2200, 25_300, 1500], drawnAt: 90, crop: [19_600, -2200, 25_300, 1500], scale: 64, x: 292 },
  ] as const;
  return [
    { type: "create_group", groupId, name: "G-451 Moves", description: "Synthetic bays; show on their own views only.", defaultVisibility: "hide" },
    ...rows,
    { type: "assign_elements_to_group", groupId, ids },
    { type: "create_sheet", sheetId, number: "G-451", name: "WILL IT GET THERE", discipline: "general", group: "Coordination", sortOrder: 8451, titleBlock: "ansi_b_mutinybim" },
    ...bays.flatMap(({ id, name, look, box: [bx0, by0, bx1, by1], drawnAt, crop: [x0, y0, x1, y1], scale, x }): Command[] => {
      const stopId = `view-g451-${id}-stopped`, planId = `view-g451-${id}-plan`;
      const [ex, ey, ez] = look.from, [tx, ty, tz] = look.to;
      return [
        {
          type: "create_3d_view", viewId: stopId, name: `${name}, at contact`, projection: "perspective", showCropBox: false,
          camera: { eye: { ...at(ex, ey + 20_000), z: ez }, target: { ...at(tx, ty + 20_000), z: tz }, up: { x: 0, y: 0, z: 1 }, fovDeg: 40, orthoHeightMm: 5000 },
          cropBox: { center: { ...at((bx0 + bx1) / 2, (by0 + by1) / 2 + 20_000), z: 1300 }, halfSize: { x: (bx1 - bx0) / 2, y: (by1 - by0) / 2, z: 1500 }, rotationDeg: 0 },
        },
        { type: "set_view_properties", viewId: stopId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
        { type: "create_view", viewId: planId, name: `${name}, before it moves`, viewType: "floor_plan", crop: { min: at(x0, y0), max: at(x1, y1) }, props: { ...show, level: "Level 1", scale } },
        { type: "place_viewport", viewportId: `vp-g451-${id}-stopped`, sheetId, viewId: stopId, center: { x, y: 54 }, scale: drawnAt },
        { type: "place_viewport", viewportId: `vp-g451-${id}-plan`, sheetId, viewId: planId, center: { x, y: 134 }, scale },
        { type: "set_viewport_north_arrow", viewportId: `vp-g451-${id}-plan`, show: false },
      ];
    }),
    // To walk in: the first row, from beside the forklift.
    {
      type: "create_3d_view", viewId: "view-g451-hop-in", name: "Hop in the forklift", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(-1600, -3200), z: 1700 }, target: { ...at(1400, 0), z: 1000 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 5000 },
      cropBox: { center: { ...at(12_500, 1000), z: 2000 }, halfSize: { x: 15_600, y: 5100, z: 2300 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: "view-g451-hop-in", props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
    showcaseTable(sheetId, "note-g451-answers", 2.6, 22, 179, 318, "CONFIRMED CONTACTS", [
      "Move | Meets | Moves says | By hand",
      `FORKLIFT-A drives ${forklift.travelMm.toLocaleString("en-US")} mm ahead | Its carriage meets RAIL-A. The forks pass under | ${forklift.stopsMm.toLocaleString("en-US")} mm | 6,930 - 930`,
      `DOOR-A swings ${door.travelDeg} degrees open | Floor pivot, leaf meets COLUMN-A | ${door.stopsDeg} degrees | atan(600 / 500)`,
      `TROLLEY-A rolls ahead before DOOR-A opens | Its front meets the shut leaf. Opened ${cart.openDeg} degrees first, it goes through | ${cart.stopsMm} mm | 800 - 40`,
      `TRUCK-A turns left | Its counterweight swings right into PALLET-A1 | ${lorry.stopsMm.toLocaleString("en-US")} mm | 1500 + 1800 x (atan(2100/2370) - acos(2800/hypot(2100,2370)))`,
    ]),
    {
      type: "create_text_note", itemId: "note-g451-moves", ownerId: sheetId, at: { x: 247, y: 182 }, width: 92, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: "Run check-showcase-moves, then check-turn-supports. Beside DOOR-A, STAND-A turns on 100 and 135 mm supports and meets POST-A by 60 degrees. Run check-moves-in-order for DOOR-A and TROLLEY-A, and check-joint-path and check-driven-arm for ARM-A and PEG-A." }] },
        { runs: [{ text: "Or hop in: open the 3D view Hop in the forklift, start a walk, face FORKLIFT-A, press E and hold W. Moves stops it at the rail and the screen says what met what." }] },
        { runs: [{ text: "Moves reports the proven prefix, not a clearance guarantee. The script also reads parked PLAY-1 on G-441: its outer bound may exclude contact, never witness it." }] },
      ],
    },
  ];
}
