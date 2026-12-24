/**
 * A scissor lift whose platform the driver raises and rides, and what a yard
 * has round one: a mezzanine to step off onto, buttons that call the lift, and
 * a loading dock whose leveler rises, folds its lip out and settles on a truck.
 * Each is an ordinary part: solids grouped into bodies, joints that move them,
 * a `drive` that says how a person drives it, and an `interaction` for what
 * they use from beside it.
 *
 * People are safe round all of it without a word here: anything that moves
 * stops short of whoever is in its way, and goes on once they step aside.
 *
 * Sizes are nominal for each class of machine, no maker's: a 19 ft slab
 * scissor lift 72 x 32 in, and a 6 x 8 ft leveler with a 16 in lip on a 48 in
 * dock.
 *
 * The yard goes 5 m east of the floors already beside it. Every part stands on
 * z = 0, the lift and the dock facing +x. Run it:
 * `npm run example -- site-vehicles`. Then press W in 3D, walk up to the lift
 * and press E. W A S D drives; R F raise it and T G roll its deck out. E gets
 * off: on the mezzanine when you are level with it, else on the platform.
 */
import { building, defineScript, equipment, parts, units, type PartBuilder } from "@permitzip/bim-script";

const mm = units.mm;
type View = "plan" | "front" | "side";
type Axis = "x" | "y" | "z";
type Point = readonly [number, number, number];
type Outline = readonly (readonly [number, number])[];
/** One outline of a skin: where it is along the skin, its half sizes across it, and its centre. */
type Ring = readonly [at: number, halfU: number, halfV: number, u?: number, v?: number];

const BLACK = "#1b1e23", RUBBER = "#26282c", STEEL = "#aab2ba", DARK = "#3b4149", WHITE = "#f4f6f7", RED = "#c8322b", AMBER = "#ff9d2e";
const sides = [{ s: 1, k: "l" }, { s: -1, k: "r" }] as const;
const DEG = 180 / Math.PI;

