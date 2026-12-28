// SPDX-License-Identifier: Apache-2.0
import type { PartPrimitive } from "@permitzip/bim-kernel";
import { every } from "./lumber";
import { box, count, each, FT, IN, LEVEL_ORIGIN, M, size, UPRIGHT_ORIGIN, type E, type Piece, type PieceParam } from "./piece";
import { circle, elevation, rect, rounded, type Sculpture } from "./sculpt";
import { board, boltHead, facing, glulam, lsl, lvl, nail, osb, psl, sawn, sawnTo, upright, type Stock } from "./stock";
import type { Vec2 } from "@permitzip/bim-kernel";

/** Engineered wood. How each is made is what sets it apart to look at: veneers, strands, flakes, laminations, flanges and a web. */

const beam = (length: number, depth: number, width: number): PieceParam[] => [each("length", "Length", length, 300, 18000), size("depth", "Depth", depth, 80, 1300), size("width", "Width", width, 30, 320)];
const column = (height: number, side: number): PieceParam[] => [each("height", "Height", height, 300, 9000), size("depth", "Depth", side, 80, 400), size("width", "Width", side, 80, 400)];
const beamBody = (material: string): PartPrimitive[] => [box(material, 0, "length", "-width/2", "width/2", 0, "depth")];
const beamPlan = [0, "length", "-width/2", "width/2"] as const;
const columnBody = (material: string): PartPrimitive[] => [box(material, "-width/2", "width/2", "-depth/2", "depth/2", 0, "height")];
const columnPlan = ["-width/2", "width/2", "-depth/2", "depth/2"] as const;
const one = (stock: Stock, seed: number): Piece["draw"] => (s, n) => board(s, stock, 0, n("length"), -n("width") / 2, n("width") / 2, 0, n("depth"), seed);
const stand = (stock: Stock, seed: number, ease: number): Piece["draw"] => (s, n) => upright(s, stock, -n("width") / 2, n("width") / 2, -n("depth") / 2, n("depth") / 2, 0, n("height"), seed, "y", ease);

const I_PARAMS = [each("length", "Length", 12 * FT, 700, 12000), size("depth", "Depth", 11.875 * IN, 200, 610), size("width", "Flange width", 2.5 * IN, 38, 100), size("flange", "Flange thickness", 1.5 * IN, 25, 45), size("web", "Web thickness", 0.375 * IN, 6, 16)];
const I_PLAN = beamPlan;
const flanges = [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "flange"), box(M.framingLumber, 0, "length", "-width/2", "width/2", "depth - flange", "depth")];
const web = (x0: E, x1: E, z0: E = "flange", z1: E = "depth - flange") => box(M.framingLumber, x0, x1, "-web/2", "web/2", z0, z1);

interface WebOpening { readonly x0: number; readonly x1: number; readonly ring: readonly Vec2[] }
/** Flanges let in for the web, and a flaked web with openings through it. */
function iJoist(s: Sculpture, n: (name: string) => number, openings: readonly WebOpening[]): void {
  const [l, d, w, f, t] = [n("length"), n("depth"), n("width") / 2, n("flange"), n("web") / 2];
  if (d < 2 * f + 60) throw new Error("There is no web left between the flanges.");
  board(s, lvl, 0, l, -w, w, 0, f, 51);
  board(s, lvl, 0, l, -w, w, d - f, d, 52);
  const el = elevation([0, 0, 0]);
  const strip = (x0: number, x1: number, seed: number) => { if (x1 - x0 > 1) sawnTo(s, osb, el, rect(x0, f, x1, d - f), -t, t, seed); };
  let x = 0;
  openings.forEach((o, i) => {
    if (o.x0 < x || o.x1 > l) throw new Error("The openings don't fit along the web.");
    strip(x, o.x0, 53 + i);
    s.prism(osb.arris, rect(o.x0, f, o.x1, d - f), el, -t, t, [o.ring]);
    x = o.x1;
  });
  strip(x, l, 59);
}

