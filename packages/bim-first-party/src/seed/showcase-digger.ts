// SPDX-License-Identifier: Apache-2.0
import { driveControls, driveOf, GROUND_BODY, partBodyPoses, partDefinition, type Command, type PartMaterial, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { ARM_BEHAVIOR, ARM_STRESS_CAVEAT, solveArm, type ArmSpec } from "@permitzip/bim-pack-structural";
import { to } from "@permitzip/bim-units";
import { showcaseTable } from "./showcase-table";

const sheetId = "sheet-g453-digger";
/** Samples, so the building's own schedules leave them out. */
export const DIGGER_GROUP = "group-g453-digger";
const origin = { x: 60_000, y: 660_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

// Every size here is made up. Part frame: x across, y ahead, z up, the slew centre at 0, 0. Everything is drawn with the
// arm straight out ahead and its joints at 0, a pose for drawing that the controls can't reach.
type Point = readonly [y: number, z: number];
type Span = readonly [from: number, to: number];
type Quad = readonly [Point, Point, Point, Point];
interface Round { readonly at: Point; readonly r: number; readonly hole?: number }

const PIN: Readonly<Record<"boom" | "stick" | "bucket" | "hook", Point>> = { boom: [500, 1700], stick: [6500, 1700], bucket: [9500, 1700], hook: [10_050, 2300] };
/** The middle of the arm. */
const ARM_X = 150;
/** The weight hangs this far below the hook, and is this big: x, y, z. */
const WEIGHT = { drop: 1500, size: [1000, 1000, 510], steelKgPerM3: 7850 } as const;
const BARRIER = { near: 11_000, high: 1100, block: 1000, blocks: 6, deep: 300 } as const;
/** The slab's edges about the slew centre: x, then y. */
const SLAB = { x: [-11_500, 11_500], y: [-11_500, 14_500] } as const;

const paint = (word: string, name: string, color: string, more: Partial<PartMaterial> = {}): PartMaterial => ({ id: `part.${word}`, name, color, roughness: 0.5, ...more });
const BODY = "part.body", DARK = "part.dark", SHOE = "part.shoe", WHEEL = "part.wheel", STEEL = "part.steel", CHROME = "part.chrome", GLASS = "part.glass", SEAT = "part.seat", LAMP = "part.lamp", BEACON = "part.beacon", STRIPES = "part.stripes", LOAD = "part.load";
const MATERIALS: readonly PartMaterial[] = [
  paint("body", "Machine yellow", "#f2ae14", { roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.3 }),
  paint("dark", "Charcoal paint", "#2a2d31", { roughness: 0.6 }),
  paint("shoe", "Track steel", "#45494e", { metalness: 0.6, roughness: 0.6 }),
  paint("wheel", "Worn steel", "#71777e", { metalness: 0.7, roughness: 0.45 }),
  paint("steel", "Plain steel", "#8d949b", { metalness: 0.7, roughness: 0.42 }),
  paint("chrome", "Hard chrome", "#e6ebf0", { metalness: 0.95, roughness: 0.12 }),
  paint("glass", "Cab glass", "#a9c8d8", { roughness: 0.06, opacity: 0.14 }),
  paint("seat", "Black vinyl", "#17191c", { roughness: 0.8 }),
  paint("lamp", "Work lamp", "#fdf6dc", { roughness: 0.2 }),
  paint("beacon", "Amber beacon", "#ff8a00", { roughness: 0.2, clearcoat: 0.8 }),
  // Seen from behind.
  paint("stripes", "Counterweight, striped", "#2a2d31", { roughness: 0.5, textures: { fit: "once", faces: ["right"], paint: { color: {
    width: 1024, height: 256, marks: [{ kind: "repeat", dx: 128, dy: 0, columns: 10, rows: 1, marks: [{ kind: "path", closed: true, points: [-128, 256, -64, 256, 64, 0, 0, 0], fill: "#f2ae14" }] }],
  } } } }),
  paint("load", "Test weight, painted", "#c62f22", { roughness: 0.5, textures: { fit: "once", faces: ["front", "back", "left", "right"], paint: { color: {
    width: 1024, height: 522, marks: [
      { kind: "rect", x: 26, y: 26, width: 972, height: 470, radius: 18, stroke: "#ffffff", strokeWidth: 12 },
      { kind: "text", text: "TEST WEIGHT", x: 512, y: 170, height: 124, bold: true, fill: "#ffffff" },
      { kind: "text", text: `${kilograms().toLocaleString("en-US")} kg`, x: 512, y: 350, height: 160, bold: true, fill: "#ffffff" },
    ],
  } } } }),
];

/** The block alone, without its hangers. */
function kilograms(): number {
  return Math.round(blockKg());
}
function blockKg(): number {
  const [x, y, z] = WEIGHT.size;
  return (x * y * z * WEIGHT.steelKgPerM3) / 1e9;
}

/** One outline drawn once and pushed straight through each of its spans. Four straight sides or a circle, so Moves can read every piece. */
interface Solid {
  readonly id: string;
  readonly name?: string;
  /** `side`: y and z, pushed along x. `front`: x and z, pushed along y. `plan`: x and y, pushed up. */
  readonly on: "side" | "front" | "plan";
  readonly outline: Quad | Round;
  readonly through: readonly Span[];
  readonly material: string;
}

const box = (y0: number, z0: number, y1: number, z1: number): Quad => [[y0, z0], [y1, z0], [y1, z1], [y0, z1]];
const side = (id: string, outline: Quad | Round, through: Span | readonly Span[], material: string, name?: string): Solid =>
  ({ id, on: "side", outline, through: isSpan(through) ? [through] : through, material, ...(name ? { name } : {}) });
const isSpan = (s: Span | readonly Span[]): s is Span => typeof s[0] === "number";
/** The same on the left and on the right of `middle`. */
const both = (from: number, to: number, middle = 0): readonly Span[] => [[middle - to, middle - from], [middle + from, middle + to]];
const pin = (id: string, centre: Point, r: number, x: Span): Solid => side(id, { at: centre, r }, x, CHROME);
const upright = (id: string, [x, y]: Point, r: number, z: Span, material: string): Solid => ({ id, on: "plan", outline: { at: [x, y], r }, through: [z], material });

/** Shoes round a frame and its wheels, 4,200 long and 900 high, the same each side. */
function tracks(): Solid[] {
  const wide = both(900, 1500), thick = 45;
  const shoes = [0, 900 - thick].flatMap((z, run) => Array.from({ length: 11 }, (_, i) => side(`shoe_${run ? "top" : "low"}_${i + 1}`, box(-1635 + 300 * i, z, -1365 + 300 * i, z + thick), wide, SHOE, "Track")));
  const outside: readonly Point[] = [[1650, 0], [1950, 110], [2100, 330], [2100, 570], [1950, 790], [1650, 900]];
  const inside: readonly Point[] = [[1642, 45], [1923, 148], [2055, 342], [2055, 558], [1923, 752], [1642, 855]];
  const along = ([ay, az]: Point, [by, bz]: Point, share: number): Point => [ay + (by - ay) * share, az + (bz - az) * share];
  const ends = [1, -1].flatMap((way) => outside.slice(1).map((next, i) => {
    const [a, c, d] = [outside[i], inside[i + 1], inside[i]];
    if (!a || !c || !d) throw new Error("the track's ends have five shoes each");
    const corners = [along(a, next, 0.05), along(a, next, 0.95), along(d, c, 0.95), along(d, c, 0.05)] as const;
    const [p, q, r, s] = way > 0 ? corners : [corners[1], corners[0], corners[3], corners[2]];
    const turned = ([y, z]: Point): Point => [way * y, z];
    return side(`shoe_${way > 0 ? "front" : "rear"}_${i + 1}`, [turned(p), turned(q), turned(r), turned(s)], wide, SHOE, "Track");
  }));
  const rollers = [-1050, -350, 350, 1050];
  return [
    ...shoes, ...ends,
    side("chain_low", box(-1600, 45, 1600, 95), both(1040, 1360), DARK, "Track"), side("chain_top", box(-1600, 805, 1600, 855), both(1040, 1360), DARK, "Track"),
    side("track_frame", box(-1270, 320, 1270, 640), both(900, 1370), DARK, "Track frame"),
    ...[-1, 1].flatMap((end) => [
      side(end < 0 ? "sprocket" : "idler", { at: [end * 1650, 450], r: 345 }, both(1080, 1320), WHEEL, "Track wheel"),
      side(end < 0 ? "sprocket_hub" : "idler_hub", { at: [end * 1650, 450], r: 150 }, both(1040, 1400), BODY, "Track wheel"),
    ]),
    ...rollers.map((y, i) => side(`roller_${i + 1}`, { at: [y, 200], r: 105 }, both(1040, 1400), WHEEL, "Track roller")),
    ...[-600, 600].map((y, i) => side(`carrier_${i + 1}`, { at: [y, 725], r: 80 }, both(1080, 1320), WHEEL, "Track roller")),
    side("axle_frame", box(-900, 350, 900, 800), [-900, 900], DARK, "Axle frame"),
    { id: "turntable", name: "Turntable", on: "plan", outline: { at: [0, 0], r: 700 }, through: [[800, 1050]], material: STEEL },
  ];
}

/** The boom foot sits in the slot between x -100 and 400. The cab is on the left. */
function house(): Solid[] {
  const cab: Span = [-1250, -450], inner: Span = [-1190, -510], posts: readonly Span[] = [[-1250, -1190], [-510, -450]];
  return [
    side("deck", box(-2600, 1050, 900, 1250), [-1250, 1250], DARK),
    side("engine_house", box(-2100, 1250, 100, 2000), [-1250, 1250], BODY),
    side("hood", [[-1950, 2000], [-250, 2000], [-400, 2110], [-1800, 2110]], [-900, 350], BODY),
    ...Array.from({ length: 6 }, (_, i) => side(`louver_${i + 1}`, box(-1750, 1420 + 75 * i, -950, 1460 + 75 * i), both(1245, 1258), DARK)),
    side("counterweight", [[-2480, 1250], [-2100, 1250], [-2100, 1900], [-2600, 1800]], [-1250, 1250], STRIPES),
    side("slot_left", box(100, 1250, 900, 2000), [-140, -100], DARK),
    side("house_right", [[100, 1250], [900, 1250], [900, 1720], [100, 2000]], [400, 1250], BODY),
    ...[-2000, -1080, -160].map((y, i) => side(`rail_post_${i + 1}`, box(y, 2000, y + 40, 2380), both(1190, 1230), DARK)),
    side("rail_top", box(-2000, 2380, -120, 2420), both(1190, 1230), DARK),
    upright("exhaust", [780, -1500], 60, [2000, 2560], STEEL),
    upright("air_cleaner", [780, -950], 120, [2000, 2270], DARK),
    upright("air_cleaner_cap", [780, -950], 150, [2270, 2310], DARK),
    // The cab, its windscreen up out of the driver's way.
    side("cab_floor", box(100, 1250, 900, 1290), cab, DARK),
    side("cab_front_post", box(840, 1250, 900, 2850), posts, DARK),
    side("cab_back_post", box(100, 1250, 160, 2850), posts, DARK),
    side("cab_sides", box(160, 1290, 840, 1700), [[-1250, -1225], [-475, -450]], BODY),
    side("cab_side_glass", box(160, 1700, 840, 2850), [[-1240, -1230], [-470, -460]], GLASS),
    side("cab_front", box(865, 1290, 900, 1600), inner, BODY),
    side("cab_back", box(100, 1290, 130, 1950), inner, BODY),
    side("cab_back_glass", box(110, 1950, 120, 2850), inner, GLASS),
    // Glass between two rails, so the driver sees the boom overhead.
    side("cab_roof_rail", box(100, 2850, 900, 2910), posts, BODY),
    side("cab_roof_glass", box(100, 2870, 900, 2890), inner, GLASS),
    side("lamps", box(900, 2800, 950, 2890), [[-1200, -1060], [-640, -500]], LAMP),
    upright("beacon", [-1220, 220], 28, [2910, 3010], BEACON),
    side("seat", box(140, 1290, 550, 1650), [-1075, -575], SEAT),
    side("seat_back", [[130, 1650], [220, 1650], [190, 2200], [130, 2200]], [-1045, -605], SEAT),
    side("armrests", box(230, 1830, 620, 1890), both(275, 335, SEAT_X), SEAT),
    side("armrest_posts", box(330, 1290, 420, 1830), both(285, 325, SEAT_X), DARK),
    upright("lever_left", [LEVERS.left, LEVERS.y], 13, [1890, 2060], DARK),
    upright("lever_right", [LEVERS.right, LEVERS.y], 13, [1890, 2060], DARK),
    // What the arm hangs on.
    pin("foot_pin", PIN.boom, 60, [-140, 440]),
    side("ram_bracket", [[900, 1050], [1060, 1080], [1060, 1220], [900, 1250]], [100, 200], DARK),
    pin("ram_bracket_pin", RAMS.boom.base, 35, [-40, 340]),
  ];
}
const SEAT_X = -825;
const LEVERS = { left: SEAT_X - 305, right: SEAT_X + 305, y: 570 } as const;

/** The boom in two straight pieces and what is welded to it. Each piece is a body of its own, so its box is no fatter than it is. */
const KNEE = [[3500, 2597.9167], [3500, 3302.0833]] as const;
const boomBoxes = {
  lower: [side("lower_boom", [[625, 1400], KNEE[0], KNEE[1], [375, 2000]], [-75, 375], BODY)],
  upper: [side("upper_boom", [KNEE[0], [5715, 1675], [5965, 2275], KNEE[1]], [-75, 375], BODY)],
};
const boomFittings = (): Solid[] => [
  side("ear", [[5715, 1675], [6460, 1530], [6670, 1740], [5965, 2275]], both(190, 225, ARM_X), DARK),
  pin("stick_pin", PIN.stick, 60, [-75, 375]),
  side("lift_lug", [[3035, 2270], [3215, 2270], [3315, 2540], [2885, 2360]], [100, 200], DARK),
  pin("lift_lug_pin", RAMS.boom.eye, 35, [-40, 340]),
  side("stick_ram_lug", [[2940, 3050], [3430, 3220], [3270, 3670], [3130, 3670]], both(95, 130, ARM_X), DARK),
  pin("stick_ram_lug_pin", RAMS.stick.base, 40, [20, 280]),
];
const stickBox = [side("stick_box", box(5900, 1450, 9500, 1950), [-25, 325], BODY)];
const stickFittings = (): Solid[] => [
  side("tail_lug", [[5900, 1720], [6150, 1950], [5580, 2200], [5405, 2095]], both(90, 125, ARM_X), DARK),
  pin("tail_lug_pin", RAMS.stick.eye, 40, [25, 275]),
  side("bucket_ram_lug", [[7050, 1940], [7350, 1940], [7260, 2245], [7140, 2245]], both(85, 120, ARM_X), DARK),
  pin("bucket_ram_lug_pin", RAMS.bucket.base, 35, [30, 270]),
];

const bucket = (): Solid[] => [
  side("bucket_ear", [[9390, 1590], [9800, 1590], [9800, 2150], [9390, 1810]], [[-75, -35], [335, 375]], DARK),
  pin("bucket_pin", PIN.bucket, 50, [-75, 375]),
  side("bucket_eye_lug", [[9090, 2040], [9800, 2000], [9800, 2150], [9110, 2165]], both(85, 120, ARM_X), DARK),
  pin("bucket_eye_pin", RAMS.bucket.eye, 35, [30, 270]),
  side("bucket_top", box(9770, 1680, 9800, 2150), [-250, 550], STEEL),
  side("bucket_back", [[9800, 2120], [10_400, 2000], [10_406, 2030], [9800, 2150]], [-250, 550], STEEL),
  side("bucket_floor", [[10_400, 2000], [10_650, 1250], [10_680, 1260], [10_406, 2030]], [-250, 550], STEEL),
  side("bucket_side", [[9800, 1350], [10_650, 1250], [10_400, 2000], [9800, 2120]], both(370, 400, ARM_X), STEEL),
  side("bucket_tooth", [[10_623, 1305], [10_715, 1092], [10_726, 1096], [10_669, 1320]], [-240, -58, 105, 268, 450].map((x): Span => [x, x + 90]), CHROME),
  side("hook_lug", [[9900, 2095], [10_240, 2030], [10_110, 2350], [9990, 2350]], both(370, 400, ARM_X), DARK),
  pin("hook_pin", PIN.hook, 40, [-340, 640]),
];

function testWeight(): Solid[] {
  const [y, z] = PIN.hook, [wide, deep, high] = WEIGHT.size, top = z - WEIGHT.drop;
  return [
    side("hanger", box(y - 40, top, y + 40, z + 60), both(430, 470, ARM_X), DARK),
    side("test_weight", box(y - deep / 2, top - high, y + deep / 2, top), [ARM_X - wide / 2, ARM_X + wide / 2], LOAD),
  ];
}

/** A hydraulic ram, drawn level along y from its base eye. Its barrel turns toward the eye it reaches for and its rod slides, so both ends stay on their pins. */
interface Ram {
  readonly label: string;
  /** The bodies its two ends are pinned to. */
  readonly from: string;
  readonly to: string;
  readonly base: Point;
  readonly eye: Point;
  /** One for each ram side by side. */
  readonly xs: readonly number[];
  readonly bore: number;
  readonly rod: number;
  readonly tube: number;
  readonly eyeRadius: number;
  readonly eyeWidth: number;
  /** Along the ram from its base eye: where the end cap starts, the gland starts, the piston starts and the rod's eye is, as drawn. */
  readonly cap: number;
  readonly gland: number;
  readonly piston: Span;
  readonly drawnMm: number;
  /** Where its far eye is from its base eye, ahead and up, in the frame of the body its base is on. */
  readonly reach: readonly [ahead: string, up: string];
}
const RAMS: Readonly<Record<"boom" | "stick" | "bucket", Ram>> = {
  boom: {
    label: "Boom ram", from: "house", to: "boom", base: [1000, 1150], eye: [3125, 2330], xs: [20, 280], bore: 120, rod: 85, tube: 150, eyeRadius: 70, eyeWidth: 120, cap: 90, gland: 1440, piston: [450, 530], drawnMm: 2600,
    reach: ["2625 * cos(boom) - 630 * sin(boom) - 500", "2625 * sin(boom) + 630 * cos(boom) + 550"],
  },
  stick: {
    label: "Stick ram", from: "boom", to: "stick", base: [3200, 3600], eye: [5500, 2100], xs: [ARM_X], bore: 140, rod: 95, tube: 170, eyeRadius: 75, eyeWidth: 130, cap: 100, gland: 2440, piston: [800, 900], drawnMm: 3600,
    reach: ["3300 - 1000 * cos(stick) - 400 * sin(stick)", "400 * cos(stick) - 1000 * sin(stick) - 1900"],
  },
  bucket: {
    label: "Bucket ram", from: "stick", to: "bucket", base: [7200, 2180], eye: [9150, 2100], xs: [ARM_X], bore: 120, rod: 85, tube: 145, eyeRadius: 65, eyeWidth: 110, cap: 90, gland: 1640, piston: [450, 530], drawnMm: 2400,
    reach: ["2300 - 350 * cos(bucket) - 400 * sin(bucket)", "400 * cos(bucket) - 350 * sin(bucket) - 480"],
  },
};

/**
 * How the arm carries its load, for the structural add-on: the pins and rams above, and what the boom and stick are
 * welded from. Their own boxes come first in each list of bodies. The boom's box stops where its two side plates start.
 */
function arm(): ArmSpec {
  const ram = (name: string, { base, eye, xs, bore, rod }: Ram) => ({ name, base, eye, count: xs.length, boreMm: bore, rodMm: rod });
  return {
    house: "house", yieldMpa: 355, yieldSource: "Declared for this made-up machine", fullColorMpa: 90,
    links: [
      {
        name: "Boom", bodies: ["boom", "boom_upper", "boom_fittings"], pin: PIN.boom, path: [PIN.boom, [3500, 2950], PIN.stick], ram: ram("Lift rams", RAMS.boom),
        box: { widthMm: 450, depthMm: 650, webMm: 10, flangeMm: 14, fromMm: 0, toMm: 5785 },
      },
      { name: "Stick", bodies: ["stick", "stick_fittings"], pin: PIN.stick, path: [[5900, 1700], PIN.bucket], ram: ram("Stick ram", RAMS.stick), box: { widthMm: 350, depthMm: 500, webMm: 10, flangeMm: 12 } },
      { name: "Bucket", bodies: ["bucket"], pin: PIN.bucket, ram: ram("Bucket ram", RAMS.bucket), massKg: 900, centre: [10_000, 1700] },
    ],
    load: { body: "weight", at: PIN.hook, massKg: blockKg() },
  };
}

type Parts = Pick<PartModel3, "sketches" | "profiles" | "features">;
interface Body { readonly id: string; readonly name: string; readonly solids: readonly Solid[] }

function ramBodies(name: string, { label, base: [y0, z0], xs, bore, rod, tube, eyeRadius, eyeWidth, cap, gland, piston, drawnMm }: Ram): readonly [barrel: Body, rod: Body] {
  const id = `${name}_ram`;
  const across = (width: number) => xs.map((x): Span => [x - width / 2, x + width / 2]);
  /** Round, along the ram. Its circle is drawn at each of `xs`. */
  const round = (piece: string, diameter: number, [from, to]: Span, material: string, hole?: number): Solid[] => xs.map((x, i) =>
    ({ id: `${id}_${piece}${xs.length > 1 ? `_${i + 1}` : ""}`, on: "front", outline: { at: [x, z0], r: diameter / 2, ...(hole ? { hole: hole / 2 } : {}) }, through: [[y0 + from, y0 + to]], material }));
  return [
    { id: `${name}_barrel`, name: `${label} barrel`, solids: [
      side(`${id}_barrel_eye`, { at: [y0, z0], r: eyeRadius }, across(eyeWidth), DARK),
      side(`${id}_neck`, box(y0, z0 - 45, y0 + cap, z0 + 45), across(90), DARK),
      ...round("cap", tube, [cap, cap + 40], DARK), ...round("tube", tube, [cap + 40, gland], DARK, bore), ...round("gland", tube, [gland, gland + 60], STEEL, rod + 2),
    ] },
    { id: `${name}_rod`, name: `${label} rod`, solids: [
      ...round("piston", bore - 2, piston, STEEL), ...round("shaft", rod, [piston[0], drawnMm], CHROME),
      side(`${id}_rod_eye`, { at: [y0 + drawnMm, z0], r: eyeRadius }, across(eyeWidth), DARK),
    ] },
  ];
}

const PLANES = { side: "center_lr", front: "center_fb", plan: "base" } as const;
const solidIds = ({ id, through }: Solid): string[] => through.map((_, i) => `${id}${through.length === 1 ? "" : through.length === 2 ? ["_left", "_right"][i] : `_${i + 1}`}`);

function draw(solids: readonly Solid[]): Parts {
  return {
    sketches: solids.map(({ id, on, outline }) => {
      const plane = PLANES[on];
      if ("r" in outline) {
        const { at: [u, v], r, hole } = outline;
        const circle = (edge: string, radius: number) => ({ kind: "circle", id: `${id}_${edge}`, center: `${id}_c`, radius }) as const;
        return { id, name: id, plane, points: [{ id: `${id}_c`, u, v }], entities: [circle("edge", r), ...(hole ? [circle("bore", hole)] : [])], constraints: [{ kind: "fix", point: `${id}_c`, u, v }] };
      }
      const points = outline.map(([u, v], i) => ({ id: `${id}_p${i}`, u, v }));
      // Lines, not a polyline: Moves reads a polyline as a curve it can't be sure of.
      return { id, name: id, plane, points, entities: points.map((p, i) => ({ kind: "line", id: `${id}_e${i}`, a: p.id, b: `${id}_p${(i + 1) % 4}` })), constraints: points.map(({ id: point, u, v }) => ({ kind: "fix", point, u, v })) };
    }),
    profiles: solids.map(({ id, outline }) => ({
      id: `${id}_outline`, name: id, sketch: id, outer: { edges: "r" in outline ? [`${id}_edge`] : [0, 1, 2, 3].map((i) => `${id}_e${i}`) },
      ...("r" in outline && outline.hole ? { holes: [{ edges: [`${id}_bore`] }] } : {}),
    })),
    features: solids.flatMap((solid) => solidIds(solid).map((id, i) => {
      const [from, to] = solid.through[i] ?? [0, 0];
      // The front plane looks along -y.
      const [start, end] = solid.on === "front" ? [-to, -from] : [from, to];
      return { kind: "extrude" as const, id, name: solid.name ?? id, operation: "join" as const, profile: `${solid.id}_outline`, start, end, material: solid.material };
    })),
  };
}

const point = ([y, z]: Point, x = ARM_X) => ({ x, y, z });
const hinge = (id: string, name: string, parent: string, child: string, on: Point, formula: string): PartModel3["joints"][number] =>
  ({ kind: "revolute", id, name, parent, child, axis: { at: point(on), along: "x" }, value: { formula } });

const ANGLES = [
  { name: "boom", label: "Boom", min: -10, max: 55, default: 45, perSecond: 8 },
  { name: "stick", label: "Stick", min: -135, max: -40, default: -110, perSecond: 20 },
  { name: "bucket", label: "Bucket", min: -95, max: -20, default: -60, perSecond: 25 },
  { name: "slew", label: "Slew", min: -360, max: 360, default: 0, perSecond: 30 },
] as const;

/** A tracked digger with a test weight on its bucket: a made-up machine of about 20 t. Its front is toward +y. */
export function diggerType(): PartTypeDefinition {
  const rams = (["boom", "stick", "bucket"] as const).map((id) => ({ id, ram: RAMS[id] }));
  const bodies: readonly Body[] = [
    { id: "house", name: "House", solids: house() },
    { id: "boom", name: "Boom", solids: boomBoxes.lower },
    { id: "boom_upper", name: "Upper boom", solids: boomBoxes.upper },
    { id: "boom_fittings", name: "Boom brackets", solids: boomFittings() },
    { id: "stick", name: "Stick", solids: stickBox },
    { id: "stick_fittings", name: "Stick brackets", solids: stickFittings() },
    { id: "bucket", name: "Bucket", solids: bucket() },
    { id: "weight", name: "Test weight", solids: testWeight() },
    ...rams.flatMap(({ id, ram }) => ramBodies(id, ram)),
  ];
  const { sketches, profiles, features } = draw([...tracks(), ...bodies.flatMap(({ solids }) => solids)]);
  const lever = (x: number) => ({ kind: "bar", at: [x, LEVERS.y, 1995], out: [0, -1, 0], along: [0, 0, 1], thicknessMm: 26 }) as const;
  return partDefinition("Digger", {
    typeName: "Digger", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], materials: [...MATERIALS],
    source: { kind: "builtin", libraryVersion: "showcase-digger-1" },
    instanceParams: ANGLES.map(({ name, label, min, max, default: start }) => ({ name, label, kind: "angle", min, max, default: start })),
    model: {
      schema: 3, id: "digger", referencePlanes: [], symbols: [], planDisplay: "model", types: [], sketches, profiles, features,
      bodies: bodies.map(({ id, name, solids }) => ({ id, name, features: solids.flatMap(solidIds) })),
      joints: [
        { kind: "revolute", id: "slew", name: "Slew ring", parent: GROUND_BODY, child: "house", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "slew" } },
        hinge("boom", "Boom foot", "house", "boom", PIN.boom, "boom"),
        { kind: "fixed", id: "boom_upper", name: "Knee weld", parent: "boom", child: "boom_upper" },
        { kind: "fixed", id: "boom_fittings", name: "Boom bracket welds", parent: "boom", child: "boom_fittings" },
        hinge("stick", "Stick pin", "boom", "stick", PIN.stick, "stick"),
        { kind: "fixed", id: "stick_fittings", name: "Stick bracket welds", parent: "stick", child: "stick_fittings" },
        hinge("bucket", "Bucket pin", "stick", "bucket", PIN.bucket, "bucket"),
        // It swings free on the hook pin, so it hangs plumb.
        hinge("weight", "Hook", "bucket", "weight", PIN.hook, "-(boom + stick + bucket)"),
        ...rams.flatMap(({ id, ram: { label, from, base, drawnMm, reach: [ahead, up] } }): PartModel3["joints"] => [
          hinge(`${id}_barrel`, `${label} base pin`, from, `${id}_barrel`, base, `atan2(${up}, ${ahead})`),
          { kind: "prismatic", id: `${id}_rod`, name: `${label} stroke`, parent: `${id}_barrel`, child: `${id}_rod`, axis: { at: point(base), along: "y" }, value: { formula: `sqrt((${ahead}) ^ 2 + (${up}) ^ 2) - ${drawnMm}` } },
        ]),
      ],
      // Nothing here moves a joint. They say when a rod has come off the pin it should be on.
      closures: rams.map(({ id, ram: { label, to, base: [y, z], eye, drawnMm } }) => ({ kind: "coincident", id: `${id}_eye`, name: `${label} rod eye`, a: { body: `${id}_rod`, at: point([y + drawnMm, z]) }, b: { body: to, at: point(eye) } })),
    },
    behaviors: [{
      kind: "drive", name: "Digger", seat: { x: SEAT_X, y: 300, z: 1650 }, seatBody: "house", topSpeedMmPerSec: 1500, accelerationMmPerSec2: 1500, turnDegPerSec: 30, turnsInPlace: true,
      controls: ANGLES.map(({ name, label, perSecond }) => ({ name: label, param: name, perSecond })),
      grips: { left: lever(LEVERS.left), right: lever(LEVERS.right) },
    }, { kind: ARM_BEHAVIOR.kind, ...arm() }],
  });
}