/** A few words for modelling: skins stretched over rings, flat pieces, bars, wheels, and bodies hung from joints. */
function workshop(b: PartBuilder) {
  const bodies: { id: string; name: string; features: string[] }[] = [];
  const joints: { kind: "revolute" | "prismatic"; id: string; name: string; parent: string; child: string; axis: { at: { x: number; y: number; z: number }; along: Axis }; value: { formula: string } }[] = [];
  const closures: Parameters<PartBuilder["mechanism"]>[0]["closures"] = [];
  let n = 0, show: readonly ("medium" | "fine")[] | undefined;
  const next = () => `s${++n}`;
  const polygon = (outline: Outline) => parts.polygon(outline.map(([u, v]) => [mm(Math.round(u * 10) / 10), mm(Math.round(v * 10) / 10)] as const));
  const look = (id: string, material: string) => ({ id, material, ...(show ? { show } : {}) });
  const only = (levels: typeof show) => (draw: () => string[]): string[] => {
    const was = show;
    show = levels;
    const ids = draw();
    show = was;
    return ids;
  };
  const kit = {
    /** What is only worth drawing up close, as bolts and treads: any view below fine detail leaves these pieces out. */
    fine: only(["fine"]),
    /** What a small view can't show, as seats behind glass and pins: one at coarse detail leaves these pieces out. */
    near: only(["medium", "fine"]),
    /** A skin over rings: `plan` rings stack up z, `front` ones run along x, `side` ones along y. `square` 2 is round, 6 nearly a box. */
    skin(on: View, material: string, rings: readonly Ring[], square = 4, corners = 24): string {
      const id = next();
      const out = (v: number, half: number) => Math.round(Math.sign(v) * Math.abs(v) ** (2 / square) * half * 10) / 10;
      b.loft(rings.map(([at, halfU, halfV, u = 0, v = 0]) => ({
        on, at: mm(at),
        profile: polygon(Array.from({ length: corners }, (_, i) => {
          const a = ((i + 0.5) / corners) * 2 * Math.PI;
          return [out(Math.cos(a), halfU) + u, out(Math.sin(a), halfV) + v] as const;
        })),
      })), look(id, material));
      return id;
    },
    /** A skin over outlines drawn by hand, each with the same number of corners. */
    panel(on: View, material: string, rings: readonly (readonly [at: number, outline: Outline])[]): string {
      const id = next();
      b.loft(rings.map(([at, outline]) => ({ on, at: mm(at), profile: polygon(outline) })), look(id, material));
      return id;
    },
    /** A flat piece: an outline in a view, from one depth to another. */
    slab(on: View, material: string, outline: Outline, from: number, to: number): string {
      const id = next();
      b.extrude(polygon(outline), { on, from: mm(from), to: mm(to), ...look(id, material) });
      return id;
    },
    block(material: string, [x, y, z]: Point, [length, width, height]: Point): string {
      const id = next();
      b.box({ length: mm(length), width: mm(width), height: mm(height) }, { x: mm(x), y: mm(y), base: mm(z), ...look(id, material) });
      return id;
    },
    rod(material: string, axis: Axis, [x, y, z]: Point, diameter: number, length: number): string {
      const id = next();
      b.cylinder({ diameter: mm(diameter), length: mm(length), axis }, { x: mm(x), y: mm(y), z: mm(z), ...look(id, material) });
      return id;
    },
    /** Turned on an axle along y through (x, z): half its outline as [across, radius], from one end of the axle to the other. */
    turned(material: string, x: number, z: number, half: Outline): string {
      const id = next();
      const points: Outline = [[half[0]?.[0] ?? 0, 0], ...half, [half.at(-1)?.[0] ?? 0, 0]].map(([y = 0, r = 0]) => [y, z + r] as const);
      const [first, last] = [points[0], points.at(-1)];
      if (!first || !last) throw new Error("A turned piece needs an outline.");
      b.revolve(polygon(points), { on: "front", at: mm(x), axis: [[mm(first[0]), mm(first[1])], [mm(last[0]), mm(last[1])]], ...look(id, material) });
      return id;
    },
    /** The same pieces across the middle, on the right as on the left. */
    other(ids: readonly string[]): string[] {
      const id = next();
      b.mirror(ids, { across: "y" }, { id });
      return [id];
    },
    /** Pieces again and again in a line: `count` of them with the first. */
    row(ids: readonly string[], along: Axis, count: number, spacing: number): string[] {
      const id = next();
      b.pattern(ids, { along, count, spacing: mm(spacing) }, { id });
      return [...ids, id];
    },
    /** Pieces again and again round an axle along `around` through a point. */
    ring(ids: readonly string[], around: Axis, [x, y, z]: Point, count: number): string[] {
      const id = next();
      b.pattern(ids, { around, count, center: [mm(x), mm(y), mm(z)] }, { id });
      return [...ids, id];
    },
    /** A bolt head on a washer, standing off a face towards `up` (1 or -1) along its axis. */
    bolt(axis: Axis, [x, y, z]: Point, up: number, size = 22): string[] {
      const along = (by: number): Point => [x + (axis === "x" ? by * up : 0), y + (axis === "y" ? by * up : 0), z + (axis === "z" ? by * up : 0)];
      const [u, v, depth] = axis === "x" ? [y, z, x] : axis === "y" ? [x, z, y] : [x, y, z];
      const hex = Array.from({ length: 6 }, (_, i) => [u + Math.cos((i * Math.PI) / 3) * size * 0.56, v + Math.sin((i * Math.PI) / 3) * size * 0.56] as const);
      const [from, to] = up > 0 ? [depth, depth + size * 0.55] : [depth - size * 0.55, depth];
      return kit.fine(() => [kit.rod(STEEL, axis, along(size * 0.06), size * 1.7, size * 0.12), kit.slab(axis === "x" ? "front" : axis === "y" ? "side" : "plan", "#8b939b", hex, from, to)]);
    },
    /** A round hose or bent tube through points, each further along x than the last. */
    hose(material: string, through: readonly Point[], radius: number): string {
      return kit.skin("front", material, through.map(([x, y, z]) => [x, radius, radius, y, z] as const), 2, 12);
    },
    /** Pieces on the left, and the same ones on the right. */
    pair(ids: readonly string[]): { readonly l: readonly string[]; readonly r: readonly string[] } {
      return { l: ids, r: kit.other(ids) };
    },
    /** A body that turns (or slides) by a formula of the part's parameters. */
    hang(id: string, name: string, parent: string, features: readonly string[], along: Axis, [x, y, z]: Point, formula: string, kind: "revolute" | "prismatic" = "revolute"): void {
      bodies.push({ id, name, features: [...features] });
      joints.push({ kind, id: `${id}_joint`, name, parent, child: id, axis: { at: { x, y, z }, along }, value: { formula } });
    },
    /** Two bodies that share a pin, checked in every pose. */
    pinned(id: string, a: string, atA: Point, body: string, atB: Point): void {
      const point = (of: string, [x, y, z]: Point) => ({ body: of, at: { x, y, z } });
      closures.push({ kind: "coincident", id, name: id.replaceAll("_", " "), a: point(a, atA), b: point(body, atB) });
    },
    /** A roller that stays in a level track of another body. */
    tracked(id: string, body: string, [x, y, z]: Point, track: string, at: Point): void {
      closures.push({ kind: "on_line", id, name: id.replaceAll("_", " "), point: { body, at: { x, y, z } }, line: { body: track, at: { x: at[0], y: at[1], z: at[2] }, along: "x" } });
    },
    /** What a plan shows unless it is drawn at fine detail. */
    plan(outlines: readonly Outline[]): void {
      b.symbol(["coarse", "medium"], { shapes: outlines.map(polygon) });
    },
    /** What the drive itself sets as it goes: one turn of a wheel this big, and how far it steers. */
    rolls(radius: number, lock: number): string {
      b.instanceParam("rolled", { label: "Rolled", kind: "length", min: 0, max: 2 * Math.PI * radius, default: 0 });
      b.instanceParam("steer", { label: "Steered left", kind: "angle", min: -lock, max: lock, default: 0 });
      return `rolled / ${radius} * ${DEG}`;
    },
    done(): void {
      b.mechanism({ bodies, joints, closures });
    },
  };
  return kit;
}

