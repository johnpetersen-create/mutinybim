// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { box, count, each, IN, M, rod, size, type Piece } from "./piece";
import { circle, frame, rect, strands, vcross, vunit, type Frame, type Paint, type Sculpture, type V3 } from "./sculpt";
import { arc, castBlock, facing, fillet, GROUT, REBAR } from "./stock";

/**
 * Concrete masonry, brick and the reinforcing bar that goes in them. Every unit is drawn from its own sizes: a unit's
 * shells, webs and cells keep their thickness when it is made longer, and a bar's ribs keep their pitch. The defaults are
 * the round sizes of the modular unit; none is a maker's product.
 */

const J = 9.525; // a 3/8 in. mortar joint
const MODULE_H = 8 * IN;
const MODULE_L = 16 * IN;

const tone = (name: string, color: string, finish?: string): Paint => ({ name, color, roughness: 0.94, metalness: 0, ...(finish ? { finish } : {}) });
// Each unit is one of a few tones, as units from several pallets are.
const CMU_FACE: readonly Paint[] = ["#a9a69e", "#a2a098", "#aeaba3"].map((c, i) => tone(`cmu_face_${i + 1}`, c));
// The speckle of a block's face: patches of slightly different grey, as aggregate shows through the surface.
const CMU_SPECKLE: readonly Paint[] = ["#a9a69e", "#a5a29a", "#adaaa2", "#a29f97", "#aaa79f"].map((c, i) => tone(`cmu_speckle_${i + 1}`, c));
const CMU_BED = tone("cmu_bed", "#b4b1a9");
const CMU_CELL = tone("cmu_cell", "#7b7972");
const MORTAR = tone("mortar_joint", "#c6c2b8");
const BRICK_FACE = tone("clay_brick_face", "#9a5b45");
const BRICK_BED = tone("clay_brick_bed", "#a96b52");
const BRICK_CORE = tone("clay_brick_core", "#6e4030");
const CAST = tone("precast_lintel", "#bdbab2");

// ------------------------------------------------------------------ units

interface Cells {
  /** x ranges of the cells through the unit. */
  readonly x: readonly (readonly [number, number])[];
  /** Where the cell sides stand across the thickness. */
  readonly y: readonly [number, number];
}

/** The cells of a unit `l` long: a web at each end and between cells, and a shell on each face. */
function cellsOf(l: number, t: number, web: number, shell: number, n: number): Cells {
  const w = (l - (n + 1) * web) / n;
  return { x: Array.from({ length: n }, (_, i): [number, number] => [web + i * (w + web), web + i * (w + web) + w]), y: [-t / 2 + shell, t / 2 - shell] };
}

const cellRing = (x0: number, x1: number, y0: number, y1: number): Vec2[] => rect(x0, y0, x1, y1);

/**
 * A hollow unit: bed faces with the cells open through, a lighter top and bottom, and the dark inside of each cell.
 * `outline` is its plan, so one end can be rounded.
 */
function hollow(s: Sculpture, outline: readonly Vec2[], cells: readonly (readonly [number, number])[], y: readonly [number, number], z0: number, z1: number, face: Paint, x0 = 0, seed = 1, speckle = true): void {
  const f = frame([x0, 0, 0]);
  const holes = cells.map(([a, b]) => cellRing(a, b, y[0], y[1]));
  s.pierced(CMU_BED, outline, holes, f, z1, true);
  s.pierced(CMU_BED, outline, holes, f, z0, false);
  if (speckle && outline.length === 4) speckled(s, outline, x0, z0, z1, seed);
  else s.walls(face, outline, f, z0, z1);
  for (const h of holes) s.walls(CMU_CELL, h, f, z0, z1, true);
}

/** A speckled block of a unit's wall: its four sides speckled, its top and bottom plain. */
function block(s: Sculpture, min: V3, max: V3, seed: number): void {
  const f = frame([0, 0, 0]);
  s.pierced(CMU_BED, rect(min[0], min[1], max[0], max[1]), [], f, max[2], true);
  s.pierced(CMU_BED, rect(min[0], min[1], max[0], max[1]), [], f, min[2], false);
  speckled(s, rect(min[0], min[1], max[0], max[1]), 0, min[2], max[2], seed);
}