type Pose = Readonly<Record<"boom" | "stick" | "bucket", number>>;
const [BOOM, STICK, BUCKET] = ANGLES;
const START: Pose = { boom: BOOM.default, stick: STICK.default, bucket: BUCKET.default };
/** The load held close, to travel in: from the start, stick and bucket as far in as they go. */
const TUCKED: Pose = { ...START, stick: STICK.min, bucket: BUCKET.min };
/** The load far out: the stick right out, then the boom down some. */
const REACHING: Pose = { ...START, boom: 30, stick: STICK.max };

/** How far ahead of the slew centre the front of the test weight is: down the boom, along the stick, out to the hook, half the weight. */
function weightFrontMm({ boom, stick, bucket: curl }: Pose): number {
  const rad = Math.PI / 180, arm = boom + stick, all = (arm + curl) * rad;
  const [hookAhead, hookUp] = [PIN.hook[0] - PIN.bucket[0], PIN.hook[1] - PIN.bucket[1]];
  return PIN.boom[0] + (PIN.stick[0] - PIN.boom[0]) * Math.cos(boom * rad) + (PIN.bucket[0] - PIN.stick[0]) * Math.cos(arm * rad) + hookAhead * Math.cos(all) - hookUp * Math.sin(all) + WEIGHT.size[1] / 2;
}

