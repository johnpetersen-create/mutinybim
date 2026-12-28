// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type PartInteraction, type PartMaterial, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * A gantry crane to work in a walk, from its cab or from three levers on the
 * ground. Every size is made up. Part frame: x along the girders, y along the
 * floor rails, z up from the floor. It is drawn in the middle of its rails
 * with its trolley in the middle of its girders and its load down.
 *
 * A walk moves solids and never redraws them, so a rope can't really get
 * shorter or bend. Each fall is five pieces that slide one inside the next, and
 * the drum turns by the rope that takes. The wraps on the drum are always all there.
 */

type Point = readonly [u: number, v: number];
type Span = readonly [from: number, to: number];
interface Round { readonly at: Point; readonly r: number; readonly hole?: number; /** Holes in a ring round its middle. */ readonly ring?: { readonly count: number; readonly out: number; readonly r: number } }
/** Part of a ring, counterclockwise, degrees. */
interface Bow { readonly at: Point; readonly inner: number; readonly outer: number; readonly from: number; readonly to: number }

const RAIL_X = 6000, RAIL_TOP = 120, RAIL_END = 7400;
const WHEEL = { r: 250, ends: [-2400, 2400], apart: 330 } as const;
const GIRDER = { y: 900, low: 5900, high: 6900, end: 6600 } as const;
const TROLLEY_WHEEL = { r: 160, x: 700, z: 7140 } as const;
const DRUM = { y: 460, z: 7650, pitch: 260 } as const;
/** Falls of rope: this far either side of the hook, along the girders and across them. */
const FALL = { x: 170, y: 200 } as const;
const SHEAVE_Z = 3100;
const TRAVEL = { min: -4000, max: 4000 } as const, TROLLEY = { min: -4300, max: 4300 } as const, RAISE = { min: 0, max: 3600 } as const;
const LOAD = { size: [2000, 1250, 1400], low: 20, kgPerM3: 2400 } as const;
/** Five pieces a fall: 950 long, lapped 50 when it is longest. The top one is the fattest. */
const ROPE = { pieces: 5, long: DRUM.z - SHEAVE_Z - RAISE.max, lap: 50, radii: [14, 13, 12, 11, 10], slack: 0.5 } as const;
const SEAT = { x: -4000, y: -1700, z: 4150 } as const;
const POST = { y: -7200, pivot: 1090, xs: { travel: -4220, trolley: -4000, hoist: -3780 }, lean: 25 } as const;

const loadKg = (LOAD.size[0] * LOAD.size[1] * LOAD.size[2] * LOAD.kgPerM3) / 1e9;

export const GANTRY_CRANE_TYPE_ID = "showcase-gantry-crane-type";

export interface GantryCraneFacts {
  /** Everything it can ever cover on the floor, from where it is placed, mm. Its floor rails are part of it. */
  readonly footprint: { readonly x: Span; readonly y: Span; readonly topMm: number };
  /** In the order their keys are given out: R F, T G, U J. */
  readonly controls: readonly { readonly name: string; readonly param: "travel" | "trolley" | "raise"; readonly min: number; readonly max: number; readonly start: number; readonly perSecond: number }[];
  readonly loadKg: number;
  /** The box the hook can reach anywhere in. */
  readonly hookCoversM3: number;
  /** For a full lift. */
  readonly drumTurns: number;
  /** The text parameters that say which levers and buttons work each control, and what they are until a placed crane says otherwise. */
  readonly links: Readonly<Record<"travel" | "trolley" | "raise", { readonly param: string; readonly value: string }>>;
  /** The middle of the three levers on the ground. A person stands on the side away from the crane. */
  readonly levers: { readonly x: number; readonly y: number };
}

const CONTROLS: GantryCraneFacts["controls"] = [
  { name: "Travel", param: "travel", ...TRAVEL, start: 0, perSecond: 900 },
  { name: "Trolley", param: "trolley", ...TROLLEY, start: 0, perSecond: 900 },
  { name: "Hoist", param: "raise", ...RAISE, start: 1800, perSecond: 500 },
];

export const GANTRY_CRANE: GantryCraneFacts = {
  footprint: { x: [-GIRDER.end, GIRDER.end], y: [-RAIL_END, RAIL_END], topMm: 8000 },
  controls: CONTROLS, loadKg,
  hookCoversM3: CONTROLS.reduce((all, { min, max }) => (all * (max - min)) / 1000, 1),
  drumTurns: (2 * (RAISE.max - RAISE.min)) / (2 * Math.PI * DRUM.pitch),
  links: { travel: { param: "travel_link", value: "gantry crane travel" }, trolley: { param: "trolley_link", value: "gantry crane trolley" }, raise: { param: "hoist_link", value: "gantry crane hoist" } },
  levers: { x: POST.xs.trolley, y: POST.y },
};

