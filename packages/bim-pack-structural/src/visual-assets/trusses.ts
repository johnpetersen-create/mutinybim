// SPDX-License-Identifier: Apache-2.0
import type { PartVisualSource, Vec2 } from "@permitzip/bim-kernel";
import { dressedLumber, type WoodTrussData, type WoodTrussPlate } from "../wood-truss";
import { readWoodTruss, WOOD_TRUSS_DATA_PARAM, woodTrussPartType } from "../wood-truss-part";
import { woodTrussLayout, type WoodTrussShapeInput } from "../wood-truss-shapes";
import { box, FT, IN, M, size, type Piece } from "./piece";
import { elevation, frame, inFrame, nest, rect, type Frame, type Sculpture } from "./sculpt";
import { GALVANIZED, sawn, sawnTo } from "./stock";

/**
 * Trusses drawn from the same record the wood truss feature keeps, so any wood truss with that record can be shown this
 * way. The presets are common shapes for illustration: no supplier, grade, reaction or load is stated, and none is an
 * engineered truss.
 */

/** How a plate's slots are set out: how many each way, how far apart, and half a slot's length. */
const slotting = (length: number, width: number) => {
  const along = Math.max(2, Math.min(9, Math.round(length / 26))), across = Math.max(2, Math.min(7, Math.round(width / 21)));
  return { along, across, dx: length / along, dy: width / across, half: Math.min(6.5, (length / along) * 0.3) };
};

/** A pressed connector plate: rows of slots its teeth were punched from. Its middle is the frame's origin. */
function connectorPlate(s: Sculpture, f: Frame, length: number, width: number, t: number): void {
  const { along, across, dx, dy, half } = slotting(length, width);
  const [x0, y0] = [-length / 2, -width / 2];
  const both = (ring: Vec2[]) => { s.pierced(GALVANIZED, ring, [], f, t, true); s.pierced(GALVANIZED, ring, [], f, 0, false); };
  // Each row of slots is a strip with the metal between them; whole strips lie between the rows.
  for (let k = 0; k < across; k++) {
    const y = y0 + (k + 0.5) * dy;
    both(rect(x0, k ? y - dy + 1.7 : y0, x0 + length, y - 1.7));
    for (let i = 0; i <= along; i++) both(rect(i ? x0 + (i - 0.5) * dx + half : x0, y - 1.7, i < along ? x0 + (i + 0.5) * dx - half : x0 + length, y + 1.7));
  }
  both(rect(x0, y0 + width - dy / 2 + 1.7, x0 + length, y0 + width));
  s.walls(GALVANIZED, rect(x0, y0, x0 + length, y0 + width), f, 0, t);
}

export function drawTruss(s: Sculpture, { definition }: PartVisualSource): void {
  const read = readWoodTruss(definition);
  if (!read.ok) throw new Error(read.problem);
  const { data, shape } = read;
  const half = (data.plies * data.plyThicknessMm) / 2;
  for (let ply = 0; ply < data.plies; ply++) shape.members.forEach((m, i) => {
    // The grain runs the way the member's longest edge does.
    const long = m.outline.reduce((best, p, k) => {
      const q = m.outline[(k + 1) % m.outline.length] ?? p;
      return Math.hypot(q.x - p.x, q.y - p.y) > Math.hypot(best.x, best.y) ? { x: q.x - p.x, y: q.y - p.y } : best;
    }, { x: 0, y: 0 });
    const l = Math.hypot(long.x, long.y) || 1;
    const turns = m.outline.map((p, k) => {
      const [q, r] = [m.outline[(k + 1) % m.outline.length] ?? p, m.outline[(k + 2) % m.outline.length] ?? p];
      return (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x);
    });
    const convex = turns.every((v) => v >= -1e-3) || turns.every((v) => v <= 1e-3);
    const back = half - (ply + 1) * data.plyThicknessMm;
    if (convex) sawnTo(s, sawn, elevation([0, 0, 0]), m.outline, back + 0.3, back + data.plyThicknessMm - 0.3, 100 + i * 3 + ply, [m.outline], [long.x / l, long.y / l, 0]);
    else s.prism(sawn.arris, m.outline, elevation([0, 0, 0]), back + 0.3, back + data.plyThicknessMm - 0.3);
  });
  for (const p of data.plates) {
    const a = (p.angleDeg * Math.PI) / 180;
    const front = nest(elevation([0, 0, 0]), frame([p.xMm, p.zMm, half], [Math.cos(a), Math.sin(a), 0], [-Math.sin(a), Math.cos(a), 0]));
    const back: Frame = nest(elevation([0, 0, 0]), frame([p.xMm, p.zMm, -half], [Math.cos(a), Math.sin(a), 0], [Math.sin(a), -Math.cos(a), 0]));
    if (p.face !== "back") connectorPlate(s, front, p.lengthMm, p.widthMm, p.thicknessMm);
    if (p.face !== "front") connectorPlate(s, back, p.lengthMm, p.widthMm, p.thicknessMm);
  }
}