/**
 * Where the test weight meets the barrier when it drives straight ahead. Worked out from the pins here, because this
 * package runs no checks. bim-script's showcase-digger test asks Moves for the same two.
 */
export const SHOWCASE_DIGGER = {
  partId: "showcase-digger", barrier: "showcase-digger-barrier", floor: "showcase-digger-floor", walkView: "view-g453-digger-walk",
  drives: [{ name: "as placed", pose: START, stopsMm: BARRIER.near - weightFrontMm(START) }, { name: "stick and bucket right in", pose: TUCKED, stopsMm: BARRIER.near - weightFrontMm(TUCKED) }],
} as const;

/** White and charcoal blocks between a foot and a cap, their near faces in one line. A red weight shows up against it. */
function barrier(): PartTypeDefinition {
  const { block, blocks, deep, high } = BARRIER, edge = 90;
  return partDefinition("Digger", {
    typeName: "Barrier", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-digger-1" },
    materials: [paint("white", "Barrier white", "#f1f2f0"), paint("dark", "Charcoal paint", "#2a2d31")],
    geometry: [
      ...Array.from({ length: blocks }, (_, i) => ({ kind: "box" as const, center: [(i + 0.5 - blocks / 2) * block, deep / 2, high / 2] as [number, number, number], size: [block, deep, high - 2 * edge] as [number, number, number], material: i % 2 ? DARK : "part.white" })),
      ...[edge / 2, high - edge / 2].map((z) => ({ kind: "box" as const, center: [0, deep / 2, z] as [number, number, number], size: [block * blocks, deep, edge] as [number, number, number], material: DARK })),
    ],
    symbol: [{ kind: "rect", center: [0, deep / 2], size: [block * blocks, deep] }],
  });
}