/** A bar with round ends, flat in the side view. */
function bar(x0: number, x1: number, z: number, half: number): Outline {
  const turn = (x: number, from: number) => Array.from({ length: 9 }, (_, i) => {
    const a = from + (i / 8) * Math.PI;
    return [Math.round((x + Math.cos(a) * half) * 10) / 10, Math.round((z + Math.sin(a) * half) * 10) / 10] as const;
  });
  return [...turn(x1, -Math.PI / 2), ...turn(x0, Math.PI / 2)];
}
/** A box in a view with its corners cut back in two steps, so it reads as rounded. */
function soft([u0, v0, u1, v1]: readonly [number, number, number, number], r: number, inset = 0): Outline {
  const [a, b, c, d, k] = [u0 + inset, v0 + inset, u1 - inset, v1 - inset, r * 0.3];
  return [[a + r, b], [c - r, b], [c - k, b + k], [c, b + r], [c, d - r], [c - k, d - k], [c - r, d], [a + r, d], [a + k, d - k], [a, d - r], [a, b + r], [a + k, b + k]];
}

/** A rectangle in plan, and the same one on the other side. */
const box = (x0: number, y0: number, x1: number, y1: number): Outline => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const twice = (x0: number, y0: number, x1: number, y1: number): Outline[] => [box(x0, y0, x1, y1), box(x0, -y1, x1, -y0)];

