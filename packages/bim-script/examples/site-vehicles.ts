/**
 * A scissor lift whose platform the driver raises and rides, a pickup truck to
 * sit in and drive, a hand pallet jack to walk with that lifts a loaded pallet, and what a yard has round them: a mezzanine to step off
 * onto, buttons that call the lift, and a loading dock whose leveler rises,
 * folds its lip out and settles on a truck.
 * Each is an ordinary part: solids grouped into bodies, joints that move them,
 * a `drive` that says how a person drives it, and an `interaction` for what
 * they use from beside it.
 *
 * People are safe round all of it without a word here: anything that moves
 * stops short of whoever is in its way, and goes on once they step aside.
 *
 * Sizes are nominal for each class of machine, no maker's: a 19 ft slab
 * scissor lift 72 x 32 in, a crew-cab pickup 5.9 m long with a 5.5 ft bed, and a
 * 6 x 8 ft leveler with a 16 in lip on a 48 in dock.
 *
 * The yard goes 5 m east of the floors already beside it. Every part stands on
 * z = 0, the lift, the pickup and the dock facing +x. Run it:
 * `npm run example -- site-vehicles`. Then press W in 3D, walk up to the lift
 * and press E. W A S D drives; R F raise it and T G roll its deck out. E gets
 * off: on the mezzanine when you are level with it, else on the platform. In the
 * pickup, R F work the tailgate. With the jack, W goes under the pallet, holding R
 * pumps it up off the floor, and F sets it down.
 */
import { building, defineScript, equipment, parts, units, type PartBuilder } from "@permitzip/bim-script";

const mm = units.mm;
type View = "plan" | "front" | "side";
type Axis = "x" | "y" | "z";
type Point = readonly [number, number, number];
type Outline = readonly (readonly [number, number])[];
/** One outline of a skin: where it is along the skin, its half sizes across it, and its centre. */
type Ring = readonly [at: number, halfU: number, halfV: number, u?: number, v?: number];

const BLACK = "#1b1e23", RUBBER = "#26282c", STEEL = "#aab2ba", DARK = "#3b4149", WHITE = "#f4f6f7", RED = "#c8322b", AMBER = "#ff9d2e", LAMP = "#fdf6da";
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

