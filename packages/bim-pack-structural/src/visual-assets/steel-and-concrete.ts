// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { beadRound, corners } from "./hardware";
import { every } from "./lumber";
import { across, box, each, FT, IN, LEVEL_ORIGIN, M, post, size, UPRIGHT_ORIGIN, type Piece } from "./piece";
import { circle, frame, rounded, type Frame, type Paint, type Sculpture } from "./sculpt";
import { arc, castBlock, GROUT, hex, nutOn, PRIMED, REBAR, STEEL, STEEL_CUT, thread, ZINC } from "./stock";

/** Steel sections and the concrete a house stands on. Section sizes are parameters; the defaults are round illustrative sizes. */

/** An I-shape with rolled fillets, counter-clockwise, centred across and standing on y = 0. */
function iSection(d: number, b: number, tf: number, tw: number): Vec2[] {
  const [h, w, r] = [b / 2, tw / 2, Math.min(tf * 1.1, (b - tw) / 5, d / 12)];
  return [
    { x: -h, y: 0 }, { x: h, y: 0 }, { x: h, y: tf }, ...arc(w + r, tf + r, r, 270, 180, 4), ...arc(w + r, d - tf - r, r, 180, 90, 4), { x: h, y: d - tf }, { x: h, y: d },
    { x: -h, y: d }, { x: -h, y: d - tf }, ...arc(-w - r, d - tf - r, r, 90, 0, 4), ...arc(-w - r, tf + r, r, 360, 270, 4), { x: -h, y: tf },
  ];
}
const wParams = (depth: number, width: number, flange: number, web: number) => [size("depth", "Depth", depth, 90, 1100), size("width", "Flange width", width, 60, 460), size("flange", "Flange thickness", flange, 4, 80), size("web", "Web thickness", web, 3, 50)];
const checkSection = (d: number, b: number, tf: number, tw: number) => { if (d < 2 * tf + 30 || b < tw + 20) throw new Error("The section's flanges and web don't fit its size."); };
/** A length of section: painted sides, clean cut ends. */
function length(s: Sculpture, paint: Paint, end: Paint, outline: readonly Vec2[], f: Frame, z0: number, z1: number, holes: readonly (readonly Vec2[])[] = []): void {
  s.pierced(end, outline, holes, f, z1, true);
  s.pierced(end, outline, holes, f, z0, false);
  s.walls(paint, outline, f, z0, z1);
  for (const h of holes) s.walls(paint, h, f, z0, z1, true);
}
const plate = (s: Sculpture, paint: Paint, x: number, y: number, z0: number, z1: number, holes: readonly (readonly Vec2[])[]) => s.prism(paint, rounded(-x, -y, x, y, 3, 1), frame([0, 0, 0]), z0, z1, holes);
const anchorsOn = (s: Sculpture, x: number, y: number, z: number, d: number) => { for (const a of [-x, x]) for (const b of [-y, y]) nutOn(s, frame([a, b, z]), d, d * 2.1); };

const PLATES = [size("plate", "Base plate size", 12 * IN, 120, 700), size("plate_thickness", "Plate thickness", 0.75 * IN, 6, 60)];
const plateBody = box(M.steelA992, "-plate/2", "plate/2", "-plate/2", "plate/2", 0, "plate_thickness");
const PLATE_PLAN = ["-plate/2", "plate/2", "-plate/2", "plate/2"] as const;
const ANCHOR = 0.75 * IN;