/** A 19 ft slab scissor lift: 1830 x 810, platform 950 mm up when it is down and 5790 when it is up. */
function scissorLift(): PartBuilder {
  const b = parts.part("Scissor lift", { type: "19 ft slab, 32 in wide", category: "generic" });
  const shop = workshop(b);
  const { panel, slab, block, rod, turned, other, pair, hang, pinned, tracked, rolls, done, row, ring, bolt, hose, fine, near: close, plan } = shop;
  const PAINT = "#f2a51d", ARM = "#d9dee2", DECK = "#6f7780";
  // Four pairs of arms, pinned in the middle and at their ends. How far apart their ends are sets every angle.
  const PAIRS = 4, LONG = 1480, DOWN = 420, RISE = 4840, LEFT = -738, LOW = 440;
  b.instanceParam("raise", { label: "Platform raised", kind: "length", min: 0, max: RISE, default: 0 });
  b.instanceParam("extend", { label: "Deck extended", kind: "length", min: 0, max: 900, default: 0 });
  b.instanceParam("arm", { label: "Arms from level", kind: "angle", formula: `asin((${DOWN} + raise) / ${PAIRS * LONG})` });
  linked(b);
  const roll = rolls(160, 45);

  // The base: a frame between the wheels, a tray of batteries and one of hydraulics, and steps up the back.
  panel("side", PAINT, [[-235, soft([-905, 150, 905, 395], 60, 12)], [-215, soft([-905, 150, 905, 395], 60)], [215, soft([-905, 150, 905, 395], 60)], [235, soft([-905, 150, 905, 395], 60, 12)]]);
  const tray = [
    panel("side", PAINT, [[225, soft([-500, 145, 500, 415], 50)], [385, soft([-500, 145, 500, 415], 50)], [402, soft([-500, 145, 500, 415], 50, 16)]]),
    slab("side", DARK, soft([-60, 330, 60, 366], 14), 400, 407), slab("side", DARK, soft([-470, 175, -90, 205], 10), 400, 405), slab("side", DARK, soft([90, 175, 470, 205], 10), 400, 405),
    // What catches a wheel at a hole in the floor.
    slab("side", BLACK, soft([-440, 32, 440, 82], 16), 330, 352), block(BLACK, [-380, 340, 80], [30, 16, 80]), block(BLACK, [380, 340, 80], [30, 16, 80]),
    slab("side", STEEL, soft([-880, 390, 880, 405], 6), 205, 232),
    // Decals, the bolts that hold the trays on, a filler cap and a line of weld under the frame's edge.
    ...row(bolt("y", [-440, 402, 385], 1, 18), "x", 9, 110), slab("side", WHITE, soft([150, 235, 330, 320], 8), 402, 404), ...fine(() => row([slab("side", BLACK, soft([162, 246, 172, 306], 1), 404, 405)], "x", 8, 21)),
    slab("side", "#ffd21f", [[-250, 232], [-150, 232], [-200, 318]], 402, 404), slab("side", BLACK, [[-205, 252], [-195, 252], [-192, 292], [-208, 292]], 404, 405), rod(BLACK, "y", [430, 405, 350], 46, 14),
    ...fine(() => row([rod("#c98a1a", "y", [-880, 236, 392], 9, 8)], "x", 40, 8.5)), ...fine(() => row([rod("#c98a1a", "y", [545, 236, 392], 9, 8)], "x", 40, 8.5)),
  ];
  other(tray);
  for (const z of [215, 330]) block(DARK, [-928, 0, z], [46, 330, 22]);
  rod(AMBER, "z", [-860, 200, 425], 52, 62);
  const tyre = (x: number, y: number) => [
    turned(RUBBER, x, 160, [[y - 58, 122], [y - 54, 146], [y - 40, 155], [y - 30, 157], [y + 30, 157], [y + 40, 155], [y + 54, 146], [y + 58, 122]]),
    turned(WHITE, x, 160, [[y + 20, 112], [y + 61, 112], [y + 63, 104], [y + 52, 92], [y + 52, 36], [y + 66, 30]]),
    ...close(() => [0, 1, 2, 3, 4].map((i) => rod(DARK, "y", [x + Math.cos(i * 1.2566) * 64, y + 54, 160 + Math.sin(i * 1.2566) * 64], 17, 12))),
  ];
  const treads = (x: number, y: number) => fine(() => ring([[2, 52, 86], [-52, -2, 96]].map(([from = 0, to = 0, a = 0]) => slab("side", "#1d1f23", band(x, 160, 150, 160, a, a + 8, 2), y + from, y + to)), "y", [x, y, 160], 18));
  const forks = pair([block(BLACK, [700, 262, 170], [70, 52, 130]), ...close(() => [rod(BLACK, "y", [700, 280, 160], 60, 60)])]);
  const front = pair([...tyre(700, 344), ...treads(700, 344)]), rear = pair([...tyre(-700, 344), ...treads(-700, 344)]);
  for (const { s, k } of sides) {
    hang(`fork_${k}`, "Wheel fork", "ground", forks[k], "z", [700, s * 344, 160], "steer");
    hang(`front_wheel_${k}`, "Front wheel", `fork_${k}`, front[k], "y", [700, 0, 160], roll);
    hang(`rear_wheel_${k}`, "Rear wheel", "ground", rear[k], "y", [-700, 0, 160], roll);
  }

  // Drawn flat: at 0 degrees every arm lies level at the height of the lowest pins.
  const [near, far, mid] = [LEFT, LEFT + LONG, LEFT + LONG / 2];
  const pin = (x: number) => rod(DARK, "y", [x, 0, LOW], 34, 560);
  for (let i = 0; i < PAIRS; i++) {
    const up = [slab("side", ARM, bar(near, far, LOW, 31), 246, 276), ...close(() => [rod(STEEL, "y", [mid, 242, LOW], 46, 88)])];
    // The ram lies between the lowest pair, so only the others have a tube across.
    const down = [slab("side", ARM, bar(near, far, LOW, 31), 208, 238), ...(i > 0 ? [slab("side", ARM, bar(near + 210, near + 300, LOW, 20), 0, 214)] : [])];
    // Hoses follow the arms up to the platform, held by clips, and the lowest pins carry a grease nipple.
    up.push(...close(() => [hose(BLACK, [[near + 60, 290, LOW - 8], [mid - 60, 290, LOW - 8], [mid, 298, LOW - 30], [mid + 60, 290, LOW - 8], [far - 60, 290, LOW - 8]], 7), ...row([block(STEEL, [near + 200, 284, LOW - 20], [18, 18, 26])], "x", 4, 360)]), ...bolt("y", [near, 278, LOW], 1, 20), ...bolt("y", [far, 278, LOW], 1, 20));
    const from = i === 0 ? "ground" : `down_${i}`;
    hang(`up_${i + 1}`, `Arm ${i + 1}, rising to the front`, from, [...up, ...other(up), ...close(() => [pin(near)])], "y", [near, 0, LOW], i === 0 ? "-arm" : "-2 * arm");
    hang(`down_${i + 1}`, `Arm ${i + 1}, rising to the back`, `up_${i + 1}`, [...down, ...other(down), ...close(() => [pin(far)])], "y", [mid, 0, LOW], "2 * arm");
    if (i > 0) pinned(`front_pins_${i}`, `up_${i}`, [far, 0, LOW], `down_${i + 1}`, [far, 0, LOW]);
  }
  tracked("base_roller", "down_1", [far, 0, LOW], "ground", [0, 0, LOW]);
  // The ram pushes the first pair apart. It leans as its two pins do, and its rod slides out as far as they part.
  const LEAN = "atan2(sin(arm), 0.8 * cos(arm))", REACH = 0.8 * LONG;
  hang("ram", "Ram", "down_1", [rod(BLACK, "x", [far - 0.1 * LONG - 520, 0, LOW], 92, 1040), rod(DARK, "y", [far - 0.1 * LONG, 0, LOW], 60, 400)], "y", [far - 0.1 * LONG, 0, LOW], `${LEAN} - arm`);
  hang("ram_rod", "Ram rod", "ram", [rod("#e3e8ec", "x", [far - 0.1 * LONG - REACH + 525, 0, LOW], 58, 1050), rod(DARK, "y", [near + 0.1 * LONG, 0, LOW], 60, 400)], "x", [0, 0, LOW], `${REACH} - ${LONG} * sqrt((0.8 * cos(arm)) ^ 2 + sin(arm) ^ 2)`, "prismatic");

  pinned("ram_pin", "ram_rod", [near + 0.1 * LONG, 0, LOW], "up_2", [near + 0.1 * LONG, 0, LOW]);

  // The platform, with rails round three sides, and a deck that rolls out over its front.
  const TOP = 950, PIN_TOP = LOW + DOWN, STICK = -220;
  const post = (x: number, y: number, z: number, to: number, d = 36) => rod(PAINT, "z", [x, y, (z + to) / 2], d, to - z);
  const rail = (x0: number, x1: number, y: number, z: number, d = 36) => slab("side", PAINT, bar(x0, x1, z, d / 2), y - d / 2, y + d / 2);
  const guard = [
    ...[-840, -300, 240].map((x) => post(x, 352, TOP, TOP + 1065)), rail(-840, 240, 352, TOP + 1065, 40), rail(-840, 240, 352, TOP + 560),
    slab("side", DARK, soft([-858, TOP, 858, TOP + 150], 8), 366, 374), slab("side", BLACK, soft([-820, TOP - 70, 820, TOP - 28], 8), 290, 372),
  ];
  const posts = [
    ...row([block(PAINT, [-840, 338, TOP], [70, 54, 10]), ...fine(() => ring([rod("#c98a1a", "z", [-820, 352, TOP + 12], 9, 7)], "z", [-840, 352, TOP], 16))], "x", 3, 540), ...row(bolt("y", [-790, 374, TOP + 110], 1, 16), "x", 6, 316),
    ...close(() => row([slab("side", STEEL, band(-560, TOP + 520, 17, 25, 0.2, 359.8, 14), 349, 355)], "x", 2, 540)), slab("side", WHITE, soft([-520, TOP + 40, -60, TOP + 112], 6), 374, 376), ...row([slab("side", PAINT, [[-500, TOP + 50], [-472, TOP + 50], [-440, TOP + 102], [-468, TOP + 102]], 376, 377)], "x", 7, 58),
  ];
  hang("platform", "Platform", "ground", [
    slab("plan", DECK, soft([-862, -375, 862, 375], 30), TOP - 30, TOP), slab("plan", BLACK, soft([-862, -375, 862, 375], 30), TOP - 44, TOP - 30),
    ...guard, ...other(guard), block(DARK, [near, 0, PIN_TOP - 30], [70, 470, 76]),
    // A gate across the back, with a yellow and black edge.
    ...[TOP + 1065, TOP + 560].map((z) => rod(PAINT, "y", [-840, 0, z], z > TOP + 600 ? 40 : 36, 704)), block(DARK, [-858, 0, TOP], [8, 740, 150]), block(BLACK, [-864, 0, TOP + 105], [6, 700, 22]),
      // Feet welded round the posts, a kick plate's bolts, a box for the manual and lanyard rings.
    ...posts, ...other(posts), panel("plan", DARK, [[TOP + 620, soft([-820, -200, -760, 40], 12)], [TOP + 850, soft([-820, -200, -760, 40], 12)]]), slab("front", WHITE, soft([-180, TOP + 660, 20, TOP + 820], 8), -760, -758), ...fine(() => row([slab("front", BLACK, soft([-168, TOP + 680, 8, TOP + 688], 2), -758, -757)], "z", 6, 22)),
    ...row([slab("front", "#ffd21f", [[-340, TOP + 14], [-290, TOP + 14], [-230, TOP + 98], [-280, TOP + 98]], -864, -862)], "y", 6, 110),
  ], "z", [0, 0, 0], "raise", "prismatic");
  pinned("platform_pins", "down_4", [near, 0, LOW], "platform", [near, 0, PIN_TOP]);
  tracked("platform_roller", "up_4", [far, 0, LOW], "platform", [0, 0, PIN_TOP]);
  const deck = [
    ...[-60, 380, 820].map((x) => post(x, 310, TOP + 22, TOP + 1040, 32)), rail(-60, 820, 310, TOP + 1025, 34), rail(-60, 820, 310, TOP + 545, 32),
  ];
  hang("deck", "Roll-out deck", "platform", [
    slab("plan", "#7d8690", soft([-80, -330, 850, 330], 20), TOP + 4, TOP + 22), ...deck, ...other(deck),
    ...[TOP + 1025, TOP + 545].map((z) => rod(PAINT, "y", [820, 0, z], 34, 620)), block(DARK, [846, 0, TOP + 4], [8, 660, 150]), ...row([slab("front", PAINT, [[-318, TOP + 20], [-268, TOP + 20], [-208, TOP + 138], [-258, TOP + 138]], 850, 852)], "y", 6, 105),
    ...fine(() => row(row([slab("plan", "#99a2ab", [[-60, -300], [-44, -308], [-20, -300], [-44, -292]], TOP + 22, TOP + 25)], "x", 16, 56), "y", 13, 50)),
    // The controls hang on the front rail, with the stick at the driver's right hand.
    panel("plan", DARK, [[TOP + 880, soft([700, -290, 812, -70], 18, 8)], [TOP + 900, soft([692, -298, 812, -62], 18)], [TOP + 1050, soft([700, -298, 812, -62], 18)], [TOP + 1066, soft([712, -286, 806, -74], 18)]]),
    rod(BLACK, "z", [752, STICK, TOP + 1105], 24, 90), panel("plan", BLACK, [[TOP + 1140, soft([734, STICK - 18, 770, STICK + 18], 9, 4)], [TOP + 1150, soft([734, STICK - 18, 770, STICK + 18], 9)], [TOP + 1180, soft([734, STICK - 18, 770, STICK + 18], 9, 4)]]),
    rod(RED, "z", [752, -100, TOP + 1078], 44, 28), rod("#39b54a", "z", [752, -150, TOP + 1071], 18, 14),
  ], "x", [0, 0, 0], "extend", "prismatic");
  plan([soft([-864, -376, 864, 376], 30), box(-840, -330, 840, 330), soft([692, -298, 812, -62], 18), ...[-700, 700].flatMap((x) => twice(x - 160, 376, x + 160, 402))]);
  done();
  // A button with the same link sends it up level with the mezzanine, and back down.
  b.interaction({ id: "call", name: "Scissor lift", trigger: "signal", signal: "link", seconds: LEVEL_WITH_IT / 300, states: [{ name: "Down", values: { raise: 0 } }, { name: "At the mezzanine", values: { raise: LEVEL_WITH_IT } }] });
  // They stand on the deck that rolls out, and it takes them and the controls their hands are on with it.
  return b.drive({
    name: "Scissor lift", seat: { x: mm(240), z: mm(TOP + 22), body: "deck" }, standing: true, forwardDeg: 0, topSpeed: mm(1100), acceleration: mm(1200), turnDegPerSec: 40, rolled: "rolled", steered: "steer",
    controls: [{ name: "Platform", param: "raise", perSecond: mm(300) }, { name: "Deck", param: "extend", perSecond: mm(250) }],
    grips: {
      left: { kind: "bar", at: [mm(820), mm(200), mm(TOP + 1025)], out: [-0.5, 0, 0.87], along: [0, 1, 0], thickness: mm(34) },
      right: { kind: "bar", at: [mm(752), mm(STICK), mm(TOP + 1150)], out: [-1, 0, 0], along: [0, 0, 1], thickness: mm(36) },
    },
  });
}