/** The four outer faces of a rectangular unit, each speckled. */
function speckled(s: Sculpture, outline: readonly Vec2[], x0: number, z0: number, z1: number, seed: number): void {
  const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
  const [xa, xb, ya, yb] = [Math.min(...xs) + x0, Math.max(...xs) + x0, Math.min(...ys), Math.max(...ys)], h = z1 - z0;
  const tiles = (k: number) => strands(CMU_SPECKLE, seed * 7 + k, 9, 10, 230);
  s.tiled(tiles(0), rect(0, 0, xb - xa, h), frame([xa, ya, z0], [1, 0, 0], [0, 0, 1]));
  s.tiled(tiles(1), rect(0, 0, xb - xa, h), frame([xb, yb, z0], [-1, 0, 0], [0, 0, 1]));
  s.tiled(tiles(2), rect(0, 0, yb - ya, h), frame([xa, yb, z0], [0, -1, 0], [0, 0, 1]));
  s.tiled(tiles(3), rect(0, 0, yb - ya, h), frame([xb, ya, z0], [0, 1, 0], [0, 0, 1]));
}

const UNIT_PARAMS = [
  size("thickness", "Unit thickness", 7.625 * IN, 90, 305),
  size("height", "Unit height", 7.625 * IN, 90, 200),
  size("face_shell", "Face shell", 1.25 * IN, 19, 70),
  size("web", "Web", 1 * IN, 16, 60),
];
const unitBody = () => [box(M.concreteMasonry, 0, "length", "-thickness/2", "thickness/2", 0, "height")];
const UNIT_PLAN = [0, "length", "-thickness/2", "thickness/2"] as const;
const UNIT_ORIGIN = "The left end of the unit, centred on its thickness, at its underside. It runs along +x.";

/** The shells and webs have to leave room for the cells. */
function checkUnit(l: number, t: number, web: number, shell: number, n: number): void {
  if (l - (n + 1) * web < n * 25 || t - 2 * shell < 25) throw new Error("The webs and shells leave no room for the cells.");
}

// ------------------------------------------------------------------ bars

/** A frame at `at` whose z runs along `to - at`. */
function along(at: V3, to: V3): { readonly f: Frame; readonly length: number } {
  const d: V3 = [to[0] - at[0], to[1] - at[1], to[2] - at[2]];
  const length = Math.hypot(...d);
  const z = vunit(d);
  const x = vunit(vcross(Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], z));
  return { f: frame(at, x, vcross(z, x)), length };
}

/** A deformed bar from `a` to `b`: a round core with raised ribs across it, as many as fit. `ribs` 0 draws it plain. */
export function bar(s: Sculpture, a: V3, b: V3, d: number, ribs = 56): void {
  const { f, length } = along(a, b);
  const r = d / 2, core = r * 0.9;
  const profile: [number, number][] = [[core, 0]];
  if (ribs > 0 && length > d * 3) {
    const pitch = Math.max(d * 0.72, length / ribs), w = Math.min(d * 0.28, pitch * 0.35);
    for (let z = d * 0.5; z + w * 2 < length - d * 0.5; z += pitch) profile.push([core, z], [r * 1.07, z + w], [core, z + w * 2]);
  }
  profile.push([core, length]);
  s.lathe(REBAR, f, profile, 8);
}

/** A bar's centre line from bearing to bearing, as a smooth round pipe (a bend). */
const bend = (s: Sculpture, path: readonly V3[], d: number, up?: V3): void => s.pipe(REBAR, path, d / 2 * 0.95, 8, up);

// ------------------------------------------------------------------ the wall

interface Run { readonly x0: number; readonly x1: number; readonly kind: "full" | "half" | "cut" }

