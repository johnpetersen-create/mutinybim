// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { across, angle, box, each, FT, IN, LEVEL_ORIGIN, M, side, size, UPRIGHT_ORIGIN, type Piece } from "./piece";
import { elevation, frame, rect, type Sculpture, type V3 } from "./sculpt";
import { board, boltHead, facing, nail, nutOn, osb, plywood, sawn, sawnTo, SEAL, stick, treated, upright, ZINC, type Stock } from "./stock";

/** Sawn lumber as a house is framed with it: walls, floors and roofs. Sizes are dressed sizes of nominal lumber. */

const T = 1.5 * IN, W4 = 3.5 * IN, W6 = 5.5 * IN, D10 = 9.25 * IN;
const lumber = [M.framingLumber];
export const every = (from: number, to: number, step: number): number[] => {
  const n = Math.max(1, Math.min(40, Math.floor((to - from) / step + 1e-6)));
  return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
};
const DEG = Math.PI / 180;
/** Nail heads in rows on both wide faces of a built-up member running along x. */
export function rows(s: Sculpture, x0: number, x1: number, step: number, zs: readonly number[], y: number): void {
  every(x0 + 60, x1 - 60, step).forEach((x, i) => zs.forEach((z, k) => {
    nail(s, [x + (k % 2) * 25, -y, z], "-y");
    if (i % 2 === 0) nail(s, [x + 40 + (k % 2) * 25, y, z], "+y");
  }));
}
/** A window's rough framing, shared by the sill assembly and the whole opening. */
function sillAndCripples(s: Sculpture, width: number, top: number, deep: number, x0: number): void {
  board(s, sawn, x0, x0 + width, -deep / 2, deep / 2, top - T, top, 31);
  [0, 1 / 3, 2 / 3, 1].forEach((t, i) => {
    const x = x0 + t * (width - T);
    upright(s, sawn, x, x + T, -deep / 2, deep / 2, 0, top - T, 40 + i);
    for (const y of [-deep / 4, deep / 4]) nail(s, [x + T / 2, y, top], "+z");
  });
}
const cripples = (width: string, top: string, deep: string, x0: string) => [
  box(M.framingLumber, x0, `${x0} + ${width}`, `-${deep}/2`, `${deep}/2`, `${top} - ${T}`, top),
  ...[0, 1, 2, 3].map((i) => box(M.framingLumber, `${x0} + ${i}*(${width} - ${T})/3`, `${x0} + ${i}*(${width} - ${T})/3 + ${T}`, `-${deep}/2`, `${deep}/2`, 0, `${top} - ${T}`)),
];

/** A rafter's outline: plumb cut at the ridge, birdsmouth over the plate, plumb tail. x = 0 is the plate's outer face, z = 0 its top. */
function rafterShape(run: number, pitch: number, depth: number, over: number, seat: number): { readonly outline: Vec2[]; readonly parts: Vec2[][] } {
  const t = Math.tan(pitch * DEG), above = depth / Math.cos(pitch * DEG) - seat * t;
  const top = (x: number) => ({ x, y: above + x * t }), under = (x: number) => ({ x, y: (x - seat) * t });
  return {
    outline: [under(-over), under(0), { x: 0, y: 0 }, { x: seat, y: 0 }, under(run), top(run), top(-over)],
    parts: [[under(-over), under(0), top(0), top(-over)], [{ x: 0, y: 0 }, { x: seat, y: 0 }, top(seat), top(0)], [under(seat), under(run), top(run), top(seat)]],
  };
}

/** A rafter whose section isn't a plain rectangle, running up a slope, plumb cut at both ends and cheeked both ways at the top. */
function slopedStick(s: Sculpture, stock: Stock, section: readonly Vec2[], run: number, pitch: number, cheek: 1 | -1, seed: number): void {
  const c = Math.cos(pitch * DEG), g = Math.sin(pitch * DEG);
  const f = frame([0, 0, 0], [c, 0, g], [-g, 0, c]);
  const half = Math.max(...section.map((p) => p.y));
  const plumb = (x: number) => (y: number, z: number) => (x - (cheek > 0 ? Math.abs(z) : 0) + (cheek < 0 ? Math.abs(z) - half : 0) + y * g) / c;
  // The frame's z is −y of the piece: a section symmetric about its middle reads the same either way.
  stick(s, stock, f, section, (y) => (y * g) / c, plumb(run), seed, true);
}
const slopeBody = [["0", "0"], ["run", "run*tan(pitch)"], ["run", "run*tan(pitch) + depth/cos(pitch)"], ["0", "depth/cos(pitch)"]] as const;

