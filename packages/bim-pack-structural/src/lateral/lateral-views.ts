// SPDX-License-Identifier: Apache-2.0
import { levelOf, quantityText, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type PlanGraphic, type Vec2 } from "@permitzip/bim-kernel";
import { lateralSystemOf, type LateralSystemRead } from "./lateral-from-model";
import { LATERAL_SYSTEM_CLASS, readDrawnHoldDowns } from "./lateral-settings";

/**
 * What a lateral system draws.
 *
 * Plan (on its own level's plan, like a gravity transfer: that storey's lines
 * in ink, the storeys above in halftone):
 * - each shear wall line: its id and its greatest force, at its middle;
 * - each counted segment: a wide line along it, with its greatest unit shear;
 *   a segment not counted (too narrow), a thin dashed line;
 * - each hold-down that takes tension: a filled square at the segment end and
 *   its greatest tension;
 * - each chord that lands on nothing: a cross and "NO CHORD SUPPORT"; each
 *   that passes through a wall below: a dashed circle and "POST+TIE".
 * 3D: each hold-down that takes tension as a short rod at its chord, from the
 * segment's base. Nothing else is modelled: the walls are the shear walls.
 * Nothing at coarse detail.
 */

const LABEL_MM = 1.6;
const LABEL_STEP_MM = 700;
const HOLD_DOWN_MM = 40;
const HOLD_DOWN_RISE_MM = 450;

function maxBy<T>(xs: readonly T[], f: (x: T) => number): number {
  return xs.reduce((m, x) => Math.max(m, f(x)), 0);
}

/** Each segment end that takes tension, with its own greatest tension over the cases: the dead load can favour one end. */
export function holdDownsOf(read: LateralSystemRead): readonly { readonly segmentId: string; readonly end: "start" | "end"; readonly at: Vec2; readonly z: number; readonly tension: number }[] {
  const out: { segmentId: string; end: "start" | "end"; at: Vec2; z: number; tension: number }[] = [];
  const most = new Map<string, number>();
  for (const c of read.chords) most.set(c.from, Math.max(most.get(c.from) ?? 0, c.tension));
  for (const s of read.segments) {
    if (!s.counted) continue;
    for (const [end, at] of [["start", s.a], ["end", s.b]] as const) {
      const tension = most.get(`${s.id}:${end}`) ?? 0;
      if (tension > 0) out.push({ segmentId: s.id, end, at, z: s.baseZ, tension });
    }
  }
  return out;
}