export const ENGINEERED_PIECES: readonly Piece[] = [
  {
    slug: "lvl-beam", name: "LVL beam, one ply", category: "Engineered wood", component: "Beam", materials: [M.framingLumber], tags: ["lvl", "laminated veneer lumber", "beam"], featured: true,
    description: "Laminated veneer lumber: broad veneer figure on its sides, thin layers on its edges and ends.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 900 },
    params: beam(12 * FT, 11.875 * IN, 1.75 * IN), body: beamBody(M.framingLumber), plan: beamPlan, draw: one(lvl, 81),
  },
  {
    slug: "lvl-multi-ply", name: "LVL beam, multi-ply bolted", category: "Engineered wood", component: "Beam", materials: [M.framingLumber, M.connectorPlate], tags: ["lvl", "multi-ply", "girder", "bolted"], featured: true,
    description: "Plies of laminated veneer lumber side by side, through-bolted in two rows.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1100 },
    params: [...beam(16 * FT, 14 * IN, 3.5 * IN), count("plies", "Plies", 2, 2, 4)], body: beamBody(M.framingLumber), plan: beamPlan,
    draw: (s, n) => {
      const [l, d, w, p] = [n("length"), n("depth"), n("width") / 2, Math.round(n("plies"))];
      for (let i = 0; i < p; i++) board(s, lvl, 0, l, -w + (2 * w * i) / p, -w + (2 * w * (i + 1)) / p, 0, d, 82 + i);
      every(150, l - 150, 610).forEach((x, i) => {
        for (const z of [60, d - 60]) {
          const at = x + (z > d / 2 && i > 0 ? -100 : 0);
          boltHead(s, facing([at, -w, z], "-y"), 12.7);
          boltHead(s, facing([at, w, z], "+y"), 12.7);
        }
      });
    },
  },
  {
    slug: "psl-beam", name: "PSL beam", category: "Engineered wood", component: "Beam", materials: [M.glulamTimber], tags: ["psl", "parallel strand lumber", "beam"],
    description: "Parallel strand lumber: long bonded strands on every side, a mosaic of strand ends on the cut.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1000 },
    params: beam(14 * FT, 14 * IN, 5.25 * IN), body: beamBody(M.glulamTimber), plan: beamPlan, draw: one(psl, 86),
  },
  {
    slug: "psl-column", name: "PSL column", category: "Engineered wood", component: "Column", materials: [M.glulamTimber], tags: ["psl", "parallel strand lumber", "column", "post"],
    description: "A square parallel strand lumber column with upright strands.", origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 520 },
    params: column(9 * FT, 5.25 * IN), body: columnBody(M.glulamTimber), plan: columnPlan, draw: stand(psl, 87, 5),
  },
  {
    slug: "lsl-header", name: "LSL header", category: "Engineered wood", component: "Header", materials: [M.framingLumber], tags: ["lsl", "laminated strand lumber", "header", "rim"],
    description: "Laminated strand lumber: short flakes pressed flat on its sides, fine layers on its edges.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 800 },
    params: beam(8 * FT, 9.5 * IN, 3.5 * IN), body: beamBody(M.framingLumber), plan: beamPlan, draw: one(lsl, 88),
  },
  {
    slug: "glulam-beam", name: "Glulam beam", category: "Engineered wood", component: "Beam", materials: [M.glulamTimber], tags: ["glulam", "glued laminated timber", "beam"], featured: true,
    description: "Glued laminated timber with its laminations stacked through the depth and glue lines between.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1000 },
    params: beam(18 * FT, 13.5 * IN, 5.125 * IN), body: beamBody(M.glulamTimber), plan: beamPlan, draw: one(glulam, 89),
  },
  {
    slug: "glulam-column", name: "Glulam column", category: "Engineered wood", component: "Column", materials: [M.glulamTimber], tags: ["glulam", "column", "post"],
    description: "A glued laminated column with upright laminations and wide chamfered corners.", origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 620 },
    params: column(10 * FT, 6.75 * IN), body: columnBody(M.glulamTimber), plan: columnPlan, draw: stand(glulam, 90, 12),
  },
  {
    slug: "timber-post", name: "Solid timber post", category: "Dimensional lumber", component: "Column", materials: [M.framingLumber], tags: ["post", "timber", "6x6"],
    description: "A sawn timber post with chamfered corners.", origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 520 },
    params: column(8 * FT, 5.5 * IN), body: columnBody(M.framingLumber), plan: columnPlan, draw: stand(sawn, 91, 9),
  },
  {
    slug: "i-joist", name: "I-joist", category: "Engineered wood", component: "Joist", materials: [M.framingLumber], tags: ["i-joist", "floor framing", "strand web"], featured: true,
    description: "Veneer flanges with a thin strand-board web between.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 900 },
    params: I_PARAMS, body: [...flanges, web(0, "length")], plan: I_PLAN, draw: (s, n) => iJoist(s, n, []),
  },
  {
    slug: "i-joist-round-openings", name: "I-joist with round web openings", category: "Engineered wood", component: "Joist", materials: [M.framingLumber], tags: ["i-joist", "web opening", "services"],
    description: "An I-joist with three round openings along the middle of its web. A picture of openings, not a statement that they are allowed there.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1500 },
    params: [...I_PARAMS, size("opening", "Opening diameter", 6 * IN, 30, 400)],
    // The body keeps its material above and below each opening and leaves the opening's own square out.
    body: [...flanges, web(0, "length", "flange", "(depth - opening)/2"), web(0, "length", "(depth + opening)/2", "depth - flange"),
      ...[0, 1, 2, 3].map((i) => web(i ? `length*${i}/4 + opening/2` : 0, i < 3 ? `length*${i + 1}/4 - opening/2` : "length", "(depth - opening)/2", "(depth + opening)/2"))],
    plan: I_PLAN,
    draw: (s, n) => {
      const [l, d, r] = [n("length"), n("depth"), n("opening") / 2];
      if (2 * r > d - 2 * n("flange") - 6) throw new Error("The opening is taller than the web.");
      iJoist(s, n, [1, 2, 3].map((i) => ({ x0: (l * i) / 4 - r - 40, x1: (l * i) / 4 + r + 40, ring: circle((l * i) / 4, d / 2, r, 28) })));
    },
  },
  {
    slug: "i-joist-duct-opening", name: "I-joist with duct opening", category: "Engineered wood", component: "Joist", materials: [M.framingLumber], tags: ["i-joist", "web opening", "duct"],
    description: "An I-joist with one rectangular opening at mid-length, its corners rounded. A picture of an opening, not a statement that it is allowed there.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1300 },
    params: [...I_PARAMS, size("opening_length", "Opening length", 14 * IN, 60, 600), size("opening_height", "Opening height", 7 * IN, 40, 450)],
    body: [...flanges, web(0, "(length - opening_length)/2"), web("(length + opening_length)/2", "length"), web("(length - opening_length)/2", "(length + opening_length)/2", "flange", "(depth - opening_height)/2"), web("(length - opening_length)/2", "(length + opening_length)/2", "(depth + opening_height)/2", "depth - flange")],
    plan: I_PLAN,
    draw: (s, n) => {
      const [l, d, a, b] = [n("length") / 2, n("depth") / 2, n("opening_length") / 2, n("opening_height") / 2];
      if (2 * b > 2 * d - 2 * n("flange") - 6) throw new Error("The opening is taller than the web.");
      iJoist(s, n, [{ x0: l - a - 40, x1: l + a + 40, ring: rounded(l - a, d - b, l + a, d + b, 14) }]);
    },
  },
  {
    slug: "i-joist-web-stiffeners", name: "I-joist with web stiffeners", category: "Engineered wood", component: "Joist", materials: [M.framingLumber], tags: ["i-joist", "web stiffener", "bearing"],
    description: "An I-joist with nailed stiffener blocks on both sides of its web at each bearing.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 900 },
    params: I_PARAMS,
    body: [...flanges, web(0, "length"), ...["0", "length - 90"].flatMap((x) => [box(M.framingLumber, x, `${x} + 90`, "-width/2", "-web/2", "flange", "depth - flange - 6"), box(M.framingLumber, x, `${x} + 90`, "web/2", "width/2", "flange", "depth - flange - 6")])],
    plan: I_PLAN,
    draw: (s, n) => {
      iJoist(s, n, []);
      const [l, d, w, f, t] = [n("length"), n("depth"), n("width") / 2, n("flange"), n("web") / 2];
      for (const [i, x] of [0, l - 90].entries()) for (const [y0, y1, to] of [[-w, -t, "-y"], [t, w, "+y"]] as const) {
        upright(s, sawn, x, x + 90, y0, y1, f, d - f - 6, 92 + i, "x");
        for (const z of [f + 25, d / 2, d - f - 31]) nail(s, [x + 45, to === "-y" ? y0 : y1, z], to);
      }
    },
  },
  {
    slug: "built-up-column", name: "Built-up nailed column", category: "Dimensional lumber", component: "Column", materials: [M.framingLumber], tags: ["built-up column", "stud pack", "post"],
    description: "Three studs nailed face to face as one column, in staggered rows.", origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 520 },
    params: [each("height", "Height", 92.625 * IN, 300, 7400), size("depth", "Depth", 5.5 * IN, 80, 300), size("width", "Overall thickness", 4.5 * IN, 90, 200)],
    body: [0, 1, 2].map((i) => box(M.framingLumber, `-width/2 + ${i}*width/3`, `-width/2 + ${i + 1}*width/3`, "-depth/2", "depth/2", 0, "height")), plan: columnPlan,
    draw: (s, n) => {
      const [h, d, w] = [n("height"), n("depth") / 2, n("width")];
      [0, 1, 2].forEach((i) => upright(s, sawn, -w / 2 + (i * w) / 3, -w / 2 + ((i + 1) * w) / 3, -d, d, 0, h, 95 + i));
      every(65, h - 90, 230).forEach((z, i) => { nail(s, [-w / 2, i % 2 ? d * 0.45 : -d * 0.45, z], "-x", 4.5); nail(s, [w / 2, i % 2 ? -d * 0.45 : d * 0.45, z + 20], "+x", 4.5); });
    },
  },
];