const FLAT = "2x4 flat";
const lumberOf = (name: string) => ({ size: name, depthMm: name === FLAT ? T : dressedLumber(name)?.widthMm ?? 3.5 * IN });
const T = 1.5 * IN;

type Plates = (at: (point: string, dx: number, dz: number, long: number, wide: number, angleDeg?: number) => WoodTrussPlate) => WoodTrussPlate[];

function truss(slug: string, name: string, mark: string, description: string, tags: string[], input: Omit<WoodTrussShapeInput, "bottomChordDepthMm">, sizes: readonly [string, string, string], plates: Plates, more: Partial<WoodTrussData> = {}, featured?: true): Piece {
  const [top, bottom, web] = sizes;
  const layout = woodTrussLayout({ ...input, bottomChordDepthMm: lumberOf(bottom).depthMm });
  if ("problem" in layout) throw new Error(`${name}: ${layout.problem}`);
  const at: Parameters<Plates>[0] = (point, dx, dz, long, wide, angleDeg = 0) => {
    const [x, z] = layout.points[point] ?? [0, 0];
    return { at: point, xMm: x + dx * IN, zMm: z + dz * IN, lengthMm: long * IN, widthMm: wide * IN, angleDeg, face: "both", thicknessMm: 1.2 };
  };
  const made = woodTrussPartType({
    schema: 1, mark, configuration: input.configuration, plies: 1, plyThicknessMm: T, spanMm: input.spanMm,
    ...(input.slope ? { pitch: `${Math.round(input.slope * 12)}/12`, slope: input.slope } : {}), ...(input.heelMm ? { heelMm: input.heelMm } : {}),
    points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, ...lumberOf(c.kind === "top" ? top : bottom) })),
    webs: layout.webs.map((w) => ({ ...w, ...lumberOf(web) })),
    plates: plates(at),
    bearings: [0, input.spanMm - 3.5 * IN].map((fromMm, i) => ({ id: `BRG${i + 1}`, fromMm, widthMm: 3.5 * IN, elevationMm: 0 })),
    ...more,
  });
  if (!made.ok) throw new Error(`${name}: ${made.problems.join(" ")}`);
  const xs = made.shape.members.flatMap((m) => m.outline.map((p) => p.x));
  const deep = (more.plyThicknessMm ?? T) / 2;
  return {
    slug, name, category: "Trusses", component: "Truss", materials: [M.framingLumber, M.connectorPlate], tags: ["truss", "connector plate", ...tags], description, hosting: "free", ...(featured ? { featured } : {}),
    origin: "The top of the bearing at the left end, on the middle of the truss's thickness. The span runs along +x.",
    params: [], body: [], plan: [Math.min(...xs), Math.max(...xs), -deep, deep], also: [WOOD_TRUSS_DATA_PARAM], definition: made.definition,
    draw: (s, _n, source) => drawTruss(s, source),
  };
}

const deg = (slope: number) => (Math.atan(slope) * 180) / Math.PI;
const NOT_DESIGNED = "A common shape for illustration, not a designed truss.";