/** The units of one course of running bond, from x = 0: a half unit starts every other course, and the last is cut to fit. */
function course(i: number, length: number): Run[] {
  const runs: Run[] = [];
  let x = 0, step = i % 2 === 1 ? MODULE_L / 2 : MODULE_L;
  while (x < length - 1) {
    // A piece too short to cut is taken up by the unit before it.
    const x1 = length - (x + step) < 40 ? length : Math.min(x + step, length);
    const len = x1 - x;
    runs.push({ x0: x, x1, kind: Math.abs(len - MODULE_L) < 1e-6 ? "full" : Math.abs(len - MODULE_L / 2) < 1e-6 ? "half" : "cut" });
    x = x1;
    step = MODULE_L;
  }
  return runs;
}

// ------------------------------------------------------------------ catalog

export const MASONRY_PIECES: readonly Piece[] = [
  {
    slug: "cmu-unit", name: "Concrete masonry unit", category: "Masonry", component: "Masonry unit", materials: [M.concreteMasonry], tags: ["cmu", "block", "concrete masonry", "hollow unit", "stretcher"], featured: true,
    description: "A two-cell hollow unit with face shells and three webs. Its shells and webs keep their thickness at any length, and the cells line up with those of the course above.",
    origin: UNIT_ORIGIN, hosting: "free", preview: {},
    params: [each("length", "Length", 15.625 * IN, 190, 610), ...UNIT_PARAMS],
    body: unitBody(), plan: [...UNIT_PLAN],
    draw: (s, n) => {
      const [l, t, h, shell, web] = [n("length"), n("thickness"), n("height"), n("face_shell"), n("web")];
      const cells = l > 330 ? 2 : 1;
      checkUnit(l, t, web, shell, cells);
      hollow(s, rect(0, -t / 2, l, t / 2), cellsOf(l, t, web, shell, cells).x, cellsOf(l, t, web, shell, cells).y, 0, h, CMU_FACE[0] ?? CMU_BED, 0, 1);
    },
  },
  {
    slug: "cmu-half-unit", name: "Half concrete masonry unit", category: "Masonry", component: "Masonry unit", materials: [M.concreteMasonry], tags: ["cmu", "half block", "half unit", "one cell"],
    description: "A one-cell hollow unit half a standard unit long, laid at the start of every other course in running bond.",
    origin: UNIT_ORIGIN, hosting: "free", preview: {},
    params: [each("length", "Length", 7.625 * IN, 120, 330), ...UNIT_PARAMS],
    body: unitBody(), plan: [...UNIT_PLAN],
    draw: (s, n) => {
      const [l, t, h, shell, web] = [n("length"), n("thickness"), n("height"), n("face_shell"), n("web")];
      checkUnit(l, t, web, shell, 1);
      hollow(s, rect(0, -t / 2, l, t / 2), cellsOf(l, t, web, shell, 1).x, cellsOf(l, t, web, shell, 1).y, 0, h, CMU_FACE[1] ?? CMU_BED);
    },
  },
  {
    slug: "cmu-corner-unit", name: "Concrete masonry corner unit", category: "Masonry", component: "Masonry unit", materials: [M.concreteMasonry], tags: ["cmu", "corner block", "bullnose", "rounded corner", "plain end"],
    description: "A two-cell unit with one end finished flat and an outside corner rounded off, for the exposed end of a wall or an outside corner.",
    origin: UNIT_ORIGIN, hosting: "free", preview: {},
    params: [each("length", "Length", 15.625 * IN, 250, 610), ...UNIT_PARAMS, size("radius", "Corner radius", 1 * IN, 6, 60)],
    body: unitBody(), plan: [...UNIT_PLAN],
    draw: (s, n) => {
      const [l, t, h, shell, web, r] = [n("length"), n("thickness"), n("height"), n("face_shell"), n("web"), n("radius")];
      checkUnit(l, t, web, shell, 2);
      if (r > shell * 3 || r > t / 4) throw new Error("The corner is rounder than the unit is thick.");
      const c = cellsOf(l, t, web, shell, 2);
      // The end shell is as thick as a face shell, so the end reads as finished.
      const cells: [number, number][] = c.x.map(([a, b], i) => (i === 0 ? [a, b] : [a, Math.min(b, l - shell)]));
      const outline: Vec2[] = [{ x: 0, y: -t / 2 }, { x: l - r, y: -t / 2 }, ...arc(l - r, -t / 2 + r, r, 270, 360, 4).slice(1), { x: l, y: t / 2 }, { x: 0, y: t / 2 }];
      hollow(s, outline, cells, c.y, 0, h, CMU_FACE[2] ?? CMU_BED);
    },
  },
  {
    slug: "cmu-bond-beam-unit", name: "Bond beam unit with bar", category: "Masonry", component: "Masonry unit", materials: [M.concreteMasonry, M.reinforcingSteel], tags: ["cmu", "bond beam", "channel", "horizontal bar", "depressed web", "tie beam"], featured: true,
    description: "A unit whose cross webs are cut down to leave a continuous trough for a horizontal bar and grout, with one bar laid in it.",
    origin: UNIT_ORIGIN, hosting: "free", preview: {},
    params: [each("length", "Length", 15.625 * IN, 250, 610), ...UNIT_PARAMS, size("trough", "Trough depth", 4 * IN, 40, 160), size("bar", "Bar diameter", 15.875, 9, 26)],
    body: unitBody(), plan: [...UNIT_PLAN],
    draw: (s, n) => {
      const [l, t, h, shell, web, trough, d] = [n("length"), n("thickness"), n("height"), n("face_shell"), n("web"), n("trough"), n("bar")];
      if (trough > h - 25 || d > t - 2 * shell - 6) throw new Error("The trough or its bar doesn't fit the unit.");
      const top = h - trough;
      for (const sign of [-1, 1]) block(s, [0, sign > 0 ? t / 2 - shell : -t / 2, 0], [l, sign > 0 ? t / 2 : -t / 2 + shell, h], 3 + sign);
      // The end webs and the middle one, each cut down to the trough floor except the ends.
      const inner: [number, number] = [-t / 2 + shell, t / 2 - shell];
      s.box(CMU_BED, [0, inner[0], 0], [web, inner[1], h]);
      s.box(CMU_BED, [l - web, inner[0], 0], [l, inner[1], h]);
      s.box(CMU_BED, [(l - web) / 2, inner[0], 0], [(l + web) / 2, inner[1], top]);
      bar(s, [web * 0.4, 0, top + d / 2 + 6], [l - web * 0.4, 0, top + d / 2 + 6], d, 28);
    },
  },
  {
    slug: "cmu-lintel-unit", name: "Lintel unit with bars", category: "Masonry", component: "Masonry unit", materials: [M.concreteMasonry, M.reinforcingSteel], tags: ["cmu", "lintel", "u unit", "channel", "bars over opening"],
    description: "A U-shaped unit with a solid bottom, laid over an opening. Its channel is for two bars and grout.",
    origin: UNIT_ORIGIN, hosting: "free", preview: {},
    params: [each("length", "Length", 15.625 * IN, 250, 2400), ...UNIT_PARAMS, size("bottom", "Bottom thickness", 1.5 * IN, 19, 80), size("bar", "Bar diameter", 15.875, 9, 26)],
    body: unitBody(), plan: [...UNIT_PLAN],
    draw: (s, n) => {
      const [l, t, h, shell, web, bottom, d] = [n("length"), n("thickness"), n("height"), n("face_shell"), n("web"), n("bottom"), n("bar")];
      if (bottom > h - 40 || 2 * d + 24 > t - 2 * shell) throw new Error("The channel is too small for its bars.");
      block(s, [0, -t / 2, 0], [l, t / 2, bottom], 9);
      for (const sign of [-1, 1]) block(s, [0, sign > 0 ? t / 2 - shell : -t / 2, bottom], [l, sign > 0 ? t / 2 : -t / 2 + shell, h], 5 + sign);
      s.box(CMU_BED, [0, -t / 2 + shell, bottom], [web, t / 2 - shell, h]);
      s.box(CMU_BED, [l - web, -t / 2 + shell, bottom], [l, t / 2 - shell, h]);
      for (const y of [-d * 0.8, d * 0.8]) bar(s, [web * 0.4, y, bottom + d / 2 + 14], [l - web * 0.4, y, bottom + d / 2 + 14], d, 28);
    },
  },
  {
    slug: "clay-brick", name: "Cored clay brick", category: "Masonry", component: "Masonry unit", materials: [M.clayBrick], tags: ["brick", "clay", "modular brick", "cored", "veneer"],
    description: "A modular clay brick with three round cores through its bed, slightly rounded at the top edges.",
    origin: UNIT_ORIGIN, hosting: "free", preview: {},
    params: [each("length", "Length", 7.625 * IN, 150, 300), size("thickness", "Width", 3.625 * IN, 70, 150), size("height", "Height", 2.25 * IN, 40, 100), size("core", "Core diameter", 0.75 * IN, 10, 40)],
    body: [box(M.clayBrick, 0, "length", "-thickness/2", "thickness/2", 0, "height")], plan: [0, "length", "-thickness/2", "thickness/2"],
    draw: (s, n) => {
      const [l, t, h, c] = [n("length"), n("thickness"), n("height"), n("core")];
      if (c * 3 + 18 * 4 > l || c + 12 > t) throw new Error("The cores don't fit the brick.");
      const f = frame([0, 0, 0]);
      const holes = [0.2, 0.5, 0.8].map((k) => circle(l * k, 0, c / 2, 10));
      s.pierced(BRICK_BED, rect(0, -t / 2, l, t / 2), holes, f, h, true);
      s.pierced(BRICK_BED, rect(0, -t / 2, l, t / 2), holes, f, 0, false);
      s.walls(BRICK_FACE, rect(0, -t / 2, l, t / 2), f, 0, h);
      for (const hole of holes) s.walls(BRICK_CORE, hole, f, 0, h, true);
    },
  },
  {
    slug: "reinforced-cmu-wall", name: "Reinforced masonry wall section", category: "Masonry", component: "Wall", materials: [M.concreteMasonry, M.reinforcingSteel], tags: ["cmu wall", "running bond", "grouted cell", "reinforced masonry", "mortar joint", "coursing"], featured: true,
    description: "A length of block wall in running bond, a half unit starting every other course, laid with mortar joints. The top course shows its open cells and the grouted ones holding a bar. Any length ends in a cut unit.",
    origin: UNIT_ORIGIN, hosting: "floor", preview: { length: 1626 },
    params: [each("length", "Length", 4 * 16 * IN, 610, 4000), count("courses", "Courses", 4, 2, 14), size("thickness", "Wall thickness", 7.625 * IN, 140, 305), size("bar_spacing", "Grouted cell spacing", 32 * IN, 406, 1830)],
    body: [box(M.concreteMasonry, 0, "length", "-thickness/2", "thickness/2", 0, `courses*${MODULE_H}`)], plan: [0, "length", "-thickness/2", "thickness/2"],
    draw: (s, n) => {
      const [l, t, rows, spacing] = [n("length"), n("thickness"), Math.round(n("courses")), n("bar_spacing")];
      if (rows < 2) throw new Error("A wall section has at least two courses.");
      const h = MODULE_H - J, shell = 1.25 * IN, web = 1 * IN;
      let tone = 0;
      for (let i = 0; i < rows; i++) {
        const z0 = i * MODULE_H + J / 2, top = i === rows - 1;
        // Bed the two face shells, keeping the cores open. The first bed starts at the wall base.
        const bed = Math.max(0, z0 - J);
        s.box(MORTAR, [4, -t / 2 + 5, bed], [l - 4, -t / 2 + shell, z0]);
        s.box(MORTAR, [4, t / 2 - shell, bed], [l - 4, t / 2 - 5, z0]);
        for (const run of course(i, l)) {
          // Each interior end has a single recessed head joint between adjacent units.
          if (run.x0 > 0) s.box(MORTAR, [run.x0 - J / 2, -t / 2 + 5, z0], [run.x0 + J / 2, t / 2 - 5, z0 + h - (top ? 0.8 : 0)]);
          const [x0, x1] = [run.x0 > 0 ? run.x0 + J / 2 : 0, run.x1 < l ? run.x1 - J / 2 : l];
          const face = CMU_FACE[tone++ % CMU_FACE.length] ?? CMU_BED, len = x1 - x0;
          if (!top || run.kind === "cut" || len < 150) { s.box(face, [x0, -t / 2, z0], [x1, t / 2, z0 + h]); continue; }
          const c = cellsOf(len, t, web, shell, run.kind === "half" || len < 330 ? 1 : 2);
          hollow(s, rect(0, -t / 2, len, t / 2), c.x, c.y, z0, z0 + h, face, x0, 1, false);
          // A cell that holds a bar is filled with grout and shows the bar's end.
          for (const [a, b] of c.x) {
            const cx = x0 + (a + b) / 2, k = Math.round((cx - 100) / spacing);
            if (Math.abs(cx - (100 + k * spacing)) > MODULE_L / 8) continue;
            s.box(GROUT, [x0 + a, c.y[0], z0 + h - 12], [x0 + b, c.y[1], z0 + h - 10]);
            s.rod(REBAR, frame([cx, 0, z0 + h - 10]), 7.5, 0, 4, 8);
          }
        }
      }
    },
  },
  {
    slug: "precast-lintel", name: "Precast concrete lintel", category: "Masonry", component: "Lintel", materials: [M.precastConcrete, M.reinforcingSteel], tags: ["lintel", "precast", "masonry opening", "bearing", "bar ends"],
    description: "A cast lintel one course high with its top edges chamfered. Its bearing length at each end is shown by a shallow mark, and the ends of its two bars show on the end faces.",
    origin: UNIT_ORIGIN, hosting: "free", preview: { length: 1500 },
    params: [each("length", "Length", 5 * 12 * IN, 600, 4500), size("thickness", "Thickness", 7.625 * IN, 90, 305), size("height", "Height", 7.625 * IN, 90, 305), size("bearing", "Bearing at each end", 8 * IN, 60, 400)],
    body: [box(M.precastConcrete, 0, "length", "-thickness/2", "thickness/2", 0, "height")], plan: [0, "length", "-thickness/2", "thickness/2"],
    draw: (s, n) => {
      const [l, t, h, bearing] = [n("length"), n("thickness"), n("height"), n("bearing")];
      if (bearing * 2 + 100 > l) throw new Error("The bearing takes the whole lintel.");
      castBlock(s, 0, l, -t / 2, t / 2, 0, h, 301, 8);
      // A shallow groove across each underside where its bearing ends.
      for (const x of [bearing, l - bearing]) s.box(CAST, [x - 1.5, -t / 2 - 0.4, 0], [x + 1.5, t / 2 + 0.4, 3]);
      for (const y of [-t * 0.22, t * 0.22]) for (const x of [0, l]) s.lathe(REBAR, facing([x, y, h * 0.2], x === 0 ? "-x" : "+x"), [[7.2, 0], [7.2, 0.8]], 8);
    },
  },
];