const nailedEnds = (s: Sculpture, length: number, y: number, zs: readonly number[]) => zs.forEach((z, i) => [30 + (i % 2) * 22, length - 30 - (i % 2) * 22].forEach((x) => nail(s, [x, -y, z], "-y")));

export const LUMBER_PIECES: readonly Piece[] = [
  {
    slug: "wall-stud", name: "Wall stud", category: "Dimensional lumber", component: "Stud", materials: lumber, tags: ["stud", "wall framing", "2x4", "2x6"], featured: true,
    description: "Precut wall stud with eased corners, face grain and growth rings on its cut ends.",
    origin: UPRIGHT_ORIGIN, hosting: "floor", preview: { height: 420 },
    params: [each("height", "Height", 92.625 * IN, 150, 7400), size("width", "Thickness", T, 19, 90), size("depth", "Depth", W4, 38, 300)],
    body: [box(M.framingLumber, "-width/2", "width/2", "-depth/2", "depth/2", 0, "height")], plan: ["-width/2", "width/2", "-depth/2", "depth/2"],
    draw: (s, n) => upright(s, sawn, -n("width") / 2, n("width") / 2, -n("depth") / 2, n("depth") / 2, 0, n("height"), 11),
  },
  {
    slug: "king-and-jack-studs", name: "King and jack studs", category: "Dimensional lumber", component: "Stud", materials: lumber, tags: ["king stud", "jack stud", "trimmer", "opening"],
    description: "A full-height king stud nailed to the shorter jack stud that carries a header.",
    origin: "The foot of the king stud's outer face, centred on the wall. The jack stands on its +x side.", hosting: "floor", preview: { height: 620, jack_height: 480 },
    params: [each("height", "King stud height", 92.625 * IN, 600, 7400), each("jack_height", "Jack stud height", 80.5 * IN, 300, 7000), size("width", "Stud thickness", T, 19, 90), size("depth", "Depth", W4, 38, 300)],
    body: [box(M.framingLumber, 0, "width", "-depth/2", "depth/2", 0, "height"), box(M.framingLumber, "width", "2*width", "-depth/2", "depth/2", 0, "jack_height")], plan: [0, "2*width", "-depth/2", "depth/2"],
    draw: (s, n) => {
      const [w, d, h] = [n("width"), n("depth"), n("jack_height")];
      // A jack stud taller than its king: the plain body shows that, and a mesh cut short would disagree with it.
      if (h > n("height")) throw new Error("The jack stud is taller than the king stud.");
      upright(s, sawn, 0, w, -d / 2, d / 2, 0, n("height"), 12);
      upright(s, sawn, w, 2 * w, -d / 2, d / 2, 0, h, 13);
      every(120, h - 90, 400).forEach((z, i) => nail(s, [2 * w, i % 2 ? d / 4 : -d / 4, z], "+x"));
    },
  },
  {
    slug: "bottom-plate", name: "Bottom plate with stud nailing", category: "Dimensional lumber", component: "Plate", materials: lumber, tags: ["bottom plate", "sole plate", "wall framing"],
    description: "A wall's bottom plate, nailed down in pairs between the studs.", origin: LEVEL_ORIGIN, hosting: "floor", preview: { length: 620 },
    params: [each("length", "Length", 8 * FT, 200, 7400), size("width", "Width", W4, 38, 300), size("depth", "Thickness", T, 19, 90), size("spacing", "Nail spacing", 16 * IN, 150, 900)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "depth")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      board(s, sawn, 0, n("length"), -n("width") / 2, n("width") / 2, 0, n("depth"), 14);
      every(100, n("length") - 100, n("spacing")).forEach((x) => { nail(s, [x - 14, -n("width") / 4, n("depth")], "+z"); nail(s, [x + 14, n("width") / 4, n("depth")], "+z"); });
    },
  },
  {
    slug: "sill-plate", name: "Treated sill plate with anchor bolts", category: "Dimensional lumber", component: "Plate", materials: [M.framingLumber, M.connectorPlate], tags: ["sill plate", "mudsill", "treated", "anchor bolt"], featured: true,
    description: "Preservative-treated sill on a foam seal, held by anchor bolts through square plate washers.",
    origin: "The left end, centred on the plate, at the underside of the sill seal. It runs along +x.", hosting: "floor", preview: { length: 1100 },
    params: [each("length", "Length", 8 * FT, 700, 7400), size("width", "Width", W6, 80, 300), size("depth", "Thickness", T, 30, 90), size("spacing", "Anchor spacing", 6 * FT, 300, 1830)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "depth + 5"), ...[0, 1].map((i) => box(M.connectorPlate, i ? "length - 338" : 262, i ? "length - 262" : 338, -38, 38, "depth + 5", "depth + 36"))], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, w, top] = [n("length"), n("width"), n("depth") + 5];
      s.box(SEAL, [0, -w / 2 + 3, 0], [l, w / 2 - 3, 5]);
      board(s, treated, 0, l, -w / 2, w / 2, 5, top, 15);
      every(300, l - 300, n("spacing")).forEach((x) => {
        s.prism(ZINC, rect(-38, -38, 38, 38), frame([x, 0, top]), 0, 5.8);
        nutOn(s, frame([x, 0, top + 5.8]), 12.7, 28);
      });
    },
  },
  {
    slug: "double-top-plate", name: "Double top plate", category: "Dimensional lumber", component: "Plate", materials: lumber, tags: ["top plate", "lap splice", "wall framing"],
    description: "Two plates over a wall, their joints lapped and nailed.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1500 },
    params: [each("length", "Length", 12 * FT, 1500, 12000), size("width", "Width", W4, 38, 300), size("depth", "Thickness of one plate", T, 19, 90)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "depth"), box(M.framingLumber, 0, "length", "-width/2", "width/2", "depth", "2*depth")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, w, d] = [n("length"), n("width") / 2, n("depth")];
      const [low, high] = [l * 0.36, l * 0.7];
      board(s, sawn, 0, low - 1, -w, w, 0, d, 16);
      board(s, sawn, low + 1, l, -w, w, 0, d, 17);
      board(s, sawn, 0, high - 1, -w, w, d, 2 * d, 18);
      board(s, sawn, high + 1, l, -w, w, d, 2 * d, 19);
      every(80, l - 80, 400).forEach((x, i) => nail(s, [x, i % 2 ? w / 2 : -w / 2, 2 * d], "+z"));
      for (const j of [low, high]) for (const dx of [-60, -30, 30, 60]) nail(s, [j + dx, dx % 60 ? w / 2.5 : -w / 2.5, 2 * d], "+z");
    },
  },
  {
    slug: "built-up-header", name: "Built-up header with spacer", category: "Dimensional lumber", component: "Header", materials: lumber, tags: ["header", "lintel", "opening", "plywood spacer"], featured: true,
    description: "Two plies on edge with a panel spacer between, nailed through in rows.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 760 },
    params: [each("length", "Length", 6 * FT, 400, 6100), size("depth", "Depth", D10, 88, 400), size("width", "Overall thickness", W4, 80, 190)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "depth")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, d, w] = [n("length"), n("depth"), n("width") / 2];
      const ply = Math.min(T, w * 0.9);
      board(s, sawn, 0, l, -w, -w + ply, 0, d, 20);
      board(s, sawn, 0, l, w - ply, w, 0, d, 21);
      board(s, plywood, 3, l - 3, -w + ply, w - ply, 3, d - 3, 22);
      rows(s, 0, l, 300, d > 200 ? [45, d / 2, d - 45] : [40, d - 40], w);
    },
  },
  {
    slug: "window-sill-and-cripples", name: "Window sill and cripple studs", category: "Dimensional lumber", component: "Sill", materials: lumber, tags: ["rough sill", "cripple", "opening", "window"],
    description: "A rough sill on four evenly spaced cripple studs.", origin: "The left end at the foot of the cripples, centred on the wall. It runs along +x.", hosting: "floor",
    params: [each("length", "Opening width", 4 * FT, 400, 3700), each("height", "Top of sill", 3 * FT, 200, 2500), size("depth", "Wall depth", W4, 38, 300)],
    body: cripples("length", "height", "depth", "0"), plan: [0, "length", "-depth/2", "depth/2"],
    draw: (s, n) => sillAndCripples(s, n("length"), n("height"), n("depth"), 0),
  },
  {
    slug: "window-opening", name: "Framed window opening", category: "Dimensional lumber", component: "Opening", materials: lumber, tags: ["header", "king stud", "jack stud", "sill", "cripple", "assembly"], featured: true,
    description: "King and jack studs, built-up header, rough sill, and cripples below and above, as one opening.",
    origin: "The foot of the left king stud's outer face, centred on the wall. The opening runs along +x.", hosting: "floor",
    params: [
      each("opening_width", "Rough opening width", 4 * FT, 500, 3000), each("opening_top", "Top of rough opening", 80.5 * IN, 1200, 3000), each("opening_sill", "Top of rough sill", 34 * IN, 250, 1100),
      each("height", "Stud height", 97.125 * IN, 1700, 5000), size("header_depth", "Header depth", D10, 88, 400), size("depth", "Wall depth", W4, 80, 190),
    ],
    body: [
      ...[0, 1].flatMap((right) => [0, 1].map((jack) => {
        const x0 = right ? `opening_width + ${3 - jack}*${T}` : `${jack}*${T}`;
        return box(M.framingLumber, x0, `${x0} + ${T}`, "-depth/2", "depth/2", 0, jack ? "opening_top" : "height");
      })),
      box(M.framingLumber, T, `opening_width + 3*${T}`, "-depth/2", "depth/2", "opening_top", "opening_top + header_depth"),
      ...cripples("opening_width", "opening_sill", "depth", `2*${T}`),
      ...[0, 1, 2].map((i) => box(M.framingLumber, `${T} + ${i}*(opening_width + ${T})/2`, `${2 * T} + ${i}*(opening_width + ${T})/2`, "-depth/2", "depth/2", "opening_top + header_depth", "height")),
    ],
    plan: [0, `opening_width + 4*${T}`, "-depth/2", "depth/2"],
    draw: (s, n) => {
      const [w, top, h, hd, d] = [n("opening_width"), n("opening_top"), n("height"), n("header_depth"), n("depth") / 2];
      if (top + hd > h - 20 || n("opening_sill") > top - 100) throw new Error("The opening doesn't fit in the wall's height.");
      [[0, h], [T, top], [w + 2 * T, top], [w + 3 * T, h]].forEach(([x = 0, z = 0], i) => upright(s, sawn, x, x + T, -d, d, 0, z, 60 + i));
      const ply = Math.min(T, d * 0.9), x1 = w + 3 * T;
      board(s, sawn, T, x1, -d, -d + ply, top, top + hd, 64);
      board(s, sawn, T, x1, d - ply, d, top, top + hd, 65);
      board(s, plywood, T + 2, x1 - 2, -d + ply, d - ply, top + 2, top + hd - 2, 66);
      every(T + 60, x1 - 60, 300).forEach((x, i) => [top + 45, top + hd - 45].forEach((z, k) => { nail(s, [x + k * 22, -d, z], "-y"); if (i % 2) nail(s, [x + k * 22, d, z], "+y"); }));
      sillAndCripples(s, w, n("opening_sill"), 2 * d, 2 * T);
      [0, 0.5, 1].forEach((t, i) => { const x = T + t * (w + T); upright(s, sawn, x, x + T, -d, d, top + hd, h, 70 + i); });
      for (const z of every(150, top - 100, 450)) { nail(s, [0, d / 3, z], "-x"); nail(s, [w + 4 * T, -d / 3, z], "+x"); }
    },
  },
  {
    slug: "built-up-girder", name: "Built-up girder", category: "Dimensional lumber", component: "Girder", materials: lumber, tags: ["girder", "built-up beam", "three ply"],
    description: "Three plies on edge with staggered butt joints, nailed from both faces.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1800 },
    params: [each("length", "Length", 16 * FT, 1800, 12000), size("depth", "Depth", D10, 88, 400), size("width", "Overall thickness", 3 * T, 90, 200)],
    body: [0, 1, 2].map((i) => box(M.framingLumber, 0, "length", `-width/2 + ${i}*width/3`, `-width/2 + ${i + 1}*width/3`, 0, "depth")), plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, d, w] = [n("length"), n("depth"), n("width")];
      [0.34, 0.66, 0.42].forEach((t, i) => {
        const [y0, y1] = [-w / 2 + (i * w) / 3, -w / 2 + ((i + 1) * w) / 3];
        board(s, sawn, 0, l * t - 1.5, y0, y1, 0, d, 23 + 2 * i);
        board(s, sawn, l * t + 1.5, l, y0, y1, 0, d, 24 + 2 * i);
      });
      rows(s, 0, l, 400, [45, d - 45], w / 2);
    },
  },
  {
    slug: "floor-joist", name: "Sawn floor joist", category: "Dimensional lumber", component: "Joist", materials: lumber, tags: ["joist", "floor framing", "2x10"], featured: true,
    description: "A sawn joist on edge with full-length grain.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 800 },
    params: [each("length", "Length", 12 * FT, 300, 7400), size("depth", "Depth", D10, 88, 400), size("width", "Thickness", T, 19, 100)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "depth")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => board(s, sawn, 0, n("length"), -n("width") / 2, n("width") / 2, 0, n("depth"), 26),
  },
  {
    slug: "rim-board", name: "Strand rim board", category: "Engineered wood", component: "Rim board", materials: lumber, tags: ["rim board", "band joist", "floor framing"],
    description: "A thin pressed-strand rim board with nails into each joist end.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 800 },
    params: [each("length", "Length", 8 * FT, 300, 7400), size("depth", "Depth", D10, 88, 610), size("width", "Thickness", 1.125 * IN, 19, 50), size("spacing", "Joist spacing", 16 * IN, 200, 900)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "depth")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, d, w] = [n("length"), n("depth"), n("width") / 2];
      board(s, osb, 0, l, -w, w, 0, d, 27);
      every(20, l - 20, n("spacing")).forEach((x) => [35, d / 2, d - 35].forEach((z) => nail(s, [x, -w, z], "-y")));
    },
  },
  {
    slug: "solid-blocking", name: "Solid blocking", category: "Dimensional lumber", component: "Blocking", materials: lumber, tags: ["blocking", "floor framing"],
    description: "A short block between joists, toe-nailed at both ends.", origin: LEVEL_ORIGIN, hosting: "free",
    params: [each("length", "Clear length", 14.5 * IN, 80, 900), size("depth", "Depth", D10, 60, 400), size("width", "Thickness", T, 19, 100)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", 0, "depth")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      board(s, sawn, 0, n("length"), -n("width") / 2, n("width") / 2, 0, n("depth"), 28);
      nailedEnds(s, n("length"), n("width") / 2, [n("depth") * 0.25, n("depth") * 0.5, n("depth") * 0.75]);
    },
  },
  {
    slug: "cross-bridging", name: "Cross bridging", category: "Dimensional lumber", component: "Blocking", materials: lumber, tags: ["bridging", "floor framing", "herringbone"],
    description: "A crossed pair of light struts between joists, cut to the joist faces.", origin: "The left joist's face, midway between the two struts, at the joists' underside. It runs along +x.", hosting: "free",
    params: [each("length", "Clear length", 14.5 * IN, 200, 900), size("depth", "Joist depth", D10, 140, 400)],
    body: [[-42, -4, 0], [4, 42, 1]].map(([y0 = 0, y1 = 0, up]) => side(M.framingLumber, up ? [[0, 6], [0, 46], ["length", "depth - 6"], ["length", "depth - 46"]] : [[0, "depth - 46"], [0, "depth - 6"], ["length", 46], ["length", 6]], y0, y1)), plan: [0, "length", -42, 42],
    draw: (s, n) => {
      const [l, d] = [n("length"), n("depth")];
      const along = (z: number): V3 => { const k = Math.hypot(l, z); return [l / k, z / k, 0]; };
      const rise = d - 52;
      sawnTo(s, sawn, elevation([0, 0, 0]), [{ x: 0, y: 6 }, { x: l, y: d - 46 }, { x: l, y: d - 6 }, { x: 0, y: 46 }], -42, -4, 29, undefined, along(rise));
      sawnTo(s, sawn, elevation([0, 0, 0]), [{ x: 0, y: d - 46 }, { x: l, y: 6 }, { x: l, y: 46 }, { x: 0, y: d - 6 }], 4, 42, 30, undefined, along(-rise));
      for (const [y, to] of [[-42, "-y"], [42, "+y"]] as const) for (const x of [16, l - 16]) nail(s, [x, y, (y > 0) === (x < 30) ? 30 : d - 30], to);
    },
  },
  {
    slug: "common-rafter", name: "Common rafter", category: "Dimensional lumber", component: "Rafter", materials: lumber, tags: ["rafter", "birdsmouth", "roof framing"], featured: true,
    description: "A rafter with its ridge cut, birdsmouth over the wall plate and plumb tail, cut to its own slope.",
    origin: "The top of the wall plate at its outer face, centred on the rafter's thickness. It rises along +x to the ridge; the tail reaches past −x.", hosting: "free", preview: { run: 1100, overhang: 280 },
    params: [each("run", "Run from plate to ridge", 12 * FT, 700, 7000), each("overhang", "Overhang", 16 * IN, 25, 1200), angle("pitch", "Roof slope", 26.565, 10, 50), size("depth", "Depth", 7.25 * IN, 88, 400), size("width", "Thickness", T, 19, 100), size("seat", "Seat cut length", 60, 30, 140)],
    body: [side(M.framingLumber, [
      ["-overhang", "-(seat + overhang)*tan(pitch)"], [0, "-seat*tan(pitch)"], [0, 0], ["seat", 0], ["run", "(run - seat)*tan(pitch)"],
      ["run", "depth/cos(pitch) + (run - seat)*tan(pitch)"], ["-overhang", "depth/cos(pitch) - (seat + overhang)*tan(pitch)"],
    ], "-width/2", "width/2")],
    plan: ["-overhang", "run", "-width/2", "width/2"],
    draw: (s, n) => {
      const [p, d, seat] = [n("pitch"), n("depth"), n("seat")];
      if (seat * Math.tan(p * DEG) * Math.cos(p * DEG) > d * 0.6) throw new Error("The birdsmouth is too deep for the rafter.");
      const { outline, parts } = rafterShape(n("run"), p, d, n("overhang"), seat);
      sawnTo(s, sawn, elevation([0, 0, 0]), outline, -n("width") / 2, n("width") / 2, 32, parts, [Math.cos(p * DEG), Math.sin(p * DEG), 0]);
      nail(s, [seat / 2, -n("width") / 2, 30], "-y");
      nail(s, [seat / 2 + 22, n("width") / 2, 34], "+y");
    },
  },
  {
    slug: "hip-rafter", name: "Backed hip rafter", category: "Dimensional lumber", component: "Rafter", materials: lumber, tags: ["hip", "rafter", "roof framing"],
    description: "A hip rafter with its top backed to both roof planes and a double cheek cut at the ridge.",
    origin: "The underside of the rafter at its lower plumb cut, centred on its thickness. It rises along +x.", hosting: "free", preview: { run: 900 },
    params: [each("run", "Run in plan", 17 * FT, 700, 10000), angle("pitch", "Slope along the hip", 19.47, 8, 45), size("depth", "Depth", D10, 88, 400), size("width", "Thickness", T, 30, 100)],
    body: [side(M.framingLumber, slopeBody, "-width/2", "width/2")], plan: [0, "run", "-width/2", "width/2"],
    draw: (s, n) => {
      const [d, h] = [n("depth"), n("width") / 2];
      slopedStick(s, sawn, [{ x: 0, y: -h }, { x: d - h * 0.45, y: -h }, { x: d, y: 0 }, { x: d - h * 0.45, y: h }, { x: 0, y: h }, { x: 0, y: 0 }], n("run"), n("pitch"), 1, 33);
    },
  },
  {
    slug: "valley-rafter", name: "Troughed valley rafter", category: "Dimensional lumber", component: "Rafter", materials: lumber, tags: ["valley", "rafter", "roof framing"],
    description: "A valley rafter with its top cut to a trough and its upper end notched to fit two ridges.",
    origin: "The underside of the rafter at its lower plumb cut, centred on its thickness. It rises along +x.", hosting: "free", preview: { run: 900 },
    params: [each("run", "Run in plan", 14 * FT, 700, 10000), angle("pitch", "Slope along the valley", 19.47, 8, 45), size("depth", "Depth", D10, 88, 400), size("width", "Thickness", 2 * T, 60, 140)],
    body: [side(M.framingLumber, slopeBody, "-width/2", "width/2")], plan: [0, "run", "-width/2", "width/2"],
    draw: (s, n) => {
      const [d, h] = [n("depth"), n("width") / 2];
      slopedStick(s, sawn, [{ x: 0, y: -h }, { x: d, y: -h }, { x: d - h * 0.45, y: 0 }, { x: d, y: h }, { x: 0, y: h }, { x: 0, y: 0 }], n("run"), n("pitch"), -1, 34);
    },
  },
  {
    slug: "ridge-board", name: "Bevelled ridge board", category: "Dimensional lumber", component: "Ridge", materials: lumber, tags: ["ridge", "roof framing"],
    description: "A ridge board with its top bevelled to both roof planes and rafter nailing down each side.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 900 },
    params: [each("length", "Length", 12 * FT, 300, 12000), size("depth", "Depth", D10, 100, 610), size("width", "Thickness", T, 30, 100), angle("pitch", "Roof slope", 26.565, 5, 50), size("spacing", "Rafter spacing", 16 * IN, 250, 900)],
    body: [across(M.framingLumber, [["-width/2", 0], ["width/2", 0], ["width/2", "depth - width/2*tan(pitch)"], [0, "depth"], ["-width/2", "depth - width/2*tan(pitch)"]], 0, "length")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, d, h] = [n("length"), n("depth"), n("width") / 2];
      const low = d - h * Math.tan(n("pitch") * DEG);
      stick(s, sawn, frame([0, 0, 0], [1, 0, 0], [0, 0, 1]), [{ x: 0, y: -h }, { x: low, y: -h }, { x: d, y: 0 }, { x: low, y: h }, { x: 0, y: h }], 0, l, 35);
      every(50, l - 50, n("spacing")).forEach((x) => [low * 0.3, low * 0.55, low * 0.8].forEach((z) => { nail(s, [x, -h, z], "-y"); nail(s, [x + 8, h, z], "+y"); }));
    },
  },
  {
    slug: "collar-tie", name: "Collar tie", category: "Dimensional lumber", component: "Tie", materials: lumber, tags: ["collar tie", "roof framing"],
    description: "A tie across a pair of rafters, its ends cut to the roof slope and nailed.", origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 1100 },
    params: [each("length", "Length along the underside", 5 * FT, 500, 4000), size("depth", "Depth", W6, 80, 300), size("width", "Thickness", T, 19, 60), angle("pitch", "Roof slope", 26.565, 12, 60)],
    body: [side(M.framingLumber, [[0, 0], ["length", 0], ["length - depth/tan(pitch)", "depth"], ["depth/tan(pitch)", "depth"]], "-width/2", "width/2")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, d, w] = [n("length"), n("depth"), n("width") / 2];
      const k = d / Math.tan(n("pitch") * DEG);
      if (2 * k > l - 100) throw new Error("The tie is too short for its end cuts.");
      sawnTo(s, sawn, elevation([0, 0, 0]), [{ x: 0, y: 0 }, { x: l, y: 0 }, { x: l - k, y: d }, { x: k, y: d }], -w, w, 36);
      for (const [dx, z] of [[0.75, 0.3], [0.95, 0.5], [1.2, 0.72]] as const) for (const x of [k * dx, l - k * dx]) nail(s, [x, -w, d * z], "-y");
    },
  },
  {
    slug: "lapped-rafter-tie", name: "Lapped rafter tie", category: "Dimensional lumber", component: "Tie", materials: lumber, tags: ["rafter tie", "ceiling joist", "lap", "roof framing"],
    description: "Two ceiling joists lapped and nailed over a bearing wall, tying the rafters' feet together.", origin: "The left end, on the joint between the two lapped joists, at their underside. It runs along +x.", hosting: "free", preview: { length: 2000 },
    params: [each("length", "Overall length", 24 * FT, 2000, 14000), size("depth", "Depth", W6, 80, 300), size("width", "Thickness of one joist", T, 19, 60), size("lap", "Lap", 12 * IN, 150, 900)],
    body: [box(M.framingLumber, 0, "(length + lap)/2", "-width", 0, 0, "depth"), box(M.framingLumber, "(length - lap)/2", "length", 0, "width", 0, "depth")], plan: [0, "length", "-width", "width"],
    draw: (s, n) => {
      const [l, d, w, lap] = [n("length"), n("depth"), n("width"), n("lap")];
      board(s, sawn, 0, (l + lap) / 2, -w, 0, 0, d, 37);
      board(s, sawn, (l - lap) / 2, l, 0, w, 0, d, 38);
      for (const x of every((l - lap) / 2 + 40, (l + lap) / 2 - 40, 70)) for (const z of [d * 0.28, d * 0.72]) nail(s, [x, -w, z], "-y");
    },
  },
  {
    slug: "braced-purlin", name: "Purlin on struts", category: "Dimensional lumber", component: "Purlin", materials: lumber, tags: ["purlin", "strut", "brace", "roof framing"],
    description: "An under-purlin carried on two leaning struts, their tops notched round it.", origin: "The left end at the foot of the struts, under the purlin's middle. It runs along +x.", hosting: "free", preview: { length: 1300, height: 900 },
    params: [each("length", "Purlin length", 10 * FT, 900, 7400), each("height", "Underside of purlin", 4 * FT, 400, 2500), size("depth", "Purlin depth", 7.25 * IN, 80, 300), size("width", "Thickness", T, 30, 60)],
    body: [box(M.framingLumber, 0, "length", "-width/2", "width/2", "height", "height + depth"), ...["length/6", "length*5/6"].map((x) => across(M.framingLumber, [["-height/3 - 44", 0], ["-height/3 + 44", 0], ["width/2 + 40", "height + 70"], ["-width/2", "height + 70"], ["-width/2", "height"], ["-width/2 - 44", "height"]], `${x} - width/2`, `${x} + width/2`))], plan: [0, "length", "-height/3 - 44", "width/2 + 40"],
    draw: (s, n) => {
      const [l, h, d, w] = [n("length"), n("height"), n("depth"), n("width") / 2];
      board(s, sawn, 0, l, -w, w, h, h + d, 39);
      const lean = Math.hypot(h / 3, h);
      for (const [i, x] of [l / 6, (l * 5) / 6].entries()) {
        // Looking along +x: across is y, up is z. The strut's upper corner passes behind the purlin.
        const f = { at: [x, 0, 0] as V3, x: [0, 1, 0] as V3, y: [0, 0, 1] as V3, z: [1, 0, 0] as V3 };
        const outline = [{ x: -h / 3 - 44, y: 0 }, { x: -h / 3 + 44, y: 0 }, { x: w + 40, y: h + 70 }, { x: w, y: h + 70 }, { x: w, y: h }, { x: -w - 44, y: h }];
        sawnTo(s, sawn, f, outline, -w, w, 41 + i, [[outline[0], outline[1], { x: w + 40 - ((w + 40 + h / 3 - 44) * 70) / (h + 70), y: h }, outline[5]], [{ x: w, y: h }, { x: w + 40 - ((w + 40 + h / 3 - 44) * 70) / (h + 70), y: h }, outline[2], outline[3]]].map((ring) => ring.filter((p): p is Vec2 => p !== undefined)), [h / 3 / lean, h / lean, 0]);
        boltHead(s, facing([x, -w, h + 36], "-y"), 9.5);
      }
    },
  },
  {
    slug: "t-braced-strut", name: "Roof strut with T-brace", category: "Dimensional lumber", component: "Strut", materials: lumber, tags: ["strut", "roof brace", "strongback", "roof framing"],
    description: "An upright roof strut stiffened by a second board nailed to its face.", origin: "The middle of the main board's foot. The brace is on its +y side.", hosting: "free", preview: { height: 620 },
    params: [each("height", "Length", 6 * FT, 400, 4500), size("depth", "Board width", W4, 60, 300), size("width", "Thickness", T, 19, 60)],
    body: [box(M.framingLumber, "-depth/2", "depth/2", "-width/2", "width/2", 0, "height"), box(M.framingLumber, "-width/2", "width/2", "width/2", "width/2 + depth", 150, "height - 150")], plan: ["-depth/2", "depth/2", "-width/2", "width/2 + depth"],
    draw: (s, n) => {
      const [h, d, w] = [n("height"), n("depth"), n("width") / 2];
      upright(s, sawn, -d / 2, d / 2, -w, w, 0, h, 43, "x");
      upright(s, sawn, -w, w, w, w + d, 150, h - 150, 44);
      every(210, h - 210, 200).forEach((z, i) => nail(s, [i % 2 ? 7 : -7, -w, z], "-y"));
    },
  },
];