export const TRUSS_PIECES: readonly Piece[] = [
  truss("fink-truss", "Fink roof truss", "Fink (illustration)", `A fink roof truss with its W of webs and a plate at every joint. ${NOT_DESIGNED}`, ["fink", "roof framing"],
    { configuration: "fink", spanMm: 24 * FT, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 16 * IN, overhangRightMm: 16 * IN }, ["2x6", "2x4", "2x4"], (at) => [
      at("HL", 7, 3.25, 8, 5), at("HR", -7, 3.25, 8, 5), at("PK", 0, -5, 8, 7), at("B1", 0, 3, 7, 5), at("B2", 0, 3, 7, 5), at("T1", 1, -5, 5, 4, deg(0.5)), at("T2", -1, -5, 5, 4, -deg(0.5)),
    ], {}, true),
  truss("scissor-truss", "Scissor roof truss", "Scissor (illustration)", `A scissor truss whose bottom chords rise to a vaulted ceiling. ${NOT_DESIGNED}`, ["scissor", "vaulted", "roof framing"],
    { configuration: "scissor", spanMm: 28 * FT, slope: 0.5, bottomSlope: 0.25, heelMm: 10 * IN, panels: 4, overhangLeftMm: 16 * IN, overhangRightMm: 16 * IN }, ["2x6", "2x4", "2x4"], (at) => [
      at("HL", 8, 4.5, 9, 5, deg(0.25)), at("HR", -8, 4.5, 9, 5, -deg(0.25)), at("PK", 0, -5, 8, 7), at("B2", 0, 3, 9, 6), at("B1", 0, 3, 6, 5, deg(0.25)), at("B3", 0, 3, 6, 5, -deg(0.25)), at("T1", 1, -5, 5, 4, deg(0.5)), at("T2", -1, -5, 5, 4, -deg(0.5)),
    ]),
  truss("mono-truss", "Mono roof truss", "Mono (illustration)", `A single-slope truss ending in an upright. ${NOT_DESIGNED}`, ["mono", "single slope", "roof framing"],
    { configuration: "mono", spanMm: 14 * FT, slope: 4 / 12, heelMm: 9 * IN, panels: 3, overhangLeftMm: 12 * IN }, ["2x6", "2x4", "2x4"], (at) => [
      at("HL", 8, 3.25, 8, 5), at("B1", 0, 3, 6, 5), at("B2", 0, 3, 6, 5), at("T1", 0, -4.5, 5, 4, deg(4 / 12)), at("T2", 0, -4.5, 5, 4, deg(4 / 12)), at("HR", -3, 3, 5, 5), at("TR", -3, -5, 6, 5, deg(4 / 12)),
    ]),
  truss("floor-truss", "Parallel chord floor truss", "Floor truss (illustration)", `A floor truss of flat-laid lumber: chords a constant depth apart with zigzag webs. ${NOT_DESIGNED}`, ["parallel chord", "open web", "floor framing"],
    { configuration: "parallel_chord", spanMm: 16 * FT, depthMm: 16 * IN, panels: 8 }, [FLAT, FLAT, FLAT], (at) => [
      ...["B1", "B2", "B3"].map((p) => at(p, 0, 1.6, 6, 3)), ...["T1", "T2", "T3", "T4"].map((p) => at(p, 0, -1.6, 6, 3)), at("HL", 2.6, 1.6, 5, 3), at("HR", -2.6, 1.6, 5, 3),
    ], { plyThicknessMm: 3.5 * IN }, true),
  {
    slug: "truss-connector-plate", name: "Truss connector plate", category: "Trusses", component: "Connector plate", materials: [M.connectorPlate], tags: ["connector plate", "gang nail", "truss joint"],
    description: "A pressed steel plate with rows of slots and the teeth punched from them. Generic: no maker, gauge or value is implied.",
    origin: "The middle of the plate's back, against the wood. Its length runs along +x and its teeth point along −z.", hosting: "free",
    params: [size("length", "Length", 8 * IN, 50, 320), size("width", "Width", 5 * IN, 38, 260)],
    body: [box(M.connectorPlate, "-length/2", "length/2", "-width/2", "width/2", 0, 1.2)], plan: ["-length/2", "length/2", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, w] = [n("length"), n("width")];
      connectorPlate(s, frame([0, 0, 0]), l, w, 1.2);
      const { along, across, dx, dy, half } = slotting(l, w);
      for (let i = 0; i < along; i++) for (let k = 0; k < across; k++) for (const end of [-1, 1] as const) {
        // Each tooth is folded down at an end of its slot.
        const f = nest(frame([0, 0, 0]), frame([-l / 2 + (i + 0.5) * dx + end * half, -w / 2 + (k + 0.5) * dy, 0], [0, 1, 0], [0, 0, -1]));
        const [a, b, c] = [inFrame(f, [-1.7, 0, 0]), inFrame(f, [1.7, 0, 0]), inFrame(f, [0, 8.5, 0])];
        s.face(GALVANIZED, [a, b, c], f.z);
        s.face(GALVANIZED, [c, b, a], [-f.z[0], -f.z[1], -f.z[2]]);
      }
    },
  },
];