const paint = (word: string, name: string, color: string, more: Partial<PartMaterial> = {}): PartMaterial => ({ id: `part.${word}`, name, color, roughness: 0.5, ...more });
const YELLOW = "part.yellow", DARK = "part.dark", RED = "part.red", STEEL = "part.steel", BRIGHT = "part.bright", ROPES = "part.rope", CAB = "part.cab", GLASS = "part.glass", SEAT_VINYL = "part.seat";
const STRIPES = "part.stripes", SIGN = "part.sign", CONCRETE = "part.concrete", SLING = "part.sling", LAMP = "part.lamp", BEACON = "part.beacon", LABELS = "part.labels", MOTOR = "part.motor";
const INK = "#22262b";
const MATERIALS: readonly PartMaterial[] = [
  paint("yellow", "Crane yellow", "#f4b41a", { roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.35 }),
  paint("dark", "Charcoal paint", "#2b2f34", { roughness: 0.6 }),
  paint("red", "Trolley red", "#bf3324", { roughness: 0.42, clearcoat: 0.4, clearcoatRoughness: 0.35 }),
  paint("steel", "Rail steel", "#767c83", { metalness: 0.7, roughness: 0.45 }),
  paint("bright", "Machined steel", "#c9cfd5", { metalness: 0.85, roughness: 0.25 }),
  paint("rope", "Wire rope", "#5d6166", { metalness: 0.6, roughness: 0.55 }),
  paint("cab", "Cab white", "#e9ebe8", { roughness: 0.4 }),
  paint("glass", "Cab glass", "#a9c8d8", { roughness: 0.06, opacity: 0.16 }),
  paint("seat", "Black vinyl", "#17191c", { roughness: 0.8 }),
  paint("motor", "Motor blue", "#2f6690", { roughness: 0.45 }),
  paint("sling", "Webbing sling", "#6a3d9a", { roughness: 0.85 }),
  paint("lamp", "Flood lamp", "#fdf6dc", { roughness: 0.2 }),
  paint("beacon", "Amber beacon", "#ff8a00", { roughness: 0.2, clearcoat: 0.8 }),
  paint("stripes", "Yellow and black", "#f4b41a", { textures: { fit: "once", faces: ["front", "back", "left", "right"], paint: { color: {
    width: 512, height: 512, marks: [{ kind: "repeat", dx: 256, dy: 0, columns: 5, rows: 1, marks: [{ kind: "path", closed: true, points: [-512, 512, -384, 512, 128, 0, 0, 0], fill: INK }] }],
  } } } }),
  // A painting's "right" side is the one people see from the levers, and "left" the one across from it.
  paint("sign", "Crane sign", INK, { textures: { fit: "once", faces: ["left", "right"], paint: { color: {
    width: 1024, height: 256, marks: [
      { kind: "rect", x: 14, y: 14, width: 996, height: 228, radius: 20, stroke: "#f4b41a", strokeWidth: 10 },
      { kind: "text", text: "GANTRY 1", x: 512, y: 132, height: 160, bold: true, fill: "#f4b41a" },
    ],
  } } } }),
  paint("labels", "Lever labels", INK, { textures: { fit: "once", faces: ["right"], paint: { color: {
    width: 1024, height: 256, marks: ["TRAVEL", "TROLLEY", "HOIST"].map((text, i) => ({ kind: "text", text, x: 512 + (i - 1) * 332, y: 132, height: 66, bold: true, fill: "#ffffff" })),
  } } } }),
  paint("concrete", "Precast concrete", "#b4b1a9", { roughness: 0.9, textures: { fit: "once", faces: ["left", "right"], paint: { color: {
    width: 1000, height: 700, marks: [
      { kind: "speckle", x: 0, y: 0, width: 1000, height: 700, count: 900, seed: 7, minSize: 2, maxSize: 5, colors: ["#a19e96", "#c4c1b9", "#8f8c85"] },
      { kind: "text", text: "PRECAST", x: 500, y: 235, height: 120, bold: true, fill: INK },
      { kind: "text", text: `${loadKg.toLocaleString("en-US")} kg`, x: 500, y: 450, height: 180, bold: true, fill: INK },
    ],
  } } } }),
];

/** One outline drawn once and pushed straight through each of its spans. */
interface Solid {
  readonly id: string;
  /** `side`: y and z, pushed along x. `front`: x and z, pushed along y. `plan`: x and y, pushed up. */
  readonly on: "side" | "front" | "plan";
  readonly outline: readonly Point[] | Round | Bow;
  readonly through: readonly Span[];
  readonly material: string;
}
const isSpan = (s: Span | readonly Span[]): s is Span => typeof s[0] === "number";
const cut = (on: Solid["on"]) => (id: string, outline: Solid["outline"], through: Span | readonly Span[], material: string): Solid => ({ id, on, outline, through: isSpan(through) ? [through] : through, material });
const side = cut("side"), front = cut("front"), plan = cut("plan");
const box = (u0: number, v0: number, u1: number, v1: number): readonly Point[] => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
/** The same on both sides of `middle`. */
const both = (from: number, to: number, middle = 0): readonly Span[] => [[middle - to, middle - from], [middle + from, middle + to]];
const near = (middle: number, half: number): Span => [middle - half, middle + half];
const bar = (at: Point, r: number, more: Omit<Round, "at" | "r"> = {}): Round => ({ at, r, ...more });

const ENDS = [["west", -1], ["east", 1]] as const;
const SIDES = [["south", -1], ["north", 1]] as const;

function rail(name: string, s: number): Solid[] {
  const x = s * RAIL_X, along: Span = [-RAIL_END, RAIL_END], id = `rail_${name}`;
  const stops: readonly Span[] = both(RAIL_END - 290, RAIL_END);
  return [
    front(`${id}_base`, box(x - 120, 0, x + 120, 30), along, STEEL),
    front(`${id}_web`, box(x - 10, 30, x + 10, 75), along, STEEL),
    front(`${id}_head`, box(x - 35, 75, x + 35, RAIL_TOP), along, BRIGHT),
    front(`${id}_stop`, box(x - 150, 0, x + 150, 620), stops, STRIPES),
  ];
}

