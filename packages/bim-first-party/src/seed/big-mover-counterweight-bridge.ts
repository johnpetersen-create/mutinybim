// SPDX-License-Identifier: Apache-2.0
import { GROUND_BODY, partDefinition, type PartMaterial, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";

// Every size here is made up. Part frame: x across, y along the way over, z up from the floor. The leaf's hinge is at y 0
// and its far end toward +y. Everything is drawn with the leaf down and the straight ropes level, off the top of their sheaves.
type Point = readonly [y: number, z: number];
type Span = readonly [from: number, to: number];
interface Round { readonly at: readonly [number, number]; readonly r: number; readonly hole?: number }
interface Outline { readonly corners: readonly (readonly [number, number])[]; readonly hole?: { readonly at: readonly [number, number]; readonly r: number } }

const HINGE: Point = [0, 420];
/** From the hinge to the pin its ropes pull on. */
const LEAF = 6000;
const SHEAVE = { y: -1000, up: 8000, r: 350 } as const;
const SHEAVE_Z = HINGE[1] + SHEAVE.up;
/** The two ropes and the two halves of the weight are this far either side of the way over, so people pass between them. */
const ROPE_X = 1400;
const ROPE_R = 18;
const DECK = 500;
const TOP_DEG = 70;
const BANK = { half: 1100, near: [-2600, -85], far: [6130, 7630], ramp: 6000 } as const;
/** The weight as drawn, with the leaf down. Its rope ends at the hanger, near its bottom. */
const WEIGHT = { y: SHEAVE.y - SHEAVE.r, bottom: 7020, high: 800, hanger: 60, buffer: 100 } as const;
const HANGER_Z = WEIGHT.bottom + WEIGHT.hanger;

const RAD = Math.PI / 180;
/** The rope's pin from the middle of the sheave. */
const pinFromSheave = (deg: number): Point => [LEAF * Math.cos(deg * RAD) - SHEAVE.y, LEAF * Math.sin(deg * RAD) - SHEAVE.up];
/** The straight rope from the pin to where it touches the sheave. */
const straightMm = (deg: number) => Math.sqrt(Math.hypot(...pinFromSheave(deg)) ** 2 - SHEAVE.r ** 2);
/** Where on the sheave it touches, degrees up from level. */
const touchDeg = (deg: number) => {
  const [y, z] = pinFromSheave(deg);
  return (Math.atan2(z, y) + Math.atan2(straightMm(deg), SHEAVE.r)) / RAD;
};
/** One rope, pin to hanger: straight, round the sheave, then straight down. */
const ROPE_MM = straightMm(0) + SHEAVE.r * (180 - touchDeg(0)) * RAD + (SHEAVE_Z - HANGER_Z);
/** The rope never changes length, so this is what is left for the weight's side. */
const dropMm = (deg: number) => ROPE_MM - straightMm(deg) - SHEAVE.r * (180 - touchDeg(deg)) * RAD;
const DROP_MM = dropMm(0);

// The same three as formulas of the leaf's angle.
const STRAIGHT = `sqrt(${LEAF ** 2 + SHEAVE.y ** 2 + SHEAVE.up ** 2 - SHEAVE.r ** 2} + ${-2 * LEAF * SHEAVE.y} * cos(raise) - ${2 * LEAF * SHEAVE.up} * sin(raise))`;
const TOUCH = `(atan2(${LEAF} * sin(raise) - ${SHEAVE.up}, ${LEAF} * cos(raise) + ${-SHEAVE.y}) + atan2(${STRAIGHT}, ${SHEAVE.r}))`;
/** How far the weight has come down, and so how much rope has gone over the sheave. */
const DOWN = `(${straightMm(0)} - ${STRAIGHT} + ${SHEAVE.r * RAD} * (${TOUCH} - ${touchDeg(0)}))`;
/** The sheave turns as far as the rope goes over it. */
const ROLLED = `${DOWN} / ${SHEAVE.r * RAD}`;

/**
 * A straight rope that changes length, drawn as equal lengths that lap: the first stays at one end, the last goes with
 * the other, and those between share the travel. All of them are always inside the rope they stand for.
 */
const LAPS = { straight: { count: 3, each: 3700, eye: 60, drawnMm: 4000 }, drop: { count: 7, each: 1320 } } as const;
const share = (i: number, count: number) => i / (count - 1);

const paint = (word: string, name: string, color: string, more: Partial<PartMaterial> = {}): PartMaterial => ({ id: `part.${word}`, name, color, roughness: 0.5, ...more });
const RED = "part.red", TOWER = "part.tower", DARK = "part.dark", STEEL = "part.steel", CHROME = "part.chrome", ROPE = "part.rope", YELLOW = "part.yellow", IRON = "part.iron", STRIPES = "part.stripes", OAK = "part.oak", STONE = "part.stone", CAP = "part.cap", WHITE = "part.white", WATER = "part.water", LAMP = "part.lamp", RUBBER = "part.rubber";
const MATERIALS: readonly PartMaterial[] = [
  paint("red", "Bridge red", "#b8321f", { roughness: 0.42, clearcoat: 0.4, clearcoatRoughness: 0.35 }),
  paint("tower", "Tower blue-gray", "#3d5a6c", { roughness: 0.45, clearcoat: 0.3 }),
  paint("dark", "Charcoal paint", "#2a2d31", { roughness: 0.6 }),
  paint("steel", "Plain steel", "#8d949b", { metalness: 0.7, roughness: 0.42 }),
  paint("chrome", "Ground steel pin", "#e6ebf0", { metalness: 0.95, roughness: 0.14 }),
  paint("rope", "Wire rope", "#b9b3a4", { metalness: 0.45, roughness: 0.55 }),
  paint("yellow", "Machine yellow", "#f2ae14", { roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.3 }),
  paint("iron", "Cast iron", "#4b4f55", { metalness: 0.5, roughness: 0.7 }),
  paint("stripes", "Weight, striped", "#f2ae14", { textures: { fit: "once", faces: ["front", "back", "left", "right"], paint: { color: {
    width: 512, height: 128, marks: [{ kind: "repeat", dx: 128, dy: 0, columns: 6, rows: 1, marks: [{ kind: "path", closed: true, points: [-128, 128, -64, 128, 64, 0, 0, 0], fill: "#2a2d31" }] }],
  } } } }),
  paint("oak", "Oak planks", "#b98a52", { roughness: 0.75 }),
  paint("stone", "Bank stone", "#a49b8b", { roughness: 0.9 }),
  paint("cap", "Pale paving", "#d3ccbd", { roughness: 0.88 }),
  paint("white", "Rail white", "#f1f2f0"),
  paint("water", "Still water", "#2f7f9e", { roughness: 0.08, clearcoat: 0.8 }),
  paint("lamp", "Red lamp", "#ff2f1c", { roughness: 0.2, clearcoat: 0.8 }),
  paint("rubber", "Black rubber", "#17191c", { roughness: 0.85 }),
];

/** One outline drawn once, pushed straight through each of its spans, and repeated along an axis. */
interface Solid {
  readonly id: string;
  /** `side`: y and z, pushed along x. `front`: x and z, pushed along y. `plan`: x and y, pushed up. `turn`: x and z on the sheave's plane, turned about its axle toward the back of it. */
  readonly on: "side" | "front" | "plan" | "turn";
  readonly outline: Round | Outline;
  readonly through: readonly Span[];
  readonly material: string;
  readonly repeat?: { readonly along: "x" | "y" | "z"; readonly count: number; readonly every: number };
  /** Too small to print: it shows only at fine detail. */
  readonly fine?: boolean;
}
type More = Pick<Solid, "repeat" | "fine">;
/** Round things that small are mostly edges, so a print leaves them out too. */
const SPECKS = /knuckle|_cheek_|^(up|top|wheel)_shaft|_ramp_post|^sheave_(flange|hub|spoke)|^eye_|^bearing|^lamp|^steady|_hub$|^hinge_pin|^pull_|^hanger|^axle$|_ramp_mid$|_mid$/;

const spans = (s: Span | readonly Span[]): readonly Span[] => (typeof s[0] === "number" ? [s as Span] : s as readonly Span[]);
const box = (a0: number, b0: number, a1: number, b1: number): Outline => ({ corners: [[a0, b0], [a1, b0], [a1, b1], [a0, b1]] });
const poly = (...corners: readonly Point[]): Outline => ({ corners });
const solid = (on: Solid["on"]) => (id: string, outline: Round | Outline, through: Span | readonly Span[], material: string, more: More = {}): Solid => ({ id, on, outline, through: spans(through), material, ...more });
const side = solid("side"), front = solid("front"), plan = solid("plan"), turn = solid("turn");
/** The same on the left and on the right of `middle`. */
const both = (from: number, to: number, middle = 0): readonly Span[] => [[middle - to, middle - from], [middle + from, middle + to]];
/** The same either side of each rope. */
const eachRope = (from: number, to: number): readonly Span[] => [-ROPE_X, ROPE_X].flatMap((x) => both(from, to, x));
/** As far either way across each rope. */
const aboutRopes = (half: number): readonly Span[] => [-ROPE_X, ROPE_X].map((x): Span => [x - half, x + half]);
const row = (along: "x" | "y" | "z", count: number, every: number) => ({ along, count, every });

const RAIL: Span = [1000, 1050];
const RAIL_HIGH = 1050;
/** Hinge knuckles across the leaf, one to the bank and the next to the leaf. */
const KNUCKLE = { r: 78, half: 940, count: 7, gap: 4 } as const;
const knuckles = (first: 0 | 1): Span[] => Array.from({ length: KNUCKLE.count }, (_, i) => i).filter((i) => i % 2 === first).map((i) => {
  const wide = (2 * KNUCKLE.half) / KNUCKLE.count;
  return [-KNUCKLE.half + i * wide + KNUCKLE.gap / 2, -KNUCKLE.half + (i + 1) * wide - KNUCKLE.gap / 2];
});

/** The way up to a bank and its rails. `out` is which way it goes down from `y`. */
function ramp(id: string, y: number, out: 1 | -1): Solid[] {
  const foot = y + out * BANK.ramp;
  const sloping = (from: number, to: number): Outline => {
    const corners: Point[] = [[foot, from], [y, DECK + from], [y, DECK + to], [foot, to]];
    return { corners: out > 0 ? corners.reverse() : corners };
  };
  const wedge: Point[] = [[foot, 0], [y, 0], [y, DECK]];
  return [
    side(`${id}_ramp`, { corners: out > 0 ? wedge.reverse() : wedge }, [-BANK.half, BANK.half], CAP),
    side(`${id}_ramp_curb`, sloping(0, 90), both(1000, BANK.half), STONE),
    side(`${id}_ramp_rail`, sloping(RAIL_HIGH - 40, RAIL_HIGH), both(...RAIL), WHITE),
    side(`${id}_ramp_mid`, sloping(520, 550), both(1010, 1040), WHITE),
    ...[0.02, 0.25, 0.5, 0.75].map((up, i) => {
      const at = foot - out * up * BANK.ramp;
      return side(`${id}_ramp_post_${i + 1}`, box(at - 20, up * DECK, at + 20, up * DECK + RAIL_HIGH - 20), both(1005, 1045), WHITE);
    }),
  ];
}

function banks(): Solid[] {
  const [back, near] = BANK.near, [far, end] = BANK.far;
  const bank = (id: string, from: number, to: number, posts: { readonly first: number; readonly count: number; readonly every: number }): Solid[] => [
    side(`${id}_bank`, box(from, 0, to, DECK - 50), [-BANK.half, BANK.half], STONE),
    side(`${id}_paving`, box(from, DECK - 50, to, DECK), [-BANK.half, BANK.half], CAP),
    side(`${id}_quay`, id === "near" ? box(to - 120, 0, to, 170) : box(from, 0, from + 120, 170), both(BANK.half, 2700), STONE),
    side(`${id}_rail`, box(from, DECK + RAIL_HIGH - 40, to, DECK + RAIL_HIGH), both(...RAIL), WHITE),
    side(`${id}_mid`, box(from, DECK + 520, to, DECK + 550), both(1010, 1040), WHITE),
    side(`${id}_post`, box(posts.first, DECK, posts.first + 40, DECK + RAIL_HIGH - 20), both(1005, 1045), WHITE, { repeat: row("y", posts.count, posts.every) }),
  ];
  return [
    ...bank("near", back, near, { first: back, count: 5, every: 618.75 }), ...bank("far", far, end, { first: far, count: 3, every: 730 }),
    ...ramp("near", back, -1), ...ramp("far", end, 1),
    // Between people and the weights.
    side("guard", box(-1950, DECK + 60, -750, DECK + 500), both(1015, 1035), YELLOW),
    // As far as the leaf's rails swing back.
    side("keep_back", box(-1120, DECK, -1020, DECK + 3), [-1000, 1000], YELLOW, { fine: true }),
    // The leaf's far end rests on two pads.
    side("seat", box(5960, 0, far, 160), [-BANK.half, BANK.half], STONE),
    side("pad", box(5990, 160, 6070, 198.7), both(780, 910), RUBBER),
    side("water", box(near, 0, far, 30), [-2600, 2600], WATER),
    side("water_edge", box(near, 0, far, 120), both(2600, 2700), STONE),
    // The hinge's half that stays: the pin, and every other knuckle.
    side("hinge_pin", { at: HINGE, r: 35 }, [-960, 960], CHROME),
    side("bank_knuckle", { at: HINGE, r: KNUCKLE.r, hole: 36 }, knuckles(0), DARK),
    side("bank_strap", box(near, HINGE[1] - 28, -62, HINGE[1] + 28), knuckles(0), DARK, { fine: true }),
  ];
}

const COLUMN = { front: [-950, -750], back: [-1950, -1750], top: SHEAVE_Z - 450 } as const;
const COLUMN_X = both(1240, 1560);

function tower(): Solid[] {
  const { top } = COLUMN;
  const column = (id: string, [from, to]: Span): Solid[] => [
    side(`${id}_flange`, box(from, 150, from + 20, top), COLUMN_X, TOWER), side(`${id}_flange_2`, box(to - 20, 150, to, top), COLUMN_X, TOWER),
    side(`${id}_web`, box(from + 20, 150, to - 20, top), both(1390, 1410), TOWER),
    side(`${id}_footing`, box(from - 70, 0, to + 70, 130), both(1170, 1630), STONE), side(`${id}_plate`, box(from - 30, 130, to + 30, 150), both(1200, 1600), DARK, { fine: true }),
    // Over the way, high above anybody's head, and level with the top.
    side(`${id}_beam`, box(from + 10, 3300, to - 10, 3480), [-1240, 1240], TOWER), side(`${id}_head`, box(from + 10, top, to - 10, top + 200), [-1240, 1240], TOWER),
  ];
  const brace = (id: string, corners: readonly Point[], y: Span): Solid => front(id, { corners }, y, TOWER);
  return [
    ...column("front", COLUMN.front), ...column("back", COLUMN.back),
    ...([["front", -870, -830], ["back", -1870, -1830]] as const).flatMap(([id, from, to]) => [
      brace(`${id}_brace_1`, [[-1240, 3480], [-1140, 3480], [1240, top], [1140, top]], [from, from + 18]), brace(`${id}_brace_2`, [[1140, 3480], [1240, 3480], [-1140, top], [-1240, top]], [to - 18, to]),
      brace(`${id}_knee_1`, [[-1240, 2700], [-1240, 2560], [-600, 3300], [-720, 3300]], [from, to]), brace(`${id}_knee_2`, [[1240, 2560], [1240, 2700], [720, 3300], [600, 3300]], [from, to]),
    ]),
    // The outside ties, clear of the weights.
    side("tie", box(-1950, 2500, -750, 2620), both(1662, 1682), TOWER, { repeat: row("z", 3, 1800) }),
    ...([["front", COLUMN.front], ["back", COLUMN.back]] as const).map(([id, [from, to]]) => side(`${id}_tie_end`, box(from, 2500, to, 2620), both(1560, 1662), TOWER, { repeat: row("z", 3, 1800) })),
    // The rails the weights run on.
    side("guide_front", box(-990, 150, -950, top), both(1385, 1415), CHROME), side("guide_back", box(-1750, 150, -1710, top), both(1385, 1415), CHROME),
    side("buffer", box(-1500, 0, -1200, WEIGHT.buffer), both(1250, 1550), RUBBER),
    // What the sheaves stand on.
    side("channel", box(-2000, top, -740, top + 200), eachRope(110, 160), RED),
    side("bearing", { corners: box(-1090, top + 200, -910, SHEAVE_Z + 90).corners, hole: { at: [SHEAVE.y, SHEAVE_Z], r: 46.5 } }, eachRope(110, 160), DARK),
    side("bearing_cap", { at: [SHEAVE.y, SHEAVE_Z], r: 105, hole: 46.5 }, eachRope(114, 156), RED, { fine: true }),
    plan("lamp", { at: [-900, -850], r: 60 }, [top + 200, top + 330], LAMP), plan("lamp_right", { at: [900, -850], r: 60 }, [top + 200, top + 330], LAMP),
    ...drive(),
  ];
}

/** The shafts from the handwheel to the axle, on the right of the way over: up behind the tower, then along it. */
const DRIVE = { x: 1700, y: -2050, wheelZ: 1300, wheelX: [925, 955], wheelR: 230 } as const;
const GEAR = 90;
/** Turns of each shaft for one of the sheave. */
const RATIO = { shaft: 2, wheel: 4 } as const;
function drive(): Solid[] {
  const { x, y, wheelZ } = DRIVE, wide: Span = [x - GEAR, x + GEAR], top = COLUMN.top;
  return [
    side("gears_low", box(y - GEAR, wheelZ - GEAR, y + GEAR, wheelZ + GEAR), wide, RED), side("gears_post", box(y - 45, 0, y + 45, wheelZ - GEAR), [x - 45, x + 45], TOWER),
    side("gears_foot", box(y - 110, 0, y + 110, 20), [x - 110, x + 110], DARK, { fine: true }),
    side("gears_corner", box(y - GEAR, SHEAVE_Z - GEAR, y + GEAR, SHEAVE_Z + GEAR), wide, RED), side("gears_top", box(-1080, SHEAVE_Z - GEAR, -920, SHEAVE_Z + GEAR), wide, RED),
    // Brackets out from the channel. The corner one is in two, with the shaft up between.
    side("bracket_top", box(-1080, top + 160, -920, SHEAVE_Z - GEAR), [1560, x + GEAR], TOWER),
    side("bracket_corner", box(-2000, top + 160, -1960, SHEAVE_Z - GEAR), [1510, x + GEAR], TOWER),
    plan("steady", { corners: box(1540, -2100, 1760, -1930).corners, hole: { at: [x, y], r: 23.5 } }, [4400, 4440], TOWER, { repeat: row("z", 2, 2400) }),
  ];
}

const LEVER = { x: -780, near: -2250, far: 6950, pivot: DECK + 770, tip: DECK + 1150, lean: 28 } as const;
/** What a lever stands on. Its arm turns between two cheeks. */
const leverPost = (id: string, y: number): Solid[] => {
  const { x, pivot } = LEVER;
  return [
    plan(`${id}_post`, box(x - 70, y - 70, x + 70, y + 70), [DECK, pivot - 40], RED), plan(`${id}_post_foot`, box(x - 110, y - 110, x + 110, y + 110), [DECK, DECK + 15], DARK, { fine: true }),
    side(`${id}_cheek`, { corners: box(y - 60, pivot - 40, y + 60, pivot + 40).corners, hole: { at: [y, pivot], r: 11.5 } }, both(19, 40, x), DARK),
  ];
};
const leverArm = (id: string, y: number): Solid[] => {
  const { x, pivot, tip } = LEVER;
  return [
    side(`${id}_hub`, { at: [y, pivot], r: 30 }, [x - 17, x + 17], STEEL), side(`${id}_pin`, { at: [y, pivot], r: 10 }, [x - 50, x + 50], CHROME, { fine: true }),
    side(`${id}_arm`, box(y - 13, pivot, y + 13, tip), [x - 13, x + 13], STEEL), side(`${id}_knob`, { at: [y, tip], r: 30 }, [x - 30, x + 30], LAMP, { fine: true }),
  ];
};

/** Heights from the hinge. */
const up = (z: number) => HINGE[1] + z;
function leaf(): Solid[] {
  const RAIL_X = both(895, 935), POSTS = row("y", 7, 945), BAYS = row("y", 6, 950);
  return [
    // Two girders, shallower toward the far end.
    side("girder_low", poly([95, up(-300)], [6080, up(-220)], [6080, up(-200)], [95, up(-280)]), both(780, 910), RED),
    side("girder_web", poly([95, up(-290)], [6080, up(-210)], [6080, up(10)], [95, up(10)]), both(838, 852), RED),
    side("girder_top", box(95, up(0), 6080, up(20)), both(780, 910), RED),
    side("stiffener", box(545, up(-215), 555, up(10)), both(790, 900), RED, { repeat: BAYS, fine: true }),
    side("cross_beam", box(500, up(-180), 600, up(-20)), [-845, 845], RED, { repeat: BAYS }),
    side("hinge_beam", box(95, up(-200), 195, up(20)), [-845, 845], RED),
    side("nose_beam", box(6020, up(-190), 6080, up(20)), [-845, 845], RED),
    ...[-1, 1].map((s) => plan(`wind_brace_${s < 0 ? 1 : 2}`, { corners: s < 0 ? [[-838, 195], [-758, 195], [838, 5800], [758, 5800]] : [[758, 195], [838, 195], [-758, 5800], [-838, 5800]] }, [up(-120 + 12 * s), up(-110 + 12 * s)], RED)),
    side("plank", box(88, up(20), 324, up(80)), [-950, 950], OAK, { repeat: row("y", 25, 240) }),
    // The hinge's half that moves.
    side("leaf_knuckle", { at: HINGE, r: KNUCKLE.r, hole: 36 }, knuckles(1), RED), side("leaf_strap", box(62, up(-28), 100, up(28)), knuckles(1), RED, { fine: true }),
    side("leaf_post", box(250, up(80), 290, up(RAIL_HIGH + 60)), both(898, 932), WHITE, { repeat: POSTS }),
    side("leaf_rail", box(230, up(RAIL_HIGH + 40), 5980, up(RAIL_HIGH + 80)), RAIL_X, WHITE), side("leaf_mid", box(250, up(600), 5960, up(630)), both(900, 930), WHITE),
    side("leaf_toe", box(230, up(80), 5980, up(180)), both(910, 922), WHITE, { fine: true }),
    // The arms out to the ropes, and the pins the ropes pull on.
    side("pull_arm", box(5800, up(-150), 5920, up(-20)), [-1470, 1470], RED),
    side("pull_lug", { corners: [[5880, up(-60)], [6035, up(-45)], [6035, up(45)], [5975, up(45)], [5880, up(-20)]] }, eachRope(34, 52), RED),
    side("pull_pin", { at: [LEAF, HINGE[1]], r: 20 }, aboutRopes(60), CHROME),
  ];
}

/** Both sheaves, on one axle across the tower. Their spokes and hubs show them turn. */
function sheaves(): Solid[] {
  const at: Point = [SHEAVE.y, SHEAVE_Z], { r } = SHEAVE;
  return [
    side("axle", { at, r: 45 }, [-1600, DRIVE.x - GEAR], CHROME),
    side("sheave_rim", { at, r: r - ROPE_R - 2, hole: 270 }, aboutRopes(21), YELLOW),
    side("sheave_flange", { at, r: r + 42, hole: 270 }, eachRope(21, 36), YELLOW),
    side("sheave_hub", { at, r: 95 }, aboutRopes(60), DARK),
    ...[0, 60, 120].map((deg, i) => side(`sheave_spoke_${i + 1}`, bar(at, 280, 30, deg), aboutRopes(15), YELLOW)),
  ];
}
/** A straight bar through a point, turned from level. */
function bar([y, z]: Point, half: number, thick: number, deg: number): Outline {
  const [c, s] = [Math.cos(deg * RAD), Math.sin(deg * RAD)];
  return { corners: ([[-half, -thick], [half, -thick], [half, thick], [-half, thick]] as const).map(([a, b]) => [y + a * c - b * s, z + a * s + b * c]) };
}

const ROPES: readonly Span[] = [[-ROPE_X, 0], [ROPE_X, 0]];
/** The two of something round a rope, along y or z. */
const onRopes = (id: string, on: "front" | "plan", v: number, r: number, along: Span, material: string, hole?: number): Solid[] => ROPES.map(([x], i) =>
  ({ id: `${id}_${i ? "right" : "left"}`, on, outline: { at: [x, v], r, ...(hole ? { hole } : {}) }, through: [along], material }));

/** The straight rope as it is drawn: level, along y from the top of the sheave. */
const LEVEL_Z = SHEAVE_Z + SHEAVE.r;
const lapR = (i: number) => ROPE_R - 0.25 * i;
function straightLap(i: number, id: string): Solid[] {
  const { count, each, eye, drawnMm } = LAPS.straight, from = SHEAVE.y + share(i, count) * (drawnMm - eye - each);
  return onRopes(`rope_${id}`, "front", LEVEL_Z, lapR(i), [from, from + each], ROPE);
}
function dropLap(i: number): Solid[] {
  const { count, each } = LAPS.drop, top = SHEAVE_Z - share(i, count) * (DROP_MM - each);
  return onRopes(`rope_drop_${i}`, "plan", WEIGHT.y, lapR(i), [top - each, top], ROPE);
}
/** Rope round the sheave, `from` to `to` degrees toward the back of it from its top. */
const arc = (id: string, r: number, along: Span): Solid[] => ROPES.map(([x], i) => turn(`rope_arc_${id}_${i ? "right" : "left"}`, { at: [x, LEVEL_Z], r }, along, ROPE));

function ropeEnd(): Solid[] {
  const eye = SHEAVE.y + LAPS.straight.drawnMm;
  return [
    ...straightLap(2, "end"),
    ...onRopes("eye_socket", "front", LEVEL_Z, 31, [eye - 330, eye - 60], STEEL, 19), ...onRopes("eye_neck", "front", LEVEL_Z, 25, [eye - 60, eye - 35], STEEL),
    side("eye_ring", { at: [eye, LEVEL_Z], r: 45, hole: 21.5 }, aboutRopes(26), STEEL),
  ];
}

/** Iron plates on a frame, with a slot down the middle for the rope to reach the hanger at the bottom. */
function weight(): Solid[] {
  const { y, bottom, high } = WEIGHT, halves = eachRope(30, 250), inner = eachRope(34, 238), deep = 300;
  const shoes = (id: string, from: number, to: number): Solid => side(id, box(from, bottom + 5, to, bottom + 105), eachRope(20, 50), CHROME, { repeat: row("z", 2, high - 110), fine: true });
  return [
    side("weight_base", box(y - deep, bottom, y + deep, bottom + WEIGHT.hanger), aboutRopes(250), STRIPES),
    side("weight_core", box(y - deep + 12, bottom + WEIGHT.hanger, y + deep - 12, bottom + high - 70), inner, DARK),
    side("weight_plate", box(y - deep, bottom + 65, y + deep, bottom + 135), halves, IRON, { repeat: row("z", 8, 83), fine: true }),
    side("weight_top", box(y - deep, bottom + high - 70, y + deep, bottom + high), halves, STRIPES),
    side("weight_strap", box(y - 60, bottom + high, y + 60, bottom + high + 12), eachRope(30, 230), CHROME, { fine: true }),
    shoes("shoe_front", y + deep - 5, y + deep + 85), shoes("shoe_back", y - deep - 85, y - deep + 5),
    ...onRopes("hanger", "plan", y, 28, [HANGER_Z, HANGER_Z + 160], STEEL, 19),
    ...dropLap(LAPS.drop.count - 1),
  ];
}

function handwheel(): Solid[] {
  const { y, wheelZ: z, wheelX, wheelR, x } = DRIVE, middle: Span = [wheelX[0] + 5, wheelX[1] - 5];
  return [
    side("wheel_shaft", { at: [y, z], r: 18 }, [wheelX[0] - 15, x - GEAR], CHROME), side("wheel_hub", { at: [y, z], r: 48 }, wheelX, DARK, { fine: true }),
    side("wheel_rim", { at: [y, z], r: wheelR, hole: wheelR - 30 }, wheelX, YELLOW),
    ...[0, 60, 120].map((deg, i) => side(`wheel_spoke_${i + 1}`, bar([y, z], wheelR - 20, 11, deg), middle, YELLOW, { fine: true })),
    side("wheel_handle", { at: [y, z + wheelR - 15], r: 15 }, [wheelX[0] - 110, wheelX[0]], DARK),
  ];
}
const coupling = (id: string, on: "plan" | "front", u: number, v: number, along: Span, repeat?: Solid["repeat"]): Solid => ({ id, on, outline: box(u - 38, v - 38, u + 38, v + 38), through: [along], material: YELLOW, fine: true, ...(repeat ? { repeat } : {}) });
const upShaft = (): Solid[] => [
  plan("up_shaft", { at: [DRIVE.x, DRIVE.y], r: 22 }, [DRIVE.wheelZ + GEAR, SHEAVE_Z - GEAR], CHROME), coupling("up_coupling", "plan", DRIVE.x, DRIVE.y, [2000, 2120], row("z", 4, 1700)),
];
const topShaft = (): Solid[] => [front("top_shaft", { at: [DRIVE.x, SHEAVE_Z], r: 22 }, [DRIVE.y + GEAR, -1080], CHROME), coupling("top_coupling", "front", DRIVE.x, SHEAVE_Z, [-1580, -1460])];

type Drawn = Pick<PartModel3, "sketches" | "profiles" | "features">;
interface Body { readonly id: string; readonly name: string; readonly solids: readonly Solid[] }

const PLANES = { side: "center_lr", front: "center_fb", plan: "base", turn: "sheave" } as const;
const solidIds = ({ id, through }: Solid): string[] => through.map((_, i) => (through.length === 1 ? id : through.length === 2 ? `${id}_${i ? "right" : "left"}` : `${id}_${i + 1}`));
const featureIds = (s: Solid): string[] => [...solidIds(s), ...(s.repeat ? [`${s.id}_row`] : [])];

function draw(solids: readonly Solid[]): Drawn {
  return {
    sketches: solids.map(({ id, on, outline }) => {
      const fixed: { id: string; u: number; v: number }[] = [], entities: PartModel3["sketches"][number]["entities"] = [];
      const circle = (edge: string, [u, v]: readonly [number, number], radius: number) => {
        const center = `${id}_${edge}_c`;
        fixed.push({ id: center, u, v });
        entities.push({ kind: "circle", id: `${id}_${edge}`, center, radius });
      };
      if ("r" in outline) {
        circle("edge", outline.at, outline.r);
        if (outline.hole) circle("bore", outline.at, outline.hole);
      } else {
        const { corners, hole } = outline;
        corners.forEach(([u, v], i) => {
          fixed.push({ id: `${id}_p${i}`, u, v });
          entities.push({ kind: "line", id: `${id}_e${i}`, a: `${id}_p${i}`, b: `${id}_p${(i + 1) % corners.length}` });
        });
        if (hole) circle("bore", hole.at, hole.r);
      }
      if (on === "turn") {
        fixed.push({ id: `${id}_a`, u: 0, v: SHEAVE_Z }, { id: `${id}_b`, u: 1000, v: SHEAVE_Z });
        entities.push({ kind: "line", id: `${id}_axis`, a: `${id}_a`, b: `${id}_b`, construction: true });
      }
      return { id, name: id, plane: PLANES[on], points: fixed, entities, constraints: fixed.map(({ id: point, u, v }) => ({ kind: "fix" as const, point, u, v })) };
    }),
    profiles: solids.map(({ id, outline }) => ({
      id: `${id}_outline`, name: id, sketch: id, outer: { edges: "r" in outline ? [`${id}_edge`] : outline.corners.map((_, i) => `${id}_e${i}`) },
      ...(outline.hole ? { holes: [{ edges: [`${id}_bore`] }] } : {}),
    })),
    features: solids.flatMap((s): PartModel3["features"] => {
      const ids = solidIds(s);
      return [
        ...ids.map((id, i): PartModel3["features"][number] => {
          const [from, to] = s.through[i] ?? [0, 0];
          const shared = { id, name: id, operation: "join" as const, profile: `${s.id}_outline`, material: s.material, ...(s.fine || SPECKS.test(s.id) ? { visibility: ["fine" as const] } : {}) };
          if (s.on === "turn") return { ...shared, kind: "revolve", axis: `${s.id}_axis`, startAngle: from, endAngle: to };
          // The front plane looks along -y.
          return { ...shared, kind: "extrude", ...(s.on === "front" ? { start: -to, end: -from } : { start: from, end: to }) };
        }),
        ...(s.repeat ? [{ kind: "pattern" as const, id: `${s.id}_row`, name: `${s.id} row`, features: ids, arrangement: { kind: "linear" as const, axis: s.repeat.along, count: s.repeat.count, spacing: s.repeat.every } }] : []),
      ];
    }),
  };
}

type Joint = PartModel3["joints"][number];
const turns = (id: string, name: string, parent: string, child: string, [x, y, z]: readonly [number, number, number], along: "x" | "y" | "z", formula: string): Joint =>
  ({ kind: "revolute", id, name, parent, child, axis: { at: { x, y, z }, along }, value: { formula } });
const slides = (id: string, name: string, parent: string, child: string, along: "y" | "z", formula: string): Joint =>
  ({ kind: "prismatic", id, name, parent, child, axis: { at: { x: 0, y: 0, z: 0 }, along }, value: { formula } });

/**
 * Both ways. A lever sends the signal that `bridge` answers, and `bridge` takes the move over: a walk lets what a hand moves
 * go through that person, and what a signal moves stops for everyone.
 */
const MOVE = { signal: "link", seconds: 14, states: [{ name: "Down", action: "Lower the bridge", values: { raise: 0 } }, { name: "Up", action: "Raise the bridge", values: { raise: TOP_DEG } }] };
const lever = (id: string, y: number) => ({
  id, name: "Bridge", trigger: "use", body: id,
  grip: { kind: "lever", at: [LEVER.x, y, LEVER.tip - 60] as [number, number, number], out: [0, -1, 0] as [number, number, number], along: [0, 0, 1] as [number, number, number], thicknessMm: 26 }, ...MOVE,
});
/** Both levers lean with the leaf, so they say where it is however it got there: by the far lever, or by the handwheel. */
const LEAN = `${LEVER.lean} - ${2 * LEVER.lean} * raise / ${TOP_DEG}`;

/**
 * A small bascule bridge: a 6 m leaf on a hinge, two ropes from its far end over sheaves on a tower, and a weight on each
 * that comes down as the leaf goes up. Two banks with ramps, and water between, so there is something to cross.
 */
export function bigMoverCounterweightBridgeType(): PartTypeDefinition {
  const drops = Array.from({ length: LAPS.drop.count - 2 }, (_, i) => i + 1);
  const fixed: readonly Solid[] = [...banks(), ...tower(), ...leverPost("near_lever", LEVER.near), ...leverPost("far_lever", LEVER.far), ...arc("still", ROPE_R - 0.5, [-35, 90]), ...dropLap(0)];
  const bodies: readonly Body[] = [
    { id: "leaf", name: "Leaf", solids: leaf() },
    { id: "sheaves", name: "Sheaves and axle", solids: sheaves() },
    { id: "rope_fall", name: "Rope off the sheave", solids: [...straightLap(0, "fall"), ...arc("fall", ROPE_R, [0, 40])] },
    { id: "rope_middle", name: "Rope", solids: straightLap(1, "middle") },
    { id: "rope_end", name: "Rope and its eye", solids: ropeEnd() },
    ...drops.map((i) => ({ id: `rope_drop_${i}`, name: "Rope to the weight", solids: dropLap(i) })),
    { id: "weight", name: "Counterweight", solids: weight() },
    { id: "handwheel", name: "Handwheel", solids: handwheel() },
    { id: "up_shaft", name: "Shaft up the tower", solids: upShaft() },
    { id: "top_shaft", name: "Shaft along the top", solids: topShaft() },
    { id: "lever_near", name: "Near lever", solids: leverArm("near_lever", LEVER.near) },
    { id: "lever_far", name: "Far lever", solids: leverArm("far_lever", LEVER.far) },
  ];
  const { sketches, profiles, features } = draw([...fixed, ...bodies.flatMap(({ solids }) => solids)]);
  const { straight, drop } = LAPS, slid = `${STRAIGHT} - ${straight.drawnMm}`;
  const eye = { x: ROPE_X, y: SHEAVE.y + straight.drawnMm, z: LEVEL_Z }, axle = [0, SHEAVE.y, SHEAVE_Z] as const;
  return partDefinition("Big movers", {
    typeName: "Counterweight bridge", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], materials: [...MATERIALS],
    source: { kind: "builtin", libraryVersion: "big-movers-1" },
    instanceParams: [
      { name: "raise", label: "Leaf raised", kind: "angle", min: 0, max: TOP_DEG, default: 0 },
      { name: "link", label: "Works with", kind: "text", default: "counterweight bridge" },
    ],
    interactions: [
      lever("lever_near", LEVER.near), lever("lever_far", LEVER.far),
      { id: "bridge", name: "Bridge", trigger: "signal", ...MOVE },
      {
        id: "wheel", name: "Handwheel", trigger: "use", body: "handwheel", seconds: 0.8, level: { param: "raise", min: 0, max: TOP_DEG, step: 5, start: 0, unit: "°" },
        grip: { kind: "bar", at: [DRIVE.wheelX[0] - 55, DRIVE.y, DRIVE.wheelZ + DRIVE.wheelR - 15], out: [0, 0, 1], along: [1, 0, 0], thicknessMm: 30 },
      },
    ],
    model: {
      schema: 3, id: "counterweight_bridge", referencePlanes: [{ id: "sheave", name: "Middle of the sheaves", axis: "y", offset: SHEAVE.y }], symbols: [], planDisplay: "model", types: [],
      sketches, profiles, features, bodies: bodies.map(({ id, name, solids }) => ({ id, name, features: solids.flatMap(featureIds) })),
      joints: [
        turns("hinge", "Leaf hinge", GROUND_BODY, "leaf", [0, ...HINGE], "x", "raise"),
        turns("axle", "Sheave axle", GROUND_BODY, "sheaves", axle, "x", ROLLED),
        // Drawn level, off the top of the sheave. It swings round the sheave's middle, so it always leaves square to its radius.
        turns("rope_fall", "Where the rope leaves the sheave", GROUND_BODY, "rope_fall", axle, "x", `${TOUCH} - 90`),
        slides("rope_middle", "Rope, half its travel", "rope_fall", "rope_middle", "y", `(${slid}) / 2`),
        slides("rope_end", "Rope, all its travel", "rope_fall", "rope_end", "y", slid),
        ...drops.map((i) => slides(`rope_drop_${i}`, `Rope, ${i} of ${drop.count - 1} of the weight's travel`, GROUND_BODY, `rope_drop_${i}`, "z", `-${DOWN} * ${share(i, drop.count)}`)),
        slides("weight", "Weight on its rails", GROUND_BODY, "weight", "z", `-${DOWN}`),
        turns("handwheel", "Handwheel shaft", GROUND_BODY, "handwheel", [0, DRIVE.y, DRIVE.wheelZ], "x", `${RATIO.wheel} * ${ROLLED}`),
        turns("up_shaft", "Shaft up the tower", GROUND_BODY, "up_shaft", [DRIVE.x, DRIVE.y, 0], "z", `${RATIO.shaft} * ${ROLLED}`),
        turns("top_shaft", "Shaft along the top", GROUND_BODY, "top_shaft", [DRIVE.x, 0, SHEAVE_Z], "y", `${RATIO.shaft} * ${ROLLED}`),
        turns("lever_near", "Near lever pivot", GROUND_BODY, "lever_near", [0, LEVER.near, LEVER.pivot], "x", LEAN),
        turns("lever_far", "Far lever pivot", GROUND_BODY, "lever_far", [0, LEVER.far, LEVER.pivot], "x", LEAN),
      ],
      // Nothing here moves a joint. It says when a rope has come off the pin it should be on.
      closures: [{ kind: "coincident", id: "rope_eye", name: "Rope eye", a: { body: "rope_end", at: eye }, b: { body: "leaf", at: { x: ROPE_X, y: LEAF, z: HINGE[1] } } }],
    },
  });
}

/** What a sheet needs to place the bridge and say what it does. Lengths in millimeters, angles in degrees. */
export const BIG_MOVER_COUNTERWEIGHT_BRIDGE = {
  typeId: "showcase-big-mover-counterweight-bridge-type",
  /** In the part's own frame, x then y, with the leaf anywhere. The way over runs along y. */
  footprint: { min: [-2700, BANK.near[0] - BANK.ramp], max: [2700, BANK.far[1] + BANK.ramp] },
  heightMm: SHEAVE_Z + SHEAVE.r + 42,
  controls: [{ name: "Leaf raised", param: "raise", min: 0, max: TOP_DEG }],
  /** The text parameter that says which switches work it, and what it is until a placed one says otherwise. */
  link: { param: "link", value: "counterweight bridge" },
  leafMm: LEAF,
  deckMm: DECK,
  ropeLengthMm: ROPE_MM,
  weight: { hangerMm: HANGER_Z, bottomMm: WEIGHT.bottom, bufferMm: WEIGHT.buffer, travelMm: dropMm(TOP_DEG) - DROP_MM },
} as const;
