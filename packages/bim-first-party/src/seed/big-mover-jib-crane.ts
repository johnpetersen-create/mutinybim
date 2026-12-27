// SPDX-License-Identifier: Apache-2.0
import { GROUND_BODY, partDefinition, type PartMaterial, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";

// A made-up luffing jib crane on a pedestal. Part frame: x across, y ahead, z up, the slew centre at 0, 0. Everything is
// drawn with the jib level and straight ahead and every joint at 0, a pose for drawing that the controls can't reach.
type Point = readonly [u: number, v: number];
type Span = readonly [from: number, to: number];
interface Circle { readonly at: Point; readonly r: number }

/** The jib's hinge, the luff cylinder's foot on the house, and the head's pin: y and z. */
const HEEL: Point = [900, 5600], FOOT: Point = [1600, 4500];
const JIB = 10_000;
/** The lug the cylinder pushes, along the jib from its heel and square to it. */
const LUG: Point = [4000, -800];
/** The middle of the rope as it goes round the head's sheave, and on the drum. */
const SHEAVE = 280, DRUM = 260;
/** The hook's seat never comes nearer the head's pin than this. */
const NEAREST = 2700;
/** From the block's own sheave down to the hook's seat. */
const BLOCK = 700;
/** The rope is eight straight lengths that slide over each other as it pays out: a drawn shape can't stretch. */
const ROPE = { x: 110, r: 16, lengths: 8, each: 1950 } as const;
const TIRE = 500;

const CONTROLS = {
  luff: { label: "Luff", kind: "angle", min: 10, max: 75, start: 50, perSecond: 6 },
  slew: { label: "Slew", kind: "angle", min: -180, max: 180, start: 0, perSecond: 15 },
  hook: { label: "Hook height", kind: "length", min: 500, max: 10_000, start: 2500, perSecond: 1200 },
} as const;

const alongJib = (y: number, z: number): Point => [HEEL[0] + y, HEEL[1] + z];
const HEAD = alongJib(JIB, 0), EYE = alongJib(...LUG), DRUM_AT = alongJib(1700, SHEAVE - DRUM), ROPE_Y = HEAD[0] + SHEAVE;
const DIAL = alongJib(1250, 150);

const paint = (word: string, name: string, color: string, more: Partial<PartMaterial> = {}): PartMaterial => ({ id: `part.${word}`, name, color, roughness: 0.5, ...more });
const JIB_RED = "part.jib", WHITE = "part.white", HOUSE = "part.house", DARK = "part.dark", STEEL = "part.steel", CHROME = "part.chrome", CABLE = "part.cable", RUBBER = "part.rubber", CONCRETE = "part.concrete", GLASS = "part.glass", SEAT = "part.seat", LAMP = "part.lamp", BEACON = "part.beacon", STRIPES = "part.stripes", YELLOW = "part.yellow";
const MATERIALS: readonly PartMaterial[] = [
  paint("jib", "Jib red", "#d13a1c", { roughness: 0.42, clearcoat: 0.4, clearcoatRoughness: 0.3 }),
  paint("white", "Pedestal white", "#e9ebe8", { roughness: 0.45 }),
  paint("house", "House blue", "#1f4b73", { roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.3 }),
  paint("dark", "Charcoal paint", "#2b2f34", { roughness: 0.6 }),
  paint("steel", "Plain steel", "#8b929a", { metalness: 0.7, roughness: 0.42 }),
  paint("chrome", "Hard chrome", "#e6ebf0", { metalness: 0.95, roughness: 0.12 }),
  paint("cable", "Wire rope", "#4a4d50", { metalness: 0.5, roughness: 0.65 }),
  paint("rubber", "Tire rubber", "#191a1c", { roughness: 0.9 }),
  paint("concrete", "Ballast concrete", "#a8a69e", { roughness: 0.95 }),
  paint("glass", "Cab glass", "#a9c8d8", { roughness: 0.06, opacity: 0.16 }),
  paint("seat", "Black vinyl", "#17191c", { roughness: 0.8 }),
  paint("lamp", "Work lamp", "#fdf6dc", { roughness: 0.2 }),
  paint("beacon", "Red beacon", "#ff2a1f", { roughness: 0.2, clearcoat: 0.8 }),
  paint("yellow", "Safety yellow", "#f4b81a", { roughness: 0.45 }),
  // Seen from behind.
  paint("stripes", "Counterweight, striped", "#2b2f34", { textures: { fit: "once", faces: ["right"], paint: { color: {
    width: 1024, height: 768, marks: [{ kind: "repeat", dx: 256, dy: 0, columns: 9, rows: 1, marks: [{ kind: "path", closed: true, points: [-768, 768, -640, 768, 128, 0, 0, 0], fill: "#f4b81a" }] }],
  } } } }),
];

/** One outline drawn once and pushed straight through each of its spans. */
interface Solid {
  readonly id: string;
  /** `side`: y and z, pushed along x. `front`: x and z, pushed along y. `plan`: x and y, pushed up. */
  readonly on: "side" | "front" | "plan";
  readonly outline: readonly Point[] | Circle;
  readonly holes?: readonly Circle[];
  readonly through: readonly Span[];
  readonly material: string;
  /** More of it: evenly round the slew centre, or one over another. */
  readonly repeat?: { readonly round: number } | { readonly up: number; readonly apart: number };
}
type More = Pick<Solid, "holes" | "repeat">;
/** Too small to print: a sheet's coarse view leaves these out, and a walk shows them. */
const SPECKS = /^(rim|hub|axle)_|rung|rail_post|bolt|gusset|platform_bracket|toe_board|rail_mid|column_(foot|band)|ladder_stay|ring_gear|slew_ring|louver|exhaust|seat|armrest|lever_|cab_(sill|lamp|roof_glass|side_glass|beam)|cheek_brace|_(eye|cap|pin|gland|port|hub|axle|shaft|lamp|beacon|bearing|motor|nut|pipe|latch|flange)(_|$)|^sheave|^drum|^dial|^hand|^piston|^rope_run|^barrel_neck|^block_(sheave|cheek|foot)|^root_(cross|strut)|^head_cross|^winch/;

const isSpan = (s: Span | readonly Span[]): s is Span => typeof s[0] === "number";
const pushed = (on: Solid["on"]) => (id: string, outline: Solid["outline"], through: Span | readonly Span[], material: string, more: More = {}): Solid => ({ id, on, outline, through: isSpan(through) ? [through] : through, material, ...more });
const side = pushed("side"), front = pushed("front"), plan = pushed("plan");
const box = (u0: number, v0: number, u1: number, v1: number): Point[] => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
const round = (at: Point, r: number): Circle => ({ at, r });
/** The same on the left and on the right of `middle`. */
const both = (from: number, to: number, middle = 0): readonly Span[] => [[middle - to, middle - from], [middle + from, middle + to]];
const from = ([u, v]: Point, r: number, degrees: number): Point => [u + r * Math.cos((degrees * Math.PI) / 180), v + r * Math.sin((degrees * Math.PI) / 180)];
const every = (count: number, r: number, at: Point, hole: number): Circle[] => Array.from({ length: count }, (_, i) => round(from(at, r, (360 / count) * i), hole));

/** Part of a ring. */
function arc(at: Point, inside: number, outside: number, start: number, end: number, step = 10): Point[] {
  const angles = Array.from({ length: Math.round((end - start) / step) + 1 }, (_, i) => start + step * i);
  return [...angles.map((a) => from(at, outside, a)), ...angles.reverse().map((a) => from(at, inside, a))];
}

/** One flat bar bent back and forth from point to point: the lacing of a lattice. */
function lacing(points: readonly Point[], width: number): Point[] {
  const edge = (half: number) => points.map((p, i): Point => {
    const normals = [[points[i - 1], p], [p, points[i + 1]]].flatMap(([a, b]): Point[] => {
      if (!a || !b) return [];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [[-(b[1] - a[1]) / long, (b[0] - a[0]) / long]];
    });
    const [m, n] = [normals[0] ?? [0, 0], normals.at(-1) ?? [0, 0]];
    const share = half / (1 + m[0] * n[0] + m[1] * n[1]);
    return [p[0] + (m[0] + n[0]) * share, p[1] + (m[1] + n[1]) * share];
  });
  return [...edge(width / 2), ...edge(-width / 2).reverse()];
}

const WHEEL = { x: 1600, y: 1600, half: 190 } as const;
const ENDS = [["front", 1], ["rear", -1]] as const, SIDES = [["left", -1], ["right", 1]] as const;

/** The forks the wheels turn in. The front pair steer; the rear pair are welded to the frame. */
const forks = (end: string, y: number): Solid[] => [
  side(`fork_${end}`, box(y - 85, 400, y + 85, 1012), [-1, 1].flatMap((s) => both(210, 245, s * WHEEL.x)), DARK),
  plan(`fork_top_${end}`, box(-WHEEL.x - 245, y - 150, -WHEEL.x + 245, y + 150), [1010, 1050], DARK),
  plan(`fork_top_${end}_2`, box(WHEEL.x - 245, y - 150, WHEEL.x + 245, y + 150), [1010, 1050], DARK),
  side(`axle_${end}`, round([y, TIRE], 60), [-1, 1].map((s): Span => [s * WHEEL.x - 260, s * WHEEL.x + 260]), CHROME),
];
const wheel = (end: string, y: number): Solid[] => {
  const at: Point = [y, TIRE], across = (half: number) => [-1, 1].map((s): Span => [s * WHEEL.x - half, s * WHEEL.x + half]);
  return [
    side(`tire_${end}`, round(at, TIRE), across(WHEEL.half), RUBBER, { holes: [round(at, 300)] }),
    side(`rim_${end}`, round(at, 300), across(150), WHITE, { holes: [round(at, 62), ...every(6, 190, at, 48)] }),
    side(`hub_${end}`, round(at, 120), across(180), YELLOW, { holes: [round(at, 62)] }),
  ];
};

/** What stays on the floor: a ballasted frame, the pedestal, its ladder and its platform. */
function base(): Solid[] {
  const upright: Point = [0, 0];
  return [
    side("frame", [[-2000, 640], [2000, 640], [2250, 800], [2250, 1120], [-2250, 1120], [-2250, 800]], [-1000, 1000], DARK),
    side("frame_band", box(-2256, 960, 2256, 1040), [-1006, 1006], YELLOW),
    side("wheel_beam", [[1430, 1074], [1770, 1074], [1770, 1160], [1430, 1160]], [-1800, 1800], DARK),
    side("wheel_beam_rear", [[-1770, 1048], [-1430, 1048], [-1430, 1160], [-1770, 1160]], [-1800, 1800], DARK),
    side("ballast_front", box(1240, 1160, 2160, 1640), [-900, 900], CONCRETE),
    side("ballast_rear", box(-2160, 1160, -1240, 1640), [-900, 900], CONCRETE),
    plan("column_foot", round(upright, 1060), [1120, 1180], WHITE),
    plan("foot_bolt", round(from(upright, 960, 22.5), 28), [1180, 1230], STEEL, { repeat: { round: 16 } }),
    side("gusset", [[740, 1180], [1030, 1180], [1030, 1230], [780, 2050], [740, 2050]], [-14, 14], WHITE, { repeat: { round: 8 } }),
    plan("column", round(upright, 750), [1180, 3900], WHITE),
    plan("column_band", round(upright, 762), [[3420, 3480], [3560, 3620]], JIB_RED),
    // The platform, its rail open where the ladder comes up. It is 2,180 under the deck that turns over it and 1,780 under the slew ring, so there is room to stand.
    side("platform_bracket", [[740, 1660], [1300, 2020], [1300, 2080], [740, 2080]], [-14, 14], WHITE, { repeat: { round: 8 } }),
    plan("platform", round(upright, 1380), [2080, 2120], STEEL, { holes: [round(upright, 740)] }),
    plan("toe_board", arc(upright, 1366, 1380, 200, 520), [2120, 2220], YELLOW),
    plan("rail_mid", arc(upright, 1336, 1364, 200, 520), [2550, 2580], YELLOW),
    plan("rail_top", arc(upright, 1330, 1370, 200, 520), [3010, 3050], YELLOW),
    ...Array.from({ length: 9 }, (_, i) => plan(`rail_post_${i + 1}`, round(from(upright, 1350, 200 + 40 * i), 18), [2120, 3010], YELLOW)),
    plan("ladder_rail", box(-1465, 210, -1415, 235), [200, 3050], YELLOW),
    plan("ladder_rail_2", box(-1465, -235, -1415, -210), [200, 3050], YELLOW),
    front("rung", round([-1440, 300], 14), [-210, 210], YELLOW, { repeat: { up: 7, apart: 300 } }),
    plan("ladder_stay", box(-1420, 212, -990, 232), [[860, 900], [2085, 2115]], DARK),
    plan("ladder_stay_2", box(-1420, -232, -990, -212), [[860, 900], [2085, 2115]], DARK),
    plan("slew_ring", round(upright, 900), [3900, 4040], STEEL),
    plan("ring_bolt", round(from(upright, 850, 0), 20), [4040, 4066], DARK, { repeat: { round: 24 } }),
  ];
}

const CAB = { x: [-1950, -850], seat: -1400, floor: 4560 } as const;
const LEVERS = { left: CAB.seat - 305, right: CAB.seat + 305, y: 920 } as const;

/** The operator's cab, on the left so the jib goes up beside it. */
function cab(): Solid[] {
  const [left, right] = CAB.x, wide: Span = [left, right], inner: Span = [left + 60, right - 60], posts: readonly Span[] = [[left, left + 60], [right - 60, right]];
  const at = (x: number) => both(x, x + 60, CAB.seat);
  return [
    side("cab_floor", box(150, 4500, 1500, CAB.floor), wide, DARK),
    side("cab_beam", box(300, 4340, 1100, 4500), [-1850, -1200], DARK),
    side("cab_front_post", [[1450, CAB.floor], [1500, CAB.floor], [1750, 5400], [1600, 6480], [1550, 6480], [1696, 5400]], posts, DARK),
    side("cab_back_post", box(150, CAB.floor, 210, 6480), posts, DARK),
    side("cab_side", [[210, CAB.floor], [1450, CAB.floor], [1584, 5020], [210, 5020]], [[left, left + 25], [right - 25, right]], HOUSE),
    side("cab_side_glass", [[210, 5020], [1584, 5020], [1696, 5400], [1550, 6480], [210, 6480]], [[left + 15, left + 25], [right - 25, right - 15]], GLASS),
    side("cab_low_glass", [[1476, CAB.floor], [1488, CAB.floor], [1738, 5400], [1726, 5400]], inner, GLASS),
    side("cab_front_glass", [[1726, 5400], [1738, 5400], [1588, 6480], [1576, 6480]], inner, GLASS),
    side("cab_sill", box(1690, 5380, 1748, 5420), inner, DARK),
    side("cab_back", box(150, CAB.floor, 180, 5400), inner, HOUSE),
    side("cab_back_glass", box(160, 5400, 170, 6480), inner, GLASS),
    // Glass over the front half, so the driver sees the jib's head.
    side("cab_roof", [[110, 6480], [760, 6480], [760, 6560], [150, 6560]], [left - 30, right + 30], WHITE),
    side("cab_roof_rail", box(760, 6480, 1640, 6540), [[left - 30, left + 60], [right - 60, right + 30]], WHITE), side("cab_roof_front", box(1570, 6480, 1640, 6540), inner, WHITE),
    side("cab_roof_glass", box(760, 6500, 1570, 6512), inner, GLASS),
    side("cab_lamp", box(1560, 6540, 1640, 6650), [[-1900, -1740], [-1060, -900]], LAMP),
    side("seat", box(480, 4860, 900, 5010), [CAB.seat - 250, CAB.seat + 250], SEAT),
    side("seat_foot", box(560, CAB.floor, 800, 4860), [CAB.seat - 130, CAB.seat + 130], DARK),
    side("seat_back", [[470, 5010], [580, 5010], [540, 5620], [470, 5620]], [CAB.seat - 230, CAB.seat + 230], SEAT),
    side("armrest", box(560, 5120, 960, 5180), at(275), SEAT),
    side("armrest_post", box(700, CAB.floor, 780, 5120), at(275), DARK),
    plan("lever_left", round([LEVERS.left, LEVERS.y], 13), [5180, 5340], CHROME),
    plan("lever_right", round([LEVERS.right, LEVERS.y], 13), [5180, 5340], CHROME),
  ];
}

/** What turns on the pedestal. */
function house(): Solid[] {
  // Teeth round the slew ring, so the turning shows from the platform.
  const teeth = Array.from({ length: 48 }, (_, i) => [[748, -2.4], [776, -1.4], [776, 1.4], [748, 2.4]].map(([r = 0, off = 0]) => from([0, 0], r, 7.5 * i + off))).flat();
  return [
    plan("ring_gear", teeth, [4048, 4200], STEEL), plan("turntable", round([0, 0], 980), [4200, 4300], DARK),
    side("deck", box(-2400, 4300, 1250, 4500), [-1200, 1200], DARK), side("deck_band", box(-2380, 4370, 1256, 4430), [-1206, 1206], YELLOW),
    side("engine_house", [[-2380, 4500], [-420, 4500], [-420, 5950], [-720, 6200], [-2380, 6200]], [-1080, 1080], HOUSE),
    ...Array.from({ length: 7 }, (_, i) => side(`louver_${i + 1}`, box(-1500, 5080 + 90 * i, -700, 5130 + 90 * i), both(1075, 1092), DARK)),
    side("engine_door", box(-2230, 4560, -1640, 5900), both(1075, 1090), WHITE),
    side("counterweight", [[-3000, 4300], [-2400, 4300], [-2400, 5900], [-3100, 5700], [-3100, 4400]], [-1150, 1150], STRIPES),
    plan("exhaust", round([720, -1900], 70), [6200, 6900], STEEL), plan("exhaust_cap", round([720, -1900], 95), [6900, 6930], DARK),
    side("roof_post", box(-2340, 6200, -2300, 6700), both(1010, 1050), YELLOW), side("roof_post_2", box(-800, 6200, -760, 6700), both(1010, 1050), YELLOW),
    side("roof_rail", box(-2340, 6700, -760, 6740), both(1010, 1050), YELLOW), side("roof_rail_rear", box(-2340, 6700, -2300, 6740), [-1010, 1010], YELLOW),
    // What the jib hinges on, held back to the house.
    side("cheek", [[480, 4500], [1240, 4500], [1070, 5700], [1000, 5790], [800, 5790], [730, 5700]], both(540, 600), HOUSE),
    side("cheek_brace", [[-430, 5300], [-430, 5460], [740, 5700], [710, 5560]], both(540, 600), HOUSE),
    side("heel_pin", round(HEEL, 85), both(370, 640), CHROME), side("heel_cap", round(HEEL, 130), both(600, 630), YELLOW),
    // What the luff cylinder stands on.
    side("foot_bracket", [[1150, 4300], [1660, 4300], [1750, 4420], [1750, 4560], [1680, 4650], [1150, 4650]], both(110, 160), DARK),
    side("foot_pin", round(FOOT, 80), [-190, 190], CHROME), side("foot_cap", round(FOOT, 115), both(160, 185), YELLOW),
    ...cab(),
  ];
}

/** Two chords a side, tapering to the heel, with the winch between them. */
function jibRoot(): Solid[] {
  const p = alongJib, chord = both(390, 510);
  const mirrored = (id: string, corners: readonly Point[], through: readonly Span[], material: string): Solid[] =>
    [1, -1].map((s) => side(`${id}_${s > 0 ? "top" : "low"}`, corners.map(([y, z]) => p(y, s * z)), through, material));
  const dial = Array.from({ length: 6 }, (_, i) => -90 - 15 * i);
  return [
    side("heel_eye", round(HEEL, 175), chord, JIB_RED, { holes: [round(HEEL, 87)] }),
    ...mirrored("root_chord", [[104, 20], [2500, 390], [2500, 510], [60, 165]], chord, JIB_RED),
    side("root_post", box(...p(920, -215), ...p(1000, 215)), both(420, 480), JIB_RED), side("root_post_2", box(...p(2380, -400), ...p(2460, 400)), both(420, 480), JIB_RED),
    side("root_tie", round(p(780, 0), 55), [-440, 440], JIB_RED), side("root_strut", box(...p(740, -50), ...p(960, 50)), both(420, 480), JIB_RED),
    side("root_cross", round(p(2420, -450), 45), [-440, 440], JIB_RED), side("root_cross_top", round(p(2420, 450), 45), [-440, 440], JIB_RED),
    side("drum_bearing", [p(1440, -290), p(1960, -330), p(1960, 330), p(1440, 290)], both(300, 330), DARK, { holes: [round(DRUM_AT, 52)] }),
    side("drum_mount", box(...p(1480, 240), ...p(1920, 300)), both(330, 420), DARK), side("drum_mount_low", box(...p(1480, -300), ...p(1920, -240)), both(330, 420), DARK),
    side("winch_motor", round(DRUM_AT, 150), [330, 860], YELLOW, { holes: [round(DRUM_AT, 52)] }), side("winch_motor_cap", round(DRUM_AT, 110), [860, 900], DARK),
    front("rope_run_root", round([ROPE.x, HEAD[1] + SHEAVE], ROPE.r), [DRUM_AT[0], p(2500, 0)[0]], CABLE), front("rope_run_root_2", round([-ROPE.x, HEAD[1] + SHEAVE], ROPE.r), [DRUM_AT[0], p(2500, 0)[0]], CABLE),
    // A dial on the cab's side. Its hand hangs plumb, so it reads the luff: a mark every 15 degrees from 0.
    side("dial", [DIAL, ...Array.from({ length: 13 }, (_, i) => from(DIAL, 430, 177 + 8 * i))], [-528, -512], WHITE),
    ...dial.map((a, i) => side(`dial_mark_${i + 1}`, lacing([from(DIAL, 330, a), from(DIAL, 415, a)], 12), [-531, -528], DARK)),
    side("dial_pin", round(DIAL, 14), [-546, -528], CHROME),
  ];
}

/** The straight middle: four tubes laced on every side. */
function jibMid(): Solid[] {
  const [start, end, panels] = [2500, 8000, 6], long = (end - start) / panels, p = alongJib;
  const back = (low: number) => Array.from({ length: panels + 1 }, (_, i): Point => [Math.min(end - 40, Math.max(start + 40, start + long * i)), (i % 2 ? 1 : -1) * low]);
  const run: Span = [HEEL[0] + start, HEEL[0] + end];
  return [
    ...[450, -450].flatMap((x, i) => [450, -450].map((z, k) => front(`chord_${2 * i + k + 1}`, round([x, HEEL[1] + z], 60), run, JIB_RED))),
    side("lacing_side", lacing(back(450).map(([y, z]) => p(y, z)), 64), both(430, 470), JIB_RED),
    plan("lacing_flat", lacing(back(450).map(([y, x]): Point => [x, HEEL[0] + y]), 64), [[HEEL[1] - 470, HEEL[1] - 430], [HEEL[1] + 430, HEEL[1] + 470]], JIB_RED),
    front("rope_run_mid", round([ROPE.x, HEAD[1] + SHEAVE], ROPE.r), run, CABLE), front("rope_run_mid_2", round([-ROPE.x, HEAD[1] + SHEAVE], ROPE.r), run, CABLE),
    // Where the cylinder pushes.
    side("lug_beam", box(...p(3780, -530), ...p(4220, -390)), [-440, 440], JIB_RED),
    side("lug", [p(3790, -520), p(4210, -520), p(4130, -900), p(4050, -950), p(3950, -950), p(3870, -900)], both(122, 167), DARK),
    side("lug_pin", round(EYE, 70), [-200, 200], CHROME), side("lug_cap", round(EYE, 100), both(167, 194), YELLOW),
    side("jib_lamp", [p(6420, -560), p(6620, -560), p(6580, -510), p(6460, -510)], both(250, 440), LAMP), side("jib_lamp_beam", box(...p(6460, -510), ...p(6580, -430)), [-440, 440], DARK),
  ];
}

function jibHead(): Solid[] {
  const p = alongJib, plates = both(390, 510), run: Span = [HEEL[0] + 8000, HEAD[0]];
  return [
    side("head_chord", [p(8000, 390), p(8000, 510), p(9500, 270), p(9500, 150)], plates, WHITE), side("head_chord_low", [p(8000, -390), p(8000, -510), p(9500, -270), p(9500, -150)], plates, WHITE),
    side("head_lacing", lacing([p(8060, -440), p(8750, 320), p(9450, -200)], 64), both(430, 470), WHITE),
    side("head_plate", [p(9400, -270), p(9900, -210), p(10_190, -90), p(10_190, 90), p(9900, 210), p(9400, 270)], plates, WHITE),
    side("head_cross", round(p(8060, -450), 45), [-440, 440], WHITE), side("head_cross_top", round(p(8060, 450), 45), [-440, 440], WHITE), side("head_cross_2", round(p(9000, -290), 45), [-440, 440], WHITE),
    side("head_axle", round(HEAD, 60), [-540, 540], CHROME), side("head_axle_cap", round(HEAD, 95), both(510, 535), YELLOW),
    front("rope_run_head", round([ROPE.x, HEAD[1] + SHEAVE], ROPE.r), run, CABLE), front("rope_run_head_2", round([-ROPE.x, HEAD[1] + SHEAVE], ROPE.r), run, CABLE),
    plan("head_beacon", round([450, HEEL[0] + 9800], 34), [HEEL[1] + 215, HEEL[1] + 330], BEACON),
  ];
}

const ROPES: readonly Span[] = both(ROPE.x - 18, ROPE.x + 18);
const sheave = (): Solid[] => {
  const holes = [round(HEAD, 62), ...every(6, 175, HEAD, 45)];
  return [
    side("sheave", round(HEAD, SHEAVE - ROPE.r - 2), ROPES, STEEL, { holes }),
    side("sheave_flange", round(HEAD, 335), [-1, 1].flatMap((s) => both(18, 36, s * ROPE.x)), YELLOW, { holes }),
    side("sheave_hub", round(HEAD, 105), [-74, 74], STEEL, { holes: [round(HEAD, 62)] }),
  ];
};
const drum = (): Solid[] => [
  side("drum_rope", round(DRUM_AT, DRUM - ROPE.r - 2), both(28, 222), CABLE),
  side("drum_flange", round(DRUM_AT, 330), [[-242, -222], [-28, 28], [222, 242]], STEEL, { holes: every(8, 288, DRUM_AT, 24) }),
  side("drum_shaft", round(DRUM_AT, 50), [-336, 336], CHROME),
];
const dialHand = (): Solid[] => [
  side("hand_eye", round(DIAL, 32), [-542, -534], JIB_RED, { holes: [round(DIAL, 15)] }),
  side("hand", [[DIAL[0] - 14, DIAL[1] - 24], [DIAL[0] - 5, DIAL[1] - 405], [DIAL[0] + 5, DIAL[1] - 405], [DIAL[0] + 14, DIAL[1] - 24]], [-542, -534], JIB_RED),
];

/** Drawn level from its foot. The rod's eye is this far out. */
const CYLINDER = { drawn: 4200, bore: 170, rod: 115 } as const;
function luffBarrel(): Solid[] {
  const [y, z] = FOOT, middle: Point = [0, z];
  return [
    side("barrel_eye", round(FOOT, 170), [-95, 95], DARK, { holes: [round(FOOT, 82)] }), side("barrel_neck", box(y + 110, z - 100, y + 210, z + 100), [-95, 95], DARK),
    front("barrel_cap", round(middle, 215), [y + 200, y + 240], DARK), front("barrel_tube", round(middle, 205), [y + 240, y + 2840], YELLOW, { holes: [round(middle, CYLINDER.bore)] }),
    front("barrel_gland", round(middle, 220), [y + 2840, y + 2900], STEEL, { holes: [round(middle, CYLINDER.rod + 2)] }),
    front("barrel_pipe", round([0, z - 238], 20), [y + 330, y + 2780], STEEL), side("barrel_port", box(y + 300, z - 260, y + 370, z - 190), [-32, 32], DARK), side("barrel_port_2", box(y + 2740, z - 260, y + 2810, z - 190), [-32, 32], DARK),
  ];
}
function luffRod(): Solid[] {
  const [y, z] = FOOT, middle: Point = [0, z], eye: Point = [y + CYLINDER.drawn, z];
  return [
    front("piston", round(middle, CYLINDER.bore - 2), [y + 980, y + 1080], STEEL), front("rod_shaft", round(middle, CYLINDER.rod), [y + 1080, eye[0] - 95], CHROME),
    side("rod_eye", round(eye, 150), [-112, 112], DARK, { holes: [round(eye, 72)] }),
  ];
}

const ropeLength = (): Solid[] => [-1, 1].map((s) => plan(`rope_${s < 0 ? "left" : "right"}`, round([s * ROPE.x, ROPE_Y], ROPE.r), [HEAD[1] - ROPE.each, HEAD[1]], CABLE));

/** The block and its hook, as drawn as near the head as they come. */
function hook(): Solid[] {
  const seat = HEAD[1] - NEAREST, middle: Point = [ROPE_Y, seat + 90], [, turn] = [0, seat + BLOCK];
  const steps = Array.from({ length: 20 }, (_, i) => 90 + 15 * i);
  // Thickest under the load, thinnest at the tip.
  const thick = (a: number) => (a <= 270 ? 75 + (40 * (a - 90)) / 180 : 115 - (85 * (a - 270)) / 105);
  const bill = [...steps.map((a) => from(middle, 90 + thick(a), a)), ...[...steps].reverse().map((a) => from(middle, 90, a))];
  const across = (inside: number, outside: number) => both(inside, outside, ROPE_Y);
  return [
    front("block_sheave", round([0, turn], ROPE.x - ROPE.r - 2), [ROPE_Y - 18, ROPE_Y + 18], STEEL), front("block_flange", round([0, turn], 142), across(18, 28), STEEL),
    front("block_plate", [[-120, turn - 300], [120, turn - 300], [200, turn - 120], [200, turn + 90], [120, turn + 180], [-120, turn + 180], [-200, turn + 90], [-200, turn - 120]], across(30, 48), DARK),
    front("block_cheek", [[-105, turn - 280], [105, turn - 280], [185, turn - 115], [-185, turn - 115]], across(48, 105), YELLOW),
    front("block_cheek_top", [[-185, turn + 60], [185, turn + 60], [112, turn + 165], [-112, turn + 165]], across(48, 90), YELLOW),
    front("block_axle", round([0, turn], 34), across(18, 100), CHROME),
    front("block_foot", box(-110, turn - 300, 110, turn - 160), [ROPE_Y - 32, ROPE_Y + 32], DARK),
    plan("shank", round([0, ROPE_Y], 46), [seat + 235, turn - 290], CHROME), plan("shank_nut", round([0, ROPE_Y], 72), [turn - 345, turn - 300], STEEL),
    side("hook_bill", bill, [-45, 45], JIB_RED), side("hook_neck", [[ROPE_Y - 60, seat + 185], [ROPE_Y + 46, seat + 185], [ROPE_Y + 46, seat + 300], [ROPE_Y - 46, seat + 300]], [-45, 45], JIB_RED),
    side("hook_latch", lacing([[ROPE_Y + 38, seat + 205], from(middle, 104, 14)], 12), [-20, 20], STEEL),
  ];
}

const PLANES = { side: "center_lr", front: "center_fb", plan: "base" } as const;
const solidIds = ({ id, through }: Solid): string[] => through.map((_, i) => (through.length === 1 ? id : `${id}_s${i + 1}`));
/** With the copies of those there are more of. */
const featureIds = (solid: Solid): string[] => [...solidIds(solid), ...(solid.repeat ? [`${solid.id}_more`] : [])];

function draw(solids: readonly Solid[]): Pick<PartModel3, "sketches" | "profiles" | "features"> {
  return {
    sketches: solids.map(({ id, on, outline, holes = [] }) => {
      const circles = [...("r" in outline ? [{ edge: `${id}_edge`, ...outline }] : []), ...holes.map((hole, i) => ({ edge: `${id}_h${i}`, ...hole }))];
      const corners = "r" in outline ? [] : outline.map(([u, v], i) => ({ id: `${id}_p${i}`, u, v }));
      const points = [...corners, ...circles.map(({ edge, at: [u, v] }) => ({ id: `${edge}_c`, u, v }))];
      return {
        id, name: id, plane: PLANES[on], points,
        entities: [
          ...corners.map((p, i) => ({ kind: "line" as const, id: `${id}_e${i}`, a: p.id, b: `${id}_p${(i + 1) % corners.length}` })),
          ...circles.map(({ edge, r }) => ({ kind: "circle" as const, id: edge, center: `${edge}_c`, radius: r })),
        ],
        constraints: points.map(({ id: point, u, v }) => ({ kind: "fix", point, u, v })),
      };
    }),
    profiles: solids.map(({ id, outline, holes }) => ({
      id: `${id}_outline`, name: id, sketch: id, outer: { edges: "r" in outline ? [`${id}_edge`] : outline.map((_, i) => `${id}_e${i}`) },
      ...(holes ? { holes: holes.map((_, i) => ({ edges: [`${id}_h${i}`] })) } : {}),
    })),
    features: solids.flatMap((solid): PartModel3["features"] => {
      const made = solidIds(solid).map((id, i) => {
        const [low, high] = solid.through[i] ?? [0, 0];
        // The front plane looks along -y.
        const [start, end] = solid.on === "front" ? [-high, -low] : [low, high];
        return { kind: "extrude" as const, id, name: solid.id, operation: "join" as const, profile: `${solid.id}_outline`, start, end, material: solid.material, ...(SPECKS.test(solid.id) ? { visibility: ["medium", "fine"] as ("medium" | "fine")[] } : {}) };
      });
      const { repeat } = solid;
      if (!repeat) return made;
      return [...made, {
        kind: "pattern", id: `${solid.id}_more`, name: solid.id, features: solidIds(solid),
        arrangement: "round" in repeat ? { kind: "circular", axis: "z", center: { x: 0, y: 0, z: 0 }, count: repeat.round, angle: 360 } : { kind: "linear", axis: "z", count: repeat.up, spacing: repeat.apart },
      }];
    }),
  };
}

const point = ([y, z]: Point, x = 0) => ({ x, y, z });
type Joint = PartModel3["joints"][number];
const hinge = (id: string, name: string, parent: string, child: string, on: Point, formula: string, x = 0): Joint => ({ kind: "revolute", id, name, parent, child, axis: { at: point(on, x), along: "x" }, value: { formula } });
const slide = (id: string, name: string, parent: string, child: string, along: "y" | "z", formula: string): Joint => ({ kind: "prismatic", id, name, parent, child, axis: { at: point(FOOT), along }, value: { formula } });
const weld = (parent: string, child: string): Joint => ({ kind: "fixed", id: `${child}_weld`, name: "Weld", parent, child });

/** From the cylinder's foot to the lug it pushes, ahead and up. Its length by Pythagoras is the cosine rule's. */
const AHEAD = `${HEEL[0] - FOOT[0]} + ${LUG[0]} * cos(luff) - ${LUG[1]} * sin(luff)`, UP = `${HEEL[1] - FOOT[1]} + ${LUG[0]} * sin(luff) + ${LUG[1]} * cos(luff)`;
/** Under the head's pin: the hook's seat, then the foot of the rope. The winch pays out and takes in to hold the hook's height as the jib luffs. */
const DROP = `max(${NEAREST}, ${HEEL[1]} + ${JIB} * sin(luff) - hook)`, PAID = `(${DROP} - ${BLOCK})`;
const DEG = 180 / Math.PI;

/** A luffing jib crane on a pedestal to get in and work: slew, luff and hook on keys, from a cab that turns with it. Its front is toward +y. */
export function jibCraneType(): PartTypeDefinition {
  const named = (id: string, name: string, solids: readonly Solid[]) => ({ id, name, solids });
  const wheels = ENDS.map(([end, s]) => ({ end, y: s * WHEEL.y, solids: wheel(end, s * WHEEL.y), forks: forks(end, s * WHEEL.y) }));
  const rope = ropeLength(), ropes = Array.from({ length: ROPE.lengths }, (_, i) => `rope_${i + 1}`);
  const bodies = [
    named("house", "House", house()), named("jib_root", "Jib root", jibRoot()), named("jib_mid", "Jib lattice", jibMid()), named("jib_head", "Jib head", jibHead()),
    named("drum", "Winch drum", drum()), named("sheave", "Head sheave", sheave()), named("dial_hand", "Luff dial's hand", dialHand()),
    named("luff_barrel", "Luff cylinder barrel", luffBarrel()), named("luff_rod", "Luff cylinder rod", luffRod()), named("hook", "Hook block", hook()),
  ];
  const { sketches, profiles, features } = draw([...base(), ...wheels.flatMap((w) => [...w.solids, ...w.forks]), ...bodies.flatMap(({ solids }) => solids), ...rope]);
  /** The left or the right one of what is drawn on both sides. */
  const oneSide = (solids: readonly Solid[], right: boolean) => solids.flatMap((solid) => {
    const ids = solidIds(solid);
    if (ids.length === 1) return solid.id.endsWith("_2") === right ? ids : [];
    return ids.slice(right ? ids.length / 2 : 0, right ? undefined : ids.length / 2);
  });
  // Each length of rope is drawn once more for its own body.
  const ropeFeatures = features.filter(({ id }) => rope.some((r) => r.id === id));
  const lengths = ropes.flatMap((body) => ropeFeatures.map((f) => ({ ...f, id: `${body}_${f.id}` })));
  const lever = (x: number) => ({ kind: "bar", at: [x, LEVERS.y, 5270], out: [0, -1, 0], along: [0, 0, 1], thicknessMm: 26 }) as const;
  const { luff, slew, hook: hookControl } = CONTROLS;
  return partDefinition("Big movers", {
    typeName: "Luffing jib crane", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], materials: [...MATERIALS],
    source: { kind: "builtin", libraryVersion: "big-mover-jib-crane-1" },
    instanceParams: [
      { name: "luff", label: luff.label, kind: "angle", min: luff.min, max: luff.max, default: luff.start },
      { name: "slew", label: slew.label, kind: "angle", min: slew.min, max: slew.max, default: slew.start },
      { name: "hook", label: hookControl.label, kind: "length", unit: "mm", min: hookControl.min, max: hookControl.max, default: hookControl.start },
      { name: "rolled", label: "Distance rolled", kind: "length", unit: "mm", min: 0, max: 2 * Math.PI * TIRE, default: 0 },
      { name: "steer", label: "Steered left", kind: "angle", min: -25, max: 25, default: 0 },
    ],
    model: {
      schema: 3, id: "big_mover_jib_crane", referencePlanes: [], symbols: [], planDisplay: "model", types: [], sketches, profiles,
      features: [...features.filter((f) => !ropeFeatures.includes(f)), ...lengths],
      bodies: [
        ...bodies.map(({ id, name, solids }) => ({ id, name, features: solids.flatMap(featureIds) })),
        ...ropes.map((id, i) => ({ id, name: `Rope, length ${i + 1}`, features: ropeFeatures.map((f) => `${id}_${f.id}`) })),
        ...wheels.flatMap(({ end, solids, forks: held }) => SIDES.flatMap(([at, s]) => [
          { id: `wheel_${end}_${at}`, name: `Wheel, ${end} ${at}`, features: oneSide(solids, s > 0) },
          ...(end === "front" ? [{ id: `fork_${at}`, name: `Steered fork, ${at}`, features: oneSide(held, s > 0) }] : []),
        ])),
      ],
      joints: [
        { kind: "revolute", id: "slew", name: "Slew ring", parent: GROUND_BODY, child: "house", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "slew" } },
        hinge("luff", "Jib heel", "house", "jib_root", HEEL, "luff"), weld("jib_root", "jib_mid"), weld("jib_root", "jib_head"),
        hinge("dial_hand", "Dial pin", "jib_root", "dial_hand", DIAL, "-luff"),
        // Rope over the top of both: going out, their tops go ahead. More of it lies round the head's sheave the higher the jib.
        hinge("drum", "Winch shaft", "jib_root", "drum", DRUM_AT, `-(${PAID} * ${DEG} + ${SHEAVE} * luff) / ${DRUM}`),
        hinge("sheave", "Head axle", "jib_head", "sheave", HEAD, `-(${PAID} / ${SHEAVE} * ${DEG} + luff)`),
        // The rope hangs from the front of the sheave, turned back by as much as the jib is raised: plumb.
        hinge("rope_1", "Rope at the sheave", "jib_head", "rope_1", HEAD, "-luff"),
        ...ropes.slice(1).map((id, i) => slide(id, `Rope, length ${i + 2}`, "rope_1", id, "z", `-${i + 1} / ${ROPE.lengths - 1} * (${PAID} - ${ROPE.each})`)),
        slide("hook", "Hoist", "rope_1", "hook", "z", `${NEAREST} - ${DROP}`),
        hinge("luff_barrel", "Luff cylinder foot", "house", "luff_barrel", FOOT, `atan2(${UP}, ${AHEAD})`),
        slide("luff_rod", "Luff cylinder stroke", "luff_barrel", "luff_rod", "y", `sqrt((${AHEAD}) ^ 2 + (${UP}) ^ 2) - ${CYLINDER.drawn}`),
        ...SIDES.map(([at, s]): Joint => ({ kind: "revolute", id: `steer_${at}`, name: `Kingpin, ${at}`, parent: GROUND_BODY, child: `fork_${at}`, axis: { at: { x: s * WHEEL.x, y: WHEEL.y, z: TIRE }, along: "z" }, value: { param: "steer" } })),
        ...wheels.flatMap(({ end, y }) => SIDES.map(([at, s]) => hinge(`axle_${end}_${at}`, `Axle, ${end} ${at}`, end === "front" ? `fork_${at}` : GROUND_BODY, `wheel_${end}_${at}`, [y, TIRE], `-rolled / ${TIRE} * ${DEG}`, s * WHEEL.x))),
      ],
      // Nothing here moves a joint. It says when the rod has come off the pin it should be on.
      closures: [{ kind: "coincident", id: "luff_eye", name: "Luff cylinder rod eye", a: { body: "luff_rod", at: point([FOOT[0] + CYLINDER.drawn, FOOT[1]]) }, b: { body: "jib_mid", at: point(EYE) } }],
    },
    behaviors: [{
      // Slow on its wheels: whatever a person gets on and works can also be driven, so this one has wheels to do it with.
      kind: "drive", name: "Jib crane", seat: { x: CAB.seat, y: 650, z: 5010 }, seatBody: "house", topSpeedMmPerSec: 900, accelerationMmPerSec2: 600, turnDegPerSec: 10, rolled: "rolled", steered: "steer",
      controls: Object.entries(CONTROLS).map(([param, { label, perSecond }]) => ({ name: param === "hook" ? "Hook" : label, param, perSecond })),
      grips: { left: lever(LEVERS.left), right: lever(LEVERS.right) },
    }],
  });
}

/** What a sheet that places the crane needs to know. Sizes are made up. */
export const BIG_MOVER_JIB_CRANE = {
  typeId: "big-mover-jib-crane-type",
  /** The base on the floor with its wheels steered, the circle everything over it can swing through, and the highest it gets. */
  footprint: { baseMm: { x: 4000, y: 4520 }, clearRadiusMm: 11_300, heightMm: 15_700 },
  controls: CONTROLS,
  jibMm: JIB,
  /** From the slew centre out to the plumb hook. */
  reachMm: (luffDeg: number): number => HEEL[0] + JIB * Math.cos(luffDeg / DEG) + SHEAVE,
} as const;