export const STEEL_PIECES: readonly Piece[] = [
  {
    slug: "w-beam", name: "Wide-flange beam", category: "Steel", component: "Beam", materials: [M.steelA992], tags: ["w-section", "wide flange", "i-beam", "rolled steel"], featured: true,
    description: "A rolled wide-flange beam with fillets where web meets flange and clean cut ends. Set its four section sizes from the shape you use.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 900 },
    params: [each("length", "Length", 16 * FT, 300, 18000), ...wParams(10 * IN, 8 * IN, 0.4375 * IN, 0.3125 * IN)],
    body: [box(M.steelA992, 0, "length", "-width/2", "width/2", 0, "flange"), box(M.steelA992, 0, "length", "-width/2", "width/2", "depth - flange", "depth"), box(M.steelA992, 0, "length", "-web/2", "web/2", "flange", "depth - flange")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [d, b, tf, tw] = [n("depth"), n("width"), n("flange"), n("web")];
      checkSection(d, b, tf, tw);
      length(s, STEEL, STEEL_CUT, iSection(d, b, tf, tw), frame([0, 0, 0], [0, 1, 0], [0, 0, 1]), 0, n("length"));
    },
  },
  {
    slug: "w-column", name: "Wide-flange column on base plate", category: "Steel", component: "Column", materials: [M.steelA992, M.steelPrimer], tags: ["w-section", "steel column", "base plate"],
    description: "A primed wide-flange column welded to a base plate with four anchor nuts.", origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 800 },
    params: [each("height", "Height", 10 * FT, 400, 12000), ...wParams(8 * IN, 8 * IN, 0.4375 * IN, 0.3125 * IN), ...PLATES],
    body: [plateBody, box(M.steelPrimer, "-width/2", "width/2", "-depth/2", "-depth/2 + flange", "plate_thickness", "height"), box(M.steelPrimer, "-width/2", "width/2", "depth/2 - flange", "depth/2", "plate_thickness", "height"), box(M.steelPrimer, "-web/2", "web/2", "-depth/2 + flange", "depth/2 - flange", "plate_thickness", "height")], plan: PLATE_PLAN,
    draw: (s, n) => {
      const [d, b, tf, tw, p, t] = [n("depth"), n("width"), n("flange"), n("web"), n("plate") / 2, n("plate_thickness")];
      checkSection(d, b, tf, tw);
      if (p < Math.max(d, b) / 2 + 8) throw new Error("The base plate is smaller than the column.");
      length(s, PRIMED, STEEL_CUT, iSection(d, b, tf, tw).map((q) => ({ x: q.x, y: q.y - d / 2 })), frame([0, 0, 0]), t, n("height"));
      plate(s, PRIMED, p, p, 0, t, []);
      for (const y of [-d / 2 + tf / 2, d / 2 - tf / 2]) beadRound(s, frame([0, y, t]), b / 2, tf / 2, 7);
      anchorsOn(s, p - 32, Math.min(p - 32, d * 0.22), t, ANCHOR);
    },
  },
  {
    slug: "hss-column", name: "Square tube column with plates", category: "Steel", component: "Column", materials: [M.steelA992, M.steelPrimer], tags: ["hss", "tube steel", "steel column", "cap plate"], featured: true,
    description: "A primed hollow square column with rounded corners between a cap plate and an anchored base plate.", origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 700 },
    params: [each("height", "Height", 9 * FT, 400, 12000), size("width", "Tube size", 5 * IN, 50, 400), size("wall", "Wall thickness", 0.25 * IN, 3, 16), ...PLATES],
    body: [plateBody, ...([["-width/2", "width/2", "-width/2", "-width/2 + wall"], ["-width/2", "width/2", "width/2 - wall", "width/2"], ["-width/2", "-width/2 + wall", "-width/2 + wall", "width/2 - wall"], ["width/2 - wall", "width/2", "-width/2 + wall", "width/2 - wall"]] as const).map(([a, b, c, d]) => box(M.steelPrimer, a, b, c, d, "plate_thickness", "height - 12")), box(M.steelPrimer, "-width/2 - 25", "width/2 + 25", "-width/2 - 25", "width/2 + 25", "height - 12", "height")],
    plan: PLATE_PLAN,
    draw: (s, n) => {
      const [h, w, t, p, tp] = [n("height"), n("width") / 2, n("wall"), n("plate") / 2, n("plate_thickness")];
      if (p < w + 8 || w < t * 3) throw new Error("The tube doesn't fit its plate or its wall.");
      length(s, PRIMED, STEEL_CUT, rounded(-w, -w, w, w, t * 2, 5), frame([0, 0, 0]), tp, h - 12, [rounded(-w + t, -w + t, w - t, w - t, t, 4)]);
      plate(s, PRIMED, p, p, 0, tp, []);
      beadRound(s, frame([0, 0, tp]), w, w, 7);
      anchorsOn(s, p - 32, p - 32, tp, ANCHOR);
      plate(s, PRIMED, w + 25, w + 25, h - 12, h, corners(w + 10, w + 10, 7));
    },
  },
  {
    slug: "hss-beam", name: "Rectangular tube beam", category: "Steel", component: "Beam", materials: [M.steelA992], tags: ["hss", "tube steel", "steel beam"],
    description: "A hollow rectangular beam, open at its ends, with rounded corners and an even wall.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 750 },
    params: [each("length", "Length", 12 * FT, 300, 15000), size("depth", "Depth", 8 * IN, 50, 500), size("width", "Width", 4 * IN, 50, 400), size("wall", "Wall thickness", 0.25 * IN, 3, 16)],
    body: [box(M.steelA992, 0, "length", "-width/2", "width/2", 0, "wall"), box(M.steelA992, 0, "length", "-width/2", "width/2", "depth - wall", "depth"), box(M.steelA992, 0, "length", "-width/2", "-width/2 + wall", "wall", "depth - wall"), box(M.steelA992, 0, "length", "width/2 - wall", "width/2", "wall", "depth - wall")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [d, w, t] = [n("depth"), n("width") / 2, n("wall")];
      if (w < t * 3 || d < t * 6) throw new Error("The tube is too small for its wall.");
      length(s, STEEL, STEEL_CUT, rounded(-w, 0, w, d, t * 2, 5), frame([0, 0, 0], [0, 1, 0], [0, 0, 1]), 0, n("length"), [rounded(-w + t, t, w - t, d - t, t, 4)]);
    },
  },
  {
    slug: "pipe-column", name: "Round pipe column with plates", category: "Steel", component: "Column", materials: [M.steelPrimer], tags: ["pipe column", "basement post", "round column"],
    description: "A round steel column with a square plate at each end, drilled for fasteners.", origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 600 },
    params: [each("height", "Height", 7.5 * FT, 400, 6000), size("diameter", "Pipe diameter", 3.5 * IN, 48, 330), size("plate", "Plate size", 7 * IN, 90, 500)],
    body: [box(M.steelPrimer, "-plate/2", "plate/2", "-plate/2", "plate/2", 0, 9.5), post(M.steelPrimer, 0, 0, "diameter/2", 9.5, "height - 9.5"), box(M.steelPrimer, "-plate/2", "plate/2", "-plate/2", "plate/2", "height - 9.5", "height")], plan: PLATE_PLAN,
    draw: (s, n) => {
      const [h, r, p] = [n("height"), n("diameter") / 2, n("plate") / 2];
      if (p < r + 4) throw new Error("The plate is smaller than the pipe.");
      const holes = corners(p - 16, p - 16, 6.5);
      plate(s, PRIMED, p, p, 0, 9.5, holes);
      s.walls(PRIMED, circle(0, 0, r, 28), frame([0, 0, 0]), 9.5, h - 9.5);
      s.lathe(STEEL_CUT, frame([0, 0, 0]), [[r + 6, 9.5], [r, 15.5]], 28);
      plate(s, PRIMED, p, p, h - 9.5, h, holes);
      s.lathe(STEEL_CUT, frame([0, 0, 0]), [[r, h - 15.5], [r + 6, h - 9.5]], 28);
    },
  },
  {
    slug: "steel-base-plate", name: "Steel base plate", category: "Steel", component: "Base plate", materials: [M.steelA992], tags: ["base plate", "bearing plate", "drilled plate"],
    description: "A thick plate with four drilled anchor holes and a grout hole.", origin: "The middle of the plate's underside.", hosting: "floor",
    params: [size("width", "Width", 14 * IN, 120, 900), size("depth", "Depth", 14 * IN, 120, 900), size("thickness", "Thickness", 1 * IN, 6, 100), size("hole", "Anchor hole diameter", 1.3125 * IN, 10, 90)],
    body: [box(M.steelA992, "-width/2", "width/2", "-depth/2", "depth/2", 0, "thickness")], plan: ["-width/2", "width/2", "-depth/2", "depth/2"],
    draw: (s, n) => {
      const [x, y, r] = [n("width") / 2, n("depth") / 2, n("hole") / 2];
      const edge = Math.max(38, r * 2.2);
      if (Math.min(x, y) < edge + r * 2.5) throw new Error("The plate is too small for its holes.");
      plate(s, STEEL, x, y, 0, n("thickness"), [...corners(x - edge, y - edge, r, 20), circle(0, 0, Math.min(25, x / 5), 20)]);
    },
  },
];