// ------------------------------------------------------------------ reinforcement

/** A bar's centre line when bent: the bend's radius, so its inside takes the usual bend diameter. */
const bendRadius = (d: number): number => (d <= 25.4 ? 3.5 : 4.5) * d;

/** A closed tie's centre line, half `hx` by `hy`, lying at height `z`. Hooked, it starts and ends in 135° tails; otherwise the ends just overlap. */
function tieLoop(s: Sculpture, hx: number, hy: number, z: number, d: number, hooked: boolean): void {
  const sx = hx - 70, t = 5 * d * 0.7071, y2 = hy - d * 1.05;
  const pts: Vec2[] = [
    ...(hooked ? [{ x: sx - t, y: hy - t }] : []), { x: sx, y: hy }, { x: -hx, y: hy }, { x: -hx, y: -hy }, { x: hx, y: -hy }, { x: hx, y: y2 }, { x: sx + 14, y: y2 },
    ...(hooked ? [{ x: sx + 14 - t, y: y2 - t }] : []),
  ];
  bend(s, fillet(pts, 2.5 * d, 3).map((p): V3 => [p.x, p.y, z]), d, [0, 0, 1]);
}

const diameter = (name = "diameter", value = 15.875) => size(name, "Bar diameter", value, 9, 58);

export const REINFORCEMENT_PIECES: readonly Piece[] = [
  {
    slug: "rebar-straight", name: "Deformed bar", category: "Reinforcement", component: "Bar", materials: [M.reinforcingSteel], tags: ["rebar", "reinforcing bar", "deformed bar", "straight bar", "ribbed"], featured: true,
    description: "A straight deformed bar with ribs raised across it. Its ribs keep their pitch at any diameter, and there are fewer on a very long bar.",
    origin: "The left end of the bar, on its centre line, with its underside at z = 0. It runs along +x.", hosting: "free", preview: { length: 600 },
    params: [each("length", "Length", 20 * 12 * IN, 150, 12000), diameter()],
    body: [rod(M.reinforcingSteel, "x", 0, "length", 0, "diameter/2", "diameter/2")], plan: [0, "length", "-diameter/2", "diameter/2"],
    draw: (s, n) => bar(s, [0, 0, n("diameter") / 2], [n("length"), 0, n("diameter") / 2], n("diameter")),
  },
  {
    slug: "rebar-hooked", name: "Bar with a 90° hook", category: "Reinforcement", component: "Bar", materials: [M.reinforcingSteel], tags: ["rebar", "hook", "standard hook", "bend", "dowel", "l-bar"],
    description: "A deformed bar bent a quarter turn around the usual bend diameter, its two legs measured to the outside of the bend.",
    origin: "The free end of the long leg, on the bar's centre line, with its underside at z = 0. The long leg runs along +x and the short leg rises along +z.", hosting: "free", preview: {},
    params: [each("leg", "Long leg", 30 * IN, 200, 6000), each("rise", "Short leg", 12 * IN, 100, 3000), diameter()],
    body: [rod(M.reinforcingSteel, "x", 0, "leg - diameter/2", 0, "diameter/2", "diameter/2"), rod(M.reinforcingSteel, "z", 0, "rise", "leg - diameter/2", 0, "diameter/2")], plan: [0, "leg", "-diameter/2", "diameter/2"],
    draw: (s, n) => {
      const [leg, rise, d] = [n("leg"), n("rise"), n("diameter")], r = d / 2, rb = bendRadius(d);
      if (leg < rb + r + 60 || rise < rb + r + 60) throw new Error("The legs are shorter than the bend.");
      const [bx, cz] = [leg - r - rb, r + rb];
      bar(s, [0, 0, r], [bx, 0, r], d, 36);
      const arcPts: V3[] = Array.from({ length: 9 }, (_, i): V3 => { const a = ((-90 + i * 11.25) * Math.PI) / 180; return [bx + rb * Math.cos(a), 0, cz + rb * Math.sin(a)]; });
      bend(s, arcPts, d);
      bar(s, [leg - r, 0, cz], [leg - r, 0, rise], d, 24);
    },
  },
  {
    slug: "rebar-tie", name: "Closed tie with 135° hooks", category: "Reinforcement", component: "Tie", materials: [M.reinforcingSteel], tags: ["tie", "stirrup", "hoop", "column tie", "135 degree hook", "rebar"],
    description: "A rectangular tie of small bar with rounded corners, closed by two overlapping tails that turn in at 135°. It lies flat.",
    origin: "The middle of the tie, with its underside at z = 0.", hosting: "free", preview: {},
    params: [each("width", "Width", 10 * IN, 100, 1500), each("depth", "Depth", 10 * IN, 100, 1500), diameter("diameter", 9.525)],
    body: [box(M.reinforcingSteel, "-width/2", "width/2", "-depth/2", "-depth/2 + diameter", 0, "diameter"), box(M.reinforcingSteel, "-width/2", "width/2", "depth/2 - diameter", "depth/2", 0, "diameter"), box(M.reinforcingSteel, "-width/2", "-width/2 + diameter", "-depth/2", "depth/2", 0, "diameter"), box(M.reinforcingSteel, "width/2 - diameter", "width/2", "-depth/2", "depth/2", 0, "diameter")], plan: ["-width/2", "width/2", "-depth/2", "depth/2"],
    draw: (s, n) => {
      const [w, dp, d] = [n("width"), n("depth"), n("diameter")];
      if (w / 2 - d / 2 < 4 * d || dp / 2 - d / 2 < 4 * d) throw new Error("The tie is too small for its bar.");
      tieLoop(s, w / 2 - d / 2, dp / 2 - d / 2, d / 2, d, true);
    },
  },
  {
    slug: "rebar-mat", name: "Bar mat", category: "Reinforcement", component: "Mat", materials: [M.reinforcingSteel], tags: ["rebar mat", "bar grid", "two way", "slab reinforcing", "footing mat", "tie wire"],
    description: "Four bars each way laid at a set spacing, the lower layer across the upper, each crossing tied with wire.",
    origin: "The middle of the mat, with the underside of the lower bars at z = 0.", hosting: "free", preview: {},
    params: [size("spacing", "Bar spacing", 12 * IN, 100, 600), diameter("diameter", 15.875), size("overhang", "Bar past the last crossing", 6 * IN, 20, 300)],
    body: [0, 1, 2, 3].flatMap((i) => [rod(M.reinforcingSteel, "x", "-(1.5*spacing + overhang)", "1.5*spacing + overhang", `(${i}-1.5)*spacing`, "diameter/2", "diameter/2"), rod(M.reinforcingSteel, "y", "-(1.5*spacing + overhang)", "1.5*spacing + overhang", `(${i}-1.5)*spacing`, "diameter*1.5", "diameter/2")]),
    plan: ["-(1.5*spacing + overhang)", "1.5*spacing + overhang", "-(1.5*spacing + overhang)", "1.5*spacing + overhang"],
    draw: (s, n) => {
      const [sp, d, o] = [n("spacing"), n("diameter"), n("overhang")], half = 1.5 * sp + o;
      if (sp < d * 3) throw new Error("The bars are closer than three diameters.");
      for (let i = 0; i < 4; i++) {
        const c = (i - 1.5) * sp;
        bar(s, [-half, c, d / 2], [half, c, d / 2], d, 14);
        bar(s, [c, -half, d * 1.5], [c, half, d * 1.5], d, 14);
      }
      // Tie wire where one bar crosses another.
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2 === 0) s.lathe(REBAR, frame([(j - 1.5) * sp, (i - 1.5) * sp, d]), [[d * 0.55, 0], [d * 0.55, d * 0.5]], 8);
    },
  },
  {
    slug: "rebar-column-cage", name: "Column cage", category: "Reinforcement", component: "Cage", materials: [M.reinforcingSteel], tags: ["column cage", "vertical bars", "ties", "rebar cage", "column reinforcing"],
    description: "Four vertical bars, one at each corner, held by five closed ties at an even spacing, the lowest tie a little above the bottom of the bars.",
    origin: "The middle of the cage's foot. It stands along +z.", hosting: "floor", preview: {},
    params: [size("width", "Cage width, out to out", 12 * IN, 150, 900), size("tie_spacing", "Tie spacing", 8 * IN, 80, 400), diameter("diameter", 19.05), size("tie", "Tie diameter", 9.525, 6, 16)],
    body: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => rod(M.reinforcingSteel, "z", 0, "4*tie_spacing + 2*tie + 2*diameter", `${a}*(width/2 - tie - diameter/2)`, `${b}*(width/2 - tie - diameter/2)`, "diameter/2")),
    plan: ["-width/2", "width/2", "-width/2", "width/2"],
    draw: (s, n) => {
      const [w, sp, d, t] = [n("width"), n("tie_spacing"), n("diameter"), n("tie")], inset = t + d / 2, h = 4 * sp + 2 * t + 2 * d;
      if (w < 6 * d + 2 * t || sp < 4 * t) throw new Error("The cage is too small for its bars.");
      const c = w / 2 - inset;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) bar(s, [a * c, b * c, 0], [a * c, b * c, h], d, 18);
      for (let i = 0; i < 5; i++) tieLoop(s, w / 2 - t / 2, w / 2 - t / 2, d + t / 2 + i * sp, t, false);
    },
  },
];