/** Points round part of a circle, by angle in degrees. */
function arc(x: number, z: number, radius: number, from: number, to: number, steps = 18): Outline {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = (from + ((to - from) * i) / steps) / DEG;
    return [Math.round((x + Math.cos(a) * radius) * 10) / 10, Math.round((z + Math.sin(a) * radius) * 10) / 10] as const;
  });
}
/** A band between two circles, part of the way round. From 0.2 to 359.8 degrees reads as a whole ring. */
function band(x: number, z: number, inner: number, outer: number, from: number, to: number, steps = 18): Outline {
  return [...arc(x, z, outer, from, to, steps), ...arc(x, z, inner, to, from, steps)];
}

/** How high the mezzanine is, and how far the lift goes up to stand level with it: its deck is 972 up when it is down. */
const MEZZANINE = 2900, LEVEL_WITH_IT = MEZZANINE - 972;
/** Parts whose `link` has the same value work together: a button uses every one of them. */
const linked = (b: PartBuilder) => b.instanceParam("link", { label: "Works with", kind: "text", default: "" });

/** A storage deck on four posts, with a guard rail round all but its -y side. */
function mezzanine(): PartBuilder {
  const b = parts.part("Mezzanine", { type: "2400 square", category: "generic" });
  const { block, slab, rod, plan, done, row } = workshop(b);
  const [FRAME, RAIL, half] = ["#42566b", "#f2c230", 1200];
  for (const x of [-1, 1]) for (const y of [-1, 1]) block(FRAME, [x * (half - 70), y * (half - 70), 0], [100, 100, MEZZANINE - 200]);
  for (const y of [-1, 1]) block(FRAME, [0, y * (half - 40), MEZZANINE - 200], [2400, 80, 170]);
  row([block(FRAME, [-1160, 0, MEZZANINE - 170], [60, 2240, 140])], "x", 5, 580);
  block("#8d969e", [0, 0, MEZZANINE - 30], [2400, 2400, 30]);
  for (const z of [560, 1065]) {
    slab("plan", RAIL, box(-half, half - 40, half, half), MEZZANINE + z - 40, MEZZANINE + z);
    for (const x of [-half, half - 40]) slab("plan", RAIL, box(x, -half, x + 40, half - 40), MEZZANINE + z - 40, MEZZANINE + z);
  }
  for (const x of [-1180, 0, 1180]) rod(RAIL, "z", [x, 1180, MEZZANINE + 520], 40, 1040);
  for (const x of [-1180, 1180]) row([rod(RAIL, "z", [x, -1180, MEZZANINE + 520], 40, 1040)], "y", 2, 1180);
  block("#b98d57", [620, 640, MEZZANINE], [900, 800, 780]);
  plan([box(-half, -half, half, half), box(-half, -half, -half + 40, half), box(half - 40, -half, half, half), box(-half, half - 40, half, half)]);
  done();
  return b;
}

