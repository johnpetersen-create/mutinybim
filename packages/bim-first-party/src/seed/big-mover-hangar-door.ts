// SPDX-License-Identifier: Apache-2.0
import { GROUND_BODY, partDefinition, type PartInteraction, type PartMaterial, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";

// Every size here is made up. Part frame: x along the door, y through it with the front at -y, z up from the floor.
type Uv = readonly [u: number, v: number];
type Span = readonly [from: number, to: number];

/** How far each lead leaf rolls. */
const TRAVEL = 6300;
const SIDES = [["left", -1], ["right", 1]] as const;
/**
 * Three leaves each side, front to back, each on a track of its own. They move in a fixed ratio, 3 to 2 to 1, by belts:
 * the middle leaf carries a belt with the lead leaf clamped to its front run and the outer leaf to its back run, and the
 * outer leaf carries one with the middle leaf on its front run and the frame on its back run. A belt's two runs go
 * opposite ways at one speed, so each leaf stays midway between the two it is clamped to.
 */
const LEAVES = [
  { id: "lead", name: "Lead leaf", y: -300, shut: 1260, thirds: 3, belt: null },
  { id: "middle", name: "Middle leaf", y: 0, shut: 3360, thirds: 2, belt: 5925 },
  { id: "outer", name: "Outer leaf", y: 300, shut: 5460, thirds: 1, belt: 5845 },
] as const;
type Leaf = (typeof LEAVES)[number];

const HALF = 1250;
const LEAF_TOP = 5800;
const AXLE = { x: 850, z: 200, tread: 150, flange: 170 } as const;
const RAIL_TOP = 50;
const PULLEY = { x: 1120, radius: 100 } as const;
const BELT = { thick: 8, tall: 30 } as const;
/** The least height under anything that hangs over the way. */
const HEAD = 6000;
/** The frame: inside and outside faces of its columns, the underside and top of its truss, and half its depth. */
const FRAME = { inner: 8900, outer: 9300, under: 6112, top: 7100, deep: 500 } as const;
/** Where a pocket's end post is, and the frame's clamp on it. */
const POST = { from: 6400, to: 6600 } as const;
const BUTTON = { x: 9100, z: 1200, out: 640 } as const;

/** What a sheet needs to place the door and tell people about it. */
export const HANGAR_DOOR = {
  typeId: "showcase-big-mover-hangar-door-type",
  mark: "HANGAR DOOR-1",
  /** Millimetres about the part's own point: the middle of the opening, on the floor. Its front faces -y. */
  footprint: { x: [-9350, 9350], y: [-660, 660], heightMm: FRAME.top },
  /** With the door open. The rails stand 50 mm up from the floor, between plates and ramps. */
  clearOpening: { widthMm: 12_602, heightMm: HEAD },
  controls: [{ param: "open", label: "Lead leaves rolled open", unit: "mm", min: 0, max: TRAVEL, default: 0 }],
  /** The text parameter that links it to a button or a lever elsewhere, and what it is until a placed one says otherwise. */
  link: "link",
  linkValue: "hangar door",
  seconds: 14,
  /** Its own buttons: one on the front of the right column, one on the back. */
  buttons: [{ x: BUTTON.x, y: -BUTTON.out, z: BUTTON.z }, { x: BUTTON.x, y: BUTTON.out, z: BUTTON.z }],
} as const;

const paint = (word: string, name: string, color: string, more: Partial<PartMaterial> = {}): PartMaterial => ({ id: `part.${word}`, name, color, roughness: 0.5, ...more });
const FRAMING = "part.framing", LEAF_FRAME = "part.leaf_frame", ORANGE = "part.orange", WHITE = "part.white", GLASS = "part.glass", SHEET = "part.sheet", STEEL = "part.steel", WHEEL = "part.wheel", RAIL = "part.rail", FLOOR = "part.floor", RUBBER = "part.rubber", BELTING = "part.belting", BRASS = "part.brass", MOTOR = "part.motor", GUARD = "part.guard", STRIPES = "part.stripes", LAMP = "part.lamp", BEACON = "part.beacon", GREEN = "part.green", SIGN = "part.sign", PLATE = "part.plate";
const MATERIALS: readonly PartMaterial[] = [
  paint("framing", "Frame, slate blue", "#3d5366", { roughness: 0.45 }),
  paint("leaf_frame", "Leaf frame, charcoal", "#2b3036"),
  paint("orange", "Leaf sheet, orange", "#e8591c", { roughness: 0.4, clearcoat: 0.3 }),
  paint("white", "Leaf sheet, white", "#eef0ee", { roughness: 0.4, clearcoat: 0.3 }),
  paint("glass", "Leaf glazing", "#a9c8d8", { roughness: 0.06, opacity: 0.28 }),
  paint("sheet", "Pocket sheet", "#b9c3ca", { metalness: 0.3 }),
  paint("steel", "Plain steel", "#8d949b", { metalness: 0.7, roughness: 0.42 }),
  paint("wheel", "Wheel steel", "#b3bac1", { metalness: 0.8, roughness: 0.35 }),
  paint("rail", "Worn rail", "#d3d8dc", { metalness: 0.9, roughness: 0.25 }),
  paint("floor", "Floor plate", "#6d747a", { metalness: 0.5, roughness: 0.65 }),
  paint("rubber", "Black rubber", "#17191c", { roughness: 0.85 }),
  // Bright, so the workings over the leaves can be made out from the floor.
  paint("belting", "Drive belt, red", "#d3222a", { roughness: 0.6 }),
  paint("brass", "Belt clamp, brass", "#c99a3b", { metalness: 0.8, roughness: 0.35 }),
  paint("motor", "Motor blue", "#1f6fb5", { roughness: 0.4 }),
  paint("guard", "Guard yellow", "#f2c414", { roughness: 0.45 }),
  // Seen from in front, like the two signs.
  paint("stripes", "Leading edge, striped", "#f2c414", { textures: { fit: "once", faces: ["right"], paint: { color: {
    width: 48, height: 2048, marks: [{ kind: "repeat", dx: 0, dy: 64, columns: 1, rows: 34, marks: [{ kind: "path", closed: true, points: [0, 0, 48, -48, 48, -16, 0, 32], fill: "#17191c" }] }],
  } } } }),
  paint("lamp", "Work lamp", "#fdf6dc", { roughness: 0.2 }),
  paint("beacon", "Amber beacon", "#ff8a00", { roughness: 0.2, clearcoat: 0.8 }),
  paint("green", "Green button", "#1fa24a", { roughness: 0.35, clearcoat: 0.6 }),
  paint("sign", "Name board", "#f4f1e8", { textures: { fit: "once", faces: ["right"], paint: { color: {
    width: 2048, height: 288, marks: [
      { kind: "rect", x: 14, y: 14, width: 2020, height: 260, radius: 16, stroke: "#24384a", strokeWidth: 10 },
      { kind: "text", text: "HANGAR 1", x: 1024, y: 146, height: 190, bold: true, fill: "#24384a" },
    ],
  } } } }),
  paint("plate", "How it moves", "#f4f1e8", { textures: { fit: "once", faces: ["right", "left"], paint: { color: {
    width: 512, height: 640, marks: [
      { kind: "rect", x: 10, y: 10, width: 492, height: 620, radius: 14, stroke: "#17191c", strokeWidth: 8 },
      { kind: "text", text: "LEAVES MOVE", x: 256, y: 90, height: 58, bold: true, fill: "#17191c" },
      { kind: "text", text: "3 : 2 : 1", x: 256, y: 240, height: 130, bold: true, fill: "#c8450f" },
      { kind: "text", text: "FIXED RATIO,", x: 256, y: 390, height: 54, bold: true, fill: "#17191c" },
      { kind: "text", text: "BY BELT", x: 256, y: 460, height: 54, bold: true, fill: "#17191c" },
      { kind: "text", text: "PRESS TO MOVE", x: 256, y: 565, height: 46, bold: true, fill: "#1a7d3b" },
    ],
  } } } }),
];

interface Circle { readonly at: Uv; readonly r: number }
/** Straight runs `half` either way from the middle, with a half circle at each end: a belt round two pulleys. */
interface Belt extends Circle { readonly half: number }
/** A closed outline, or a hole in one. */
type Loop = readonly Uv[] | Circle | Belt;
/** One outline drawn once and pushed through as many bodies as use it. `front`: x and z, pushed along y. `side`: y and z, along x. `plan`: x and y, up. */
interface Outline { readonly id: string; readonly on: "front" | "side" | "plan"; readonly outer: Loop; readonly holes: readonly Loop[] }
interface Solid { readonly outline: Outline; readonly spans: readonly Span[]; readonly material: string; /** The detail levels it shows at, when not all of them. */ readonly only?: ("coarse" | "medium" | "fine")[] }
interface Body { readonly id: string; readonly name: string; readonly solids: readonly Solid[] }

const outline = (on: Outline["on"], id: string, outer: Loop, holes: readonly Loop[] = []): Outline => ({ id, on, outer, holes });
const isSpan = (s: Span | readonly Span[]): s is Span => typeof s[0] === "number";
const push = (shape: Outline, spans: Span | readonly Span[], material: string): Solid => ({ outline: shape, spans: isSpan(spans) ? [spans] : spans, material });
const rect = (u0: number, v0: number, u1: number, v1: number): readonly Uv[] => {
  const [a, b] = [Math.min(u0, u1), Math.max(u0, u1)];
  return [[a, v0], [b, v0], [b, v1], [a, v1]];
};
/** The same on both sides of `middle`. */
const both = (from: number, to: number, middle = 0): readonly Span[] => [[middle - to, middle - from], [middle + from, middle + to]];
/** A square block, by its plan corners and heights. */
const block = (id: string, x0: number, y0: number, x1: number, y1: number, z: Span, material: string): Solid => push(outline("plan", id, rect(x0, y0, x1, y1)), z, material);
const round = (id: string, on: Outline["on"], at: Uv, r: number, spans: Span | readonly Span[], material: string): Solid => push(outline(on, id, { at, r }), spans, material);
/** Holes in a ring, so a turning wheel is seen to turn. */
const ring = ([u, v]: Uv, out: number, r: number, count: number): readonly Loop[] => Array.from({ length: count }, (_, i): Loop => ({ at: [u + out * Math.cos((2 * Math.PI * i) / count), v + out * Math.sin((2 * Math.PI * i) / count)], r }));

/** The two holes that leave a brace `wide` across an opening, corner to corner. `rises`: up toward +u. */
function braced([u0, u1]: Span, [v0, v1]: Span, wide: number, rises: boolean): readonly Loop[] {
  const [w, h] = [u1 - u0, v1 - v0], long = Math.hypot(w, h);
  const du = (wide * long) / (2 * h), dv = (wide * long) / (2 * w);
  const turn = ([u, v]: Uv): Uv => (rises ? [u, v] : [u0 + u1 - u, v]);
  const upper: readonly Uv[] = [[u0, v0 + dv], [u1 - du, v1], [u0, v1]], lower: readonly Uv[] = [[u0 + du, v0], [u1, v0], [u1, v1 - dv]];
  return [upper.map(turn), lower.map(turn)];
}
/** Braced openings one after another with a post between, as a truss has. */
const lacing = (along: "u" | "v", count: number, from: number, step: number, post: number, across: Span, wide: number): readonly Loop[] =>
  Array.from({ length: count }, (_, i): Span => [from + step * i + post / 2, from + step * (i + 1) - post / 2])
    .flatMap((run, i) => (along === "u" ? braced(run, across, wide, i < count / 2) : braced(across, run, wide, i % 2 === 0)));

/** Ribbed sheet seen from above, 8 thick, its ribs toward -y. `y` is the back of its flats. */
function ribbed(id: string, x0: number, x1: number, y: number, pitches: number): Outline {
  const pitch = (x1 - x0) / pitches, flat = y - 8, rib = flat - 20;
  const ribs = Array.from({ length: pitches }, (_, i) => x0 + pitch * i).flatMap((x): Uv[] => [[x + pitch * 0.34, flat], [x + pitch * 0.44, rib], [x + pitch * 0.76, rib], [x + pitch * 0.86, flat]]);
  const face: readonly Uv[] = [[x0, flat], ...ribs, [x1, flat]];
  return outline("plan", id, [...face, ...face.map(([x, v]): Uv => [x, v + 8]).reverse()]);
}

/** Too small to print: a sheet's coarse view leaves these out, and a walk shows them. */
const SPECKS = /^(tread|flange|axle|bearer|buffer|motor_bands|rung|lamp_arm|drive_axle|column_side)|pulley|guide_(pin|roller)|_belt$|_clamp_|_arm_|_arm$|brush|muntins/;
/** The ribs, and in a view with no room for them a flat sheet in their place: on a small print they would be solid black. */
const sheeting = (id: string, x0: number, x1: number, y: number, pitches: number, spans: Span | readonly Span[], material: string): Solid[] => [
  { ...push(ribbed(id, x0, x1, y, pitches), spans, material), only: ["medium", "fine"] },
  { ...push(outline("plan", `${id}_flat`, rect(x0, y - 8, x1, y)), spans, material), only: ["coarse"] },
];

/** A leaf's openings, bottom to top: sheet, sheet, glass, sheet. The sheeted ones are braced. */
const BAYS = { low: [520, 1760], middle: [1860, 3000], glazed: [3100, 4300], high: [4400, 5680] } as const;

/** What every leaf has: outlines all six share. They are drawn at the middle of the door, and their joints put them out along their tracks. */
const LEAF = leafOutlines();
function leafOutlines() {
  const notch = (x: number): readonly Uv[] => [[x - 190, 90], [x - 190, 385], [x + 190, 385], [x + 190, 90]];
  /** Runs into the frame at both ends. `s`: 1 rises to the right. */
  const bar = (id: string, [z0, z1]: Span, s: 1 | -1): Outline => {
    const x = HALF - 60;
    return outline("front", id, [[-s * x, z0 - 30], [-s * (x - 70), z0 - 30], [s * x, z1 + 30], [s * (x - 70), z1 + 30]]);
  };
  const [g0, g1] = BAYS.glazed, half = (g0 + g1) / 2;
  const pane: readonly Span[] = [[g0 + 50, half - 25], [half + 25, g1 - 50]];
  const glazing = rect(-HALF + 100, g0 - 20, HALF - 100, g1 + 20);
  const wheel = (end: "left" | "right") => {
    const x = end === "left" ? -AXLE.x : AXLE.x, at: Uv = [x, AXLE.z];
    const holes: readonly Loop[] = [{ at, r: 27 }, ...ring(at, 100, 27, 6)];
    return {
      tread: outline("front", `tread_${end}`, { at, r: AXLE.tread }, holes), flange: outline("front", `flange_${end}`, { at, r: AXLE.flange }, holes),
      axle: outline("front", `axle_${end}`, { at, r: 25 }), bearer: outline("front", `bearer_${end}`, [[x - 45, 140], [x + 45, 140], [x + 110, 470], [x - 110, 470]]),
    };
  };
  return {
    frame: outline("front", "leaf_frame", [[-HALF, 90], ...notch(-AXLE.x), ...notch(AXLE.x), [HALF, 90], [HALF, LEAF_TOP], [-HALF, LEAF_TOP]], Object.values(BAYS).map(([z0, z1]) => rect(-HALF + 120, z0, HALF - 120, z1))),
    rising: [bar("brace_low_up", BAYS.low, 1), bar("brace_middle_up", BAYS.middle, 1), bar("brace_high_up", BAYS.high, 1)],
    falling: [bar("brace_low_down", BAYS.low, -1), bar("brace_middle_down", BAYS.middle, -1), bar("brace_high_down", BAYS.high, -1)],
    glass: outline("front", "glass", glazing), muntins: outline("front", "muntins", glazing, pane.flatMap(([z0, z1]) => [-740, 0, 740].map((x) => rect(x - 340, z0, x + 340, z1)))),
    brush: outline("front", "brush", rect(-HALF, 46, HALF, 95)), wheels: { left: wheel("left"), right: wheel("right") },
  };
}

/** `out` is the way it opens. */
function leafSolids({ id, y, belt }: Leaf, side: string, out: -1 | 1): Solid[] {
  const across = (from: number, to: number): Span => [y + from, y + to];
  /** What holds a neighbor's belt: a post on the leaf's top, an arm from it and a brass clamp on the belt. x is outward from the middle of the leaf. */
  const holder = (z: number, [post0, post1]: Span, [arm0, arm1]: Span, reach: Span, clampX: number, clampY: Span): Solid[] => [
    block(`${id}_arm_post_${side}`, out * post0, y - 30, out * post1, y + 30, [LEAF_TOP - 10, z + 12], STEEL),
    block(`${id}_arm_${side}`, out * arm0, reach[0], out * arm1, reach[1], [z - 12, z + 12], STEEL),
    block(`${id}_clamp_${side}`, out * (clampX - 35), clampY[0], out * (clampX + 35), clampY[1], [z - 14, z + 14], BRASS),
  ];
  const [middleBelt, outerBelt] = [LEAVES[1].belt, LEAVES[2].belt];
  return [
    push(LEAF.frame, across(-50, 70), LEAF_FRAME),
    ...sheeting(`${id}_sheet`, -1160, 1160, y - 50, 8, [[420, 3050], [4350, 5740]], id === "middle" ? WHITE : ORANGE),
    push(LEAF.glass, across(6, 14), GLASS), push(LEAF.muntins, across(-20, 40), LEAF_FRAME),
    ...LEAF.rising.map((bar) => push(bar, across(14, 26), STEEL)), ...LEAF.falling.map((bar) => push(bar, across(34, 46), STEEL)),
    push(LEAF.brush, across(-60, -47), RUBBER),
    ...[LEAF.wheels.left, LEAF.wheels.right].flatMap(({ axle, bearer }) => [push(axle, across(-74, 74), STEEL), push(bearer, both(50, 62, y), GUARD)]),
    // Guide rollers that keep it upright, between the belt's two runs.
    ...SIDES.flatMap(([end, e]) => [round(`${id}_guide_pin_${end}`, "plan", [e * 700, y], 18, [LEAF_TOP - 10, 6095], STEEL), round(`${id}_guide_roller_${end}`, "plan", [e * 700, y], 42, [6018, 6086], RUBBER)]),
    ...(belt === null ? [] : [
      push(outline("plan", `${id}_belt`, { at: [0, y], r: PULLEY.radius + BELT.thick, half: PULLEY.x }, [{ at: [0, y], r: PULLEY.radius, half: PULLEY.x }]), [belt - BELT.tall / 2, belt + BELT.tall / 2], BELTING),
      ...SIDES.map(([end, e]) => round(`${id}_pulley_pin_${end}`, "plan", [e * PULLEY.x, y], 20, [LEAF_TOP - 10, belt + 26], STEEL)),
    ]),
    ...(id === "lead" ? holder(middleBelt, [1015, 1085], [1015, 1085], [y - 30, -130], 1050, [-145, -108])
      : id === "middle" ? holder(outerBelt, [1015, 1085], [1015, 1085], [y - 30, 170], 1050, [155, 192])
      : holder(middleBelt, [-990, -930], [-1085, -930], [130, y + 30], -1050, [108, 145])),
    ...(id === "lead" ? leadSolids(y, side, out) : []),
  ];
}

/** What only a lead leaf has: its rubber edge, its stripes, and the motor that turns its trailing wheel. */
function leadSolids(y: number, side: string, out: -1 | 1): Solid[] {
  const x = out * AXLE.x;
  /** From the gearbox toward the middle of the leaf. */
  const inward = (from: number, to: number): Span => (out < 0 ? [x + from, x + to] : [x - to, x - from]);
  return [
    push(outline("front", `nose_${side}`, rect(-out * (HALF - 5), 100, -out * (HALF + 9), 5790)), [y - 40, y + 60], RUBBER),
    push(outline("front", `stripes_${side}`, rect(-out * (HALF - 88), 430, -out * HALF, 5740)), [y - 66, y - 49], STRIPES),
    round(`drive_axle_${side}`, "front", [x, AXLE.z], 24, [y - 160, y - 70], STEEL),
    push(outline("front", `chain_guard_${side}`, [[x - 60, 130], [x + 60, 130], [x + 85, 520], [x - 85, 520]]), [y - 190, y - 110], GUARD),
    push(outline("front", `gearbox_${side}`, rect(x - 110, 500, x + 110, 740)), [y - 210, y - 60], LEAF_FRAME),
    round(`motor_${side}`, "side", [y - 135, 625], 70, inward(100, 480), MOTOR),
    round(`motor_bands_${side}`, "side", [y - 135, 625], 78, [inward(160, 190), inward(440, 500)], LEAF_FRAME),
  ];
}

/** The portal, the rails, the guides and everything else that stays still. */
function frameSolids(): Solid[] {
  const { inner, outer, under, top, deep } = FRAME, tracks = LEAVES.map(({ y }) => y), run = inner - 20;
  const step = (2 * inner) / 10, anchorZ = LEAVES[2].belt;
  const portal = outline("front", "portal", [[-outer, 0], [-inner, 0], [-inner, under], [inner, under], [inner, 0], [outer, 0], [outer, top], [-outer, top]], [
    ...lacing("u", 10, -inner, step, 100, [under + 150, top - 140], 95),
    ...lacing("v", 8, 60, 750, 70, [-outer + 80, -inner - 80], 45), ...lacing("v", 8, 60, 750, 70, [inner + 80, outer - 80], 45),
  ]);
  return [
    push(portal, both(deep - 100, deep), FRAMING),
    push(outline("side", "column_side", rect(-deep + 90, 0, deep - 90, top), lacing("v", 8, 60, 860, 80, [-deep + 110, deep - 110], 60)), [...both(inner, inner + 60), ...both(outer - 60, outer)], FRAMING),
    push(outline("side", "rung", rect(-deep + 90, under, deep - 90, under + 110)), Array.from({ length: 9 }, (_, i): Span => [-inner + step * (i + 1) - 50, -inner + step * (i + 1) + 50]), FRAMING),
    push(outline("plan", "top_lacing", rect(-inner, -deep + 90, inner, deep - 90), lacing("u", 10, -inner, step, 100, [-deep + 110, deep - 110], 90)), [top - 80, top - 10], FRAMING),
    // Floor: a rail in a slot for each track, and plates and ramps to walk over either side of it.
    ...tracks.map((y, i) => push(outline("side", `rail_${i + 1}`, [[y - 46, 0], [y + 46, 0], [y + 46, 14], [y + 27, 14], [y + 27, RAIL_TOP], [y - 27, RAIL_TOP], [y - 27, 14], [y - 46, 14]]), [-run, run], RAIL)),
    push(outline("side", "floor_front", rect(-248, 0, -52, 42)), [-run, run], FLOOR), push(outline("side", "floor_back", rect(52, 0, 248, 42)), [-run, run], FLOOR),
    push(outline("side", "ramp_front", [[-640, 0], [-352, 0], [-352, 42]]), [-run, run], FLOOR), push(outline("side", "ramp_back", [[352, 0], [640, 0], [352, 42]]), [10 - POST.from, POST.from - 10], FLOOR),
    // Overhead: a channel, open below, for each leaf's guide rollers.
    ...tracks.map((y, i) => push(outline("side", `guide_${i + 1}`, [[y - 58, HEAD], [y - 45, HEAD], [y - 45, 6100], [y + 45, 6100], [y + 45, HEAD], [y + 58, HEAD], [y + 58, under], [y - 58, under]]), [-inner, inner], STEEL)),
    push(outline("side", "buffer_plate", rect(-390, 630, 390, 770)), both(inner - 15, inner + 5), STEEL),
    ...tracks.map((y, i) => round(`buffer_${i + 1}`, "side", [y, 700], 45, both(inner - 85, inner - 10), RUBBER)),
    ...[900, 2900, 4900].map((z) => push(outline("side", `girt_${z}`, rect(500, z, 545, z + 120)), both(POST.to, inner), FRAMING)),
    ...SIDES.flatMap(([side, s]) => [
      block(`base_${side}`, s * (inner - 10), -540, s * (outer + 50), 540, [0, 40], STEEL),
      // A pocket each side, walled behind, for the leaves to stand in. Its end post holds the outer leaf's belt.
      block(`pocket_post_${side}`, s * POST.from, 440, s * POST.to, 545, [0, under], FRAMING),
      ...sheeting(`pocket_sheet_${side}`, Math.min(s * POST.to, s * inner), Math.max(s * POST.to, s * inner), 500, 9, [60, under], SHEET),
      block(`belt_anchor_${side}`, s * 6475, 430, s * 6545, 445, [anchorZ - 12, anchorZ + 12], STEEL), block(`belt_anchor_clamp_${side}`, s * 6475, 408, s * 6545, 442, [anchorZ - 14, anchorZ + 14], BRASS),
      block(`beacon_shelf_${side}`, s * (BUTTON.x - 70), -640, s * (BUTTON.x + 70), -deep + 10, [3000, 3020], FRAMING), round(`beacon_${side}`, "plan", [s * BUTTON.x, -570], 45, [3020, 3150], BEACON),
    ]),
    push(outline("front", "name_board", rect(-2600, 6170, 2600, 6900)), [-deep - 30, -deep], SIGN),
    push(outline("side", "lamp_arm", rect(-620, 6180, -deep, 6215)), [...both(3530, 3570), ...both(7090, 7130)], FRAMING),
    push(outline("side", "lamp", rect(-655, 6125, -560, 6180)), [...both(3400, 3700), ...both(6960, 7260)], LAMP),
    push(outline("front", "control_box", rect(BUTTON.x - 110, BUTTON.z - 170, BUTTON.x + 110, BUTTON.z + 130)), both(deep, BUTTON.out - 40), GUARD),
    push(outline("front", "plate", rect(BUTTON.x - 180, 1500, BUTTON.x + 180, 1950)), both(deep, deep + 12), PLATE),
  ];
}

const wheelBody = ({ id, name, y }: Leaf, side: string, end: "left" | "right"): Body => {
  const { tread, flange } = LEAF.wheels[end];
  return { id: `${id}_${side}_wheel_${end}`, name: `${name}, ${side}: ${end} wheel`, solids: [push(tread, [y - 31, y + 31], RAIL), push(flange, both(30, 44, y), WHEEL)] };
};
function pulleyBody({ id, name, y }: Leaf, z: number, side: string, end: "left" | "right"): Body {
  const at: Uv = [end === "left" ? -PULLEY.x : PULLEY.x, y];
  // Drawn 1 under the belt's own radius: a circle is drawn in flats, and its corners would cut the belt as it turns.
  const disc = (piece: string, r: number) => outline("plan", `${id}_${piece}_${end}`, { at, r }, [{ at, r: 22 }, ...ring(at, 62, 22, 5)]);
  return { id: `${id}_${side}_pulley_${end}`, name: `${name}, ${side}: ${end} pulley`, solids: [push(disc("pulley", PULLEY.radius - 1), [z - 15, z + 15], WHEEL), push(disc("pulley_rim", PULLEY.radius + 5), [z - 21, z - 15], STEEL)] };
}

const PLANES = { side: "center_lr", front: "center_fb", plan: "base" } as const;
type Sketch = PartModel3["sketches"][number];

/** A loop as a sketch has it: its points, its edges, and the edges' ids in order. */
function sketched(id: string, loop: Loop): { readonly points: { id: string; u: number; v: number }[]; readonly entities: Sketch["entities"]; readonly edges: string[] } {
  const point = (name: string, u: number, v: number) => ({ id: `${id}_${name}`, u, v });
  if (!("r" in loop)) {
    const points = loop.map(([u, v], i) => point(`p${i}`, u, v));
    return { points, entities: [{ kind: "polyline", id: `${id}_line`, points: points.map((p) => p.id), closed: true }], edges: [`${id}_line`] };
  }
  const { at: [u, v], r } = loop;
  if (!("half" in loop)) return { points: [point("c", u, v)], entities: [{ kind: "circle", id: `${id}_edge`, center: `${id}_c`, radius: r }], edges: [`${id}_edge`] };
  const { half } = loop;
  return {
    points: [point("cl", u - half, v), point("cr", u + half, v), point("a", u - half, v - r), point("b", u + half, v - r), point("c", u + half, v + r), point("d", u - half, v + r)],
    entities: [
      { kind: "line", id: `${id}_front`, a: `${id}_a`, b: `${id}_b` }, { kind: "arc", id: `${id}_right`, center: `${id}_cr`, start: `${id}_b`, end: `${id}_c` },
      { kind: "line", id: `${id}_back`, a: `${id}_c`, b: `${id}_d` }, { kind: "arc", id: `${id}_left`, center: `${id}_cl`, start: `${id}_d`, end: `${id}_a` },
    ],
    edges: ["front", "right", "back", "left"].map((edge) => `${id}_${edge}`),
  };
}

/** Each outline is drawn once, however many bodies it is pushed through. */
function draw(bodies: readonly Body[]): Pick<PartModel3, "sketches" | "profiles" | "features" | "bodies"> {
  const outlines = [...new Map(bodies.flatMap(({ solids }) => solids.map(({ outline: o }) => [o.id, o] as const))).values()];
  const drawn = outlines.map((o) => ({ o, outer: sketched("o", o.outer), holes: o.holes.map((hole, i) => sketched(`h${i + 1}`, hole)) }));
  const built = bodies.map(({ id, name, solids }) => ({
    id, name, features: solids.flatMap(({ outline: o, spans, material, only }) => spans.map((span) => ({ o, span, material, only }))).map(({ o, span: [from, to], material, only }, i) => {
      // The front plane looks along -y.
      const [start, end] = o.on === "front" ? [-to, -from] : [from, to];
      return { kind: "extrude" as const, id: `${id}-${i + 1}`, name: o.id.replaceAll("_", " "), operation: "join" as const, profile: `${o.id}_outline`, start, end, material, ...(only ? { visibility: only } : SPECKS.test(o.id) ? { visibility: ["medium", "fine"] as ("medium" | "fine")[] } : {}) };
    }),
  }));
  return {
    sketches: drawn.map(({ o, outer, holes }): Sketch => {
      const points = [outer, ...holes].flatMap((loop) => loop.points);
      return { id: o.id, name: o.id, plane: PLANES[o.on], points, entities: [outer, ...holes].flatMap((loop) => loop.entities), constraints: points.map(({ id: at, u, v }) => ({ kind: "fix", point: at, u, v })) };
    }),
    profiles: drawn.map(({ o, outer, holes }) => ({ id: `${o.id}_outline`, name: o.id, sketch: o.id, outer: { edges: outer.edges }, ...(holes.length > 0 ? { holes: holes.map(({ edges }) => ({ edges })) } : {}) })),
    features: built.flatMap(({ features }) => features),
    bodies: built.filter(({ id }) => id !== GROUND_BODY).map(({ id, name, features }) => ({ id, name, features: features.map((f) => f.id) })),
  };
}

const DEG = 180 / Math.PI;

/**
 * A big hangar door: six leaves 5.7 m tall in a portal frame 18.6 m long, rolling on three floor rails into a pocket at
 * each side. One control opens it. It is made up, and no maker's.
 */
export function hangarDoorType(): PartTypeDefinition {
  const bodies: Body[] = [{ id: GROUND_BODY, name: "Frame", solids: frameSolids() }];
  const joints: PartModel3["joints"] = [];
  const ends = ["left", "right"] as const;
  for (const [side, s] of SIDES) {
    for (const leaf of LEAVES) {
      const id = `${leaf.id}_${side}`;
      bodies.push({ id, name: `${leaf.name}, ${side}`, solids: leafSolids(leaf, side, s) });
      joints.push({ kind: "prismatic", id: `${id}_roll`, name: `${leaf.name} on its rail, ${side}`, parent: GROUND_BODY, child: id, axis: { at: { x: 0, y: leaf.y, z: RAIL_TOP }, along: "x" }, value: { formula: `${s} * (${leaf.shut} + ${leaf.thirds} * open / 3)` } });
      for (const end of ends) {
        const wheel = wheelBody(leaf, side, end);
        bodies.push(wheel);
        joints.push({
          kind: "revolute", id: `${wheel.id}_axle`, name: `${wheel.name}, axle`, parent: id, child: wheel.id, axis: { at: { x: end === "left" ? -AXLE.x : AXLE.x, y: leaf.y, z: AXLE.z }, along: "y" },
          value: { formula: `${s} * ${leaf.thirds} * open / 3 / ${AXLE.tread} * ${DEG}` },
        });
      }
      if (leaf.belt === null) continue;
      for (const end of ends) {
        const pulley = pulleyBody(leaf, leaf.belt, side, end);
        bodies.push(pulley);
        joints.push({
          kind: "revolute", id: `${pulley.id}_pin`, name: `${pulley.name}, pin`, parent: id, child: pulley.id, axis: { at: { x: end === "left" ? -PULLEY.x : PULLEY.x, y: leaf.y, z: leaf.belt }, along: "z" },
          // Any two neighbors close up by a third of what the lead leaf goes, and that is how far each belt runs.
          value: { formula: `${s} * open / 3 / ${PULLEY.radius} * ${DEG}` },
        });
      }
    }
  }
  const faces = [["front", -1], ["back", 1]] as const;
  for (const [where, s] of faces) bodies.push({ id: `button_${where}`, name: `Button, ${where}`, solids: [round(`button_${where}`, "front", [BUTTON.x, BUTTON.z], 48, s < 0 ? [-BUTTON.out, 40 - BUTTON.out] : [BUTTON.out - 40, BUTTON.out], GREEN)] });

  const move = { seconds: HANGAR_DOOR.seconds, states: [{ name: "Shut", action: "Shut", values: { open: 0 } }, { name: "Open", action: "Open", values: { open: TRAVEL } }] };
  // Each of these sends the signal that `linked` answers, and `linked` takes the move over. A walk lets what a hand moves
  // go through that person, so a lead leaf worked by hand would shut through whoever shut it. What a signal moves stops for everyone.
  const interactions: PartInteraction[] = [
    ...faces.map(([where, s]): PartInteraction => ({ id: `open_${where}`, name: "Hangar door", trigger: "use", signal: HANGAR_DOOR.link, body: `button_${where}`, grip: { kind: "press", at: [BUTTON.x, s * BUTTON.out, BUTTON.z], out: [0, s, 0] }, ...move })),
    // Both lead leaves answer too, so nobody has to walk to a column first.
    ...SIDES.map(([side]): PartInteraction => ({ id: `open_${side}`, name: "Hangar door", trigger: "use", signal: HANGAR_DOOR.link, body: `lead_${side}`, ...move })),
    { id: "linked", name: "Hangar door", trigger: "signal", signal: HANGAR_DOOR.link, ...move },
  ];
  const [open] = HANGAR_DOOR.controls;
  return partDefinition("Big movers", {
    typeName: "Hangar door, six leaves", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], materials: [...MATERIALS], interactions,
    source: { kind: "builtin", libraryVersion: "big-movers-1" },
    instanceParams: [{ name: open.param, label: open.label, kind: "length", unit: open.unit, min: open.min, max: open.max, default: open.default }, { name: HANGAR_DOOR.link, label: "Works with", kind: "text", default: HANGAR_DOOR.linkValue }],
    model: { schema: 3, id: "hangar_door", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [], ...draw(bodies), joints },
  });
}
