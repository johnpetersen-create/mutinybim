// SPDX-License-Identifier: Apache-2.0
import type { BimElement, PlanGraphic, SectionGraphic, SectionGraphicsContext, Vec2 } from "@permitzip/bim-kernel";
import { masonryWallOf } from "./masonry-wall-from-model";
import type { MasonryBar, MasonryBox } from "./masonry-wall-layout";

/**
 * The bars a section shows inside cut masonry, each where it is laid. A bar
 * the cut crosses is a solid dot, and one it runs along is solid at its own
 * width. A bar this wall holds off the cut is dashed: every one, on either
 * side, in a cut along the wall, and in a cut across it the lintel's next
 * stirrup, so a lintel cut between two of them still shows its shape.
 *
 * Nothing at coarse detail, past the scale below, or in a cut askew to the
 * wall. A precast lintel's bars are its maker's, so it shows none.
 */

/** Past 1 to this a No. 3 bar is thinner on paper than the line round it. */
export const BARS_TO_SCALE = 32;
const SQUARE = Math.sin(Math.PI / 180);
const GREY = "#262626";

const dot = (at: Vec2, r: number): PlanGraphic => ({ form: "polyline", closed: true, pen: "thin", fill: GREY, points: Array.from({ length: 12 }, (_, i) => ({ x: at.x + r * Math.cos((i * Math.PI) / 6), y: at.y + r * Math.sin((i * Math.PI) / 6) })) });
const strip = (x0: number, x1: number, y0: number, y1: number, hidden: boolean): PlanGraphic => ({ form: "polyline", closed: true, pen: "thin", ...(hidden ? { dash: "hidden" } : { fill: GREY }), points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });

/** A straight piece of a bar by the view's own directions: along the paper, away from the reader, and up. */
interface Seen { readonly along: readonly [number, number]; readonly deep: readonly [number, number]; readonly up: readonly [number, number] }
const long = (r: readonly [number, number]) => r[1] - r[0];

export function masonrySectionBars(ctx: SectionGraphicsContext, el: BimElement): SectionGraphic[] {
  if (ctx.detail === "coarse" || ctx.scale > BARS_TO_SCALE) return [];
  const read = masonryWallOf(ctx.elements, el);
  const l = read?.settings.layout;
  if (!read || !l || !read.units.length) return [];
  const o = read.toPlan(0, 0), x1 = read.toPlan(1, 0);
  const dir = { x: x1.x - o.x, y: x1.y - o.y };
  const turned = dir.x * ctx.look.x + dir.y * ctx.look.y;
  const lengthwise = Math.abs(turned) <= SQUARE;
  if (!lengthwise && Math.abs(turned) < Math.cos(Math.PI / 180)) return [];
  const put = (u: number, v: number) => { const p = read.toPlan(u, v), x = p.x - ctx.cutStart.x, y = p.y - ctx.cutStart.y; return [x * ctx.axis.x + y * ctx.axis.y, x * ctx.look.x + y * ctx.look.y] as const; };
  const see = (b: MasonryBox): Seen => {
    // Near-parallel cuts can have both opposite corners on the same side.
    const a = put(b.u0, b.v0), c = put(b.u1, b.v1), d = put(b.u1, b.v0), e = put(b.u0, b.v1);
    const pair = (i: 0 | 1): readonly [number, number] => [Math.min(a[i], c[i], d[i], e[i]), Math.max(a[i], c[i], d[i], e[i])];
    const z = ctx.floorMm + read.baseMm;
    return { along: pair(0), deep: pair(1), up: [z + b.z0, z + b.z1] };
  };
  const pieces = (b: MasonryBar) => [b, ...(b.legs ?? [])].map(see);
  // The cut has to go through this wall's own thickness, or its length.
  const half = ((l.unit.nominalThicknessIn - 0.375) * 25.4) / 2;
  const body = see({ u0: read.startMm, u1: read.endMm, v0: -half, v1: half, z0: 0, z1: 0 }).deep;
  if (body[0] >= 0 || body[1] <= 0) return [];
  const out: SectionGraphic[] = [];
  const draw = (p: Seen, hidden: boolean) => {
    if (long(p.deep) > long(p.along) + 0.1 && long(p.deep) > long(p.up) + 0.1) {
      // End on: only where the cut is.
      if (!hidden && p.deep[0] <= 0 && p.deep[1] >= 0) out.push({ graphic: dot({ x: (p.along[0] + p.along[1]) / 2, y: (p.up[0] + p.up[1]) / 2 }, long(p.along) / 2) });
    } else out.push({ graphic: strip(p.along[0], p.along[1], p.up[0], p.up[1], hidden) });
  };
  const next = new Map<string, { near: number; bar: MasonryBar }>();
  for (const b of read.bars) {
    const all = pieces(b);
    for (const p of all) {
      const endOn = long(p.deep) > long(p.along) + 0.1 && long(p.deep) > long(p.up) + 0.1;
      if (endOn || (p.deep[0] <= 0 && p.deep[1] >= 0)) draw(p, false);
      else if (lengthwise) draw(p, true);
    }
    if (lengthwise || b.role !== "stirrup" || !b.openingId || !all[0]) continue;
    const near = all[0].deep[0], was = next.get(b.openingId);
    if (near > 0 && (!was || near < was.near)) next.set(b.openingId, { near, bar: b });
  }
  if (!lengthwise) for (const p of read.lintels) {
    const hit = next.get(p.openingId), over = see({ u0: p.u0, u1: p.u1, v0: 0, v1: 0, z0: 0, z1: 0 }).deep;
    // Only through the lintel itself, and not where the cut already runs along a stirrup.
    if (!hit || over[0] >= 0 || over[1] <= 0 || read.bars.some((b) => b.role === "stirrup" && b.openingId === p.openingId && pieces(b).some((s) => s.deep[0] <= 0 && s.deep[1] >= 0))) continue;
    for (const s of pieces(hit.bar)) draw(s, true);
  }
  return out;
}