const whole = (mm: number) => Math.round(mm).toLocaleString("en-US");

/** The arm's stress table, worked out here from the digger's own joints. */
function stressRows(digger: PartTypeDefinition): string[] {
  const rows = [["as placed", START], ["stick right out, boom at 30 deg", REACHING], ["stick and bucket right in", TUCKED]] as const;
  return ["Arm | Boom, MPa | Stick, MPa | Lift rams, kN | Stick ram, kN", ...rows.map(([name, pose]) => {
    const answer = solveArm(arm(), partBodyPoses(digger, pose));
    if ("noAnswer" in answer) throw new Error(`G-453, ${name}: ${answer.noAnswer}`);
    const peaks = answer.links.map(({ peak }) => whole(to(peak, "MPa"))), pushes = answer.rams.slice(0, 2).map(({ push }) => whole(to(push, "kN")));
    return `${sentence(name)} | ${[...peaks, ...pushes].join(" | ")}`;
  })];
}
const sentence = (words: string) => `${words[0]?.toUpperCase()}${words.slice(1)}`;

/** G-453: a digger to get on and drive, with a test weight on its hook and a barrier ahead. Away from the building and hidden everywhere but here. */
export function showcaseDiggerSheet(): readonly Command[] {
  const { partId, barrier: barrierId, floor, walkView, drives } = SHOWCASE_DIGGER;
  const show = { discipline: "architecture", groupDisplay: { [DIGGER_GROUP]: "show" } } as const;
  const walkName = "Drive the digger", planView = "view-g453-digger-plan";
  const looks = [
    { viewId: "view-g453-digger-corner", name: "Digger and barrier", projection: "perspective", eye: [-15_500, 17_500, 6800], target: [0, 3700, 2700], half: 3300, x: 100, y: 78, scale: 96 },
    { viewId: "view-g453-digger-side", name: "Digger from the side", projection: "orthographic", eye: [-20_000, 4350, 3650], target: [0, 4350, 3650], half: 3300, x: 100, y: 200, scale: 96 },
  ] as const;
  const digger = diggerType(), drive = driveOf(digger);
  if (!drive) throw new Error("G-453 needs a digger to drive");
  const { x: [west, east], y: [south, north] } = SLAB;
  const middle = { ...at((west + east) / 2, (south + north) / 2), z: 4700 };
  return [
    { type: "create_group", groupId: DIGGER_GROUP, name: "G-453 Digger", description: "Synthetic machine; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floor, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(west, south), at(east, south), at(east, north), at(west, north)] }, size: { thicknessMm: 150 } },
    { type: "place_part", partId, typeId: "showcase-digger-type", partType: digger, levelId: "L1", position: at(0, 0), mark: "DIGGER-1" },
    { type: "place_part", partId: barrierId, typeId: "showcase-digger-barrier-type", partType: barrier(), levelId: "L1", position: at(0, BARRIER.near), mark: "BARRIER-1" },
    { type: "assign_elements_to_group", groupId: DIGGER_GROUP, ids: [floor, partId, barrierId] },
    { type: "create_sheet", sheetId, number: "G-453", name: "A DIGGER TO DRIVE", discipline: "general", group: "Coordination", sortOrder: 8453, titleBlock: "ansi_b_mutinybim" },
    // To walk in: from ahead of the cab, on its side.
    {
      type: "create_3d_view", viewId: walkView, name: walkName, projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(-7600, 7000), z: 1700 }, target: { ...at(700, 1900), z: 2500 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 9000 },
      cropBox: { center: middle, halfSize: { x: (east - west) / 2 + 200, y: (north - south) / 2 + 200, z: 5000 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: walkView, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
    ...looks.flatMap(({ viewId, name, projection, eye, target, half, x, y, scale }): Command[] => [
      {
        type: "create_3d_view", viewId, name, projection, showCropBox: false,
        camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(target[0], target[1]), z: target[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg: 40, orthoHeightMm: 8000 },
        cropBox: { center: { ...at(0, 4350), z: 3650 }, halfSize: { x: half, y: 7300, z: 3850 }, rotationDeg: 0 },
      },
      { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
      { type: "place_viewport", viewportId: `vp-${viewId.slice(5)}`, sheetId, viewId, center: { x, y }, scale },
    ]),
    { type: "create_view", viewId: planView, name: "Digger, plan", viewType: "floor_plan", crop: { min: at(-3300, -2900), max: at(3300, 11_600) }, props: { ...show, level: "Level 1", scale: 128 } },
    { type: "place_viewport", viewportId: "vp-g453-plan", sheetId, viewId: planView, center: { x: 222, y: 76 }, scale: 128 },
    showcaseTable(sheetId, "note-g453-keys", 2.6, 256, 20, 88, "WHAT THE KEYS DO", [
      "Keys | Part | Range, deg | Deg a second",
      ...driveControls(drive).map(({ name, param, perSecond, keys }) => {
        const { min, max } = digger.instanceParams.find((p) => p.name === param) ?? {};
        return `${keys.join(", ")} | ${name} | ${min} to ${max} | ${perSecond}`;
      }),
    ]),
    showcaseTable(sheetId, "note-g453-stops", 2.6, 256, 84, 88, "TEST WEIGHT MEETS BARRIER-1", [
      "Arm | After driving",
      ...drives.map(({ name, stopsMm }) => `${sentence(name)} | ${whole(stopsMm)} mm`),
    ]),
    showcaseTable(sheetId, "note-g453-stress", 2.45, 194, 210, 150, "ARM STRESS, HELD STILL. NOT A RATING", stressRows(digger)),
    {
      type: "create_text_note", itemId: "note-g453-stress-limits", ownerId: sheetId, at: { x: 194, y: 246 }, width: 150, textSize: 2.25,
      paragraphs: [{ runs: [{ text: `Drive it and the boom and stick take the color of their stress, 0 to ${arm().fullColorMpa} MPa. Yield is ${arm().yieldMpa} MPa, declared for this made-up machine. Rams push (+) or pull (-). ${ARM_STRESS_CAVEAT}` }] }],
    },
    {
      type: "create_text_note", itemId: "note-g453-digger", ownerId: sheetId, at: { x: 194, y: 166 }, width: 150, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: `Open the 3D view ${walkName}, start a walk, walk up to DIGGER-1 and press E. W A S D drives its tracks and Space brakes. The cab turns with the house, and you with it. Drive at the barrier and the screen says what met what.` }] },
        { runs: [{ text: "Moves checks the drive exactly. Working the arm only gets the walk's coarser check, and the floor doesn't stop the weight." }] },
        { runs: [{ text: `Every size is made up. The test weight is a ${kilograms().toLocaleString("en-US")} kg steel block. The bucket ram pushes the bucket directly; real machines use a link.` }] },
      ],
    },
  ];
}