/** A sill on two pairs of wheels, and two legs that lean together under the girders. */
function frame(name: string, s: number): Solid[] {
  const x = s * RAIL_X, id = `frame_${name}`;
  const trucks = (from: number, to: number) => WHEEL.ends.map((y): Span => [y + from, y + to]);
  const hubs = (part: string, r: number, through: readonly Span[], material: string) => WHEEL.ends.flatMap((end, i) => [-1, 1].map((k, j) => side(`${id}_${part}_${i}${j}`, bar([end + k * WHEEL.apart, RAIL_TOP + WHEEL.r], r), through, material)));
  const legs = [-1, 1].map((k): Point[] => {
    const leg: Point[] = [[2150 * k, 1000], [2650 * k, 1000], [1100 * k, 5880], [750 * k, 5880]];
    return k > 0 ? leg : leg.reverse();
  });
  const motor = RAIL_TOP + WHEEL.r, inward = (from: number, to: number): Span => (s < 0 ? [x + from, x + to] : [x - to, x - from]);
  return [
    front(`${id}_cheek`, box(x - 90, 330, x - 65, 680), trucks(-590, 590), DARK),
    front(`${id}_cheek_far`, box(x + 65, 330, x + 90, 680), trucks(-590, 590), DARK),
    ...hubs("hub", 70, both(90, 118, x), BRIGHT),
    side(`${id}_sill`, box(-3040, 680, 3040, 1000), near(x, 150), YELLOW),
    side(`${id}_sill_end`, box(-3052, 680, -3040, 1000), near(x, 150), STRIPES),
    side(`${id}_sill_end_far`, box(3040, 680, 3052, 1000), near(x, 150), STRIPES),
    front(`${id}_buffer`, bar([x, 470], 60), both(3040, 3075), DARK),
    front(`${id}_buffer_pad`, bar([x, 470], 75), both(3075, 3100), SEAT_VINYL),
    front(`${id}_buffer_plate`, box(x - 90, 380, x + 90, 680), both(3025, 3040), DARK),
    ...legs.map((leg, i) => side(`${id}_leg_${i}`, leg, near(x, 160), YELLOW)),
    // Where a leg meets the sill and the girder.
    ...[-1, 1].map((k, i) => plan(`${id}_foot_${i}`, box(x - 200, 2400 * k - 300, x + 200, 2400 * k + 300), [1000, 1030], DARK)),
    side(`${id}_tie`, box(-1480, 3300, 1480, 3560), near(x, 110), YELLOW),
    ...[2730].map((y) => side(`${id}_motor`, bar([y, motor], 105), inward(200, 480), MOTOR)),
    side(`${id}_motor_cap`, bar([2730, motor], 90), inward(480, 520), DARK),
    side(`${id}_gearbox`, box(2600, motor - 140, 2860, motor + 170), inward(118, 200), DARK),
    plan(`${id}_beacon`, bar([x, -2880], 45), [1000, 1110], BEACON),
  ];
}

function wheel(id: string, x: number, y: number): Solid[] {
  const at: Point = [y, RAIL_TOP + WHEEL.r], ring = { count: 5, out: 155, r: 42 };
  return [
    side(`${id}_tread`, bar(at, WHEEL.r, { ring }), near(x, 40), BRIGHT),
    side(`${id}_flange`, bar(at, WHEEL.r + 35, { ring }), both(40, 55, x), STEEL),
    side(`${id}_axle`, bar(at, 45), both(55, 64, x), BRIGHT),
  ];
}

function girder(name: string, s: number): Solid[] {
  const id = `girder_${name}`, y = s * GIRDER.y, { low, high, end } = GIRDER;
  const outward = (from: number, to: number): Span => (s > 0 ? [y + from, y + to] : [y - to, y - from]);
  return [
    front(`${id}_box`, [[-end, low + 350], [-end + 700, low], [end - 700, low], [end, low + 350], [end, high], [-end, high]], near(y, 190), YELLOW),
    side(`${id}_low_flange`, box(y - 220, low - 20, y + 220, low), [-end + 700, end - 700], YELLOW),
    side(`${id}_high_flange`, box(y - 220, high, y + 220, high + 20), [-end, end], YELLOW),
    side(`${id}_rail`, box(y - 30, high + 20, y + 30, high + 80), [-end + 700, end - 700], BRIGHT),
    side(`${id}_stop`, box(y - 90, high + 20, y + 90, high + 400), both(5410, 5560), STRIPES),
    // Stiffeners down the outside, clear of the sign.
    side(`${id}_rib`, box(outward(190, 215)[0], low, outward(190, 215)[1], high), [-1, 1].flatMap((k) => [1300, 2100, 2900, 3700, 4500, 5300].map((x): Span => near(k * x, 8))), YELLOW),
    front(`${id}_sign`, box(-1100, 6130, 1100, 6680), outward(190, 210), SIGN),
    side(`${id}_lamp`, box(y - 110, low - 90, y + 110, low - 20), [[-2150, -1850], [1850, 2150]], LAMP),
  ];
}

/** To walk along beside the north girder. */
function walkway(): Solid[] {
  const [near0, far] = [1120, 1720], high = GIRDER.high, end = 5400;
  return [
    side("walkway_deck", box(near0, high - 40, far, high), [-end, end], STEEL),
    side("walkway_toe", box(far - 10, high, far, high + 100), [-end, end], YELLOW),
    side("walkway_rail", bar([far - 25, high + 1075], 21), [-end, end], YELLOW),
    side("walkway_mid_rail", bar([far - 25, high + 560], 17), [-end, end], YELLOW),
    side("walkway_post", box(far - 45, high, far - 10, high + 1060), Array.from({ length: 9 }, (_, i): Span => near(-5360 + 1340 * i, 20)), YELLOW),
    side("walkway_bracket", [[near0, high - 400], [far - 80, high - 100], [far - 80, high - 40], [near0, high - 40]], Array.from({ length: 5 }, (_, i): Span => near(-4900 + 2450 * i, 15)), YELLOW),
  ];
}

/** Between the girders at each end, and flat against both. */
const tie = (name: string, s: number): Solid[] => [side(`tie_${name}`, box(-710, 6100, 710, 6800), near(s * 6300, 150), YELLOW)];