const rebar = (s: Sculpture, x: number, y: number, z0: number, z1: number, d: number) => s.pipe(REBAR, [[x, y, z0], [x, y, z1]], d / 2, 8);

export const FOUNDATION_PIECES: readonly Piece[] = [
  {
    slug: "pad-footing-and-pedestal", name: "Pad footing and pedestal", category: "Foundations", component: "Footing", materials: [M.castConcrete], tags: ["spread footing", "pad footing", "pedestal", "concrete"], featured: true,
    description: "A square footing with a formed pedestal and one anchor rod cast in its top. Reinforcing is not shown.", origin: "The middle of the footing's underside.", hosting: "floor",
    params: [size("width", "Footing size", 3 * FT, 300, 5000), size("thickness", "Footing thickness", 1 * FT, 150, 1500), size("pedestal", "Pedestal size", 1 * FT, 150, 1500), each("height", "Overall height", 2.5 * FT, 300, 4000)],
    body: [box(M.castConcrete, "-width/2", "width/2", "-width/2", "width/2", 0, "thickness"), box(M.castConcrete, "-pedestal/2", "pedestal/2", "-pedestal/2", "pedestal/2", "thickness", "height"), post(M.connectorPlate, 0, 0, 7.94, "height", "height + 60")], plan: ["-width/2", "width/2", "-width/2", "width/2"],
    draw: (s, n) => {
      const [w, t, p, h] = [n("width") / 2, n("thickness"), n("pedestal") / 2, n("height")];
      if (p > w || h < t + 50) throw new Error("The pedestal doesn't stand on the footing.");
      castBlock(s, -w, w, -w, w, 0, t, 111, 8);
      castBlock(s, -p, p, -p, p, t, h, 113, 18);
      thread(s, frame([0, 0, h]), 15.9, 0, 60);
    },
  },
  {
    slug: "strip-footing-and-stem-wall", name: "Strip footing and stem wall", category: "Foundations", component: "Footing", materials: [M.castConcrete], tags: ["strip footing", "continuous footing", "stem wall", "foundation wall"], featured: true,
    description: "A length of continuous footing under a formed stem wall, with form joints and anchor bolts along its top. Reinforcing is not shown.", origin: "The left end, centred on the wall, at the footing's underside. It runs along +x.", hosting: "floor", preview: { length: 1800 },
    params: [each("length", "Length", 10 * FT, 600, 15000), size("width", "Footing width", 16 * IN, 200, 2000), size("thickness", "Footing thickness", 8 * IN, 120, 900), size("wall", "Wall thickness", 8 * IN, 100, 600), each("height", "Overall height", 32 * IN, 300, 4000)],
    body: [box(M.castConcrete, 0, "length", "-width/2", "width/2", 0, "thickness"), box(M.castConcrete, 0, "length", "-wall/2", "wall/2", "thickness", "height"), ...["250", "length - 250"].map((x) => post(M.connectorPlate, x, 0, 6.35, "height", "height + 64"))], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, w, t, b, h] = [n("length"), n("width") / 2, n("thickness"), n("wall") / 2, n("height")];
      if (b > w || h < t + 50) throw new Error("The wall doesn't stand on the footing.");
      castBlock(s, 0, l, -w, w, 0, t, 115, 6);
      castBlock(s, 0, l, -b, b, t, h, 117, 12, 1220);
      every(250, l - 250, 1200).forEach((x) => thread(s, frame([x, 0, h]), 12.7, 0, 64));
      // Form tie holes, plugged a little proud.
      for (const x of every(300, l - 300, 610)) for (const z of h - t > 500 ? [t + (h - t) * 0.3, t + (h - t) * 0.72] : [t + (h - t) / 2]) for (const [y, d] of [[-b, -1], [b, 1]] as const) {
        s.lathe(GROUT, frame([x, y, z], [1, 0, 0], [0, 0, -d]), [[11, 0], [10, 1.2]], 10);
      }
    },
  },
  {
    slug: "column-anchorage", name: "Base plate anchorage", category: "Foundations", component: "Anchorage", materials: [M.steelA992, M.connectorPlate], tags: ["anchor assembly", "base plate", "anchor rods", "grout", "leveling nut"], featured: true,
    description: "A base plate on grout with four headed anchor rods, their leveling nuts, washers and top nuts. The concrete round it is not included.", origin: "The middle of the grout's underside, at the top of the concrete. The rods run down.", hosting: "floor",
    params: [size("width", "Plate size", 14 * IN, 180, 900), size("thickness", "Plate thickness", 1 * IN, 9, 100), size("grout", "Grout thickness", 1.5 * IN, 20, 80), size("bolt", "Rod diameter", 0.75 * IN, 12, 50), size("embedment", "Rod length below the concrete", 14 * IN, 100, 1200)],
    body: [box(M.castConcrete, "-width/2 + 12", "width/2 - 12", "-width/2 + 12", "width/2 - 12", 0, "grout"), box(M.steelA992, "-width/2", "width/2", "-width/2", "width/2", "grout", "grout + thickness"), ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([a = 0, b = 0]) => [post(M.connectorPlate, `${a}*(width/2 - 45)`, `${b}*(width/2 - 45)`, "bolt/2", "-embedment", "grout + thickness + bolt*2.2")])],
    plan: ["-width/2", "width/2", "-width/2", "width/2"],
    draw: (s, n) => {
      const [w, t, g, d, e] = [n("width") / 2, n("thickness"), n("grout"), n("bolt"), n("embedment")];
      const a = w - 45;
      if (a < d * 2.5) throw new Error("The plate is too small for four rods.");
      s.prism(GROUT, rounded(-w + 12, -w + 12, w - 12, w - 12, 4, 1), frame([0, 0, 0]), 0, g, corners(a, a, d * 0.9));
      plate(s, STEEL, w, w, g, g + t, corners(a, a, d * 0.62));
      for (const x of [-a, a]) for (const y of [-a, a]) {
        const f = frame([x, y, 0]);
        s.rod(ZINC, f, d * 0.48, -e + d, g + t, 12);
        hex(s, f, d, -e, d * 0.9);
        nutOn(s, frame([x, y, g + t]), d, d * 2.2);
      }
      for (const x of [-a, a]) s.box(STEEL, [x - 22, -a - 30, -e + d], [x + 22, a + 30, -e + d + 9.5]);
    },
  },
  {
    slug: "wall-dowels", name: "Footing with wall dowels", category: "Foundations", component: "Footing", materials: [M.castConcrete], tags: ["dowel", "keyway", "strip footing", "reinforcing"],
    description: "A length of footing ready for its wall: a keyway along the top and bent-up dowels. Bar size and spacing are for illustration.", origin: "The left end, centred on the footing, at its underside. It runs along +x.", hosting: "floor",
    params: [each("length", "Length", 8 * FT, 600, 15000), size("width", "Footing width", 20 * IN, 300, 2000), size("thickness", "Footing thickness", 10 * IN, 150, 900), size("dowel", "Dowel projection", 20 * IN, 100, 1500), size("spacing", "Dowel spacing", 16 * IN, 150, 1300)],
    body: [across(M.castConcrete, [["-width/2", 0], ["width/2", 0], ["width/2", "thickness"], [45, "thickness"], [38, "thickness - 38"], [-38, "thickness - 38"], [-45, "thickness"], ["-width/2", "thickness"]], 0, "length"), ...["100", "length - 100"].map((x) => post(M.connectorPlate, x, 0, 8, "thickness - 38", "thickness + dowel"))], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, w, t, up] = [n("length"), n("width") / 2, n("thickness"), n("dowel")];
      // Two cast halves and the key's floor between them.
      castBlock(s, 0, l, -w, -42, 0, t, 119, 5);
      castBlock(s, 0, l, 42, w, 0, t, 121, 5);
      castBlock(s, 0, l, -42, 42, 0, t - 38, 123, 1);
      every(100, l - 100, n("spacing")).forEach((x) => {
        rebar(s, x, 0, t - 38, t + up, 15.9);
        for (let z = t - 30; z < t + up - 10; z += Math.max(38, up / 14)) s.lathe(REBAR, frame([x, 0, z]), [[7.95, 0], [9.2, 2], [7.95, 4]], 7);
      });
    },
  },
];
