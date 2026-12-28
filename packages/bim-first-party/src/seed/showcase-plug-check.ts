// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { STEEL } from "./showcase-playable-parts";

const sheetId = "sheet-g457-plug-check";
/** Samples, so the building's own schedules leave them out. */
export const PLUG_CHECK_GROUP = "group-g457-plug-check";
const groupId = PLUG_CHECK_GROUP;
const origin = { x: 60_000, y: 940_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

type Solid = PartTypeDefinition["geometry"][number];
type Span = readonly [number, number];
type Material = NonNullable<PartTypeDefinition["materials"]>[number];

/**
 * Millimetres from the middle of the board's underside: x right, y back, z up, and the front is toward -y.
 * `x` and `z` are the socket's, `face` is where its mouth is and `out` which way that looks.
 */
const PLUGS = [
  { id: "power", label: "Power", systemKind: "power", x: [6.5, 17.5], z: [1.6, 10.4], face: -34, out: -1, deep: 12, material: "part.power_red" },
  { id: "network", label: "Network", systemKind: "data", x: [-18, -2], z: [1.6, 15], face: -34, out: -1, deep: 18, material: "part.network_blue" },
  { id: "sensors", label: "Sensors", systemKind: "data", x: [-13, 1], z: [1.6, 10.4], face: 34, out: 1, deep: 10, material: "part.sensor_yellow" },
] as const;
type Plug = (typeof PLUGS)[number];

/** The board's underside is this far above the box's, on its four posts. */
const BOARD_UP = 6;
const BOARD = { x: 24, y: 32, thick: 1.6 };
/** Half the room inside the box, its wall and floor, and its height. The openings leave 1 mm round each plug. */
const BOX = { x: 27, y: 34, wall: 2.5, floor: 2, high: 30, gap: 1 };
const SCREWS = [[-21, -27], [21, -27], [-21, 27], [21, 27]] as const;
const BENCH = { x: 700, y: 300, top: 900, mat: 2 };

/** The two boards in their boxes, for the sheet and the tests. */
export const SHOWCASE_PLUG_CHECK = {
  sheetId, view: "view-g457-plugs", floor: "showcase-plug-floor", connectors: PLUGS.map(({ id }) => id),
  pairs: [
    { board: "showcase-plug-board-a", box: "showcase-plug-box-a", x: -52, turnedDeg: 0 },
    { board: "showcase-plug-board-b", box: "showcase-plug-box-b", x: 52, turnedDeg: 180 },
  ],
} as const;

const mid = ([a, b]: Span) => (a + b) / 2;
function box(x: Span, y: Span, z: Span, material: string): Solid {
  return { kind: "box", center: [mid(x), mid(y), mid(z)], size: [x[1] - x[0], y[1] - y[0], z[1] - z[0]], material };
}
const post = ([x, y]: readonly [number, number], radius: number, z: Span, material: string): Solid =>
  ({ kind: "cylinder", center: [x, y, mid(z)], radius, height: z[1] - z[0], axis: "z", material });
const inOrder = (a: number, b: number): Span => (a < b ? [a, b] : [b, a]);

/** A frame of four pieces round an opening in x and z. */
function frame(x: Span, z: Span, width: number, y: Span, material: string): Solid[] {
  return [
    box([x[0] - width, x[1] + width], y, [z[0] - width, z[0]], material),
    box([x[0] - width, x[1] + width], y, [z[1], z[1] + width], material),
    box([x[0] - width, x[0]], y, z, material),
    box([x[1], x[1] + width], y, z, material),
  ];
}

const PAINT: readonly Material[] = [
  { id: "part.power_red", name: "Red plastic", color: "#c9372c", roughness: 0.5 },
  { id: "part.network_blue", name: "Blue plastic", color: "#2b6cd4", roughness: 0.5 },
  { id: "part.sensor_yellow", name: "Yellow plastic", color: "#e8b21e", roughness: 0.5 },
];

function part(typeName: string, geometry: Solid[], more: { readonly connectors?: PartTypeDefinition["connectors"]; readonly lettering?: PartTypeDefinition["symbol"]; readonly flat?: readonly Solid[]; readonly materials: readonly Material[] }): PartTypeDefinition {
  // In plan, what is higher covers what is under it.
  const top = (solid: Solid) => (solid.kind === "box" ? Number(solid.center[2]) + Number(solid.size[2]) / 2 : solid.kind === "cylinder" ? Number(solid.center[2]) + Number(solid.height) / 2 : 0);
  const symbol = [...geometry].sort((a, b) => top(a) - top(b)).flatMap((solid): PartTypeDefinition["symbol"] => {
    if (solid.kind === "box") return [{ kind: "rect", center: [solid.center[0], solid.center[1]], size: [solid.size[0], solid.size[1]], fill: "mask", pen: "thin" }];
    return solid.kind === "cylinder" && solid.axis === "z" ? [{ kind: "circle", center: [solid.center[0], solid.center[1]], radius: solid.radius, fill: "mask", pen: "thin" }] : [];
  });
  // Too flat to draw in plan, where they would only be a second set of lines.
  const all = [...geometry, ...(more.flat ?? [])], used = JSON.stringify(all);
  return partDefinition("Plug check", {
    typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: all, symbol: [...symbol, ...(more.lettering ?? [])],
    connectors: more.connectors ?? [], materials: more.materials.filter(({ id }) => used.includes(`"${id}"`)),
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-plug-check-1" },
  });
}

/** The same three connectors on both parts: on the board, the mouth of each plug; on the box, where that mouth belongs. Both look outward. */
const connectors = (up: number): PartTypeDefinition["connectors"] => PLUGS.map(({ id, label, systemKind, x, z, face, out }) =>
  ({ id, label, domain: "electrical", systemKind, shape: "none", position: [mid(x), face, up + mid(z)], direction: [0, out, 0] }));

/** What the board says beside each plug in plan. */
const LETTERING = PLUGS.map(({ label, x, face, out, deep }) => ({ text: label.toUpperCase(), x: mid(x), y: face - out * (deep + 2.4) }));

/** Copper on top of the board, each track square to its sides: from the network and sensor plugs to the big chip, between the chips, and the power feed. A type of more than 64 plain solids is one that not every reader takes, so there are only a few. */
function copper(): Solid[] {
  const track = (width: number, ...points: readonly (readonly [number, number])[]) => points.slice(1).map(([x1, y1], i) => {
    const [x0, y0] = points[i] ?? [x1, y1], h = width / 2;
    return box([Math.min(x0, x1) - h, Math.max(x0, x1) + h], [Math.min(y0, y1) - h, Math.max(y0, y1) + h], [BOARD.thick, BOARD.thick + 0.1], "part.track_green");
  });
  return [
    ...[0, 1, 2].flatMap((n) => track(0.6, [-14 + 4 * n, -16], [-14 + 4 * n, -6 - 2.4 * n], [-4 + 3 * n, -6 - 2.4 * n], [-4 + 3 * n, -3])),
    ...track(0.6, [-6, 24], [-6, 13], [1, 13], [1, 9]), ...track(0.6, [-2, 24], [-2, 9]), ...[5, 7].flatMap((y) => track(0.6, [-11, y], [-5, y])),
    ...track(1.2, [9, -22], [9, 1], [7, 1]), ...track(1.2, [14, 1], [14, 9]),
  ];
}

function board(): PartTypeDefinition {
  const { x, y, thick } = BOARD;
  const dark = "part.chip_black", tin = "architecture.brushed_stainless";
  const chip = (cx: number, cy: number, w: number, d: number, h: number, material = dark) => box([cx - w / 2, cx + w / 2], [cy - d / 2, cy + d / 2], [thick, thick + h], material);
  // Each plug is a socket: a shell round a dark mouth.
  const plug = ({ x: [x0, x1], z: [z0, z1], face, out, deep, material }: Plug): Solid[] => {
    const back = face - out * deep, floor = face - out * 5;
    return [
      box([x0, x1], inOrder(back, floor), [z0, z1], material),
      ...frame([x0 + 1.5, x1 - 1.5], [z0 + 1.5, z1 - 1.5], 1.5, inOrder(floor, face), material),
      box([x0 + 1.5, x1 - 1.5], inOrder(floor, floor + out * 0.4), [z0 + 1.5, z1 - 1.5], dark),
    ];
  };
  return part("Controller board", [
    box([-x, x], [-y, y], [0, thick], "part.board_green"),
    ...PLUGS.flatMap(plug),
    // What each plug is told apart by: one pin, a row of eight contacts and three clamps.
    box([11, 13], [-33, -29], [5, 7], tin),
    ...Array.from({ length: 8 }, (_, n) => box([-15.7 + 1.5 * n, -14.9 + 1.5 * n], [-32.5, -29], [11.6, 12.4], "architecture.brass_brushed")),
    ...[-10, -6, -2].map((cx) => post([cx, 28], 1.4, [10.4, 10.9], tin)),
    chip(1, 3, 12, 12, 1.4), chip(-14, 6, 6, 8, 1.2), chip(13.5, 13, 8, 8, 4, "part.coil_gray"),
    ...[-10, -2].flatMap((cy) => [post([14, cy], 3.1, [thick, thick + 7], tin), post([14, cy], 2.4, [thick + 7, thick + 7.2], dark)]),
    ...[0, 1, 2, 3].map((n) => chip(-20, -4 + 3 * n, 2, 1.2, 0.6)),
    ...SCREWS.map((screw) => post(screw, 2, [thick, thick + 1.2], tin)),
  ], {
    connectors: connectors(0), flat: copper(),
    lettering: LETTERING.map(({ text, x, y }) => ({ kind: "text", at: [x, y], text, heightMm: 1.8, anchor: "middle", mask: true, orientation: "with_part" })),
    materials: [
      ...PAINT, { id: "part.board_green", name: "Board green", color: "#1f6b43", roughness: 0.45 }, { id: "part.track_green", name: "Copper under green", color: "#57b27a", roughness: 0.4 },
      { id: "part.chip_black", name: "Chip black", color: "#1b1d20", roughness: 0.6 }, { id: "part.coil_gray", name: "Coil gray", color: "#5b6067", roughness: 0.7 },
    ],
  });
}

function enclosure(): PartTypeDefinition {
  const { x, y, wall, floor, high, gap } = BOX, shell = "part.box_gray";
  const openings = PLUGS.map(({ x: [x0, x1], z: [z0, z1], out, material }) => ({ out, material, x: [x0 - gap, x1 + gap] as const, z: [BOARD_UP + z0 - gap, BOARD_UP + z1 + gap] as const }));
  const side = (out: -1 | 1): Solid[] => {
    const here = openings.filter((o) => o.out === out).sort((a, b) => a.x[0] - b.x[0]), depth = inOrder(out * y, out * (y + wall));
    const ends = [-x, ...here.flatMap((o) => o.x), x];
    return [
      // The solid lengths between openings, then what is under and over each opening, then its colored rim.
      ...Array.from({ length: ends.length / 2 }, (_, i) => box([ends[2 * i] ?? 0, ends[2 * i + 1] ?? 0], depth, [floor, high], shell)),
      ...here.flatMap((o) => [
        box(o.x, depth, [floor, o.z[0]], shell), box(o.x, depth, [o.z[1], high], shell),
        ...frame(o.x, o.z, 1.2, inOrder(out * (y + wall), out * (y + wall + 0.8)), o.material),
      ]),
    ];
  };
  return part("Controller box, lid off", [
    box([-x - wall, x + wall], [-y - wall, y + wall], [0, floor], shell),
    ...[-1, 1].map((s) => box(inOrder(s * x, s * (x + wall)), [-y - wall, y + wall], [floor, high], shell)),
    ...side(-1), ...side(1),
    ...SCREWS.map((screw) => post(screw, 3, [floor, BOARD_UP], shell)),
  ], { connectors: connectors(BOARD_UP), materials: [...PAINT, { id: "part.box_gray", name: "Box gray", color: "#c3c8cd", roughness: 0.55 }] });
}

function bench(): PartTypeDefinition {
  const { x, y, top, mat } = BENCH;
  return part("Bench", [
    box([-x, x], [-y, y], [top - 30, top], "architecture.wood_oak"),
    box([-170, 170], [-110, 110], [top, top + mat], "part.mat_blue"),
    ...[-1, 1].flatMap((s) => [
      ...[-1, 1].map((t) => box([s * (x - 60) - 25, s * (x - 60) + 25], [t * (y - 50) - 25, t * (y - 50) + 25], [0, top - 30], STEEL)),
      box([s * (x - 60) - 15, s * (x - 60) + 15], [-y + 75, y - 75], [150, 180], STEEL),
    ]),
  ], { materials: [{ id: "part.mat_blue", name: "Bench mat", color: "#3d5566", roughness: 0.9 }] });
}

/** G-457, first half: two boards in two boxes on a bench, the second board turned around. Hidden everywhere but on its own views. */
export function showcasePlugCheckParts(): readonly Command[] {
  const { floor, pairs } = SHOWCASE_PLUG_CHECK, up = BENCH.top + BENCH.mat, benchId = "showcase-plug-bench";
  return [
    { type: "create_group", groupId, name: "G-457 Plug check", description: "Synthetic board and box; show on their own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floor, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-2500, -2500), at(2500, -2500), at(2500, 2500), at(-2500, 2500)] }, size: { thicknessMm: 150 } },
    { type: "place_part", partId: benchId, typeId: "showcase-plug-bench-type", partType: bench(), levelId: "L1", position: at(0, 0), mark: "BENCH-1" },
    ...pairs.flatMap(({ board: boardId, box: boxId, x, turnedDeg }, i): Command[] => [
      { type: "place_part", partId: boxId, typeId: "showcase-plug-box-type", ...(i === 0 ? { partType: enclosure() } : {}), levelId: "L1", position: at(x, 0), offsetMm: up, rotationDeg: 0, mark: `BOX-${"AB"[i]}` },
      { type: "place_part", partId: boardId, typeId: "showcase-plug-board-type", ...(i === 0 ? { partType: board() } : {}), levelId: "L1", position: at(x, 0), offsetMm: up + BOARD_UP, rotationDeg: turnedDeg, mark: `BOARD-${"AB"[i]}` },
    ]),
    { type: "assign_elements_to_group", groupId, ids: [floor, benchId, ...pairs.flatMap(({ board: b, box: h }) => [b, h])] },
  ];
}

/** G-457, second half: the views, drawn from the parts. The script gives the answers, so the sheet has none that could go out of date. */
export function showcasePlugCheckSheet(): readonly Command[] {
  const { view, pairs } = SHOWCASE_PLUG_CHECK, printId = "view-g457-boards", planId = "view-g457-plan";
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const up = BENCH.top + BENCH.mat, half = { x: 92, y: 45 };
  const tag = (elementId: string, ownerId: string, x: number, y: number): Command =>
    ({ type: "add_drawing_item", itemId: `tag-${ownerId}-${elementId}`, ownerId, shape: "tag", points: [{ x, y }], tag: { elementId, template: "mark", leader: false, mask: true, textSizeMm: 2.4 } });
  const look = (viewId: string, name: string, eye: readonly [number, number, number], fovDeg: number, box: { readonly z: number; readonly half: { readonly x: number; readonly y: number; readonly z: number } }): Command[] => [
    {
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(eye[0], eye[1]), z: up + eye[2] }, target: { ...at(0, -4), z: up + 8 }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 220 },
      cropBox: { center: { ...at(0, 0), z: box.z }, halfSize: box.half, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
  ];
  return [
    ...look(view, "Does the plug line up?", [-45, -330, 290], 21, { z: 1200, half: { x: 2600, y: 2600, z: 1400 } }),
    // For the sheet, only the boxes: a printed 3D view draws whole faces from the furthest to the nearest, so the mat under them would cover them.
    ...look(printId, "Two boards, one turned around", [-110, -330, 270], 32, { z: up + BOX.high / 2 + 0.5, half: { x: half.x, y: half.y, z: BOX.high / 2 + 0.4 } }),
    { type: "create_view", viewId: planId, name: "Boards in their boxes, plan", viewType: "floor_plan", crop: { min: at(-half.x, -half.y - 4), max: at(half.x, half.y - 6) }, props: { ...show, level: "Level 1", scale: 1, hiddenCategories: ["part_marks"] } },
    // The front of each box at twice its size: a plug in its place fills its opening.
    ...pairs.map(({ x }, i): Command => ({
      type: "create_view", viewId: `view-g457-front-${"ab"[i]}`, name: `Front of BOX-${"AB"[i]}`, viewType: "elevation",
      crop: { min: { x: 500 + x - 34, y: up - 3 }, max: { x: 500 + x + 34, y: up + 32 } },
      props: { ...show, scale: 0.5, section: { start: at(-500, -60), end: at(500, -60), direction: 1, depthMm: 120 } },
    })),
    ...pairs.flatMap(({ board: b, box: h, x }) => [tag(b, planId, origin.x + x - 13, origin.y - half.y), tag(h, planId, origin.x + x + 13, origin.y - half.y)]),
    { type: "create_sheet", sheetId, number: "G-457", name: "DOES THE PLUG LINE UP", discipline: "general", group: "Coordination", sortOrder: 8457, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g457-boards", sheetId, viewId: printId, center: { x: 90, y: 70 }, scale: 1.55 },
    { type: "place_viewport", viewportId: "vp-g457-plan", sheetId, viewId: planId, center: { x: 250, y: 66 }, scale: 1 },
    { type: "set_viewport_north_arrow", viewportId: "vp-g457-plan", show: false },
    ...pairs.map((_, i): Command => ({ type: "place_viewport", viewportId: `vp-g457-front-${"ab"[i]}`, sheetId, viewId: `view-g457-front-${"ab"[i]}`, center: { x: 98 + 152 * i, y: 208 }, scale: 0.5 })),
    {
      type: "create_text_note", itemId: "note-g457-plugs", ownerId: sheetId, at: { x: 22, y: 134 }, width: 318, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: "Both boards drop into their boxes, but BOARD-B went in turned around. Open the 3D view Does the plug line up? to see it: each opening has a rim in its own plug's color. Run equipment-interface-registration: BOARD-A passes, and BOARD-B's power plug is 72.1 mm from its opening and faces the other way. Turn BOARD-B by 180 degrees, run it again, and it passes." }] },
        { runs: [{ text: "This checks where a plug lands and which way it faces. It doesn't check the wiring, how deep a plug goes in, tolerances or room under the lid. Every size is made up." }] },
      ],
    },
  ];
}