function cab(): Solid[] {
  const [x0, x1, y0, y1, z0, z1] = [-4700, -3200, -2300, -1100, 3700, 5700];
  const walls: readonly Span[] = [[y0, y0 + 50], [y1 - 50, y1]], pod = both(290, 390, SEAT.y);
  return [
    plan("cab_floor", box(x0, y0, x1, y1), [z0 - 60, z0], DARK),
    plan("cab_roof", box(x0 - 60, y0 - 40, x1 + 160, y1), [z1 - 60, z1], CAB),
    front("cab_posts", box(x0, z0, x0 + 60, z1 - 60), walls, CAB),
    front("cab_front_posts", [[x1 - 60, z0], [x1, z0], [x1, z1 - 60], [x1 - 60, z1 - 60]], walls, CAB),
    front("cab_sides", box(x0 + 60, z0, x1 - 60, z0 + 700), walls, CAB),
    front("cab_side_glass", box(x0 + 60, z0 + 700, x1 - 60, z1 - 60), [[y0 + 20, y0 + 30], [y1 - 30, y1 - 20]], GLASS),
    // Glass right down to the floor, to look down at the load through.
    side("cab_front_glass", box(y0 + 50, z0 + 40, y1 - 50, z1 - 60), [x1 - 30, x1 - 20], GLASS),
    side("cab_front_sill", box(y0 + 50, z0, y1 - 50, z0 + 40), [x1 - 60, x1], CAB),
    side("cab_back", box(y0 + 750, z0, y1 - 50, z1 - 60), [x0, x0 + 40], CAB),
    front("cab_hanger", box(-4600, z1, -4500, 5760), both(300, 360, SEAT.y), DARK),
    front("cab_hanger_front", box(-3400, z1, -3300, 5760), both(300, 360, SEAT.y), DARK),
    side("cab_beam", box(-2300, 5760, -750, 5880), [[-4600, -4500], [-3400, -3300]], YELLOW),
    plan("cab_seat", box(SEAT.x - 230, SEAT.y - 240, SEAT.x + 250, SEAT.y + 240), [SEAT.z - 120, SEAT.z], SEAT_VINYL),
    plan("cab_seat_post", bar([SEAT.x, SEAT.y], 70), [z0, SEAT.z - 120], DARK),
    front("cab_seat_back", [[SEAT.x - 230, SEAT.z], [SEAT.x - 130, SEAT.z], [SEAT.x - 190, SEAT.z + 640], [SEAT.x - 270, SEAT.z + 640]], near(SEAT.y, 220), SEAT_VINYL),
    front("cab_pod", box(-3900, z0, -3650, SEAT.z + 170), pod, DARK),
    plan("cab_lever_left", bar([-3750, SEAT.y + 340], 13), [SEAT.z + 170, SEAT.z + 400], BRIGHT),
    plan("cab_lever_right", bar([-3750, SEAT.y - 340], 13), [SEAT.z + 170, SEAT.z + 400], BRIGHT),
    plan("cab_beacon", bar([-3950, -2200], 45), [z1, z1 + 130], BEACON),
  ];
}

/** A landing behind the cab, and a ladder to it from the floor. */
function landing(): Solid[] {
  const [x0, x1, y0, y1, z] = [-5840, -4700, -2300, -1100, 3700], ladder: readonly Span[] = [[-5750, -5710], [-5330, -5290]];
  const post = (id: string, x: number, y: number) => plan(`landing_post_${id}`, box(x - 20, y - 20, x + 20, y + 20), [z, z + 1070], YELLOW);
  return [
    plan("landing_deck", box(x0, y0, x1, y1), [z - 60, z], STEEL),
    plan("landing_hanger", box(-5660, -1160, -5600, -1100), [z, 5760], DARK),
    side("landing_beam", box(-1300, 5760, -750, 5880), [-5680, -5580], YELLOW),
    side("landing_joist", box(-2280, z - 180, -1120, z - 60), [[x0, x0 + 40], [x1 - 100, x1 - 60]], YELLOW),
    post("a", -5270, y0 + 20), post("b", -4730, y0 + 20), post("c", -5000, y1 - 20),
    side("landing_rail", bar([y0 + 20, z + 1050], 20), [-5290, -4720], YELLOW),
    side("landing_rail_far", bar([y1 - 20, z + 1050], 20), [x0, -4720], YELLOW),
    side("ladder_rail", box(y0 - 50, 350, y0 - 10, z + 1070), ladder, YELLOW),
    side("ladder_rung", bar([y0 - 30, 0], 14), [-5710, -5330], STEEL),
    side("ladder_tie", box(y0 - 50, 860, y0 - 10, 900), [-5850, -5750], DARK),
  ].flatMap((s) => (s.id !== "ladder_rung" ? [s] : Array.from({ length: 11 }, (_, i) => side(`ladder_rung_${i}`, bar([y0 - 30, 600 + 300 * i], 14), s.through, STEEL))));
}

