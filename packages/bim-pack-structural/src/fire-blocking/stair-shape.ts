// SPDX-License-Identifier: Apache-2.0
import { levelOf, pointInPolygon, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { kindRowOf } from "@permitzip/bim-pack/runtime";
import { dressedLumber } from "../wood-truss";

/**
 * A stair's flights and landings, read from the body its own kind draws (a
 * block for each tread, then one for each landing), so this pack never reads
 * the architecture pack's records. From them: the blocks between its
 * stringers at the top and bottom of each flight (IRC 2021 R302.11 item 3),
 * and how high the space under it is. Plain geometry, mm, world z.
 */

type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;
const EPS = 1;
/** Treads aren't modeled as boards: taken 1 in. thick, and said so where it is used. */
export const TREAD_MM = IN;
const BLOCK_MM = 1.5 * IN;

export interface StairFlight { readonly start: Vec2; /** Up the flight. */ readonly u: Vec2; /** Across it. */ readonly n: Vec2; readonly widthMm: number; readonly runMm: number; readonly treadMm: number; readonly riserMm: number; readonly z0: number; readonly z1: number; readonly drawnDropMm: number }
export interface StairShape { readonly flights: readonly StairFlight[]; readonly landings: readonly { readonly outline: readonly Vec2[]; readonly zTop: number; readonly zBot: number }[]; readonly baseMm: number }

const near = (a: Vec2, b: Vec2): boolean => Math.hypot(a.x - b.x, a.y - b.y) < EPS;

/** The flights and landings, or null when the stair has no body to read (nothing above it to rise to). */
export function stairShapeOf(elements: Elements, stair: BimElement): StairShape | null {
  const baseMm = levelOf(elements, stair)?.elevationMm;
  if (baseMm === undefined) return null;
  const body = kindRowOf(stair.kind)?.solid?.(stair, { elements, floorMm: baseMm });
  if (body?.form !== "prisms") return null;
  type Block = (typeof body.blocks)[number];
  const treads: Block[][] = [];
  const landings: Block[] = [];
  let last: Block | null = null;
  for (const b of body.blocks) {
    if (b.outline.length !== 4) return null;
    // Treads climb, block by block; a landing comes after them all and is lower than the last.
    if (landings.length || (last && b.z1 <= last.z1 + EPS)) { landings.push(b); continue; }
    const joins = last && near(last.outline[1] as Vec2, b.outline[0] as Vec2) && near(last.outline[2] as Vec2, b.outline[3] as Vec2);
    if (joins) treads[treads.length - 1]?.push(b);
    else treads.push([b]);
    last = b;
  }
  const flights: StairFlight[] = [];
  let from = baseMm;
  for (const [i, run] of treads.entries()) {
    const [first, end] = [run[0], run[run.length - 1]];
    if (!first || !end) return null;
    const [a, b, , d] = first.outline as [Vec2, Vec2, Vec2, Vec2];
    const treadMm = Math.hypot(b.x - a.x, b.y - a.y);
    const widthMm = Math.hypot(d.x - a.x, d.y - a.y);
    const riserMm = first.z1 - from;
    if (!(treadMm > EPS && widthMm > EPS && riserMm > EPS)) return null;
    flights.push({
      start: { x: (a.x + d.x) / 2, y: (a.y + d.y) / 2 }, u: { x: (b.x - a.x) / treadMm, y: (b.y - a.y) / treadMm }, n: { x: (a.x - d.x) / widthMm, y: (a.y - d.y) / widthMm },
      widthMm, runMm: treadMm * run.length, treadMm, riserMm, z0: from, z1: end.z1 + riserMm, drawnDropMm: end.z1 - end.z0,
    });
    from = landings[i]?.z1 ?? end.z1 + riserMm;
  }
  return flights.length ? { flights, landings: landings.map((l) => ({ outline: l.outline, zTop: l.z1, zBot: l.z0 })), baseMm } : null;
}

const onFlight = (f: StairFlight, along: number, across: number): Vec2 => ({ x: f.start.x + f.u.x * along + f.n.x * across, y: f.start.y + f.u.y * along + f.n.y * across });
export const flightOutline = (f: StairFlight, from = 0, to = f.runMm): Vec2[] => [onFlight(f, from, f.widthMm / 2), onFlight(f, to, f.widthMm / 2), onFlight(f, to, -f.widthMm / 2), onFlight(f, from, -f.widthMm / 2)];
const slope = (f: StairFlight): number => Math.hypot(f.treadMm, f.riserMm) / f.treadMm;
/**
 * The underside of a flight at a distance along it: the lower edge of its
 * notched stringers. Their upper edge runs through the front of each notch, a
 * tread's thickness under the nosing. With no stringers stated, the underside
 * the stair is drawn with.
 */
export function undersideMm(f: StairFlight, along: number, size: string | null): number {
  const deep = size ? dressedLumber(size)?.widthMm ?? null : null;
  const line = f.z0 + f.riserMm + (along * f.riserMm) / f.treadMm;
  return deep === null ? line - f.drawnDropMm : line - TREAD_MM - deep * slope(f);
}

export interface PlacedStringerBlock { readonly key: string; readonly lengthMm: number; readonly outline: readonly Vec2[]; readonly z0: number; readonly z1: number }
/**
 * A block upright between each pair of stringers at the bottom and top of each
 * flight. The bottom one stands on the floor or landing under the first
 * tread; the top one fills the stringers' depth under the last. Outer
 * stringers at the stair's edges, the rest evenly between.
 */
export function placeStringerBlocks(shape: StairShape, count: number, size: string): { readonly blocks: readonly PlacedStringerBlock[] } | { readonly refused: string } {
  const blocks: PlacedStringerBlock[] = [];
  for (const [i, f] of shape.flights.entries()) {
    const gap = (f.widthMm - count * BLOCK_MM) / (count - 1);
    if (gap <= IN) return { refused: `it has no room for ${count} stringers` };
    const ends = [
      { end: "bottom", from: 0, z0: f.z0, z1: f.z0 + f.riserMm - TREAD_MM },
      { end: "top", from: f.runMm - BLOCK_MM, z0: Math.max(f.z0, undersideMm(f, f.runMm, size)), z1: f.z1 - f.riserMm - TREAD_MM },
    ];
    for (const e of ends) {
      if (e.z1 - e.z0 < BLOCK_MM) return { refused: `its ${size} stringers leave no depth to block under the ${e.end} tread of flight ${i + 1}` };
      for (let k = 0; k < count - 1; k++) {
        const v = f.widthMm / 2 - BLOCK_MM - k * (gap + BLOCK_MM);
        // Along the block first: its length is across the stair.
        blocks.push({ key: `run${i + 1}/${e.end}/${k + 1}`, lengthMm: gap, outline: [onFlight(f, e.from, v), onFlight(f, e.from, v - gap), onFlight(f, e.from + BLOCK_MM, v - gap), onFlight(f, e.from + BLOCK_MM, v)], z0: e.z0, z1: e.z1 });
      }
    }
  }
  return { blocks };
}

/** Everything a stair stands over, in plan. */
export const stairFootprints = (shape: StairShape): (readonly Vec2[])[] => [...shape.flights.map((f) => flightOutline(f)), ...shape.landings.map((l) => l.outline)];
/** How high the space under the stair is at a point, over the level it starts from. 0 where the stair is down on the floor; null where no stair is overhead. */
export function headroomUnder(shape: StairShape, p: Vec2, size: string | null): number | null {
  let least: number | null = null;
  const take = (z: number) => { const h = Math.max(0, z - shape.baseMm); if (least === null || h < least) least = h; };
  for (const f of shape.flights) {
    const [x, y] = [p.x - f.start.x, p.y - f.start.y];
    const [along, across] = [x * f.u.x + y * f.u.y, x * f.n.x + y * f.n.y];
    if (along >= -EPS && along <= f.runMm + EPS && Math.abs(across) <= f.widthMm / 2 + EPS) take(undersideMm(f, along, size));
  }
  for (const l of shape.landings) if (pointInPolygon(p, l.outline, EPS)) take(l.zBot);
  return least;
}
/** Where in plan the space under the stair is higher than this over its level: what a ceiling hung at that height closes off. */
export function footprintsOver(shape: StairShape, heightMm: number, size: string | null): (readonly Vec2[])[] {
  return [
    ...shape.flights.flatMap((f) => {
      const from = Math.max(0, ((heightMm - (undersideMm(f, 0, size) - shape.baseMm)) * f.treadMm) / f.riserMm);
      return from < f.runMm - EPS ? [flightOutline(f, from)] : [];
    }),
    ...shape.landings.flatMap((l) => (l.zBot - shape.baseMm > heightMm ? [l.outline] : [])),
  ];
}
/** The area of the surface under the stair that faces the space below it: each flight up its slope from where it leaves the floor, and each landing. `within`: only the part over that outline, sampled to about 1 in. */
export function undersideArea(shape: StairShape, size: string | null, within?: readonly Vec2[]): number {
  let area = 0;
  if (within) {
    const over = (corner: Vec2, u: Vec2, n: Vec2, l: number, w: number, k: number): number => {
      const [i1, j1] = [Math.ceil(l / IN), Math.ceil(w / IN)];
      let hits = 0;
      for (let i = 0; i < i1; i++) for (let j = 0; j < j1; j++) {
        const p = { x: corner.x + u.x * ((i + 0.5) * l) / i1 + n.x * ((j + 0.5) * w) / j1, y: corner.y + u.y * ((i + 0.5) * l) / i1 + n.y * ((j + 0.5) * w) / j1 };
        if (pointInPolygon(p, within) && (headroomUnder(shape, p, size) ?? 0) > 0) hits += 1;
      }
      return ((hits * l * w) / (i1 * j1)) * k;
    };
    for (const f of shape.flights) area += over(onFlight(f, 0, -f.widthMm / 2), f.u, f.n, f.runMm, f.widthMm, slope(f));
    for (const { outline: [a, b, , d] } of shape.landings) {
      if (!a || !b || !d) continue;
      const [l, w] = [Math.hypot(b.x - a.x, b.y - a.y) || 1, Math.hypot(d.x - a.x, d.y - a.y) || 1];
      area += over(a, { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, { x: (d.x - a.x) / w, y: (d.y - a.y) / w }, l, w, 1);
    }
    return area;
  }
  for (const f of shape.flights) {
    const at0 = undersideMm(f, 0, size) - shape.baseMm;
    const from = Math.min(f.runMm, Math.max(0, (-at0 * f.treadMm) / f.riserMm));
    area += (f.runMm - from) * slope(f) * f.widthMm;
  }
  for (const l of shape.landings) if (l.zBot > shape.baseMm) area += Math.abs(l.outline.reduce((s, a, i) => { const b = l.outline[(i + 1) % l.outline.length] ?? a; return s + (a.x * b.y - b.x * a.y) / 2; }, 0));
  return area;
}