/** A button on a post. Using it uses everything with the same link. */
function callButton(): PartBuilder {
  const b = parts.part("Call button", { type: "On a post", category: "generic" });
  const { block, rod, panel, hang, plan, done } = workshop(b);
  b.instanceParam("press", { label: "Pressed in", kind: "length", min: 0, max: 12, default: 0 });
  linked(b);
  block(DARK, [0, 0, 0], [200, 200, 12]);
  rod(STEEL, "z", [0, 0, 500], 60, 980);
  panel("plan", AMBER, [[980, soft([-70, -70, 70, 70], 20, 6)], [990, soft([-70, -70, 70, 70], 20)], [1130, soft([-70, -70, 70, 70], 20)], [1140, soft([-70, -70, 70, 70], 20, 6)]]);
  hang("cap", "Cap", "ground", [rod(RED, "z", [0, 0, 1152], 72, 24)], "z", [0, 0, 0], "-press", "prismatic");
  plan([box(-100, -100, 100, 100), soft([-70, -70, 70, 70], 20)]);
  done();
  return b.interaction({ id: "press", name: "Lift button", trigger: "use", signal: "link", seconds: 0.08, returnAfterSeconds: 0.1, states: [{ name: "Up", values: { press: 0 } }, { name: "Down", action: "Press", values: { press: 12 } }] });
}