/** What rides on the girders: the drum's bearings, its motor and gearbox, the still sheave and the tops of the ropes. */
function trolley(): Solid[] {
  const top = 7330, plate = 30;
  return [
    side("trolley_beam", box(840, 7060, 740, top), [-1000, 1000], RED),
    side("trolley_beam_out", box(960, 7060, 1060, top), [-1000, 1000], RED),
    side("trolley_beam_far", box(-840, 7060, -740, top), [-1000, 1000], RED),
    side("trolley_beam_far_out", box(-1060, 7060, -960, top), [-1000, 1000], RED),
    side("trolley_end", box(740, 7060, 1060, top), both(1000, 1015), RED), side("trolley_end_far", box(-1060, 7060, -740, top), both(1000, 1015), RED),
    side("trolley_cover", box(740, top, 1060, top + plate), [-1015, 1015], RED), side("trolley_cover_far", box(-1060, top, -740, top + plate), [-1015, 1015], RED),
    side("trolley_cross", box(-740, 7100, 740, top), both(760, 960), RED),
    side("trolley_bumper", bar([900, 7200], 50), both(1015, 1100), DARK), side("trolley_bumper_far", bar([-900, 7200], 50), both(1015, 1100), DARK),
    side("trolley_hub", bar([900, TROLLEY_WHEEL.z], 40), [], BRIGHT),
    // Bearings.
    side("bearing", [[DRUM.y - 170, top], [DRUM.y + 170, top], [DRUM.y + 90, DRUM.z + 90], [DRUM.y - 90, DRUM.z + 90]], both(765, 845), DARK),
    side("bearing_cap", bar([DRUM.y, DRUM.z], 75), [-870, -845], BRIGHT),
    side("gearbox", box(-700, top, 730, 7900), [850, 1010], MOTOR),
    side("gearbox_lid", box(-660, 7900, 690, 7930), [860, 1000], DARK),
    // The motor drives into the gearbox beside the drum.
    side("motor_plate", box(-740, top, -430, top + plate), [260, 850], RED),
    side("motor_feet", box(-690, top + plate, -470, 7500), [[330, 390], [650, 710]], DARK),
    side("motor", bar([-580, 7630], 150), [290, 760], MOTOR),
    side("motor_fins", bar([-580, 7630], 160), Array.from({ length: 9 }, (_, i): Span => [330 + 44 * i, 342 + 44 * i]), MOTOR),
    side("motor_cowl", bar([-580, 7630], 135), [230, 290], DARK),
    side("motor_brake", bar([-580, 7630], 110), [760, 850], DARK),
    // The rope's still end goes over this sheave, which never turns: both ropes pull on it alike.
    side("still_beam", box(-430, 7150, -300, top), [-760, 760], RED),
    front("still_bracket", [[-110, top], [110, top], [60, DRUM.z + 60], [-60, DRUM.z + 60]], [-330, -300], RED),
    front("still_pin", bar([0, DRUM.z], 32), [[-300, -FALL.y - 14], [-FALL.y + 14, -160]], BRIGHT),
    front("still_sheave", bar([0, DRUM.z], FALL.x - 15), near(-FALL.y, 14), STEEL),
    front("still_rope", { at: [0, DRUM.z], inner: FALL.x - 10, outer: FALL.x + 10, from: 0, to: 180 }, near(-FALL.y, 10), ROPES),
    ...rope(0),
  ].filter(({ through }) => through.length > 0);
}

/** One piece of all four falls, hollow so the next one down slides up inside it. */
function rope(n: number): Solid[] {
  const { pieces, long, lap, radii, slack } = ROPE;
  const top = DRUM.z - n * (long - lap), r = radii[n] ?? 0, inside = n + 1 < pieces ? (radii[n + 1] ?? 0) + slack : 0;
  return [-1, 1].flatMap((sx) => [-1, 1].map((sy) => plan(`rope_${n + 1}_${sx < 0 ? "w" : "e"}${sy < 0 ? "s" : "n"}`, bar([sx * FALL.x, sy * FALL.y], r, inside ? { hole: inside } : {}), [top - long, top], ROPES)));
}

function drum(): Solid[] {
  const at: Point = [DRUM.y, DRUM.z];
  return [
    side("drum_shell", bar(at, DRUM.pitch - 15), [-600, 600], STEEL),
    side("drum_wraps", bar(at, DRUM.pitch + 10, { hole: DRUM.pitch - 15 }), [-1, 1].flatMap((s) => Array.from({ length: 15 }, (_, i): Span => near(s * (FALL.x + 27 + 26 * i), 10))), ROPES),
    side("drum_flange", bar(at, 325, { ring: { count: 6, out: 292, r: 18 } }), both(600, 625), YELLOW),
    side("drum_shaft", bar(at, 50), both(625, 765), BRIGHT),
    side("drum_bolt", bar([DRUM.y, DRUM.z + 190], 30), both(625, 645), BRIGHT),
  ];
}

function trolleyWheel(id: string, x: number, y: number): Solid[] {
  const at: Point = [x, TROLLEY_WHEEL.z], ring = { count: 5, out: 100, r: 26 };
  return [
    front(`${id}_tread`, bar(at, TROLLEY_WHEEL.r, { ring }), near(y, 33), BRIGHT),
    front(`${id}_flange`, bar(at, TROLLEY_WHEEL.r + 25, { ring }), both(33, 45, y), STEEL),
    front(`${id}_axle`, bar(at, 35), both(45, 58, y), BRIGHT),
  ];
}

/** The hook block, without the sheaves that turn in it. */
function block(): Solid[] {
  const cheeks: readonly Span[] = [...both(196, 216), ...both(110, 130)];
  return [
    side("block_cheek", box(-150, 2850, 150, 3320), cheeks, YELLOW),
    side("block_side", box(-150, 2850, 150, 3320), both(216, 224), STRIPES),
    side("block_head", box(-110, 3320, 110, 3345), [-224, 224], DARK),
    side("block_hub", bar([0, SHEAVE_Z], 60), both(224, 244), BRIGHT),
    side("block_rope", { at: [0, SHEAVE_Z], inner: FALL.y - 10, outer: FALL.y + 10, from: 180, to: 360 }, both(FALL.x - 10, FALL.x + 10), ROPES),
    side("block_yoke", box(-110, 2730, 110, 2850), [-224, 224], DARK),
    plan("hook_shank", bar([0, 0], 48), [2620, 2730], BRIGHT),
    plan("hook_nut", bar([0, 0], 80), [2690, 2730], DARK),
    side("hook", { at: [0, 2530], inner: 60, outer: 125, from: 90, to: 375 }, near(0, 36), BRIGHT),
  ];
}