/** The same outline drawn in from its edges, corner by corner. */
function inset(outline: Outline, by: number): Outline {
  const at = (i: number) => outline[(i + outline.length) % outline.length] ?? [0, 0];
  const area = outline.reduce((sum, [u, v], i) => sum + u * at(i + 1)[1] - at(i + 1)[0] * v, 0);
  const inward = ([u0, v0]: readonly [number, number], [u1, v1]: readonly [number, number]) => {
    const long = Math.hypot(u1 - u0, v1 - v0) * Math.sign(area) || 1;
    return [(v0 - v1) / long, (u1 - u0) / long] as const;
  };
  return outline.map(([u, v], i) => {
    const [a, b] = inward(at(i - 1), at(i)), [c, d] = inward(at(i), at(i + 1));
    const k = by / Math.max(0.35, 1 + a * c + b * d);
    return [Math.round((u + (a + c) * k) * 10) / 10, Math.round((v + (b + d) * k) * 10) / 10] as const;
  });
}
/** A crew-cab pickup: 5920 long, 2040 wide without its mirrors and 1960 high, 3680 between axles, with a 1690 bed. */
function pickup(): PartBuilder {
  const b = parts.part("Pickup truck", { type: "Crew cab, 5.5 ft bed", category: "generic" });
  const { skin, panel, slab, block, rod, turned, other, pair, hang, rolls, done, row, ring, bolt, fine, near, plan } = workshop(b);
  const PAINT = "#1f5f86", TRIM = "#202429", CHROME = "#c7cdd2", SEAT = "#4a4f57", INSIDE = "#33383e", GLASS = "architecture.clear_glazing";
  // It turns about its back axle, so x is measured from it.
  const FRONT = 3680, R = 407, ARCH = 478, TRACK = 868;
  b.instanceParam("tailgate", { label: "Tailgate let down", kind: "angle", min: 0, max: 88, default: 0 });
  const roll = rolls(R, 30);
  /** A wall of the body, rounded off at its outside. */
  const wall = (outline: Outline) => panel("side", PAINT, [[870, outline], [985, outline], [1006, inset(outline, 10)], [1015, inset(outline, 34)]]);

  // The front: fenders and doors in one wall each side, a hood over them, and the nose.
  const cabWall: Outline = [[640, 420], ...arc(FRONT, R, ARCH, 178.4, 1.6), [4440, 440], [4560, 540], [4590, 800], [4588, 1080], [4552, 1196], [4410, 1262], [3600, 1296], [2760, 1318], [640, 1336]];
  const bedWall: Outline = [[-1150, 520], ...arc(0, R, ARCH, 166.3, 13.7), [626, 520], [626, 1405], [-1150, 1405]];
  other([
    // Rails, leaf springs and an exhaust under it.
    block(TRIM, [1650, 420, 340], [5500, 80, 120]), ...near(() => [rod(STEEL, "x", [-100, 560, 330], 60, 2100), slab("side", "#3a3d41", [...arc(0, 1500, 1190, 242, 298, 14), ...arc(0, 1500, 1170, 298, 242, 14)], 500, 560)]),
    wall(cabWall), wall(bedWall), slab("side", TRIM, soft([680, 340, 3160, 396], 20), 930, 1065), ...fine(() => row([block("#4b5158", [760, 1010, 396], [40, 70, 5])], "x", 24, 100)), ...row([block(TRIM, [820, 850, 370], [60, 200, 60])], "x", 3, 1100),
    // Lips round the wheels, liners over them, and the gaps round the doors.
    ...[0, FRONT].flatMap((x) => [panel("side", TRIM, [[1000, band(x, R, ARCH - 10, ARCH + 62, x ? 178 : 166, x ? 2 : 14)], [1022, band(x, R, ARCH - 10, ARCH + 56, x ? 178 : 166, x ? 2 : 14)], [1040, band(x, R, ARCH - 4, ARCH + 30, x ? 178 : 166, x ? 2 : 14)]]), slab("side", TRIM, band(x, R, ARCH, ARCH + 18, x ? 178 : 166, x ? 2 : 14), x ? 520 : 625, 880)]),
    // Doors stand a little proud of the body with rounded edges. A raised line runs along the whole side.
    ...[[1665, 2692], [720, 1647]].map(([x0 = 0, x1 = 0]) => panel("side", PAINT, [[1000, soft([x0, 446, x1, 1318], 46)], [1016, soft([x0, 446, x1, 1318], 46)], [1023, soft([x0, 446, x1, 1318], 46, 8)]])), slab("side", "#0c2938", soft([704, 430, 2708, 1322], 40), 1008, 1017.5),
    ...[[-1120, 600], [640, 4500]].map(([x0 = 0, x1 = 0]) => panel("side", PAINT, [[1008, [[x0, 1130], [x1, 1096], [x1, 1150], [x0, 1236]]], [1028, [[x0 + 10, 1150], [x1 - 40, 1112], [x1 - 40, 1132], [x0 + 10, 1212]]]])),
    ...row([slab("side", CHROME, soft([770, 1196, 960, 1226], 12), 1020, 1052)], "x", 2, 940), slab("side", TRIM, soft([690, 1318, 2700, 1342], 6), 944, 992), ...row([slab("side", TRIM, soft([740, 560, 1628, 640], 26), 1016, 1036)], "x", 2, 1044),
    slab("side", TRIM, soft([-1150, 1402, 626, 1424], 6), 862, 1010), block(INSIDE, [1665, 866, 530], [1950, 8, 785]), ...row([block(SEAT, [1130, 850, 930], [560, 30, 60]), block(CHROME, [1010, 846, 1040], [120, 14, 20])], "x", 2, 940),
    ...near(() => row([slab("side", STEEL, band(-1000, 1310, 16, 26, 0.2, 359.8, 12), 852, 868)], "x", 3, 660)), block(TRIM, [-560, 868, 280], [16, 260, 230]), slab("side", CHROME, soft([2790, 1190, 3000, 1236], 8), 1014, 1034),
    // Lamps at the back and the front.
    panel("front", RED, [[-1162, soft([905, 1010, 1004, 1350], 18, 6)], [-1156, soft([900, 1005, 1010, 1355], 18)], [-1100, soft([900, 1005, 1018, 1355], 18)]]), slab("front", WHITE, soft([918, 1080, 996, 1150], 10), -1166, -1160), ...fine(() => row([block("#8f1f1a", [-1164, 957, 1176], [6, 84, 6])], "z", 8, 22)),
    // The headlamps wrap round the corner: a dark housing, two lenses, and a bright strip down and along.
    panel("front", TRIM, [[4530, soft([690, 850, 1019, 1176], 36)], [4600, soft([690, 850, 1010, 1176], 36)], [4618, soft([700, 860, 980, 1166], 36)]]), slab("front", WHITE, [[706, 876], [724, 876], [724, 1142], [968, 1142], [968, 1160], [706, 1160]], 4616, 4626),
    ...row([rod(CHROME, "x", [4614, 790, 1050], 112, 14), ...near(() => [turned(LAMP, 4622, 1050, [[754, 20], [762, 34], [790, 38], [818, 34], [826, 20]])])], "y", 2, 118), slab("front", AMBER, soft([740, 880, 960, 930], 12), 4614, 4624),
    rod(TRIM, "x", [4640, 800, 630], 116, 14), rod(LAMP, "x", [4646, 800, 630], 96, 16),
    // Mirrors.
    slab("front", TRIM, [[940, 1330], [1090, 1350], [1090, 1390], [940, 1372]], 2560, 2590), panel("plan", TRIM, [[1326, soft([2540, 1070, 2620, 1230], 26, 10)], [1350, soft([2532, 1060, 2628, 1240], 26)], [1530, soft([2536, 1064, 2624, 1236], 26)], [1560, soft([2548, 1080, 2612, 1220], 22)]]), slab("front", "#8fa3b0", soft([1076, 1352, 1226, 1536], 18), 2526, 2536),
  ]);
  for (const x of [0, FRONT]) rod(TRIM, "y", [x, 0, R], 90, 1500);
  skin("side", TRIM, [[-150, 60, 60, 0, R], [-60, 150, 150, 0, R], [60, 150, 150, 0, R], [150, 60, 60, 0, R]], 2, 20);
  const hood = (edge: number, crown: number, low = 1060): Outline => [[-880, low], [880, low], [880, edge - 14], [866, edge], [640, edge + 6], [560, edge + crown], [0, edge + crown + 6], [-560, edge + crown], [-640, edge + 6], [-866, edge], [-880, edge - 14]];
  panel("front", PAINT, [[2690, hood(1318, 34)], [3600, hood(1296, 50)], [4410, hood(1262, 44)], [4552, hood(1204, 30)], [4590, hood(1130, 14)]]);
  block(TRIM, [3640, 0, 500], [1740, 960, 580]); block(PAINT, [4530, 0, 540], [112, 1760, 540]);
  // The grille: a frame round a dark opening, a mesh of thin bars, and two wide ones across it.
  panel("front", CHROME, [[4570, soft([-672, 770, 672, 1186], 70)], [4622, soft([-672, 770, 672, 1186], 70)], [4634, soft([-672, 770, 672, 1186], 70, 10)]]);
  slab("front", "#0e1114", soft([-634, 806, 634, 1150], 52), 4622, 4636); fine(() => row([block("#30363c", [4636, -600, 812], [8, 8, 332])], "y", 41, 30)); fine(() => row([block("#30363c", [4636, 0, 830], [10, 1220, 7])], "z", 9, 36));
  row([panel("front", CHROME, [[4634, soft([-630, 900, 630, 946], 14)], [4650, soft([-626, 906, 626, 940], 14)]])], "z", 2, 108);
  panel("plan", CHROME, ([[516, 18], [540, 0], [716, 0], [740, 18]] as const).map(([z, by]) => [z, inset([[4430, -1018], [4540, -1018], [4630, -900], [4672, -500], [4684, 0], [4672, 500], [4630, 900], [4540, 1018], [4430, 1018]], by)] as const));
  slab("plan", TRIM, [[4430, -990], [4560, -960], [4646, -500], [4646, 500], [4560, 960], [4430, 990]], 420, 520); slab("front", TRIM, soft([-420, 580, 420, 680], 24), 4668, 4687); fine(() => row([block("#3b4148", [4688, 0, 592], [6, 780, 8])], "z", 4, 22));
  // Wipers and the vents under the glass.
  row([slab("plan", TRIM, [[2790, -640], [2800, -640], [2796, -60], [2788, -60]], 1358, 1370)], "y", 2, 700); fine(() => row([block(TRIM, [2830, -520, 1355], [70, 12, 5])], "y", 40, 26.6));

  // The bed, with room for the wheels, and a bumper with a step.
  slab("plan", TRIM, [[-1150, -875], [-ARCH - 18, -875], [-ARCH - 18, -625], [ARCH + 18, -625], [ARCH + 18, -875], [626, -875], [626, 875], [ARCH + 18, 875], [ARCH + 18, 625], [-ARCH - 18, 625], [-ARCH - 18, 875], [-1150, 875]], 820, 850);
  row([block("#343a41", [-265, -525, 850], [1700, 46, 7])], "y", 11, 105); other([slab("side", TRIM, arc(0, R, ARCH + 18, 166, 14), 610, 626)]);
  block(PAINT, [606, 0, 520], [40, 1750, 885]); slab("front", TRIM, soft([-870, 1402, 870, 1424], 6), 580, 632);
  panel("plan", CHROME, ([[536, 12], [552, 0], [704, 0], [720, 12]] as const).map(([z, by]) => [z, inset([[-1130, -985], [-1180, -985], [-1232, -900], [-1232, 900], [-1180, 985], [-1130, 985]], by)] as const));
  slab("plan", TRIM, soft([-1222, -330, -1150, 330], 14), 718, 726); slab("front", WHITE, soft([-150, 574, 150, 672], 8), -1237, -1230); rod(TRIM, "x", [-1200, 0, 490], 90, 120); block(TRIM, [-1190, 0, 460], [60, 100, 90]);

  // The cab: floor, back and front walls, pillars that lean in, a roof and glass.
  block(INSIDE, [1690, 0, 500], [2100, 1750, 30]); block(PAINT, [660, 0, 500], [40, 1750, 836]); block(INSIDE, [684, 0, 530], [8, 1740, 790]); block(INSIDE, [2736, 0, 500], [40, 1750, 780]);
  const [SILL, HEAD] = [1314, 1882];
  const pillar = (x0: number, x1: number, half: number) => skin("plan", PAINT, [[SILL, half + 14, 26, x0, 955], [HEAD, half, 24, x1, 792]], 5, 16);
  const pane = (x0: readonly [number, number], x1: readonly [number, number]) => panel("plan", GLASS, [[SILL + 4, [[x0[0], 952], [x0[1], 952], [x0[1], 958], [x0[0], 958]]], [HEAD, [[x1[0], 791], [x1[1], 791], [x1[1], 797], [x1[0], 797]]]]);
  other([pillar(2690, 2190, 36), pillar(1650, 1650, 36), pillar(730, 874, 78), pane([1690, 2650], [1690, 2150]), pane([800, 1605], [930, 1605])]);
  const across = (x0: number, x1: number) => panel("plan", GLASS, [[SILL + 4, [[x0, -935], [x0 + 8, -935], [x0 + 8, 935], [x0, 935]]], [HEAD, [[x1, -775], [x1 + 8, -775], [x1 + 8, 775], [x1, 775]]]]);
  across(2704, 2204); across(676, 800);
  skin("plan", PAINT, [[1866, 732, 818, 1512], [1892, 740, 821, 1512], [1924, 722, 802, 1508], [1947, 660, 740, 1504], [1960, 500, 580, 1500]], 9, 40);
  skin("plan", "#d5d8d6", [[1856, 690, 790, 1490], [1868, 690, 790, 1490]], 7, 24); block(TRIM, [2130, 0, 1786], [16, 250, 64]); skin("plan", TRIM, [[1950, 60, 22, 960], [1996, 24, 8, 940]], 2.5, 16); row([rod(AMBER, "x", [2206, -220, 1916], 26, 30)], "y", 5, 110);

  // Inside: seats, a dash, screens and pedals.
  const seat = (x: number, y: number, half: number) => near(() => [
    panel("plan", SEAT, [[660, soft([x - 230, y - half, x + 300, y + half], 50, 20)], [700, soft([x - 230, y - half, x + 300, y + half], 50)], [850, soft([x - 230, y - half, x + 300, y + half], 50)], [872, soft([x - 230, y - half, x + 300, y + half], 50, 16)]]),
    panel("plan", SEAT, [[830, soft([x - 250, y - half, x - 120, y + half], 40)], [1310, soft([x - 370, y - half + 20, x - 260, y + half - 20], 40)], [1430, soft([x - 390, y - half + 50, x - 300, y + half - 50], 34)]]),
    block(TRIM, [x + 20, y, 530], [360, half * 1.5, 135]),
  ]);
  other([...seat(1820, 380, 250), ...near(() => [skin("plan", SEAT, [[1445, 40, 120, 1470, 380], [1470, 48, 135, 1467, 380], [1590, 44, 130, 1458, 380], [1612, 30, 105, 1456, 380]], 4, 20)])]); seat(1060, 0, 790);
  const dash: Outline = [[2400, 860], [2720, 860], [2724, 1306], [2470, 1296], [2380, 1224], [2376, 1020]];
  near(() => [
    slab("side", INSIDE, dash, -862, 862),
    block(INSIDE, [2100, 0, 530], [700, 220, 330]),
    slab("front", "#10151b", soft([-150, 1045, 150, 1250], 14), 2362, 2378),
    slab("front", "#4d86b8", soft([-134, 1061, 134, 1234], 10), 2359, 2363),
    panel("front", TRIM, [[2350, soft([250, 1220, 510, 1326], 30)], [2470, soft([250, 1220, 510, 1326], 30)]]),
    slab("front", "#7fb2d6", soft([268, 1238, 492, 1308], 20), 2346, 2351),
    ...row([block(STEEL, [2640, 310, 600], [20, 70, 110])], "y", 2, 130),
  ]);
  // The wheel turns on a column that leans, so the lean is a body of its own. It goes round half as far again as
  // the front wheels do, 45 degrees each way. Past 50, the lower hand would have to let go and turn over.
  const [WX, WY, WZ, LEAN] = [2230, 380, 1195, 24];
  hang("column", "Steering column", "ground", near(() => [rod(TRIM, "x", [WX + 110, WY, WZ], 70, 190)]), "y", [WX, WY, WZ], `${LEAN}`);
  hang("steering_wheel", "Steering wheel", "column", near(() => [
    slab("front", TRIM, band(WY, WZ, 160, 188, 0.2, 359.8, 28), WX - 13, WX + 13), panel("front", TRIM, [[WX - 26, soft([WY - 60, WZ - 45, WY + 60, WZ + 45], 26, 8)], [WX + 20, soft([WY - 60, WZ - 45, WY + 60, WZ + 45], 26)]]),
    block(TRIM, [WX, WY, WZ - 14], [14, 330, 30]), block(TRIM, [WX, WY, WZ - 170], [14, 34, 150]),
  ]), "x", [WX, WY, WZ], "-1.5 * steer");

  const spoke = (x: number): Outline => [[x - 34, R + 52], [x + 34, R + 52], [x + 50, R + 248], [x + 14, R + 248], [x, R + 150], [x - 14, R + 248], [x - 50, R + 248]];
  const wheel = (x: number) => {
    const at: Point = [x, 0, R];
    return [
      turned(RUBBER, x, R, [[TRACK - 134, 300], [TRACK - 130, 368], [TRACK - 112, 394], [TRACK - 90, R - 6], [TRACK + 90, R - 6], [TRACK + 112, 394], [TRACK + 130, 368], [TRACK + 134, 300], [TRACK + 120, 262]]),
      // Tread: blocks across the middle and lugs on both shoulders.
      ...fine(() => ring([slab("side", RUBBER, band(x, R, 396, R, 88, 92.8, 2), TRACK - 44, TRACK - 4), slab("side", RUBBER, band(x, R, 396, R, 92.1, 96.9, 2), TRACK + 6, TRACK + 46)], "y", at, 44)),
      ...fine(() => ring([[56, 88], [-56, 93]].map(([y = 0, from = 0]) => panel("side", RUBBER, [[TRACK + y, band(x, R, 394, R, from, from + 5.4, 2)], [TRACK + y * 1.64, band(x, R, 386, R - 2, from, from + 5.4, 2)], [TRACK + y * 2.1, band(x, R, 374, R - 14, from, from + 5.4, 2)]])), "y", at, 36)),
      ...near(() => [turned("#5b6168", x, R, [[TRACK + 40, 170], [TRACK + 58, 170]])]), turned(TRIM, x, R, [[TRACK + 20, 238], [TRACK + 60, 238]]), slab("side", CHROME, band(x, R, 236, 268, 0.2, 359.8, 28), TRACK + 60, TRACK + 138),
      ...ring([slab("side", CHROME, spoke(x), TRACK + 100, TRACK + 130)], "y", at, 6), ...near(() => [turned(CHROME, x, R, [[TRACK + 80, 84], [TRACK + 130, 80], [TRACK + 136, 66]]), turned(TRIM, x, R, [[TRACK + 134, 34], [TRACK + 146, 28]])]), ...ring(bolt("y", [x, TRACK + 134, R + 54], 1, 17), "y", at, 6),
    ];
  };
  // The back wheels are the front ones again, one wheelbase behind.
  const front = pair(wheel(FRONT)), back = pair(row(front.l, "x", 2, -FRONT).slice(-1)), knuckles = pair(near(() => [rod(TRIM, "y", [FRONT, 760, R], 170, 60)]));
  for (const { s, k } of sides) {
    hang(`knuckle_${k}`, "Wheel knuckle", "ground", knuckles[k], "z", [FRONT, s * TRACK, 0], "steer");
    hang(`front_wheel_${k}`, "Front wheel", `knuckle_${k}`, front[k], "y", [FRONT, 0, R], roll);
    hang(`rear_wheel_${k}`, "Rear wheel", "ground", back[k], "y", [0, 0, R], roll);
  }
  const gate: readonly [number, number, number, number] = [-862, 856, 862, 1404];
  hang("tailgate", "Tailgate", "ground", [
    panel("front", PAINT, [[-1154, soft(gate, 30, 14)], [-1142, soft(gate, 30)], [-1092, soft(gate, 30)]]), slab("front", TRIM, soft([-130, 1240, 130, 1316], 16), -1160, -1150), slab("front", CHROME, soft([-90, 1258, 90, 1296], 14), -1164, -1158), panel("front", PAINT, [[-1168, soft([-690, 930, 690, 1180], 40, 14)], [-1150, soft([-690, 930, 690, 1180], 40)]]), slab("front", TRIM, soft([-862, 1402, 862, 1424], 6), -1154, -1092),
    ...row([block("#184a67", [-1090, -660, 910], [8, 90, 440])], "y", 7, 220),
  ], "y", [-1120, 0, 862], "-tailgate");
  plan([
    [[-1232, -900], [-1180, -985], [-1130, -1015], [4430, -1015], [4540, -1015], [4630, -900], [4684, 0], [4630, 900], [4540, 1015], [4430, 1015], [-1130, 1015], [-1180, 985], [-1232, 900]],
    box(-1092, -862, 586, 862), soft([780, -806, 2220, 806], 90), [[2700, -935], [2212, -775], [2212, 775], [2700, 935]], [[2790, -860], [4420, -860], [4560, -640], [4560, 640], [4420, 860], [2790, 860]], ...twice(2532, 1060, 2628, 1240), ...twice(-496, 625, 496, 862),
  ]);
  done();
  /** One side of the steering wheel, a little above its middle, as it is drawn: the column leans it, and it takes the hand round. */
  const rim = (side: 1 | -1) => {
    const [rise, across] = [Math.sin(25 / DEG), Math.cos(25 / DEG)];
    return { kind: "bar", body: "steering_wheel", at: [mm(WX), mm(WY + side * across * 174), mm(WZ + rise * 174)], out: [-1, 0, 0], along: [0, -side * rise, across], thickness: mm(27) } as const;
  };
  return b.drive({
    name: "Pickup truck", seat: { x: mm(1720), y: mm(380), z: mm(872) }, forwardDeg: 0, topSpeed: mm(11_000), acceleration: mm(3500), turnDegPerSec: 32, rolled: "rolled", steered: "steer",
    controls: [{ name: "Tailgate", param: "tailgate", perSecond: 60 }],
    grips: { left: rim(1), right: rim(-1) },
  });
}