export const LATERAL_SYSTEM_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: LATERAL_SYSTEM_CLASS,
  label: "Lateral system",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const units = ctx.unitSystem ?? "imperial";
    const read = lateralSystemOf(ctx.elements, el, units);
    if (!read) return [];
    const out: PlanGraphic[] = [];
    // A label across a wall that runs up the sheet would sit on its studs, so there it starts beside the wall.
    const label = (at: Vec2, s: string, bold: boolean, dy: number, up = false) => { if (s) out.push({ form: "text", at, text: s, heightMm: LABEL_MM, rotationDeg: 0, anchor: up ? "start" : "middle", bold, paperOffsetMm: { x: up ? 4 : 0, y: dy } }); };
    const upright = (a: Vec2, b: Vec2) => Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
    const own = (wallId: string) => {
      const w = ctx.elements[wallId];
      return w ? levelOf(ctx.elements, w)?.id === ctx.levelId : false;
    };
    for (const l of read.lines) {
      const ink = l.walls.some(own);
      const tone = ink ? {} : { tone: "halftone" as const };
      for (const s of l.segments) {
        out.push(s.counted ? { form: "line", a: s.a, b: s.b, pen: "wide", ...tone } : { form: "line", a: s.a, b: s.b, pen: "thin", dash: "dashed", ...tone });
        if (!ink || !s.counted) continue;
        const v = maxBy(read.demands.filter((d) => d.segmentId === s.id), (d) => d.unitShear);
        label({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }, `${s.whole ? (s.whole.method === "ftao" ? "FTAO" : "Perforated") : s.id.split("-").pop()}: ${quantityText(units, "line_load", v * 1000)}`, false, 4.6, upright(s.a, s.b));
      }
      const segs = l.segments;
      const [first] = segs;
      if (!first) continue;
      const mid = { x: segs.reduce((t, s) => t + (s.a.x + s.b.x) / 2, 0) / segs.length, y: segs.reduce((t, s) => t + (s.a.y + s.b.y) / 2, 0) / segs.length };
      const f = maxBy(read.lineResults.filter((r) => r.lineId === l.id), (r) => Math.abs(r.force));
      // The storey above's label sits beyond this storey's, so a line over a line reads as two.
      label(mid, `LINE ${l.id}${ink ? `: ${quantityText(units, "force", f)}` : " above"}`, ink, ink ? -4 : -8, upright(first.a, first.b));
    }
    const downs = holdDownsOf(read);
    for (const h of downs) {
      const seg = read.segments.find((s) => s.id === h.segmentId);
      if (!seg || !own(seg.wallId)) continue;
      out.push({ form: "rect", center: h.at, size: { x: 120, y: 120 }, pen: "cut" });
      // Two walls that share a corner each have one there: each label steps in along its own wall.
      const [cx, cy] = [(seg.a.x + seg.b.x) / 2 - h.at.x, (seg.a.y + seg.b.y) / 2 - h.at.y];
      const shared = downs.some((o) => o !== h && Math.hypot(o.at.x - h.at.x, o.at.y - h.at.y) < 200);
      const step = shared ? LABEL_STEP_MM / (Math.hypot(cx, cy) || 1) : 0;
      label({ x: h.at.x + cx * step, y: h.at.y + cy * step }, `HD ${quantityText(units, "force", h.tension)}`, false, 10.5, upright(seg.a, seg.b));
    }
    const seen = new Set<string>();
    for (const c of read.chords) {
      if (seen.has(c.from) || (c.to.kind !== "missing" && c.to.kind !== "through_wall")) continue;
      if (c.to.kind === "missing" && c.tension <= 0 && c.compression <= 0) continue;
      seen.add(c.from);
      const k = 150;
      if (c.to.kind === "missing") {
        out.push({ form: "line", a: { x: c.at.x - k, y: c.at.y - k }, b: { x: c.at.x + k, y: c.at.y + k }, pen: "wide" });
        out.push({ form: "line", a: { x: c.at.x - k, y: c.at.y + k }, b: { x: c.at.x + k, y: c.at.y - k }, pen: "wide" });
        label(c.at, "NO CHORD SUPPORT", true, 10);
      } else {
        out.push({ form: "arc", center: c.at, radiusMm: k, startDeg: 0, sweepDeg: 360, pen: "thin", dash: "hidden" });
        label(c.at, "POST+TIE", false, 14);
      }
    }
    return out;
  },
};

export const LATERAL_SYSTEM_BODY: ClassSolidsRow = {
  classId: LATERAL_SYSTEM_CLASS,
  label: "Lateral system",
  solids(el, ctx) {
    const read = lateralSystemOf(ctx.elements, el);
    if (!read) return [];
    const h = HOLD_DOWN_MM / 2;
    // A guest's copy has where they stand, and none of the forces that say so.
    const drawn = readDrawnHoldDowns(el)?.map(([x, y, z]) => ({ at: { x, y }, z })) ?? holdDownsOf(read);
    return drawn.map((d): ClassSolidPart => ({
      shape: {
        form: "prism", category: "structure", role: "architecture",
        outline: [{ x: d.at.x - h, y: d.at.y - h }, { x: d.at.x + h, y: d.at.y - h }, { x: d.at.x + h, y: d.at.y + h }, { x: d.at.x - h, y: d.at.y + h }],
        z0: d.z, z1: d.z + HOLD_DOWN_RISE_MM,
      },
    }));
  },
};