const blockSheaves = (): Solid[] => [
  side("block_sheave", bar([0, SHEAVE_Z], FALL.y - 15, { ring: { count: 6, out: 115, r: 34 } }), both(FALL.x - 18, FALL.x + 18), STEEL),
  side("block_axle", bar([0, SHEAVE_Z], 36), [[-196, -188], [-152, -130], [130, 152], [188, 196]], BRIGHT),
];

function load(): Solid[] {
  const [long, wide, high] = LOAD.size, top = LOAD.low + high, eye = 700, hang = 2478;
  const sling = (s: number): Point[] => {
    const strap: Point[] = [[38 * s, hang], [(eye + 6) * s, top + 58], [(eye + 24) * s, top + 72], [38 * s, hang + 24]];
    return s > 0 ? strap : strap.reverse();
  };
  return [
    front("load_block", box(-long / 2, LOAD.low, long / 2, top), near(0, wide / 2), CONCRETE),
    front("load_eye", box(eye - 45, top, eye + 45, top + 90), both(20, 34), DARK), front("load_eye_far", box(-eye - 45, top, -eye + 45, top + 90), both(20, 34), DARK),
    front("load_pin", bar([eye, top + 55], 20), near(0, 48), BRIGHT), front("load_pin_far", bar([-eye, top + 55], 20), near(0, 48), BRIGHT),
    front("sling_left", sling(-1), near(0, 18), SLING), front("sling_right", sling(1), near(0, 18), SLING),
    front("sling_eye", box(-38, hang, 38, hang + 24), near(0, 18), SLING),
  ];
}

/** Three levers on a stand by the south end of the rails. */
function post(): Solid[] {
  const { y, pivot, xs: { travel, trolley: across, hoist } } = POST;
  return [
    side("post_stand", [[y - 150, 0], [y + 150, 0], [y + 150, 1000], [y - 150, 920]], near(across, 350), DARK),
    front("post_plate", box(across - 340, 640, across + 340, 810), [y - 160, y - 150], LABELS),
    front("post_kick", box(across - 340, 60, across + 340, 260), [y - 160, y - 150], STRIPES),
    side("post_fork", box(y - 30, 930, y + 30, pivot + 30), [...both(20, 32, travel), ...both(20, 32, hoist)], STEEL),
    front("post_fork_across", box(across - 30, 930, across + 30, pivot + 30), both(20, 32, y), STEEL),
  ];
}

function lever(id: string, x: number, along: "x" | "y", knob: string): Solid[] {
  const { y, pivot } = POST;
  return [
    along === "x" ? side(`${id}_hub`, bar([y, pivot], 24), near(x, 18), BRIGHT) : front(`${id}_hub`, bar([x, pivot], 24), near(y, 18), BRIGHT),
    plan(`${id}_rod`, bar([x, y], 12), [pivot, pivot + 240], BRIGHT),
    plan(`${id}_knob`, bar([x, y], 24), [pivot + 220, pivot + 290], knob),
  ];
}

interface Body { readonly id: string; readonly name: string; readonly solids: readonly Solid[]; readonly joint?: Omit<PartModel3["joints"][number], "id" | "name" | "child"> }
type Along = "x" | "y" | "z";
const axis = (along: Along, x = 0, y = 0, z = 0) => ({ at: { x, y, z }, along });
const slides = (parent: string, along: Along, formula: string): Body["joint"] => ({ kind: "prismatic", parent, axis: axis(along), value: { formula } }) as Body["joint"];
const turns = (parent: string, along: Along, at: readonly [number, number, number], formula: string): Body["joint"] => ({ kind: "revolute", parent, axis: axis(along, ...at), value: { formula } }) as Body["joint"];
const fixed = (parent: string): Body["joint"] => ({ kind: "fixed", parent });
const DEG = "57.29577951308232";