/** A hand pallet jack: forks 1220 x 685, 84 high when they are down and 204 when they are up. Its forks point along -x. Whoever takes it stands at the handle and faces them: forward pushes it under a pallet, back tows it out. */
function palletJack(): PartBuilder {
  const b = parts.part("Pallet jack", { type: "Hand, 48 x 27 in forks", category: "generic" });
  const { skin, panel, slab, block, rod, turned, other, pair, hang, tracked, rolls, done, row, bolt, fine, near, plan } = workshop(b);
  const PAINT = "#d8552a", BLADE = "#c94d25", WELD = "#8f3a1d", TYRE = "#3a3f45";
  // It turns about the rollers under its fork tips, so x is measured from them. One turn of a wheel is three of a roller.
  const WHEEL = 105, ROLLER = WHEEL / 3, ARM = 180, PIVOT = 55, AXLE = 1190, HX = AXLE + 104, HZ = 300;
  b.instanceParam("raise", { label: "Forks raised", kind: "length", min: 0, max: 120, default: 0 });
  b.instanceParam("tilt", { label: "Handle pulled down", kind: "angle", min: 0, max: 50, default: 30 });
  b.instanceParam("pump", { label: "Pump stroke", kind: "angle", min: 0, max: 360, default: 0 });
  b.instanceParam("arm", { label: "Roller arms from level", kind: "angle", formula: `asin((${PIVOT - ROLLER} + raise) / ${ARM})` });
  const roll = rolls(WHEEL, 25);

  // Everything that rises: two blades folded down at their edges, the frame they are welded to, and the head on the ram.
  // The blades have four straight corners a piece, drawn on each side by itself: what the walk's exact check can read, so they lift loads.
  const blades = [1, -1].flatMap((s) => {
    const y = (a: number, b: number) => (s > 0 ? [a, b] as const : [-b, -a] as const);
    const plate = (from: number, to: number, x0: number, [a, b]: readonly [number, number], x1: number, [c, d]: readonly [number, number]) => slab("plan", BLADE, [[x0, a], [x1, c], [x1, d], [x0, b]], from, to);
    return [
      plate(77, 84, -130, y(180, 342), 1060, y(180, 342)), plate(77, 84, -176, y(216, 306), -130, y(180, 342)), plate(34, 77, -172, y(220, 302), -128, y(188, 334)),
      ...[180, 334].flatMap((at) => [slab("side", BLADE, [[1060, 29], [-110, 29], [-110, 77], [1060, 77]], ...y(at, at + 8)), slab("side", BLADE, [[-110, 29], [-130, 38], [-130, 77], [-110, 77]], ...y(at, at + 8))]),
    ];
  });
  const under = [
    // The rod that pushes the roller arm, and the pins that guide it.
    ...near(() => [rod(STEEL, "x", [630, 261, 48], 16, 830), ...row([rod(DARK, "y", [430, 261, 48], 12, 140)], "x", 2, 420)]),
    ...fine(() => row([rod(WELD, "x", [700, 182, 30], 6, 14)], "x", 14, 22)),
  ];
  const rib: Outline = [[1066, 84], [1150, 420], [1150, 470], [1104, 470]];
  // The blades are a body of their own: lowered, they slide under a pallet that the frame stops at.
  hang("forks", "Forks", "ground", blades, "z", [0, 0, 0], "raise", "prismatic");
  hang("push_rods", "Push rods", "ground", [...under, ...other(under)], "z", [0, 0, 0], "raise", "prismatic");
  hang("frame", "Frame", "ground", [
    block(PAINT, [1072, 0, 29], [44, 684, 55]),
    // A plate that leans in from the forks to the head, a rib each side of it, and a round cup the ram lifts.
    panel("plan", PAINT, [[84, soft([1050, -300, 1066, 300], 5)], [250, soft([1070, -170, 1086, 170], 5)], [452, soft([1104, -84, 1120, 84], 5)]]), ...row([slab("side", PAINT, rib, -78, -70)], "y", 2, 148),
    slab("plan", PAINT, soft([1100, -84, AXLE + 40, 84], 34), 452, 470), rod(PAINT, "z", [AXLE, 0, 474], 92, 44), rod(STEEL, "z", [AXLE, 0, 500], 40, 12), ...bolt("z", [AXLE, 0, 505], 1, 18), ...row(bolt("z", [1122, -54, 470], 1, 14), "y", 2, 108),
    // The ram itself goes up with the head.
    rod("#dfe5ea", "z", [AXLE, 0, 372], 38, 170), slab("side", WHITE, soft([1106, 380, 1140, 410], 4), 78, 79),
  ], "z", [0, 0, 0], "raise", "prismatic");
  const arms = pair([slab("side", STEEL, bar(0, ARM, PIVOT, 13), 206, 216), slab("side", STEEL, bar(0, ARM, PIVOT, 13), 306, 316), ...near(() => [rod(DARK, "y", [ARM, 261, PIVOT], 18, 140), rod(DARK, "y", [0, 261, PIVOT], 14, 116)])]);
  const rollers = pair([turned("#d8a23a", 0, PIVOT, [[222, ROLLER - 3], [225, ROLLER], [297, ROLLER], [300, ROLLER - 3]])]);
  for (const { s, k } of sides) {
    hang(`arm_${k}`, "Roller arm", "forks", arms[k], "y", [ARM, 0, PIVOT], "-arm");
    hang(`roller_${k}`, "Roller", `arm_${k}`, rollers[k], "y", [0, 0, PIVOT], `arm - 3 * ${roll}`);
    tracked(`roller_on_floor_${k}`, `arm_${k}`, [0, s * 261, PIVOT], "ground", [0, s * 261, ROLLER]);
  }

  // The pump stands on the steered wheels and turns with them, and the handle is hinged to it. They are behind the rollers, so they go right to steer left.
  hang("pump", "Pump", "ground", [
    rod(STEEL, "y", [AXLE, 0, WHEEL], 26, 196), skin("plan", DARK, [[70, 34, 34, AXLE], [84, 40, 34, AXLE], [190, 40, 34, AXLE], [212, 62, 54, AXLE + 4], [236, 62, 54, AXLE + 4], [248, 46, 46, AXLE], [352, 44, 44, AXLE], [360, 36, 36, AXLE]], 2.4, 24),
    rod(STEEL, "z", [AXLE, 0, 364], 58, 12), ...near(() => [rod(DARK, "z", [AXLE + 58, 24, 262], 32, 70), rod(STEEL, "z", [AXLE + 58, 24, 306], 18, 30)]),
    // Ears for the handle's hinge, and the release valve with its lever.
    ...row([slab("side", DARK, [[AXLE + 30, 214], [AXLE + 96, 214], [HX + 24, 284], [HX + 24, 312], [HX + 8, 324], [HX - 18, 320], [AXLE + 30, 262]], -45, -33)], "y", 2, 78), ...bolt("y", [HX, 45, HZ], 1, 24), ...bolt("y", [HX, -45, HZ], -1, 24),
    ...near(() => [block(STEEL, [AXLE + 74, -14, 222], [44, 10, 8]), rod(RED, "y", [AXLE + 94, -14, 226], 12, 16)]),
  ], "z", [AXLE, 0, 0], "-steer");
  const wheel = [turned(TYRE, AXLE, WHEEL, [[42, 96], [46, WHEEL], [90, WHEEL], [94, 96]]), turned(STEEL, AXLE, WHEEL, [[44, 74], [96, 74]]), turned(DARK, AXLE, WHEEL, [[90, 30], [100, 28]]), ...near(() => row([slab("side", DARK, soft([AXLE - 8, WHEEL + 40, AXLE + 8, WHEEL + 62], 5), 95, 97)], "z", 2, -102))];
  hang("wheels", "Steered wheels", "pump", [...wheel, ...other(wheel)], "y", [AXLE, 0, WHEEL], `-${roll}`);

  // The handle, drawn straight up: a tube from the hinge, and a loop to pull on with the release lever in the middle of it.
  const loop: Outline = [[0, 1062], [120, 1078], [190, 1112], [206, 1160], [190, 1206], [150, 1224], [0, 1230], [0, 1202], [142, 1197], [166, 1186], [178, 1160], [166, 1130], [112, 1105], [0, 1090]];
  const half = [
    slab("front", PAINT, loop, HX - 14, HX + 14), ...near(() => [slab("front", RUBBER, [[24, 1198], [140, 1194], [140, 1229], [24, 1233]], HX - 18, HX + 18)]),
    ...fine(() => row([slab("front", "#15171a", [[32, 1197], [36, 1197], [36, 1234], [32, 1234]], HX - 19.5, HX + 19.5)], "y", 13, 8)),
  ];
  hang("handle", "Handle", "pump", [
    rod(STEEL, "y", [HX, 0, HZ], 26, 64), skin("plan", PAINT, [[HZ - 16, 20, 30, HX], [HZ + 40, 20, 30, HX], [HZ + 90, 17, 20, HX], [1040, 17, 20, HX], [1074, 15, 34, HX]], 2.6, 20), rod(DARK, "y", [HX - 26, 0, HZ + 24], 34, 40),
    ...half, ...other(half), ...near(() => [slab("side", BLACK, [[HX + 14, 1086], [HX + 26, 1092], [HX + 34, 1160], [HX + 26, 1178], [HX + 14, 1150]], -9, 9)]),
    slab("front", WHITE, soft([-16, 760, 16, 900], 4), HX + 16, HX + 18.5), ...fine(() => row([slab("front", DARK, soft([-11, 776, 11, 784], 1), HX + 18, HX + 19)], "z", 9, 12)),
  ], "y", [HX, 0, HZ], "tilt + 9 * (1 - cos(pump))");
  plan([
    ...[1, -1].map((side): Outline => [[1060, side * 180], [-130, side * 180], [-165, side * 200], [-176, side * 230], [-176, side * 292], [-165, side * 322], [-130, side * 342], [1060, side * 342]]),
    [[1050, -342], [1094, -342], [1150, -84], [1230, -84], [1230, 84], [1150, 84], [1094, 342], [1050, 342]], box(HX, -18, HX + 430, 18), soft([HX + 420, -206, HX + 500, 206], 14),
  ]);
  done();
  const grip = (side: 1 | -1) => ({ kind: "bar", body: "handle", at: [mm(HX), mm(side * 84), mm(1214)], out: [0, 0, 1], along: [0, 1, 0], thickness: mm(34) }) as const;
  return b.drive({
    name: "Pallet jack", seat: { x: mm(HX + 906), z: mm(0) }, onFoot: true, forwardDeg: 180, topSpeed: mm(1500), acceleration: mm(1400), turnDegPerSec: 40, rolled: "rolled", steered: "steer",
    controls: [{ name: "Forks", param: "raise", perSecond: mm(14), stroke: { param: "pump", per: mm(12) } }],
    // Facing -x, the left hand is at -y.
    grips: { left: grip(-1), right: grip(1) },
    forks: { body: "forks", capacityKg: 2300 },
  });
}