/** A loading dock 1200 high with a leveler in it, steps up its side and its control box on a post at the foot of it. */
function dock(): PartBuilder {
  const b = parts.part("Loading dock", { type: "Leveler 1830 x 2440", category: "generic" });
  const { block, slab, rod, hang, plan, done, row, ring, fine } = workshop(b);
  const [CONCRETE, PLATE, EDGE, HIGH, LONG, WIDE] = ["#b9bbb8", "#7c858c", "#f2c230", 1200, 2440, 1830];
  // Where the leveler is on its way from stored to down on a truck: up, then its lip out, then down.
  b.instanceParam("cycle", { label: "Leveler travel", kind: "number", min: 0, max: 100, default: 0 });
  const rise = "9 * min(1, cycle / 40) - 7 * max(0, cycle - 65) / 35", lip = "90 - 90 * max(0, min(1, (cycle - 40) / 25))";

  block(CONCRETE, [-LONG - 300, 0, 0], [600, 3600, HIGH]);
  for (const { s } of sides) {
    block(CONCRETE, [-LONG / 2, s * 1365, 0], [LONG, 870, HIGH]);
    block(BLACK, [55, s * 1150, 780], [110, 260, 400]);
    fine(() => row([rod(STEEL, "x", [114, s * 1150 - 60, 850], 26, 10)], "z", 3, 130));
    slab("plan", EDGE, box(-LONG, s * 945 - 25, 0, s * 945 + 25), HIGH, HIGH + 3);
  }
  block(CONCRETE, [-LONG / 2, 0, 0], [LONG, 1860, 600]);
  for (let i = 0; i < 5; i++) block(CONCRETE, [-LONG - 740 - i * 280, 1200, 0], [280, 1200, HIGH - 200 * (i + 1)]);
  hang("deck", "Leveler deck", "ground", [
    block(PLATE, [-LONG / 2, 0, HIGH - 12], [LONG - 16, WIDE, 12]),
    ...row([block(DARK, [-LONG / 2 - 15, -800, HIGH - 112], [LONG - 50, 14, 100])], "y", 5, 400),
    // Raised lozenges, so a truck's tyres grip it.
    ...fine(() => row(row([slab("plan", "#98a1a8", [[-2380, -860], [-2350, -870], [-2320, -860], [-2350, -850]], HIGH, HIGH + 3)], "x", 26, 90), "y", 18, 100)),
  ], "y", [-LONG, 0, HIGH - 6], `-(${rise})`);
  hang("lip", "Lip", "deck", [
    slab("plan", PLATE, [[0, -900], [400, -840], [400, 840], [0, 900]], HIGH - 20, HIGH), slab("plan", EDGE, [[370, -845], [400, -840], [400, 840], [370, 845]], HIGH, HIGH + 3),
    ...row([rod(DARK, "y", [0, -800, HIGH - 10], 34, 110)], "y", 9, 200),
  ], "y", [0, 0, HIGH - 10], lip);
  // The control box, where whoever presses the button sees the lip. They are in its way like anyone else.
  rod(STEEL, "z", [-250, 2050, 560], 60, 1120);
  block(AMBER, [-250, 2050, 1080], [150, 110, 240]);
  hang("button", "Button", "ground", [rod("#2f9e4f", "y", [-250, 2114, 1230], 54, 22), ...ring([rod(DARK, "y", [-228, 2126, 1230], 6, 4)], "y", [-250, 2126, 1230], 8)], "y", [0, 0, 0], "0", "prismatic");
  plan([box(-LONG - 600, -1800, 0, 1800), box(-LONG, -WIDE / 2, 0, WIDE / 2), ...twice(0, 1020, 110, 1280), ...Array.from({ length: 5 }, (_, i) => box(-LONG - 880 - i * 280, 600, -LONG - 600 - i * 280, 1800)), box(-325, 1995, -175, 2105)]);
  done();
  return b.interaction({ id: "level", name: "Dock leveler", trigger: "use", body: "button", seconds: 7, states: [{ name: "Stored", action: "Put away", values: { cycle: 0 } }, { name: "On the truck", action: "Lower onto a truck", values: { cycle: 100 } }] });
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a scissor lift to drive, a mezzanine it reaches, two buttons that call it and a loading dock with a leveler." },
  reads: { levels: true, kinds: ["slab"] },
  parameters: {},
  run(ctx) {
    const types = { lift: scissorLift(), mezzanine: mezzanine(), button: callButton(), dock: dock() };
    ctx.edit({ type: "save_part_types", types: Object.entries(types).map(([name, part]) => ({ typeId: `example.site-${name}`, definition: part.build() })) });
    const level = building.level(ctx, { name: "Yard", elevation: mm(0) });
    // East of the floors already here, so the yard never lands in a building. In an empty model it starts at the origin.
    const beside = ctx.model.ofKind("slab").filter(({ outline }) => outline.some(({ y }) => y > 0) && outline.some(({ y }) => y < 12000));
    const east = Math.max(0, ...beside.flatMap(({ outline }) => outline.map(({ x }) => x + 5000)));
    const at = (x: number, y: number) => ({ x: mm(east + x), y: mm(y) });
    building.floor(ctx, { level, points: [at(0, 0), at(16000, 0), at(16000, 12000), at(0, 12000)], thickness: mm(150) });
    const place = (type: keyof typeof types, mark: string, x: number, y: number, more: { readonly values?: Record<string, string>; readonly height?: ReturnType<typeof mm> } = {}) =>
      equipment.place(ctx, { level, type: `example.site-${type}`, mark, at: at(x, y), ...more });
    const link = { link: "yard lift" };
    place("lift", "LIFT-1", 4000, 3000, { values: link });
    place("mezzanine", "MEZZ-1", 4000, 4700);
    place("button", "CALL-1", 2200, 2600, { values: link });
    place("button", "CALL-2", 3100, 3750, { values: link, height: mm(MEZZANINE) });
    place("dock", "DOCK-1", 11000, 7000);
    ctx.label("A lift to drive or call, and a dock leveler: press W in 3D, walk up to one and press E");
  },
});