// Long bodies are kept apart from each other, though they are bolted together: a walk treats each as a box, and one
// box round the whole crane would have everyone under it in its way.
function bodies(): readonly Body[] {
  const main = "frame_west";
  return [
    ...ENDS.map(([name, s]): Body => ({ id: `rail_${name}`, name: `Floor rail, ${name}`, solids: rail(name, s) })),
    { id: "post", name: "Lever stand", solids: post() },
    ...ENDS.map(([name, s]): Body => ({ id: `frame_${name}`, name: `A-frame, ${name}`, solids: frame(name, s), joint: s < 0 ? slides("ground", "y", "travel") : fixed(main) })),
    ...ENDS.flatMap(([name, s]) => SIDES.flatMap(([way, k]) => [-1, 1].map((w): Body => {
      const id = `wheel_${name}_${way}_${w < 0 ? "a" : "b"}`, y = k * 2400 + w * WHEEL.apart;
      return { id, name: `Rail wheel, ${name} ${way}`, solids: wheel(id, s * RAIL_X, y), joint: turns(main, "x", [s * RAIL_X, y, RAIL_TOP + WHEEL.r], `-travel / ${WHEEL.r} * ${DEG}`) };
    }))),
    ...SIDES.map(([name, s]): Body => ({ id: `girder_${name}`, name: `Girder, ${name}`, solids: girder(name, s), joint: fixed(main) })),
    { id: "walkway", name: "Walkway", solids: walkway(), joint: fixed(main) },
    ...ENDS.map(([name, s]): Body => ({ id: `tie_${name}`, name: `End tie, ${name}`, solids: tie(name, s), joint: fixed(main) })),
    { id: "cab", name: "Cab", solids: cab(), joint: fixed(main) },
    { id: "landing", name: "Ladder and landing", solids: landing(), joint: fixed(main) },
    { id: "trolley", name: "Trolley", solids: trolley(), joint: slides(main, "x", "trolley") },
    ...ENDS.flatMap(([name, s]) => SIDES.map(([way, k]): Body => {
      const id = `trolley_wheel_${name}_${way}`, x = s * TROLLEY_WHEEL.x, y = k * GIRDER.y;
      return { id, name: `Trolley wheel, ${name} ${way}`, solids: trolleyWheel(id, x, y), joint: turns("trolley", "y", [x, y, TROLLEY_WHEEL.z], `trolley / ${TROLLEY_WHEEL.r} * ${DEG}`) };
    })),
    // Two falls shorten for each rope the drum takes in, so it winds twice what the hook rises.
    { id: "drum", name: "Rope drum", solids: drum(), joint: turns("trolley", "x", [0, DRUM.y, DRUM.z], `-2 * raise / ${DRUM.pitch} * ${DEG}`) },
    ...Array.from({ length: ROPE.pieces - 1 }, (_, i): Body => ({ id: `rope_${i + 2}`, name: `Rope, piece ${i + 2}`, solids: rope(i + 1), joint: slides("trolley", "z", `raise * ${i + 1} / ${ROPE.pieces - 1}`) })),
    { id: "block", name: "Hook block", solids: block(), joint: slides("trolley", "z", "raise") },
    { id: "block_sheaves", name: "Hook block sheaves", solids: blockSheaves(), joint: turns("block", "x", [0, 0, SHEAVE_Z], `raise / ${FALL.y} * ${DEG}`) },
    { id: "load", name: "Precast block", solids: load(), joint: fixed("block") },
    { id: "lever_travel", name: "Travel lever", solids: lever("lever_travel", POST.xs.travel, "x", RED), joint: turns("ground", "x", [0, POST.y, POST.pivot], `-${POST.lean} * travel / ${TRAVEL.max}`) },
    { id: "lever_trolley", name: "Trolley lever", solids: lever("lever_trolley", POST.xs.trolley, "y", MOTOR), joint: turns("ground", "y", [POST.xs.trolley, 0, POST.pivot], `${POST.lean} * trolley / ${TROLLEY.max}`) },
    { id: "lever_hoist", name: "Hoist lever", solids: lever("lever_hoist", POST.xs.hoist, "x", YELLOW), joint: turns("ground", "x", [0, POST.y, POST.pivot], `${POST.lean} * (raise - ${RAISE.max / 2}) / ${RAISE.max / 2}`) },
  ];
}

const PLANES = { side: "center_lr", front: "center_fb", plan: "base" } as const;
const solidIds = ({ id, through }: Solid): string[] => through.map((_, i) => (through.length === 1 ? id : `${id}__${i + 1}`));
type Sketch = PartModel3["sketches"][number];

function sketch({ id, on, outline }: Solid): { readonly sketch: Sketch; readonly outer: string[]; readonly holes: string[][] } {
  const whole = (points: Sketch["points"], entities: Sketch["entities"]): Sketch => ({ id, name: id, plane: PLANES[on], points, entities, constraints: points.map(({ id: point, u, v }) => ({ kind: "fix", point, u, v })) });
  if ("from" in outline) {
    const { at: [u, v], inner, outer, from, to } = outline;
    const on = (name: string, r: number, deg: number) => ({ id: `${id}_${name}`, u: u + r * Math.cos((deg * Math.PI) / 180), v: v + r * Math.sin((deg * Math.PI) / 180) });
    const [c, a, b, d, e] = [{ id: `${id}_c`, u, v }, on("a", outer, from), on("b", outer, to), on("d", inner, from), on("e", inner, to)];
    return {
      sketch: whole([c, a, b, d, e], [
        { kind: "arc", id: `${id}_out`, center: c.id, start: a.id, end: b.id }, { kind: "line", id: `${id}_end`, a: b.id, b: e.id },
        { kind: "arc", id: `${id}_in`, center: c.id, start: d.id, end: e.id }, { kind: "line", id: `${id}_start`, a: d.id, b: a.id },
      ]),
      outer: [`${id}_out`, `${id}_end`, `${id}_in`, `${id}_start`], holes: [],
    };
  }
  if ("r" in outline) {
    const { at: [u, v], r, hole, ring } = outline;
    const round = ring ? Array.from({ length: ring.count }, (_, i) => ({ id: `${id}_h${i}`, turn: (2 * Math.PI * i) / ring.count, r: ring.r, out: ring.out })) : [];
    return {
      sketch: whole(
        [{ id: `${id}_c`, u, v }, ...round.map((h) => ({ id: `${h.id}_c`, u: u + h.out * Math.cos(h.turn), v: v + h.out * Math.sin(h.turn) }))],
        [{ kind: "circle", id: `${id}_edge`, center: `${id}_c`, radius: r }, ...(hole ? [{ kind: "circle" as const, id: `${id}_bore`, center: `${id}_c`, radius: hole }] : []), ...round.map((h) => ({ kind: "circle" as const, id: h.id, center: `${h.id}_c`, radius: h.r }))],
      ),
      outer: [`${id}_edge`], holes: [...(hole ? [[`${id}_bore`]] : []), ...round.map((h) => [h.id])],
    };
  }
  const points = outline.map(([u, v], i) => ({ id: `${id}_p${i}`, u, v }));
  const lines = points.map((p, i) => ({ kind: "line" as const, id: `${id}_e${i}`, a: p.id, b: `${id}_p${(i + 1) % points.length}` }));
  return { sketch: whole(points, lines), outer: lines.map((l) => l.id), holes: [] };
}