/** A 48 x 40 in pallet with a load strapped to it: 1220 x 1016, its deck 124 up, open to forks from both ends. Boxes only, which the walk's exact check can read, so forks can lift it. */
function pallet(): PartBuilder {
  const b = parts.part("Loaded pallet", { type: "48 x 40 in", category: "generic" });
  const { block: solid, plan } = workshop(b);
  const all: string[] = [];
  const block = (...of: Parameters<typeof solid>) => { all.push(solid(...of)); };
  const WOOD = "#c9a26b", OLD = "#b48d58", CARD = ["#b98d5c", "#c2976a"], TAPE = "#d9c29a", STRAP = "#20242a";
  // Three notched stringers, boards over them and three under them. The forks go between the lower ones and the deck.
  for (const y of [-489, 0, 489]) {
    for (const [x, long] of [[-515, 190], [0, 360], [515, 190]] as const) block(OLD, [x, y, 17], [long, 38, 89]);
    for (const x of [-300, 300]) block(OLD, [x, y, 45], [240, 38, 61]);
  }
  for (let i = 0; i < 8; i++) block(WOOD, [-565 + i * 161.4, 0, 106], [90, 1016, 18]);
  for (const x of [-562, 0, 562]) block(WOOD, [x, 0, 0], [96, 1016, 17]);
  // Cartons in three layers, taped along the top, with boards at the corners and two straps round it all.
  for (const z of [0, 1, 2]) for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) {
    const at = [x * 403, y * 330, 124 + z * 300] as const;
    block(CARD[(x + y + z + 4) % 2] ?? WOOD, at, [398, 326, 296]);
    if (y !== 0) block(TAPE, [at[0], y * 494, at[2] + 116], [60, 2, 180]);
    if (z === 2) block(TAPE, [at[0], at[1], at[2] + 296], [398, 50, 2]);
  }
  for (const x of [-586, 586]) for (const y of [-472, 472]) block("#e6dcc6", [x, y, 124], [40, 46, 902]);
  for (const x of [-200, 200]) {
    for (const z of [104, 1024]) block(STRAP, [x, 0, z], [16, 996, 3]);
    for (const y of [-498, 498]) block(STRAP, [x, y, 104], [16, 3, 923]);
    block(STEEL, [x, -500, 640], [34, 4, 46]);
  }
  block(WHITE, [315, -495.75, 760], [150, 2.5, 100]);
  for (let i = 0; i < 20; i++) block(STRAP, [255.5 + i * 6, -497.5, 776], [i % 3 ? 3 : 2, 1, 54]);
  plan([box(-610, -508, 610, 508), box(-602, -493, 602, 493)]);
  b.mechanism({ bodies: [{ id: "load", name: "Load", features: all }], joints: [], closures: [] });
  return b.load({ massKg: 620 });
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a scissor lift and a pickup truck to drive, a pallet jack to walk with and a loaded pallet, a mezzanine the lift reaches, two buttons that call it and a loading dock with a leveler." },
  reads: { levels: true, kinds: ["slab"] },
  parameters: {},
  run(ctx) {
    const types = { lift: scissorLift(), mezzanine: mezzanine(), button: callButton(), dock: dock(), truck: pickup(), jack: palletJack(), pallet: pallet() };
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
    place("truck", "PICKUP-1", 8400, 2400);
    place("pallet", "LOAD-1", 2400, 9600);
    place("jack", "JACK-1", 3600, 9600);
    ctx.label("A lift to drive or call, a pickup to drive, a pallet jack to walk with and a dock leveler: press W in 3D, walk up to one and press E");
  },
});