/** A part has room for 200 sketches, so the same outline on the same plane is drawn once however many solids it makes. */
function draw(solids: readonly Solid[]): Pick<PartModel3, "sketches" | "profiles" | "features"> {
  const drawn = new Map<string, { readonly id: string } & ReturnType<typeof sketch>>();
  const outlineOf = (solid: Solid) => {
    const key = JSON.stringify([solid.on, solid.outline]);
    const known = drawn.get(key) ?? { id: solid.id, ...sketch(solid) };
    drawn.set(key, known);
    return `${known.id}_outline`;
  };
  const features = solids.flatMap((solid) => {
    const profile = outlineOf(solid);
    return solidIds(solid).map((id, i) => {
      const [from, to] = solid.through[i] ?? [0, 0];
      // The front plane looks along -y.
      const [start, end] = solid.on === "front" ? [-to, -from] : [from, to];
      return { kind: "extrude" as const, id, name: id, operation: "join" as const, profile, start, end, material: solid.material, ...(SPECKS.test(solid.id) ? { visibility: ["medium", "fine"] as ("medium" | "fine")[] } : {}) };
    });
  });
  const all = [...drawn.values()];
  return {
    sketches: all.map((d) => d.sketch),
    profiles: all.map(({ id, outer, holes }) => ({ id: `${id}_outline`, name: id, sketch: id, outer: { edges: outer }, ...(holes.length > 0 ? { holes: holes.map((edges) => ({ edges })) } : {}) })),
    features,
  };
}

/** Too small to print: a sheet's coarse view leaves these out, and a walk shows them. */
const SPECKS = /^(still_sheave|hook_shank|cab_seat|ladder_rung|walkway_mid|wheel_.*(_flange|_tread)|block_sheave|drum_flange|trolley_wheel|drum_(wraps|bolt)|motor_(fins|cowl|brake)|bearing_cap|still_(pin|rope)|gearbox_lid|block_(rope|axle|hub)|hook_nut|load_pin|trolley_bumper|cab_(pod|lever)|lever_.*_hub|.*(_axle|_hub_|_buffer|_beacon|_motor|_gearbox))/;

/**
 * A lever on the stand, and what it sets going: each use sends the crane on to the next of three places. The lever sends a
 * signal, and the second of these answers it and takes the move over. A walk lets what a hand moves go through that person,
 * and a lever that leans with the crane is held by whoever pulled it. What a signal moves stops for them too.
 */
function throwing(id: string, name: string, param: GantryCraneFacts["controls"][number]["param"], x: number, places: readonly (readonly [name: string, action: string, value: number])[]): PartInteraction[] {
  const goes = { signal: GANTRY_CRANE.links[param].param, seconds: 8, states: places.map(([state, action, value]) => ({ name: state, action, values: { [param]: value } })) };
  return [
    { id, name, trigger: "use", body: `lever_${id}`, grip: { kind: "lever", at: [x, POST.y, POST.pivot + 250], out: [0, -1, 0], along: [0, 0, 1], thicknessMm: 48 }, ...goes },
    { id: `${id}_linked`, name, trigger: "signal", ...goes },
  ];
}

/** A gantry crane on its own floor rails, 12 m between them, with an 8,400 kg block on its hook. */
export function gantryCraneType(): PartTypeDefinition {
  const all = bodies();
  const grip = (y: number) => ({ kind: "bar", body: "cab", at: [-3750, y, SEAT.z + 330], out: [-1, 0, 0], along: [0, 0, 1], thicknessMm: 26 }) as const;
  const fall = { x: FALL.x, y: FALL.y, z: SHEAVE_Z };
  return partDefinition("Big movers", {
    typeName: "Gantry crane", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], materials: [...MATERIALS],
    source: { kind: "builtin", libraryVersion: "big-movers-1" },
    instanceParams: [
      ...CONTROLS.map(({ name, param, min, max, start }) => ({ name: param, label: param === "raise" ? "Load raised" : `${name} from the middle`, kind: "length" as const, unit: "mm" as const, min, max, default: start })),
      ...CONTROLS.map(({ name, param }) => ({ name: GANTRY_CRANE.links[param].param, label: `${name} works with`, kind: "text" as const, default: GANTRY_CRANE.links[param].value })),
    ],
    model: {
      schema: 3, id: "gantry_crane", referencePlanes: [], symbols: [], planDisplay: "model", types: [], ...draw(all.flatMap(({ solids }) => solids)),
      bodies: all.map(({ id, name, solids }) => ({ id, name, features: solids.flatMap(solidIds) })),
      joints: all.flatMap(({ id, name, joint }) => (joint ? [{ ...joint, id: `${id}_joint`, name, child: id } as PartModel3["joints"][number]] : [])),
      // It moves nothing. It says when the last piece of rope has come off the hook block.
      closures: [{ kind: "coincident", id: "rope_foot", name: "Rope on the hook block", a: { body: `rope_${ROPE.pieces}`, at: fall }, b: { body: "block", at: fall } }],
    },
    behaviors: [{
      kind: "stationary_drive", name: "Gantry crane", seat: SEAT, seatBody: "cab", forwardDeg: 0,
      // Travel moves the bridge along the rails. The rails themselves stay on the floor.
      topSpeedMmPerSec: 0, accelerationMmPerSec2: 0, turnDegPerSec: 0,
      controls: CONTROLS.map(({ name, param, perSecond }) => ({ name, param, perSecond })),
      grips: { left: grip(SEAT.y + 340), right: grip(SEAT.y - 340) },
    }],
    interactions: [
      ...throwing("travel", "Travel lever", "travel", POST.xs.travel, [["Near end", "Bring near", TRAVEL.min], ["Middle", "Send to the middle", 0], ["Far end", "Send far", TRAVEL.max]]),
      ...throwing("trolley", "Trolley lever", "trolley", POST.xs.trolley, [["Cab end", "Send to the cab end", TROLLEY.min], ["Middle", "Send to the middle", 0], ["Other end", "Send to the other end", TROLLEY.max]]),
      ...throwing("hoist", "Hoist lever", "raise", POST.xs.hoist, [["Down", "Lower", RAISE.min], ["Halfway", "Lift halfway", RAISE.max / 2], ["Up", "Lift", RAISE.max]]),
    ],
  });
}
